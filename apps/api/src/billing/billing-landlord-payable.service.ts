import { Inject, Injectable } from '@nestjs/common';
import type { LandlordPayableItem, LandlordPayableSettlement, Prisma } from '@prisma/client';
import { CLOCK_PORT, formatShanghaiDate, type ClockPort } from '@sgx/domain-rules/clock';
import { BillingDomainError, calculateLandlordPayable, type LandlordPayableResult } from '@sgx/domain-rules/billing-settlement';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { LandlordPayableBody, LandlordPayableListResponse, LandlordPayableSettlementContract } from './billing-finance.schemas';
import type { BillingActor } from './billing.service';

type SettlementWithItems = LandlordPayableSettlement & { items: LandlordPayableItem[] };

interface ReplayRecord {
  readonly fingerprint: string;
  readonly result: LandlordPayableSettlementContract;
}

export interface LandlordPayableContext {
  readonly actor: BillingActor;
  readonly body: LandlordPayableBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

/**
 * RQ-008 §6.1 #75 委托方应付结算：#75 写路由锁 'landlord_payable'/projectId，账期唯一键防重复；
 * 面积基数只用 Project.cumulativeHandoverAreaSqm（§4.1），金额全部经 domain-rules 的 Decimal 工具计算。
 */
@Injectable()
export class BillingLandlordPayableService {
  private readonly idempotency = new InMemoryIdempotencyStore();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    private readonly audit: AuditLogWriter,
  ) {}

  async createSettlement(projectId: string, ctx: LandlordPayableContext): Promise<LandlordPayableSettlementContract> {
    const project = await this.requireProjectInScope(projectId, ctx.actor);
    if (project.version !== ctx.body.expectedProjectVersion) throw this.versionConflict();
    this.assertPeriod(ctx.body);
    const scope = `landlord_payable:generate:${projectId}`;
    const fingerprint = this.fingerprint(ctx.body);
    const replay = await this.idempotency.find<ReplayRecord>(scope, ctx.idempotencyKey);
    if (replay) {
      if (replay.result.fingerprint !== fingerprint) throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的委托方应付结算内容');
      return replay.result.result;
    }
    const entrustPartyId = await this.resolveEntrustPartyId(projectId, ctx.body.entrustPartyId);
    const calculation = this.calculate(toMoneyStr(project.cumulativeHandoverAreaSqm), ctx.body);
    const now = this.clock.now();
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    const result = await this.withAdvisoryLock<LandlordPayableSettlementContract>('landlord_payable', projectId, async (tx) => {
      const currentProject = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, version: true } });
      if (!currentProject || currentProject.version !== ctx.body.expectedProjectVersion) throw this.versionConflict();
      const duplicate = await tx.landlordPayableSettlement.findUnique({
        where: { projectId_periodStart_periodEnd: { projectId, periodStart: this.dbDate(ctx.body.periodStart), periodEnd: this.dbDate(ctx.body.periodEnd) } },
        select: { id: true },
      });
      if (duplicate) throw new DomainHttpException(409, 'CONFLICT', '该账期的委托方应付结算已存在');
      const settlement = await tx.landlordPayableSettlement.create({
        data: {
          projectId, entrustPartyId, phaseCode: ctx.body.phaseCode,
          periodStart: this.dbDate(ctx.body.periodStart), periodEnd: this.dbDate(ctx.body.periodEnd),
          effectiveFrom: this.dbDate(ctx.body.effectiveFrom ?? ctx.body.periodStart),
          cumulativeAreaSqm: calculation.cumulativeAreaSqm, rentUnitPrice: calculation.rentUnitPrice,
          propertyUnitPrice: calculation.propertyUnitPrice, totalPayable: calculation.totalPayable,
          items: { create: this.itemRows(calculation) },
        },
        include: { items: { orderBy: { itemKind: 'asc' } } },
      });
      await this.audit.record(tx, {
        actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
        actionCode: 'landlord_payable:generate',
        resourceType: 'LANDLORD_PAYABLE',
        resourceId: settlement.id,
        projectId,
        beforeSnapshot: null,
        afterSnapshot: {
          phaseCode: calculation.phaseCode, periodStart: ctx.body.periodStart, periodEnd: ctx.body.periodEnd,
          cumulativeAreaSqm: calculation.cumulativeAreaSqm, totalPayable: calculation.totalPayable,
          itemCount: calculation.items.length, welfareDeductionAmount: calculation.welfareDeductionAmount,
          expectedProjectVersion: ctx.body.expectedProjectVersion,
        },
        money: { amountBefore: '0.00', amountAfter: calculation.totalPayable },
        requestId: ctx.requestId,
        idempotencyKey: ctx.idempotencyKey,
        outcome: 'SUCCESS',
      });
      return this.settlementView(settlement);
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result: { fingerprint, result }, createdAtMs: now.getTime() });
    return result;
  }

  async listSettlements(projectId: string, actor: BillingActor): Promise<LandlordPayableListResponse> {
    await this.requireProjectInScope(projectId, actor);
    const rows = await this.prisma.landlordPayableSettlement.findMany({
      where: { projectId },
      include: { items: { orderBy: { itemKind: 'asc' } } },
      orderBy: [{ periodStart: 'desc' }],
    });
    return { items: rows.map((row) => this.settlementView(row)) };
  }

  private assertPeriod(body: LandlordPayableBody): void {
    if (body.periodStart > body.periodEnd) throw new DomainHttpException(400, 'VALIDATION_ERROR', '结算账期开始日不能晚于结束日');
  }

  private calculate(cumulativeAreaSqm: string, body: LandlordPayableBody): LandlordPayableResult {
    try {
      return calculateLandlordPayable({
        cumulativeAreaSqm, phaseCode: body.phaseCode, effectiveFrom: body.effectiveFrom,
        rentUnitPrice: body.rentUnitPrice, propertyUnitPrice: body.propertyUnitPrice,
        welfareDeductionAmount: body.welfareDeductionAmount,
      });
    } catch (error) {
      if (error instanceof BillingDomainError) throw new DomainHttpException(400, error.code, error.message);
      throw error;
    }
  }

  /**
   * #199 迁移对 landlord_payable_items.amount 设了非负 CHECK；domain-rules 的福利房抵减 item 金额为负。
   * 落库时把抵减金额存绝对值、以 itemKind 表达负向，note 保留口径说明（不改迁移、金额仍由 Decimal 工具产出）。
   */
  private itemRows(calculation: LandlordPayableResult): Array<{ itemKind: LandlordPayableResult['items'][number]['itemKind']; monthsCount: number; amount: string; note: string | null }> {
    return calculation.items.map((item) => ({
      itemKind: item.itemKind,
      monthsCount: item.monthsCount,
      amount: item.itemKind === 'WELFARE_DEDUCTION' && item.amount.startsWith('-') ? item.amount.slice(1) : item.amount,
      note: item.itemKind === 'WELFARE_DEDUCTION' ? '福利房抵减（itemKind 记负向，金额存绝对值）' : null,
    }));
  }

  private fingerprint(body: LandlordPayableBody): string {
    return JSON.stringify([body.phaseCode, body.periodStart, body.periodEnd, body.effectiveFrom ?? '', body.rentUnitPrice ?? '', body.propertyUnitPrice ?? '', body.welfareDeductionAmount ?? '', body.entrustPartyId ?? '']);
  }

  private settlementView(settlement: SettlementWithItems): LandlordPayableSettlementContract {
    return {
      settlementId: settlement.id, projectId: settlement.projectId, entrustPartyId: settlement.entrustPartyId,
      phaseCode: settlement.phaseCode, periodStart: formatShanghaiDate(settlement.periodStart), periodEnd: formatShanghaiDate(settlement.periodEnd),
      effectiveFrom: settlement.effectiveFrom ? formatShanghaiDate(settlement.effectiveFrom) : null,
      cumulativeAreaSqm: toMoneyStr(settlement.cumulativeAreaSqm), rentUnitPrice: toMoneyStr(settlement.rentUnitPrice),
      propertyUnitPrice: toMoneyStr(settlement.propertyUnitPrice), totalPayable: toMoneyStr(settlement.totalPayable),
      version: settlement.version,
      items: settlement.items.map((item) => ({ itemKind: item.itemKind, monthsCount: item.monthsCount, amount: toMoneyStr(item.amount), note: item.note ?? null })),
    };
  }

  private async requireProjectInScope(projectId: string, actor: BillingActor): Promise<{ id: string; version: number; cumulativeHandoverAreaSqm: Prisma.Decimal }> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true, version: true, cumulativeHandoverAreaSqm: true } });
    if (!project) throw this.forbidden();
    if (actor.projectScope.mode !== 'ALL_PROJECTS' && !actor.projectScope.projectIds.includes(project.id)) throw this.forbidden();
    return project;
  }

  private async resolveEntrustPartyId(projectId: string, requested?: string): Promise<string> {
    if (requested) {
      const party = await this.prisma.entrustParty.findUnique({ where: { id: requested }, select: { id: true } });
      if (!party) throw new DomainHttpException(400, 'VALIDATION_ERROR', '委托方不存在，请核对 entrustPartyId');
      return party.id;
    }
    const parties = await this.prisma.contract.findMany({ where: { projectId }, select: { entrustPartyId: true }, distinct: ['entrustPartyId'] });
    if (parties.length === 1) return parties[0].entrustPartyId;
    throw new DomainHttpException(400, 'VALIDATION_ERROR', parties.length === 0 ? '该项目下无合同，无法推导委托方，请显式传入 entrustPartyId' : '该项目下存在多个委托方，请显式传入 entrustPartyId');
  }

  private async resolveActorName(staffId: string): Promise<string> {
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: staffId }, select: { nameCipher: true } });
    return staff ? decryptPii(staff.nameCipher) : '';
  }

  private dbDate(iso: string): Date {
    return new Date(`${iso}T00:00:00.000Z`);
  }

  private withAdvisoryLock<T>(namespace: string, resourceId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, namespace, resourceId);
      return work(tx);
    });
  }

  private versionConflict(): DomainHttpException {
    return new DomainHttpException(409, 'VERSION_CONFLICT', '项目版本冲突，请刷新后重试');
  }

  private forbidden(): DomainHttpException {
    return new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
  }
}
