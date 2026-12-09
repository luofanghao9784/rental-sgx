import { Inject, Injectable } from '@nestjs/common';
import type { Bill, Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { InvoiceMarkBody, InvoiceMarkResponse } from './billing-finance.schemas';
import type { BillingActor } from './billing.service';

export interface InvoiceMarkContext {
  readonly actor: BillingActor;
  readonly body: InvoiceMarkBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

type InvoiceFields = Pick<Bill, 'invoiceRequired' | 'invoiceType' | 'invoiceIssued' | 'invoiceRecordId'>;
interface NormalizedInvoiceFields {
  readonly invoiceRequired: boolean;
  readonly invoiceType: string | null;
  readonly invoiceIssued: boolean;
  readonly invoiceRecordId: string | null;
}

/**
 * RQ-008 §6.1 #74 发票标记服务：单事务内行锁 + Bill.version CAS，三字段落库并记录同事务审计；
 * invoiceRecordId 本期仅落库/回显（InvoiceRecord 表尚未迁移，无外键校验，AC-4「关联发票记录」记录为已知限制）。
 */
@Injectable()
export class BillingFinanceService {
  private readonly idempotency = new InMemoryIdempotencyStore();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    private readonly audit: AuditLogWriter,
  ) {}

  async markInvoice(billId: string, ctx: InvoiceMarkContext): Promise<InvoiceMarkResponse> {
    const bill = await this.requireBillInScope(billId, ctx.actor);
    const fields = this.normalizeInvoiceFields(ctx.body);
    const scope = `bill:invoice_mark:${billId}`;
    const replay = await this.idempotency.find<InvoiceMarkResponse>(scope, ctx.idempotencyKey);
    if (replay) {
      if (!this.sameInvoiceFields(replay.result, fields)) throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的发票标记内容');
      return replay.result;
    }
    if (this.sameInvoiceFields(bill, fields)) return this.invoiceView(bill);
    const now = this.clock.now();
    const actorName = await this.resolveActorName(ctx.actor.actorId);
    const result = await this.withAdvisoryLock<InvoiceMarkResponse>('bill', billId, async (tx) => {
      const current = await tx.bill.findUnique({ where: { id: billId } });
      if (!current) throw new DomainHttpException(404, 'BILL_NOT_FOUND', '账单不存在');
      if (this.sameInvoiceFields(current, fields)) return this.invoiceView(current);
      if (current.version !== ctx.body.expectedVersion) throw new DomainHttpException(409, 'VERSION_CONFLICT', '账单版本冲突，请刷新后重试');
      const updated = await tx.bill.updateMany({ where: { id: billId, version: ctx.body.expectedVersion }, data: { ...fields, version: { increment: 1 } } });
      if (updated.count !== 1) throw new DomainHttpException(409, 'VERSION_CONFLICT', '账单版本冲突，请刷新后重试');
      await this.audit.record(tx, {
        actor: { actorType: 'INTERNAL_STAFF', actorId: ctx.actor.actorId, actorName, actorRoles: [...ctx.actor.roles] },
        actionCode: 'bill:invoice_mark',
        resourceType: 'BILL',
        resourceId: billId,
        projectId: current.projectId,
        roomId: current.roomId,
        beforeSnapshot: this.invoiceSnapshot(current),
        afterSnapshot: { ...this.invoiceSnapshot(fields), version: current.version + 1 },
        money: null,
        requestId: ctx.requestId,
        idempotencyKey: ctx.idempotencyKey,
        outcome: 'SUCCESS',
      });
      return this.invoiceView({ ...current, ...fields, version: current.version + 1 } as Bill);
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result, createdAtMs: now.getTime() });
    return result;
  }

  private normalizeInvoiceFields(body: InvoiceMarkBody): NormalizedInvoiceFields {
    const invoiceType = body.invoiceType ?? null;
    if (body.invoiceRequired && !invoiceType) throw new DomainHttpException(400, 'INVOICE_TYPE_REQUIRED', '已勾选开票要求时必须填写发票票种');
    if (body.invoiceIssued && !body.invoiceRequired) throw new DomainHttpException(400, 'INVOICE_NOT_ISSUED', '未勾选开票要求时不能标记为已开票');
    if (body.invoiceIssued && !invoiceType) throw new DomainHttpException(400, 'INVOICE_TYPE_REQUIRED', '标记已开票时必须填写发票票种');
    return { invoiceRequired: body.invoiceRequired, invoiceType, invoiceIssued: body.invoiceIssued, invoiceRecordId: body.invoiceRecordId ?? null };
  }

  private sameInvoiceFields(current: InvoiceFields, fields: NormalizedInvoiceFields): boolean {
    return current.invoiceRequired === fields.invoiceRequired && (current.invoiceType ?? null) === fields.invoiceType && current.invoiceIssued === fields.invoiceIssued && (current.invoiceRecordId ?? null) === fields.invoiceRecordId;
  }

  private invoiceSnapshot(source: InvoiceFields): { invoiceRequired: boolean; invoiceType: string | null; invoiceIssued: boolean; invoiceRecordId: string | null } {
    return { invoiceRequired: source.invoiceRequired, invoiceType: source.invoiceType ?? null, invoiceIssued: source.invoiceIssued, invoiceRecordId: source.invoiceRecordId ?? null };
  }

  private invoiceView(bill: Pick<Bill, 'id' | 'invoiceRequired' | 'invoiceType' | 'invoiceIssued' | 'invoiceRecordId' | 'version'>): InvoiceMarkResponse {
    return { billId: bill.id, invoiceRequired: bill.invoiceRequired, invoiceType: bill.invoiceType ?? null, invoiceIssued: bill.invoiceIssued, invoiceRecordId: bill.invoiceRecordId ?? null, version: bill.version };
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

  private async resolveActorName(staffId: string): Promise<string> {
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: staffId }, select: { nameCipher: true } });
    return staff ? decryptPii(staff.nameCipher) : '';
  }

  private withAdvisoryLock<T>(namespace: string, resourceId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, namespace, resourceId);
      return work(tx);
    });
  }
}
