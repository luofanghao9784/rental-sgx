import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Bill, BillLine, Contract, Prisma } from '@prisma/client';
import { CLOCK_PORT, formatShanghaiDate, type ClockPort } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter, type AuditEventInput } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { buildQuarterlyBillingSchedule, toShanghaiIsoDate } from './billing.periods';
import type { GenerateBillsBody } from './billing.schemas';

export type BillingProjectScope = { readonly mode: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS'; readonly projectIds: readonly string[] };

export interface BillingActor {
  readonly actorType: 'INTERNAL_STAFF';
  readonly actorId: string;
  readonly roles: readonly string[];
  readonly projectScope: BillingProjectScope;
}

export interface GenerateBillsContext {
  readonly actor: BillingActor;
  readonly body: GenerateBillsBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface BillLineSummaryView {
  readonly lineKind: BillLine['lineKind'];
  readonly label: string;
  readonly amount: string;
}

export interface BillSummaryView {
  readonly billId: string;
  readonly billNo: string;
  readonly billKind: Bill['billKind'];
  readonly periodNo: number;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly dueDate: string;
  readonly receivableAmount: string;
  readonly receivedAmount: string;
  readonly waivedAmount: string;
  readonly status: Bill['status'];
  readonly version: number;
  readonly lines: readonly BillLineSummaryView[];
}

export interface GenerateBillsResult {
  readonly bills: readonly BillSummaryView[];
  readonly generated: boolean;
}

type BillWithLines = Bill & { readonly billLines: BillLine[] };

function toIsoDate(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

function toBillSummary(bill: BillWithLines): BillSummaryView {
  return {
    billId: bill.id,
    billNo: bill.billNo,
    billKind: bill.billKind,
    periodNo: bill.periodNo,
    periodStart: formatShanghaiDate(bill.periodStart),
    periodEnd: formatShanghaiDate(bill.periodEnd),
    dueDate: formatShanghaiDate(bill.dueDate),
    receivableAmount: toMoneyStr(bill.receivableAmount),
    receivedAmount: toMoneyStr(bill.receivedAmount),
    waivedAmount: toMoneyStr(bill.waivedAmount),
    status: bill.status,
    version: bill.version,
    lines: bill.billLines.map((line) => ({ lineKind: line.lineKind, label: line.label, amount: toMoneyStr(line.amount) })),
  };
}

/** RQ-008 账期出账服务：季付账期生成落库、合同版本 CAS、contract 咨询锁、P-03 bill:generate 同事务审计。 */
@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    private readonly audit: AuditLogWriter,
  ) {}

  async generateBills(contractId: string, ctx: GenerateBillsContext): Promise<GenerateBillsResult> {
    const contract = await this.requireContractInScope(contractId, ctx.actor);
    if (contract.version !== ctx.body.expectedContractVersion) throw this.versionConflict();
    const schedule = buildQuarterlyBillingSchedule({
      contractNo: contract.contractNo,
      startDate: toShanghaiIsoDate(contract.startDate),
      endDate: toShanghaiIsoDate(contract.endDate),
      monthlyRent: toMoneyStr(contract.monthlyRent),
      depositAmount: toMoneyStr(contract.depositAmount),
      payAheadDays: contract.payAheadDays,
      paymentMethod: contract.paymentMethod,
      roundPartialMonthUp: contract.roundPartialMonthUp,
    });
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    return this.withAdvisoryLock(contractId, async (tx) => {
      const current = await tx.contract.findUnique({ where: { id: contractId }, select: { version: true } });
      if (!current || current.version !== ctx.body.expectedContractVersion) throw this.versionConflict();
      const existing = await tx.bill.findMany({ where: { contractId }, include: { billLines: true }, orderBy: { periodNo: 'asc' } });
      if (existing.length > 0) return { bills: existing.map(toBillSummary), generated: false };
      const plans = [schedule.depositBill, ...schedule.periods];
      for (const plan of plans) {
        const bill = await tx.bill.create({
          data: {
            id: randomUUID(),
            billNo: plan.billNo,
            projectId: contract.projectId,
            contractId,
            roomId: contract.roomId,
            tenantRefId: contract.tenantRefId,
            billKind: plan.billKind,
            periodNo: plan.periodNo,
            periodStart: toIsoDate(plan.periodStart),
            periodEnd: toIsoDate(plan.periodEnd),
            dueDate: toIsoDate(plan.dueDate),
            monthlyRent: contract.monthlyRent,
            receivableAmount: plan.receivableAmount,
            status: 'UNPAID',
          },
        });
        await tx.billLine.create({
          data: {
            projectId: contract.projectId,
            billId: bill.id,
            lineKind: plan.billKind === 'DEPOSIT' ? 'DEPOSIT' : 'RENT',
            label: plan.billKind === 'DEPOSIT' ? '押金' : `第${plan.periodNo}期租金`,
            amount: plan.receivableAmount,
          },
        });
        await this.audit.record(tx, this.auditEvent(ctx, actorName, contract, bill.id, plan.billNo, plan.billKind, plan.periodNo, plan.receivableAmount));
      }
      const created = await tx.bill.findMany({ where: { contractId }, include: { billLines: true }, orderBy: { periodNo: 'asc' } });
      return { bills: created.map(toBillSummary), generated: true };
    });
  }

  private versionConflict(): DomainHttpException {
    return new DomainHttpException(409, 'VERSION_CONFLICT', '合同版本冲突，请刷新后重试');
  }

  private async requireContractInScope(contractId: string, actor: BillingActor): Promise<Contract> {
    const contract = await this.prisma.contract.findUnique({ where: { id: contractId } });
    if (!contract) {
      if (actor.projectScope.mode === 'ALL_PROJECTS') throw new DomainHttpException(404, 'CONTRACT_NOT_FOUND', '合同不存在');
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
    }
    if (actor.projectScope.mode !== 'ALL_PROJECTS' && !actor.projectScope.projectIds.includes(contract.projectId)) {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
    }
    return contract;
  }

  private async resolveActorName(staffId: string): Promise<string> {
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: staffId }, select: { nameCipher: true } });
    return staff ? decryptPii(staff.nameCipher) : '';
  }

  private auditEvent(ctx: GenerateBillsContext, actorName: string, contract: Contract, billId: string, billNo: string, billKind: Bill['billKind'], periodNo: number, receivableAmount: string): AuditEventInput {
    return {
      actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
      actionCode: 'bill:generate',
      resourceType: 'BILL',
      resourceId: billId,
      projectId: contract.projectId,
      roomId: contract.roomId,
      afterSnapshot: { billNo, billKind, periodNo, receivableAmount, contractId: contract.id },
      money: { amountBefore: '0.00', amountAfter: receivableAmount },
      requestId: ctx.requestId,
      idempotencyKey: ctx.idempotencyKey,
      outcome: 'SUCCESS',
    };
  }

  private withAdvisoryLock<T>(contractId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, 'contract', contractId);
      return work(tx);
    });
  }
}
