import { Inject, Injectable } from '@nestjs/common';
import { ContractStatus, EarnestDepositStatus, EarnestOffsetMode, Prisma, RoomPricingStatus, RoomStatus } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { ContractRuleError, buildContractParameterSnapshot, resolvePaymentCycleMonths } from '@sgx/domain-rules/contract-rules';
import { maskName } from '@sgx/domain-rules/masking';
import { toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter,
  assertCasUpdated,
  executeGuardedWrite,
  type IdempotencyStorePort,
  type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { CONTRACT_IDEMPOTENCY_STORE } from './contract-params-write.service';
import {
  assertRoomSignable,
  assertTenantApproved,
  computeContractPeriod,
  formatContractNo,
  toContractDetailPayload,
  toSigningTerms,
  type ContractDetailPayload,
  type ContractDetailRow,
  type ContractPeriod,
} from './contract-signing';
import type { CreateContractBody } from './contract.schemas';

interface IdempotentResult<T> { fingerprint: string; value: T; }
const fingerprint = (payload: unknown): string => JSON.stringify(payload);

function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同的请求载荷');
  return result.value;
}

function toContractDomainError(error: unknown): never {
  if (error instanceof ContractRuleError) throw new DomainHttpException(error.statusCode, error.code, error.message);
  throw error;
}

const toDbDate = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);

function contractAuditSnapshot(row: ContractDetailRow): Record<string, unknown> {
  const iso = (value: Date) => value.toISOString().slice(0, 10);
  return {
    contractNo: row.contractNo, projectId: row.projectId, roomId: row.roomId, tenantRefId: row.tenantRefId,
    entrustPartyId: row.entrustPartyId, leaseMode: row.leaseMode, lessorNameSnapshot: row.lessorNameSnapshot,
    signDate: iso(row.signDate), startDate: iso(row.startDate), endDate: iso(row.endDate),
    monthlyRent: toMoneyStr(row.monthlyRent), unitPrice: row.unitPrice == null ? null : toMoneyStr(row.unitPrice),
    leaseTermMonths: row.leaseTermMonths, paymentMethod: row.paymentMethod, payAheadDays: row.payAheadDays,
    depositAmount: toMoneyStr(row.depositAmount), overdueDailyRate: toRateStr(row.overdueDailyRate),
    terminationOverdueDays: row.terminationOverdueDays, depositRefundDays: row.depositRefundDays,
    roundPartialMonthUp: row.roundPartialMonthUp, parameterConfigVersion: row.parameterConfigVersion,
    status: row.status, housingFilingStatus: row.housingFilingStatus, scanFileId: row.scanFileId, version: row.version,
  };
}

/**
 * RQ-006 §5.2 参数化签约写服务：room + household 双 advisory 锁 → 幂等 → 事务内复验准入/配置/定价 →
 * 合同落库与参数快照 → 扫描件绑定 → 留房定金核销 → RoomPricing 锁价 → 房态 CHECK_IN + 历史 →
 * 同事务审计（'contract:create'、'room:status_change'）→ 幂等记录 → 提交；任一步失败整体回滚。
 */
@Injectable()
export class ContractWriteService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogWriter: AuditLogWriter,
    private readonly fileAssetBindingService: FileAssetBindingService,
    @Inject(CONTRACT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(
      prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>,
    );
  }

  async createContract(
    projectId: string,
    command: CreateContractBody,
    idempotencyKey: string,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<ContractDetailPayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的请求');
    // 家庭锁键需要 householdBlindIndex：锁外只做只读预取，事务内重新校验项目归属与准入状态。
    const lockTenant = await this.prisma.tenant.findUnique({
      where: { id: command.tenantId },
      select: { household: { select: { householdBlindIndex: true } } },
    });
    if (!lockTenant) throw new DomainHttpException(404, 'NOT_FOUND', '租客不存在');
    const expectedFingerprint = fingerprint({ kind: 'contract:create', projectId, command });
    const result = await executeGuardedWrite<IdempotentResult<ContractDetailPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [
        { namespace: 'room', resourceId: command.roomId },
        { namespace: 'household_blind_index', resourceId: `${projectId}:${lockTenant.household.householdBlindIndex}` },
      ],
      idempotencyScope: 'contract_create:' + projectId,
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => ({
        fingerprint: expectedFingerprint,
        value: await this.applyCreate(tx.client, projectId, command, key, actor, requestId),
      }),
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async applyCreate(
    tx: Prisma.TransactionClient,
    projectId: string,
    command: CreateContractBody,
    idempotencyKey: string,
    actor: InternalActorContext,
    requestId: string,
  ): Promise<ContractDetailPayload> {
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, code: true } });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    const room = await tx.room.findUnique({
      where: { id: command.roomId },
      select: {
        id: true, projectId: true, roomNumber: true, status: true, readiness: true, version: true,
        roomPricing: { select: { unitPrice: true, monthlyRent: true, pricingStatus: true, version: true } },
      },
    });
    if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
    if (room.projectId !== projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该房间');
    const tenant = await tx.tenant.findUnique({
      where: { id: command.tenantId },
      select: { id: true, projectId: true, householdId: true, stage: true, nameCipher: true, idCardCipher: true, phoneCipher: true },
    });
    if (!tenant) throw new DomainHttpException(404, 'NOT_FOUND', '租客不存在');
    if (tenant.projectId !== projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该租客');
    assertTenantApproved(tenant.stage);
    assertRoomSignable(room);

    const config = await tx.contractParameterConfig.findUnique({ where: { projectId } });
    if (!config) throw new DomainHttpException(400, 'CONTRACT_PARAM_REQUIRED', '项目尚未配置合同参数，不可签约');
    const entrustPartyId = command.entrustPartyId ?? config.entrustPartyId;
    if (!entrustPartyId) throw new DomainHttpException(400, 'CONTRACT_PARAM_REQUIRED', '合同参数未指定委托方，不可签约');
    const entrustParty = await tx.entrustParty.findUnique({
      where: { id: entrustPartyId },
      select: { id: true, oralName: true, agreementPartyName: true, verificationStatus: true },
    });
    if (!entrustParty) throw new DomainHttpException(400, 'CONTRACT_PARAM_REQUIRED', '委托方不存在或未登记');

    let snapshot;
    try {
      resolvePaymentCycleMonths(command.paymentMethod ?? config.paymentMethod);
      snapshot = buildContractParameterSnapshot({
        leaseTermMonths: config.leaseTermMonths,
        paymentMethod: command.paymentMethod ?? config.paymentMethod,
        payAheadDays: config.payAheadDays,
        depositAmount: toMoneyStr(config.depositAmount),
        overdueDailyRate: toRateStr(config.overdueDailyRate),
        terminationOverdueDays: config.terminationOverdueDays,
        depositRefundDays: config.depositRefundDays,
        roundPartialMonthUp: config.roundPartialMonthUp,
        earnestAmount: toMoneyStr(config.earnestAmount),
        parameterConfigVersion: config.version + 1,
      });
    } catch (error) {
      toContractDomainError(error);
    }
    const pricing = room.roomPricing;
    if (!pricing || pricing.monthlyRent == null) throw new DomainHttpException(409, 'ROOM_NOT_READY', '房间尚未定价，不可签约');
    if (pricing.pricingStatus === RoomPricingStatus.LOCKED_BY_CONTRACT) {
      throw new DomainHttpException(409, 'ROOM_RENT_LOCKED_BY_CONTRACT', '房间租金已被在租合同锁定');
    }
    const terms = toSigningTerms({
      snapshot,
      parameterConfigVersion: config.version + 1,
      monthlyRent: toMoneyStr(pricing.monthlyRent),
      unitPrice: pricing.unitPrice == null ? null : toMoneyStr(pricing.unitPrice),
    });

    const householdMembers = await tx.tenant.findMany({ where: { householdId: tenant.householdId }, select: { id: true } });
    const activeLeaseCount = await tx.contract.count({
      where: { tenantRefId: { in: householdMembers.map((member) => member.id) }, status: { in: [ContractStatus.ACTIVE, ContractStatus.RENEWED] } },
    });
    if (activeLeaseCount > 0) throw new DomainHttpException(409, 'HOUSEHOLD_ALREADY_HAS_ROOM', '该家庭已有在租房间，禁止重复签约');

    const period: ContractPeriod = computeContractPeriod(command.signDate, terms.leaseTermMonths);
    const contractNoPrefix = formatContractNo(project.code, command.signDate, 1).slice(0, -4);
    const sequence = (await tx.contract.count({ where: { projectId, contractNo: { startsWith: contractNoPrefix } } })) + 1;
    const contractNo = formatContractNo(project.code, command.signDate, sequence);

    const created = await tx.contract.create({
      data: {
        contractNo, projectId, roomId: room.id, tenantRefId: tenant.id, entrustPartyId: entrustParty.id,
        leaseMode: command.leaseMode, enterpriseName: command.enterpriseName ?? null,
        lessorNameSnapshot: config.lessorName,
        signDate: toDbDate(command.signDate), startDate: toDbDate(period.startDate), endDate: toDbDate(period.endDate),
        monthlyRent: new Prisma.Decimal(terms.monthlyRent),
        unitPrice: terms.unitPrice == null ? null : new Prisma.Decimal(terms.unitPrice),
        leaseTermMonths: terms.leaseTermMonths, paymentMethod: terms.paymentMethod, payAheadDays: terms.payAheadDays,
        depositAmount: new Prisma.Decimal(terms.depositAmount),
        overdueDailyRate: new Prisma.Decimal(terms.overdueDailyRate),
        terminationOverdueDays: terms.terminationOverdueDays, depositRefundDays: terms.depositRefundDays,
        roundPartialMonthUp: terms.roundPartialMonthUp, parameterConfigVersion: terms.parameterConfigVersion,
        status: ContractStatus.ACTIVE, housingFilingStatus: 'PENDING_ENTRY',
        scanFileId: command.scanFileId ?? null, version: 0,
      },
    });

    if (command.scanFileId) {
      await this.fileAssetBindingService.assertAndBindFile(tx, {
        fileId: command.scanFileId,
        projectId,
        roomId: room.id,
        expectedBizType: 'CONTRACT_SCAN',
        bizRefId: created.id,
      });
    }

    let earnestOffset: { depositId: string; amount: string } | null = null;
    if (command.earnestApplied === true) {
      const deposit = await tx.roomEarnestDeposit.findFirst({
        where: { projectId, roomId: room.id, tenantRefId: tenant.id, status: EarnestDepositStatus.HELD },
        orderBy: { receivedAt: 'desc' },
      });
      if (!deposit) throw new DomainHttpException(409, 'CONFLICT', '未找到可核销的留房定金');
      const offsetCas = await tx.roomEarnestDeposit.updateMany({
        where: { id: deposit.id, version: deposit.version, status: EarnestDepositStatus.HELD },
        data: {
          status: EarnestDepositStatus.OFFSET,
          offsetMode: EarnestOffsetMode.RENT,
          offsetContractId: created.id,
          settledAt: this.clock.now(),
          version: { increment: 1 },
        },
      });
      assertCasUpdated(offsetCas.count);
      earnestOffset = { depositId: deposit.id, amount: toMoneyStr(deposit.amount) };
    }

    const pricingCas = await tx.roomPricing.updateMany({
      where: { roomId: room.id, version: pricing.version },
      data: { pricingStatus: RoomPricingStatus.LOCKED_BY_CONTRACT, version: { increment: 1 } },
    });
    assertCasUpdated(pricingCas.count);
    const roomCas = await tx.room.updateMany({
      where: { id: room.id, version: room.version, status: RoomStatus.AVAILABLE },
      data: { status: RoomStatus.OCCUPIED, version: { increment: 1 } },
    });
    assertCasUpdated(roomCas.count);
    await tx.roomStatusHistory.create({
      data: {
        projectId,
        roomId: room.id,
        fromStatus: RoomStatus.AVAILABLE,
        toStatus: RoomStatus.OCCUPIED,
        eventType: 'CHECK_IN',
        contractId: created.id,
        checkoutId: null,
        actorType: 'INTERNAL_STAFF',
        actorId: actor.staffId,
        actorNameMasked: maskName(actor.staffId),
        reason: '合同签约入住',
        idempotencyKey,
        occurredAt: this.clock.now(),
      },
    });

    const auditActor = { actorType: 'INTERNAL_STAFF' as const, actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles };
    await this.auditLogWriter.record(tx, {
      actor: auditActor,
      actionCode: 'contract:create',
      resourceType: 'CONTRACT',
      resourceId: created.id,
      projectId,
      roomId: room.id,
      beforeSnapshot: null,
      afterSnapshot: { ...contractAuditSnapshot(created as ContractDetailRow), earnestOffset },
      money: { amountBefore: '0.00', amountAfter: terms.monthlyRent },
      requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
      reason: '参数化签约',
    });
    await this.auditLogWriter.record(tx, {
      actor: auditActor,
      actionCode: 'room:status_change',
      resourceType: 'ROOM',
      resourceId: room.id,
      projectId,
      roomId: room.id,
      beforeSnapshot: { status: RoomStatus.AVAILABLE, version: room.version },
      afterSnapshot: { status: RoomStatus.OCCUPIED, version: room.version + 1, contractId: created.id },
      money: null,
      requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
      reason: '合同签约入住',
    });

    return toContractDetailPayload(
      created as ContractDetailRow,
      { id: tenant.id, name: decryptPii(tenant.nameCipher), idCard: decryptPii(tenant.idCardCipher), phone: decryptPii(tenant.phoneCipher) },
      { id: room.id, roomNumber: room.roomNumber },
      {
        id: entrustParty.id,
        oralName: entrustParty.oralName,
        agreementPartyName: entrustParty.agreementPartyName,
        verificationStatus: entrustParty.verificationStatus,
      },
    );
  }
}
