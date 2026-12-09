import { Inject, Injectable } from '@nestjs/common';
import type {
  EnterpriseConsolidatedBill as EnterpriseBillRow,
  EnterpriseConsolidatedBillItem,
  EnterpriseSettlementSubject,
  Prisma,
} from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import {
  BillingDomainError,
  applyEmployeeCollection,
  type EnterpriseConsolidatedBill as DomainConsolidatedBill,
} from '@sgx/domain-rules/billing-settlement';
import { maskName } from '@sgx/domain-rules/masking';
import { PII_CRYPTO_PORT, type PiiCryptoPort } from '@sgx/domain-rules/masking-guard';
import { addMoney, subMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { EnterpriseCollectionBody, EnterpriseCollectionResponse } from './billing-finance.schemas';
import type { BillingActor } from './billing.service';

type BillWithItems = EnterpriseBillRow & {
  readonly items: EnterpriseConsolidatedBillItem[];
  readonly subject: EnterpriseSettlementSubject;
};

interface ReplayRecord {
  readonly fingerprint: string;
  readonly result: EnterpriseCollectionResponse;
}

export interface EnterpriseCollectionContext {
  readonly actor: BillingActor;
  readonly body: EnterpriseCollectionBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

/**
 * RQ-008 §6.1 #76 单位整租按职工收款：锁单位汇总账单 + version CAS，金额经 domain-rules.applyEmployeeCollection
 * 校验（超额/非正数 400 INVALID_AMOUNT），同事务写 Collection 与审计 bill:collect。
 */
@Injectable()
export class BillingEnterpriseCollectionService {
  private readonly idempotency = new InMemoryIdempotencyStore();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(PII_CRYPTO_PORT) private readonly piiCrypto: PiiCryptoPort,
    private readonly audit: AuditLogWriter,
  ) {}

  async collectEmployeePayment(projectId: string, ctx: EnterpriseCollectionContext): Promise<EnterpriseCollectionResponse> {
    await this.requireProjectInScope(projectId, ctx.actor);
    const amount = toMoneyStr(ctx.body.amount);
    const item = await this.prisma.enterpriseConsolidatedBillItem.findUnique({
      where: { id: ctx.body.itemId },
      include: { consolidatedBill: true },
    });
    if (!item) throw new DomainHttpException(400, 'VALIDATION_ERROR', '单位汇总账单明细不存在');
    if (item.consolidatedBill.projectId !== projectId) throw this.forbidden();
    const billId = item.consolidatedBillId;
    const scope = `enterprise_bill:collect:${billId}`;
    const fingerprint = JSON.stringify([ctx.body.itemId, amount, ctx.body.collectionChannel]);
    const replay = await this.idempotency.find<ReplayRecord>(scope, ctx.idempotencyKey);
    if (replay) {
      if (replay.result.fingerprint !== fingerprint) throw this.conflict();
      return replay.result.result;
    }
    const dbReplay = await this.prisma.collection.findFirst({ where: { projectId, idempotencyKey: ctx.idempotencyKey } });
    if (dbReplay) {
      if (dbReplay.enterpriseBillId !== billId || toMoneyStr(dbReplay.amount) !== amount || dbReplay.collectionChannel !== ctx.body.collectionChannel) {
        throw this.conflict();
      }
      return {
        collectionId: dbReplay.id, billId, itemId: item.id, amount,
        itemReceivedAmount: toMoneyStr(item.receivedAmount), totalReceivedAmount: toMoneyStr(item.consolidatedBill.receivedAmount),
        version: item.consolidatedBill.version,
      };
    }
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    const now = this.clock.now();
    const result = await this.withAdvisoryLock<EnterpriseCollectionResponse>('enterprise_bill', billId, async (tx) => {
      const currentBill = await tx.enterpriseConsolidatedBill.findUnique({ where: { id: billId }, include: { items: true, subject: true } });
      if (!currentBill) throw new DomainHttpException(400, 'VALIDATION_ERROR', '单位汇总账单明细不存在');
      const currentItem = currentBill.items.find((row) => row.id === ctx.body.itemId);
      if (!currentItem) throw new DomainHttpException(400, 'VALIDATION_ERROR', '单位汇总账单明细不存在');
      if (currentBill.version !== ctx.body.expectedVersion) throw this.versionConflict();
      let updated: DomainConsolidatedBill;
      try {
        updated = applyEmployeeCollection(this.toDomainBill(currentBill), { tenantId: currentItem.tenantRefId, amount });
      } catch (error) {
        if (error instanceof BillingDomainError) throw new DomainHttpException(400, error.code, error.message);
        throw error;
      }
      const updatedItem = updated.items.find((row) => row.tenantId === currentItem.tenantRefId);
      if (!updatedItem) throw new DomainHttpException(400, 'BILL_TOTAL_MISMATCH', '单位汇总账单明细与职工不匹配');
      const nextItemReceived = updatedItem.receivedAmount;
      const nextTotalReceived = updated.totalReceived;
      const cas = await tx.enterpriseConsolidatedBill.updateMany({
        where: { id: billId, version: ctx.body.expectedVersion },
        data: { receivedAmount: nextTotalReceived, version: { increment: 1 } },
      });
      if (cas.count !== 1) throw this.versionConflict();
      await tx.enterpriseConsolidatedBillItem.updateMany({ where: { id: currentItem.id }, data: { receivedAmount: nextItemReceived } });
      const collection = await tx.collection.create({
        data: {
          projectId, contractId: currentItem.contractId, enterpriseBillId: billId, amount,
          collectionChannel: ctx.body.collectionChannel, idempotencyKey: ctx.idempotencyKey,
          operatorType: 'INTERNAL_STAFF', operatorId: ctx.actor.actorId,
          operatorNameMasked: maskName(actorName), collectedAt: now,
        },
      });
      await this.audit.record(tx, {
        actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
        actionCode: 'bill:collect',
        resourceType: 'ENTERPRISE_BILL',
        resourceId: billId,
        projectId,
        roomId: currentItem.roomId,
        beforeSnapshot: {
          itemId: currentItem.id, itemReceivedAmount: toMoneyStr(currentItem.receivedAmount),
          totalReceivedAmount: toMoneyStr(currentBill.receivedAmount),
        },
        afterSnapshot: {
          itemId: currentItem.id, itemReceivedAmount: nextItemReceived, totalReceivedAmount: nextTotalReceived,
          collectionChannel: ctx.body.collectionChannel,
        },
        money: { amountBefore: currentBill.receivedAmount, amountAfter: nextTotalReceived },
        requestId: ctx.requestId,
        idempotencyKey: ctx.idempotencyKey,
        outcome: 'SUCCESS',
      });
      return {
        collectionId: collection.id, billId, itemId: currentItem.id, amount,
        itemReceivedAmount: nextItemReceived, totalReceivedAmount: nextTotalReceived, version: currentBill.version + 1,
      };
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result: { fingerprint, result }, createdAtMs: now.getTime() });
    return result;
  }

  private toDomainBill(bill: BillWithItems): DomainConsolidatedBill {
    return {
      subjectName: bill.subject.subjectName,
      billingCycle: bill.subject.billingCycle,
      totalRent: toMoneyStr(bill.totalRent),
      totalDeposit: toMoneyStr(bill.totalDeposit),
      totalAmount: toMoneyStr(bill.totalAmount),
      totalReceived: toMoneyStr(bill.receivedAmount),
      totalOutstanding: subMoney(toMoneyStr(bill.totalAmount), toMoneyStr(bill.receivedAmount)),
      items: bill.items.map((row) => {
        const rentAmount = toMoneyStr(row.rentAmount);
        const depositAmount = toMoneyStr(row.depositAmount);
        const lineTotal = addMoney(rentAmount, depositAmount);
        return {
          roomId: row.roomId, contractId: row.contractId, tenantId: row.tenantRefId,
          employeeNameMasked: row.employeeNameMasked, rentAmount, depositAmount, lineTotal,
          receivedAmount: toMoneyStr(row.receivedAmount), outstandingAmount: subMoney(lineTotal, toMoneyStr(row.receivedAmount)),
        };
      }),
    };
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

  private withAdvisoryLock<T>(namespace: string, resourceId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, namespace, resourceId);
      return work(tx);
    });
  }

  private forbidden(): DomainHttpException {
    return new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
  }

  private conflict(): DomainHttpException {
    return new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的单位汇总收款内容');
  }

  private versionConflict(): DomainHttpException {
    return new DomainHttpException(409, 'VERSION_CONFLICT', '单位汇总账单版本冲突，请刷新后重试');
  }
}
