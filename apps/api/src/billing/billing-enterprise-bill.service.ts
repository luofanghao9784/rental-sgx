import { Inject, Injectable } from '@nestjs/common';
import type { EnterpriseConsolidatedBill as EnterpriseBillRow, EnterpriseConsolidatedBillItem, Prisma } from '@prisma/client';
import { CLOCK_PORT, formatShanghaiDate, type ClockPort } from '@sgx/domain-rules/clock';
import { BillingDomainError, consolidateEnterpriseBill, type EnterpriseConsolidatedBill as DomainConsolidatedBill } from '@sgx/domain-rules/billing-settlement';
import { maskName } from '@sgx/domain-rules/masking';
import { PII_CRYPTO_PORT, type PiiCryptoPort } from '@sgx/domain-rules/masking-guard';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { EnterpriseBillBody, EnterpriseBillResponse } from './billing-finance.schemas';
import type { BillingActor } from './billing.service';

type BillWithItems = EnterpriseBillRow & { items: EnterpriseConsolidatedBillItem[] };

interface ReplayRecord {
  readonly fingerprint: string;
  readonly result: EnterpriseBillResponse;
}

interface ContractForBill {
  readonly id: string;
  readonly roomId: string;
  readonly tenantRefId: string;
  readonly monthlyRent: Prisma.Decimal;
  readonly depositAmount: Prisma.Decimal;
}

export interface EnterpriseBillContext {
  readonly actor: BillingActor;
  readonly body: EnterpriseBillBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

/**
 * RQ-008 §6.1 #76 单位整租汇总账单创建：同项目同主体同账期只允许一张汇总单（表无唯一键，锁 + 应用层查重）；
 * 房间金额与个人租同价（月租/押金直接取合同），汇总总额由 domain-rules.consolidateEnterpriseBill 守恒校验。
 */
@Injectable()
export class BillingEnterpriseBillService {
  private readonly idempotency = new InMemoryIdempotencyStore();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(PII_CRYPTO_PORT) private readonly piiCrypto: PiiCryptoPort,
    private readonly audit: AuditLogWriter,
  ) {}

  async createConsolidatedBill(projectId: string, ctx: EnterpriseBillContext): Promise<EnterpriseBillResponse> {
    await this.requireProjectInScope(projectId, ctx.actor);
    if (ctx.body.periodStart > ctx.body.periodEnd) throw new DomainHttpException(400, 'VALIDATION_ERROR', '账期开始日不能晚于结束日');
    const scope = `enterprise_bill:generate:${projectId}`;
    const fingerprint = this.fingerprint(ctx.body);
    const replay = await this.idempotency.find<ReplayRecord>(scope, ctx.idempotencyKey);
    if (replay) {
      if (replay.result.fingerprint !== fingerprint) throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的单位汇总账单内容');
      return replay.result.result;
    }
    const subject = await this.prisma.enterpriseSettlementSubject.findFirst({
      where: { id: ctx.body.subjectId, projectId }, select: { id: true, subjectName: true },
    });
    if (!subject) throw new DomainHttpException(400, 'VALIDATION_ERROR', '单位结算主体不存在或不属于该项目');
    const contracts = await this.loadContracts(projectId, ctx.body.roomContractIds);
    const consolidated = await this.consolidate(projectId, subject.subjectName, ctx.body, contracts);
    const periodStart = this.dbDate(ctx.body.periodStart);
    const periodEnd = this.dbDate(ctx.body.periodEnd);
    const dueDate = this.dbDate(ctx.body.dueDate ?? ctx.body.periodStart);
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    const now = this.clock.now();
    const result = await this.withAdvisoryLock<EnterpriseBillResponse>('enterprise_bill', projectId, async (tx) => {
      const duplicate = await tx.enterpriseConsolidatedBill.findFirst({
        where: { projectId, subjectId: subject.id, periodStart, periodEnd }, select: { id: true },
      });
      if (duplicate) throw new DomainHttpException(409, 'CONFLICT', '该主体与账期的单位汇总账单已存在');
      const bill = await tx.enterpriseConsolidatedBill.create({
        data: {
          projectId, subjectId: subject.id, periodStart, periodEnd, dueDate,
          totalRent: consolidated.totalRent, totalDeposit: consolidated.totalDeposit, totalAmount: consolidated.totalAmount,
          receivedAmount: '0.00',
          items: { create: consolidated.items.map((item) => ({
            roomId: item.roomId, contractId: item.contractId, tenantRefId: item.tenantId,
            employeeNameMasked: item.employeeNameMasked, rentAmount: item.rentAmount, depositAmount: item.depositAmount, receivedAmount: item.receivedAmount,
          })) },
        },
        include: { items: true },
      });
      await this.audit.record(tx, {
        actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
        actionCode: 'enterprise_bill:generate',
        resourceType: 'ENTERPRISE_BILL',
        resourceId: bill.id,
        projectId,
        beforeSnapshot: null,
        afterSnapshot: {
          subjectId: subject.id, billingCycle: ctx.body.billingCycle, periodStart: ctx.body.periodStart, periodEnd: ctx.body.periodEnd,
          roomCount: consolidated.items.length, totalAmount: consolidated.totalAmount,
        },
        money: { amountBefore: '0.00', amountAfter: consolidated.totalAmount },
        requestId: ctx.requestId,
        idempotencyKey: ctx.idempotencyKey,
        outcome: 'SUCCESS',
      });
      return this.billView(bill, subject.subjectName, consolidated);
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result: { fingerprint, result }, createdAtMs: now.getTime() });
    return result;
  }

  private async loadContracts(projectId: string, contractIds: readonly string[]): Promise<ContractForBill[]> {
    if (new Set(contractIds).size !== contractIds.length) throw new DomainHttpException(400, 'VALIDATION_ERROR', 'roomContractIds 不允许重复');
    const rows = await this.prisma.contract.findMany({
      where: { projectId, id: { in: [...contractIds] } },
      select: { id: true, roomId: true, tenantRefId: true, monthlyRent: true, depositAmount: true },
    });
    if (rows.length !== contractIds.length) throw new DomainHttpException(400, 'VALIDATION_ERROR', '合同不存在或不属于该项目');
    const byId = new Map(rows.map((row) => [row.id, row]));
    return contractIds.map((id) => byId.get(id)!);
  }

  private async consolidate(projectId: string, subjectName: string, body: EnterpriseBillBody, contracts: readonly ContractForBill[]): Promise<DomainConsolidatedBill> {
    const tenantIds = contracts.map((contract) => contract.tenantRefId);
    if (new Set(tenantIds).size !== tenantIds.length) throw new DomainHttpException(400, 'BILL_TOTAL_MISMATCH', '本期一职工一间，单位汇总内同一职工不能对应多间房');
    const tenants = await this.prisma.tenant.findMany({ where: { id: { in: tenantIds }, projectId }, select: { id: true, nameCipher: true } });
    if (tenants.length !== tenantIds.length) throw new DomainHttpException(400, 'VALIDATION_ERROR', '租客不存在或不属于该项目');
    const maskedNameById = new Map<string, string>();
    for (const tenant of tenants) {
      maskedNameById.set(tenant.id, maskName(String(await this.piiCrypto.decrypt(tenant.nameCipher, { field: 'name' }))));
    }
    try {
      return consolidateEnterpriseBill({
        subjectName, billingCycle: body.billingCycle,
        rooms: contracts.map((contract) => ({
          roomId: contract.roomId, contractId: contract.id, tenantId: contract.tenantRefId,
          employeeNameMasked: maskedNameById.get(contract.tenantRefId) ?? '',
          rentAmount: toMoneyStr(contract.monthlyRent), depositAmount: toMoneyStr(contract.depositAmount),
        })),
      });
    } catch (error) {
      if (error instanceof BillingDomainError) throw new DomainHttpException(400, error.code, error.message);
      throw error;
    }
  }

  private billView(bill: BillWithItems, subjectName: string, consolidated: DomainConsolidatedBill): EnterpriseBillResponse {
    const domainItems = new Map(consolidated.items.map((item) => [item.contractId, item]));
    return {
      billId: bill.id, projectId: bill.projectId, subjectId: bill.subjectId, subjectName, billingCycle: consolidated.billingCycle,
      periodStart: formatShanghaiDate(bill.periodStart), periodEnd: formatShanghaiDate(bill.periodEnd), dueDate: formatShanghaiDate(bill.dueDate),
      totalRent: toMoneyStr(bill.totalRent), totalDeposit: toMoneyStr(bill.totalDeposit), totalAmount: toMoneyStr(bill.totalAmount),
      receivedAmount: toMoneyStr(bill.receivedAmount), version: bill.version,
      items: bill.items.map((row) => ({
        itemId: row.id, roomId: row.roomId, contractId: row.contractId, tenantRefId: row.tenantRefId, employeeNameMasked: row.employeeNameMasked,
        rentAmount: toMoneyStr(row.rentAmount), depositAmount: toMoneyStr(row.depositAmount), receivedAmount: toMoneyStr(row.receivedAmount),
        outstandingAmount: domainItems.get(row.contractId)?.outstandingAmount ?? toMoneyStr(row.rentAmount),
      })),
    };
  }

  private fingerprint(body: EnterpriseBillBody): string {
    return JSON.stringify([body.subjectId, body.periodStart, body.periodEnd, body.billingCycle, body.dueDate ?? '', [...body.roomContractIds].sort()]);
  }

  private async requireProjectInScope(projectId: string, actor: BillingActor): Promise<void> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
    if (!project) throw this.forbidden();
    if (actor.projectScope.mode !== 'ALL_PROJECTS' && !actor.projectScope.projectIds.includes(project.id)) throw this.forbidden();
  }

  private async resolveActorName(staffId: string): Promise<string> {
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: staffId }, select: { nameCipher: true } });
    return staff ? String(await this.piiCrypto.decrypt(staff.nameCipher, { field: 'name' })) : '';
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

  private forbidden(): DomainHttpException {
    return new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
  }
}
