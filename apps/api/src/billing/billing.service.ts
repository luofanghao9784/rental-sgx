import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Bill, BillLine, BillWaiver, Collection, Contract, Prisma } from '@prisma/client';
import { CLOCK_PORT, formatShanghaiDate, type ClockPort } from '@sgx/domain-rules/clock';
import { addMoney, compareMoney, isZeroMoney, subMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter, type AuditEventInput } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { maskName } from '@sgx/domain-rules/masking';
import { BillingDomainError, accrueLateFeeLine, applyBillWaiver, calculateOverdueDays, isOverdueTerminable, type AccrueLateFeeResult, type BillLineItem } from '@sgx/domain-rules/billing-settlement';
import { buildQuarterlyBillingSchedule, toShanghaiIsoDate } from './billing.periods';
import type { AccrueLateFeeBody, CollectBillBody, GenerateBillsBody, SigningCollectionBody, WaiveBillBody } from './billing.schemas';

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

export interface ListBillsResult {
  readonly bills: readonly BillSummaryView[];
}

export interface CollectBillContext {
  readonly actor: BillingActor;
  readonly body: CollectBillBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface SigningCollectionContext {
  readonly actor: BillingActor;
  readonly body: SigningCollectionBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface SigningCollectionResult {
  readonly contractId: string;
  readonly totalAmount: string;
  readonly collections: readonly CollectionSummaryView[];
}

export interface CollectionSummaryView {
  readonly collectionId: string;
  readonly billId: string;
  readonly amount: string;
  readonly collectionChannel: 'CORPORATE_TRANSFER' | 'ONLINE_PAYMENT' | 'CORPORATE_QR';
  readonly receivedAmount: string;
  readonly outstandingAmount: string;
  readonly status: Bill['status'];
  readonly version: number;
}

export interface LateFeeContext {
  readonly actor: BillingActor;
  readonly body: AccrueLateFeeBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface LateFeeAccrueView {
  readonly billId: string;
  readonly overdueDays: number;
  readonly accruedAmount: string;
  readonly addedLine: boolean;
  readonly receivableAmount: string;
  readonly currentDebt: string;
  readonly terminable: boolean;
  readonly version: number;
}

export interface WaiveBillContext {
  readonly actor: BillingActor;
  readonly body: WaiveBillBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface BillWaiverView {
  readonly waiverId: string;
  readonly billId: string;
  readonly amount: string;
  readonly waivedAmount: string;
  readonly remainingDebt: string;
  readonly settled: boolean;
  readonly status: Bill['status'];
  readonly version: number;
}

type BillWithLines = Bill & { readonly billLines: BillLine[] };

function normalizeCollectionAmount(value: string): string {
  let amount: string;
  try {
    amount = toMoneyStr(value);
  } catch {
    throw new DomainHttpException(400, 'INVALID_AMOUNT', '收款金额不合法，必须为 Decimal(14,2) 正数');
  }
  if (compareMoney(amount, '0') <= 0) throw new DomainHttpException(400, 'INVALID_AMOUNT', '收款金额不合法，必须为 Decimal(14,2) 正数');
  return amount;
}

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
  private readonly idempotency = new InMemoryIdempotencyStore();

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
    return this.withAdvisoryLock('contract', contractId, async (tx) => {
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

  async listBills(contractId: string, actor: BillingActor): Promise<ListBillsResult> {
    await this.requireContractInScope(contractId, actor);
    const bills = await this.prisma.bill.findMany({ where: { contractId }, include: { billLines: true }, orderBy: [{ periodNo: 'asc' }] });
    return { bills: bills.map(toBillSummary) };
  }

  async collectBill(billId: string, ctx: CollectBillContext): Promise<CollectionSummaryView> {
    const bill = await this.requireBillInScope(billId, ctx.actor);
    const amount = normalizeCollectionAmount(ctx.body.amount);
    const scope = `bill:collect:${billId}`;
    const replay = await this.idempotency.find<CollectionSummaryView>(scope, ctx.idempotencyKey);
    if (replay) {
      if (replay.result.amount !== amount || replay.result.collectionChannel !== ctx.body.collectionChannel) {
        throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的收款内容');
      }
      return replay.result;
    }
    const existing = await this.prisma.collection.findFirst({ where: { projectId: bill.projectId, idempotencyKey: ctx.idempotencyKey } });
    if (existing) {
      if (toMoneyStr(existing.amount) !== amount || existing.collectionChannel !== ctx.body.collectionChannel) {
        throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的收款内容');
      }
      const current = await this.prisma.bill.findUniqueOrThrow({ where: { id: billId } });
      return this.collectionView(existing, current);
    }
    const now = this.clock.now();
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    const result = await this.withAdvisoryLock<CollectionSummaryView>('bill', billId, async (tx) => {
      const current = await tx.bill.findUnique({ where: { id: billId } });
      if (!current) throw new DomainHttpException(404, 'BILL_NOT_FOUND', '账单不存在');
      const outstanding = subMoney(current.receivableAmount, addMoney(current.receivedAmount, current.waivedAmount));
      if (compareMoney(amount, outstanding) > 0) throw new DomainHttpException(400, 'OVERPAY_NOT_SUPPORTED', '收款金额超过当前欠款，不支持超额收款');
      if (current.version !== ctx.body.expectedVersion) throw new DomainHttpException(409, 'VERSION_CONFLICT', '账单版本冲突，请刷新后重试');
      const nextReceived = addMoney(current.receivedAmount, amount);
      const nextOutstanding = subMoney(outstanding, amount);
      const status: Bill['status'] = isZeroMoney(nextOutstanding) ? 'PAID' : this.isOverdue(current.dueDate, now) ? 'OVERDUE' : 'PARTIAL';
      const updated = await tx.bill.updateMany({ where: { id: billId, version: ctx.body.expectedVersion }, data: { receivedAmount: nextReceived, status, version: { increment: 1 } } });
      if (updated.count !== 1) throw new DomainHttpException(409, 'VERSION_CONFLICT', '账单版本冲突，请刷新后重试');
      const collection = await tx.collection.create({
        data: {
          projectId: current.projectId, contractId: current.contractId, billId, amount, collectionChannel: ctx.body.collectionChannel,
          idempotencyKey: ctx.idempotencyKey, operatorType: 'INTERNAL_STAFF', operatorId: ctx.actor.actorId,
          operatorNameMasked: maskName(actorName), collectedAt: now,
        },
      });
      await this.audit.record(tx, {
        actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
        actionCode: 'bill:collect', resourceType: 'BILL', resourceId: billId,
        projectId: current.projectId, roomId: current.roomId,
        beforeSnapshot: { status: current.status, receivedAmount: toMoneyStr(current.receivedAmount) },
        afterSnapshot: { status, receivedAmount: toMoneyStr(nextReceived), collectionChannel: ctx.body.collectionChannel },
        money: { amountBefore: current.receivedAmount, amountAfter: nextReceived },
        requestId: ctx.requestId, idempotencyKey: ctx.idempotencyKey, outcome: 'SUCCESS',
      });
      return {
        collectionId: collection.id, billId, amount: toMoneyStr(collection.amount), collectionChannel: ctx.body.collectionChannel,
        receivedAmount: toMoneyStr(nextReceived), outstandingAmount: toMoneyStr(nextOutstanding), status, version: current.version + 1,
      };
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result, createdAtMs: now.getTime() });
    return result;
  }

  private collectionView(collection: Collection, bill: Bill): CollectionSummaryView {
    const outstanding = subMoney(bill.receivableAmount, addMoney(bill.receivedAmount, bill.waivedAmount));
    return {
      collectionId: collection.id, billId: bill.id, amount: toMoneyStr(collection.amount),
      collectionChannel: collection.collectionChannel, receivedAmount: toMoneyStr(bill.receivedAmount),
      outstandingAmount: toMoneyStr(outstanding), status: bill.status, version: bill.version,
    };
  }

  private isOverdue(dueDate: Date, now: Date): boolean {
    return formatShanghaiDate(dueDate) < formatShanghaiDate(now);
  }

  private async requireBillInScope(billId: string, actor: BillingActor): Promise<Bill> {
    const bill = await this.prisma.bill.findUnique({ where: { id: billId } });
    if (!bill) {
      if (actor.projectScope.mode === 'ALL_PROJECTS') throw new DomainHttpException(404, 'BILL_NOT_FOUND', '账单不存在');
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
    }
    if (actor.projectScope.mode !== 'ALL_PROJECTS' && !actor.projectScope.projectIds.includes(bill.projectId)) {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
    }
    return bill;
  }

  async createSigningCollections(contractId: string, ctx: SigningCollectionContext): Promise<SigningCollectionResult> {
    const contract = await this.requireContractInScope(contractId, ctx.actor);
    const amount = normalizeCollectionAmount(ctx.body.amount);
    if (contract.version !== ctx.body.expectedContractVersion) throw this.signingVersionConflict();
    const scope = `contract:signing-collections:${contractId}`;
    const replay = await this.idempotency.find<SigningCollectionResult>(scope, ctx.idempotencyKey);
    if (replay) return replay.result;
    const dbReplay = await this.replaySigningCollections(contractId, contract.projectId, ctx.idempotencyKey, amount);
    if (dbReplay) return dbReplay;
    const earnestConfig = await this.prisma.contractParameterConfig.findUnique({ where: { projectId: contract.projectId }, select: { earnestAmount: true } });
    const earnestAmount = toMoneyStr(earnestConfig?.earnestAmount ?? '0.00');
    const now = this.clock.now();
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    const result = await this.withAdvisoryLock<SigningCollectionResult>('contract', contractId, async (tx) => {
      const current = await tx.contract.findUnique({ where: { id: contractId }, select: { version: true } });
      if (!current || current.version !== ctx.body.expectedContractVersion) throw this.signingVersionConflict();
      const bills = await tx.bill.findMany({ where: { contractId }, orderBy: [{ periodNo: 'asc' }] });
      const depositBill = bills.find((bill) => bill.billKind === 'DEPOSIT');
      const firstRentBill = bills.find((bill) => bill.billKind === 'RENT');
      if (!depositBill || !firstRentBill) throw new DomainHttpException(409, 'CONFLICT', '请先生成账期账单');
      for (const billId of [depositBill.id, firstRentBill.id].sort()) {
        await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, 'bill', billId);
      }
      const targets = await tx.bill.findMany({ where: { id: { in: [depositBill.id, firstRentBill.id] } } });
      const targetById = new Map(targets.map((bill) => [bill.id, bill]));
      for (const expected of ctx.body.expectedBillVersions) {
        const target = targetById.get(expected.billId);
        if (!target) throw new DomainHttpException(404, 'BILL_NOT_FOUND', '账单不存在');
        if (target.version !== expected.expectedVersion) throw this.signingVersionConflict();
      }
      const lockedRent = targetById.get(firstRentBill.id);
      const lockedDeposit = targetById.get(depositBill.id);
      if (!lockedRent || !lockedDeposit) throw new DomainHttpException(404, 'BILL_NOT_FOUND', '账单不存在');
      const rentOutstanding = subMoney(lockedRent.receivableAmount, addMoney(lockedRent.receivedAmount, lockedRent.waivedAmount));
      const depositOutstanding = subMoney(lockedDeposit.receivableAmount, addMoney(lockedDeposit.receivedAmount, lockedDeposit.waivedAmount));
      const earnestApplied = compareMoney(earnestAmount, rentOutstanding) > 0 ? rentOutstanding : earnestAmount;
      const cashRent = subMoney(rentOutstanding, earnestApplied);
      const requiredAmount = addMoney(cashRent, depositOutstanding);
      if (compareMoney(amount, requiredAmount) !== 0) throw new DomainHttpException(400, 'INVALID_AMOUNT', '签约首日收款金额与应缴金额不一致');
      const collections: CollectionSummaryView[] = [];
      collections.push(await this.applySigningAllocation(tx, lockedRent, cashRent, rentOutstanding, ctx, now, actorName));
      collections.push(await this.applySigningAllocation(tx, lockedDeposit, depositOutstanding, depositOutstanding, ctx, now, actorName));
      return { contractId, totalAmount: amount, collections };
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result, createdAtMs: now.getTime() });
    return result;
  }

  private async applySigningAllocation(
    tx: Prisma.TransactionClient,
    bill: Bill,
    cashAmount: string,
    settledAmount: string,
    ctx: SigningCollectionContext,
    now: Date,
    actorName: string,
  ): Promise<CollectionSummaryView> {
    await tx.collection.create({
      data: {
        projectId: bill.projectId, contractId: bill.contractId, billId: bill.id, amount: cashAmount,
        collectionChannel: ctx.body.collectionChannel, idempotencyKey: `${ctx.idempotencyKey}:bill:${bill.id}`,
        operatorType: 'INTERNAL_STAFF', operatorId: ctx.actor.actorId, operatorNameMasked: maskName(actorName), collectedAt: now,
      },
    });
    const nextReceived = addMoney(bill.receivedAmount, settledAmount);
    const nextOutstanding = subMoney(bill.receivableAmount, addMoney(nextReceived, bill.waivedAmount));
    const status: Bill['status'] = isZeroMoney(nextOutstanding) ? 'PAID' : this.isOverdue(bill.dueDate, now) ? 'OVERDUE' : 'PARTIAL';
    const updated = await tx.bill.updateMany({ where: { id: bill.id, version: bill.version }, data: { receivedAmount: nextReceived, status, version: { increment: 1 } } });
    if (updated.count !== 1) throw this.signingVersionConflict();
    const collection = await tx.collection.findFirstOrThrow({ where: { projectId: bill.projectId, idempotencyKey: `${ctx.idempotencyKey}:bill:${bill.id}` } });
    await this.audit.record(tx, {
      actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
      actionCode: 'bill:collect', resourceType: 'BILL', resourceId: bill.id,
      projectId: bill.projectId, roomId: bill.roomId,
      beforeSnapshot: { status: bill.status, receivedAmount: toMoneyStr(bill.receivedAmount) },
      afterSnapshot: { status, receivedAmount: toMoneyStr(nextReceived), source: 'SIGNING', collectionChannel: ctx.body.collectionChannel },
      money: { amountBefore: bill.receivedAmount, amountAfter: nextReceived },
      requestId: ctx.requestId, idempotencyKey: ctx.idempotencyKey, outcome: 'SUCCESS',
    });
    const current = await tx.bill.findUniqueOrThrow({ where: { id: bill.id } });
    return this.collectionView(collection, current);
  }

  private async replaySigningCollections(contractId: string, projectId: string, idempotencyKey: string, amount: string): Promise<SigningCollectionResult | null> {
    const existing = await this.prisma.collection.findMany({ where: { projectId, idempotencyKey: { startsWith: `${idempotencyKey}:bill:` } }, orderBy: { collectedAt: 'asc' } });
    if (existing.length === 0) return null;
    let total = '0.00';
    const bills = await this.prisma.bill.findMany({ where: { contractId } });
    const billById = new Map(bills.map((bill) => [bill.id, bill]));
    const collections: CollectionSummaryView[] = [];
    for (const collection of existing) {
      const bill = collection.billId ? billById.get(collection.billId) : undefined;
      if (!bill) continue;
      total = addMoney(total, collection.amount);
      collections.push(this.collectionView(collection, bill));
    }
    if (compareMoney(total, amount) !== 0) throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的签约收款内容');
    return { contractId, totalAmount: amount, collections };
  }

  private signingVersionConflict(): DomainHttpException {
    return new DomainHttpException(409, 'VERSION_CONFLICT', '合同或账单版本冲突，请刷新后重试');
  }

  async accrueLateFee(billId: string, ctx: LateFeeContext): Promise<LateFeeAccrueView> {
    const bill = await this.requireBillInScope(billId, ctx.actor);
    if (bill.version !== ctx.body.expectedVersion) throw this.billVersionConflict();
    const contract = await this.requireContractById(bill.contractId);
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    const asOfDate = ctx.body.asOfDate ?? toShanghaiIsoDate(this.clock.now());
    const initial = this.accrue(bill, contract, await this.loadBillLineItems(billId), asOfDate);
    if (initial.addedLine === null) return this.lateFeeView(bill, initial, false, bill.version);
    return this.withAdvisoryLock('bill', billId, async (tx) => {
      const current = await tx.bill.findUniqueOrThrow({ where: { id: billId } });
      if (current.version !== ctx.body.expectedVersion) throw this.billVersionConflict();
      const result = this.accrue(current, contract, await this.loadBillLineItems(billId, tx), asOfDate);
      if (result.addedLine === null) return this.lateFeeView(current, result, false, current.version);
      const line = result.addedLine;
      await tx.billLine.create({
        data: { id: line.id, projectId: current.projectId, billId, lineKind: 'LATE_FEE', label: line.label, amount: line.amount, accruedForDate: toIsoDate(asOfDate) },
      });
      const updated = await tx.bill.updateMany({
        where: { id: billId, version: current.version },
        data: { receivableAmount: result.receivableAmount, status: this.nextStatus(current, result.currentDebt), version: { increment: 1 } },
      });
      if (updated.count !== 1) throw this.billVersionConflict();
      await this.audit.record(tx, {
        actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
        actionCode: 'bill:late_fee_accrue', resourceType: 'BILL', resourceId: billId,
        projectId: current.projectId, roomId: current.roomId,
        beforeSnapshot: { receivableAmount: toMoneyStr(current.receivableAmount), status: current.status },
        afterSnapshot: { overdueDays: result.overdueDays, accruedAmount: result.accruedAmount, receivableAmount: result.receivableAmount, currentDebt: result.currentDebt, terminable: result.terminable, asOfDate },
        money: { amountBefore: current.receivableAmount, amountAfter: result.receivableAmount },
        requestId: ctx.requestId, idempotencyKey: ctx.idempotencyKey, outcome: 'SUCCESS',
      });
      return this.lateFeeView(current, result, true, current.version + 1);
    });
  }

  async waiveBill(billId: string, ctx: WaiveBillContext): Promise<BillWaiverView> {
    const bill = await this.requireBillInScope(billId, ctx.actor);
    const amount = normalizeCollectionAmount(ctx.body.amount);
    const scope = `bill:waive:${billId}`;
    const replay = await this.idempotency.find<BillWaiverView>(scope, ctx.idempotencyKey);
    if (replay) return replay.result;
    const dbReplay = await this.prisma.billWaiver.findFirst({ where: { billId, idempotencyKey: ctx.idempotencyKey } });
    if (dbReplay) {
      if (compareMoney(dbReplay.amount, amount) !== 0) throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的减免内容');
      return this.waiverView(dbReplay, bill);
    }
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    const now = this.clock.now();
    const result = await this.withAdvisoryLock('bill', billId, async (tx) => {
      const current = await tx.bill.findUniqueOrThrow({ where: { id: billId } });
      if (current.version !== ctx.body.expectedVersion) throw this.billVersionConflict();
      const currentDebt = subMoney(subMoney(current.receivableAmount, current.receivedAmount), current.waivedAmount);
      const waiver = this.applyWaiver(current, amount);
      const created = await tx.billWaiver.create({
        data: {
          id: randomUUID(), projectId: current.projectId, billId, amount: waiver.waivedDelta, reason: ctx.body.reason,
          idempotencyKey: ctx.idempotencyKey, actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId,
          actorNameMasked: maskName(actorName), waivedAt: now,
        },
      });
      const status = waiver.settled ? 'PAID' : this.nextStatus(current, waiver.remainingDebt);
      const updated = await tx.bill.updateMany({
        where: { id: billId, version: current.version },
        data: { waivedAmount: waiver.nextWaivedAmount, status, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw this.billVersionConflict();
      await this.audit.record(tx, {
        actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
        actionCode: 'bill:waive', resourceType: 'BILL', resourceId: billId,
        projectId: current.projectId, roomId: current.roomId,
        beforeSnapshot: { receivableAmount: toMoneyStr(current.receivableAmount), receivedAmount: toMoneyStr(current.receivedAmount), waivedAmount: toMoneyStr(current.waivedAmount), status: current.status },
        afterSnapshot: { waiverId: created.id, waivedAmount: waiver.nextWaivedAmount, remainingDebt: waiver.remainingDebt, settled: waiver.settled, status },
        money: { amountBefore: currentDebt, amountAfter: waiver.remainingDebt },
        requestId: ctx.requestId, idempotencyKey: ctx.idempotencyKey, outcome: 'SUCCESS', reason: ctx.body.reason,
      });
      return { waiverId: created.id, billId, amount: waiver.waivedDelta, waivedAmount: waiver.nextWaivedAmount, remainingDebt: waiver.remainingDebt, settled: waiver.settled, status, version: current.version + 1 } satisfies BillWaiverView;
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result, createdAtMs: now.getTime() });
    return result;
  }

  private accrue(bill: Bill, contract: Contract, lines: readonly BillLineItem[], asOfDate: string): AccrueLateFeeResult {
    try {
      const existing = lines.find((line) => line.lineKind === 'LATE_FEE' && line.accruedForDate === asOfDate);
      if (existing) {
        const receivableAmount = lines.reduce((acc, line) => addMoney(acc, line.amount), '0.00');
        const debt = subMoney(subMoney(receivableAmount, bill.receivedAmount), bill.waivedAmount);
        const overdueDays = calculateOverdueDays(toShanghaiIsoDate(bill.dueDate), asOfDate);
        return { overdueDays, accruedAmount: existing.amount, addedLine: null, lines: [...lines], receivableAmount, currentDebt: compareMoney(debt, '0.00') < 0 ? '0.00' : debt, terminable: isOverdueTerminable(overdueDays) };
      }
      return accrueLateFeeLine({
        lines, monthlyRent: contract.monthlyRent, dueDate: toShanghaiIsoDate(bill.dueDate), asOfDate,
        receivedAmount: bill.receivedAmount, waivedAmount: bill.waivedAmount, terminated: bill.terminated,
        terminatedAt: bill.terminatedAt ? formatShanghaiDate(bill.terminatedAt) : undefined, dailyRate: contract.overdueDailyRate, lineId: randomUUID(),
      });
    } catch (error) {
      this.mapBillingError(error);
    }
  }

  private applyWaiver(bill: Bill, amount: string): { waivedDelta: string; nextWaivedAmount: string; remainingDebt: string; settled: boolean } {
    try {
      return applyBillWaiver({ receivableAmount: bill.receivableAmount, receivedAmount: bill.receivedAmount, waivedAmount: bill.waivedAmount, waiveAmount: amount });
    } catch (error) {
      throw this.mapBillingError(error);
    }
  }

  private mapBillingError(error: unknown): never {
    if (error instanceof BillingDomainError) {
      const message = error.message.includes(': ') ? error.message.slice(error.message.indexOf(': ') + 2) : error.message;
      throw new DomainHttpException(400, error.code, message);
    }
    throw error;
  }

  private async requireContractById(contractId: string): Promise<Contract> {
    const contract = await this.prisma.contract.findUnique({ where: { id: contractId } });
    if (!contract) throw new DomainHttpException(404, 'CONTRACT_NOT_FOUND', '合同不存在');
    return contract;
  }

  private async loadBillLineItems(billId: string, client: Prisma.TransactionClient | PrismaService = this.prisma): Promise<BillLineItem[]> {
    const rows = await client.billLine.findMany({ where: { billId }, orderBy: { createdAt: 'asc' } });
    return rows.map((row) => ({ id: row.id, lineKind: row.lineKind, label: row.label, amount: toMoneyStr(row.amount), accruedForDate: row.accruedForDate ? formatShanghaiDate(row.accruedForDate) : undefined }));
  }

  private lateFeeView(bill: Bill, result: AccrueLateFeeResult, addedLine: boolean, version: number): LateFeeAccrueView {
    return { billId: bill.id, overdueDays: result.overdueDays, accruedAmount: result.accruedAmount, addedLine, receivableAmount: result.receivableAmount, currentDebt: result.currentDebt, terminable: result.terminable, version };
  }

  private waiverView(waiver: BillWaiver, bill: Bill): BillWaiverView {
    const outstanding = subMoney(subMoney(bill.receivableAmount, bill.receivedAmount), bill.waivedAmount);
    return { waiverId: waiver.id, billId: bill.id, amount: toMoneyStr(waiver.amount), waivedAmount: toMoneyStr(bill.waivedAmount), remainingDebt: compareMoney(outstanding, '0.00') < 0 ? '0.00' : outstanding, settled: isZeroMoney(outstanding), status: bill.status, version: bill.version };
  }

  private nextStatus(bill: Bill, outstandingDebt: string): Bill['status'] {
    if (compareMoney(outstandingDebt, '0.00') <= 0) return 'PAID';
    if (this.isOverdue(bill.dueDate, this.clock.now())) return 'OVERDUE';
    return compareMoney(bill.receivedAmount, '0.00') > 0 ? 'PARTIAL' : 'UNPAID';
  }

  private billVersionConflict(): DomainHttpException {
    return new DomainHttpException(409, 'VERSION_CONFLICT', '账单版本冲突，请刷新后重试');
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

  private withAdvisoryLock<T>(namespace: string, resourceId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, namespace, resourceId);
      return work(tx);
    });
  }
}
