import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { compareMoney, toDecimal, toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import { maskName } from '@sgx/domain-rules/masking';
import { PROPERTY_RULE_ERROR_CODES, PropertyRuleError, accumulateHandoverArea, canModifyFurnitureList, evaluateFurnitureReadiness, validateFurnitureItems, type PropertyRoomStatus } from '@sgx/domain-rules/property-rules';
import { BROADBAND_RULE_ERROR_CODES, resolveBroadbandTransition, type BroadbandPaymentMethod, type BroadbandStatus } from '@sgx/domain-rules/broadband-rules';
import { DOOR_LOCK_RULE_ERROR_CODES, resolveDoorLockTransition, type DoorLockStatus } from '@sgx/domain-rules/door-lock-rules';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { DEFAULT_ROOM_NUMBER_GENERATOR, RoomNumberError } from '@sgx/domain-rules/room-numbering';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import type { InternalActorContext } from '../auth/auth.constants';
import { PgAdvisoryLockAdapter, assertExpectedVersion, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { DOOR_LOCK_GATEWAY_PORT, DoorLockGatewayError, type DoorLockGatewayPort } from './ports/door-lock-gateway.port';
import { PropertyReadService } from './property-read.service';
import type { BroadbandActionInput, BuildingCreateInput, DoorLockActionBody, FurnitureItemsReplaceInput, HandoverBatchCreateInput, ProjectCreateInput, RoomCreateCommand, RoomUpdateInput } from './property-write.schemas';

/** 幂等记录存储注入令牌：当前 main 无持久化幂等表，先用进程内存储（见 PR「风险与回滚」）。 */
export const PROPERTY_IDEMPOTENCY_STORE = Symbol('sgx:property:idempotencyStore');

interface IdempotentResult<T> { fingerprint: string; value: T; }

// 幂等指纹只做「同一 Idempotency-Key 的载荷是否一致」的相等比较，无需密码学摘要；
// 载荷由 Zod 严格模式解析、键顺序固定，直接序列化即可得到稳定指纹。
const fingerprint = (payload: unknown): string => JSON.stringify(payload);

export interface BuildingPayload {
  id: string;
  projectId: string;
  code: string;
  name: string;
  floorCount: number;
  roomsPerFloor: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoomPayload {
  id: string;
  projectId: string;
  buildingId: string;
  roomNumber: string;
  floor: number;
  unitNo: number;
  layoutType: 'TWO_BEDROOM' | 'THREE_BEDROOM';
  areaSqm: string;
  areaPending: boolean;
  isFurnishedDecoration: boolean;
  status: 'UNCLEARED' | 'AVAILABLE' | 'OCCUPIED' | 'CHECKING_OUT';
  readiness: boolean;
  version: number;
}

export interface FurnitureItemPayload {
  name: string;
  category: 'FURNITURE' | 'APPLIANCE';
  quantity: number;
  brandModel: string | null;
  status: 'PENDING' | 'CONFIGURED';
  referenceValue: string | null;
  note: string | null;
}

export interface FurnitureItemsPayload {
  roomId: string;
  status: RoomPayload['status'];
  readiness: boolean;
  missingCount: number;
  furnitureVersion: number;
  isDraftSample: boolean;
  items: FurnitureItemPayload[];
  version: number;
}

// RQ-002 §6.2 GET /rooms/:roomId/readiness：配完预检只读投影，blockReason 为 FURNITURE_LIST_EMPTY / ROOM_NOT_READY / null。
export interface RoomReadinessPayload {
  roomId: string;
  readiness: boolean;
  missingCount: number;
  blockReason: string | null;
}

// RQ-002 §6.2 POST /rooms/:roomId/broadband/actions 响应。
export interface BroadbandActionPayload {
  roomId: string;
  broadbandStatus: BroadbandStatus;
  paymentMethod: BroadbandPaymentMethod | null;
  eventId: string;
  version: number;
}

// RQ-002 §6.2 POST /rooms/:roomId/door-lock/{grant,revoke} 响应；失败不返回本载荷（504/502）。
export interface DoorLockPayload {
  roomId: string;
  doorLockStatus: DoorLockStatus;
  eventId: string;
  gatewayRefId: string | null;
  version: number;
}

// RQ-002 §4.6 / §6.2 POST /projects/:projectId/handover-batches 响应：批次明细 + 最新累计面积与项目版本。
export interface HandoverBatchPayload {
  id: string;
  projectId: string;
  batchNo: string;
  handoverDate: string;
  areaSqm: string;
  cumulativeAreaSqm: string;
  attachmentFileId: string | null;
  operatorId: string;
  remark: string | null;
  createdAt: string;
}

export interface HandoverBatchCreateResult {
  batch: HandoverBatchPayload;
  cumulativeHandoverAreaSqm: string;
  projectVersion: number;
}

// RQ-002 §7 AC-2：空清单/数量非法/参考价值为负属参数错误 400；重名、在租锁定、缺项不可招租属冲突 409。
const FURNITURE_CONFLICT_CODES: ReadonlySet<string> = new Set([
  PROPERTY_RULE_ERROR_CODES.FURNITURE_ITEM_DUPLICATED,
  PROPERTY_RULE_ERROR_CODES.ROOM_OCCUPIED_FURNITURE_LOCKED,
  PROPERTY_RULE_ERROR_CODES.ROOM_NOT_READY,
]);

function mapFurnitureRuleViolation(error: unknown): never {
  if (error instanceof PropertyRuleError) {
    throw new DomainHttpException(FURNITURE_CONFLICT_CODES.has(error.code) ? 409 : 400, error.code, error.message);
  }
  throw error;
}

function mapUniqueViolation(error: unknown, errorCode: string, message: string): never {
  if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
    throw new DomainHttpException(409, errorCode, message);
  }
  throw error;
}

const toBuildingPayload = (building: { id: string; projectId: string; code: string; name: string; floorCount: number; roomsPerFloor: number; version: number; createdAt: Date; updatedAt: Date }): BuildingPayload => ({
  id: building.id,
  projectId: building.projectId,
  code: building.code,
  name: building.name,
  floorCount: building.floorCount,
  roomsPerFloor: building.roomsPerFloor,
  version: building.version,
  createdAt: building.createdAt.toISOString(),
  updatedAt: building.updatedAt.toISOString(),
});

const toRoomPayload = (room: {
  id: string;
  projectId: string;
  buildingId: string;
  roomNumber: string;
  floor: number;
  unitNo: number;
  layoutType: string;
  areaSqm: Prisma.Decimal;
  areaPending: boolean;
  isFurnishedDecoration: boolean;
  status: string;
  readiness: boolean;
  version: number;
}): RoomPayload => ({
  id: room.id,
  projectId: room.projectId,
  buildingId: room.buildingId,
  roomNumber: room.roomNumber,
  floor: room.floor,
  unitNo: room.unitNo,
  layoutType: room.layoutType as RoomPayload['layoutType'],
  areaSqm: toMoneyStr(room.areaSqm),
  areaPending: room.areaPending,
  isFurnishedDecoration: room.isFurnishedDecoration,
  status: room.status as RoomPayload['status'],
  readiness: room.readiness,
  version: room.version,
});

function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) {
    throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
  }
  return result.value;
}

const toHandoverBatchPayload = (batch: {
  id: string;
  projectId: string;
  batchNo: string;
  handoverDate: Date;
  areaSqm: { toString(): string };
  cumulativeAreaSqm: { toString(): string };
  attachmentFileId: string | null;
  operatorId: string;
  remark: string | null;
  createdAt: Date;
}): HandoverBatchPayload => ({
  id: batch.id,
  projectId: batch.projectId,
  batchNo: batch.batchNo,
  handoverDate: batch.handoverDate.toISOString().slice(0, 10),
  areaSqm: toMoneyStr(batch.areaSqm),
  cumulativeAreaSqm: toMoneyStr(batch.cumulativeAreaSqm),
  attachmentFileId: batch.attachmentFileId,
  operatorId: batch.operatorId,
  remark: batch.remark,
  createdAt: batch.createdAt.toISOString(),
});

@Injectable()
export class PropertyWriteService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly readService: PropertyReadService,
    @Inject(PROPERTY_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(DOOR_LOCK_GATEWAY_PORT) private readonly doorLockGateway: DoorLockGatewayPort,
    private readonly fileBinding: FileAssetBindingService,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async createProject(input: ProjectCreateInput, idempotencyKey: string | undefined, actor: InternalActorContext | undefined) {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    // RQ-002 §3.2：POST /projects 仅全局数据范围（ALL_PROJECTS）可建；ASSIGNED_PROJECTS 一律 403。
    if (actor.projectScope.mode !== 'ALL_PROJECTS') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '仅全局数据范围的账号可创建项目');
    const low = input.firstBatchPriceLow === undefined ? null : toDecimal(input.firstBatchPriceLow);
    const high = input.firstBatchPriceHigh === undefined ? null : toDecimal(input.firstBatchPriceHigh);
    if ((low === null) !== (high === null)) throw new DomainHttpException(400, 'VALIDATION_ERROR', 'firstBatchPriceLow 与 firstBatchPriceHigh 必须同时填写');
    if (low !== null && high !== null && (compareMoney(low, '0') <= 0 || compareMoney(low, high) > 0)) {
      throw new DomainHttpException(400, 'VALIDATION_ERROR', '首批价格需满足 0 < low <= high');
    }
    const data = {
      code: input.code,
      name: input.name,
      contractedAreaSqm: toMoneyStr(toDecimal(input.contractedAreaSqm)),
      handoverDate: new Date(`${input.handoverDate}T00:00:00.000Z`),
      firstBatchPriceLow: low === null ? null : toMoneyStr(low),
      firstBatchPriceHigh: high === null ? null : toMoneyStr(high),
      occupancyTarget: input.occupancyTarget === undefined ? null : toRateStr(input.occupancyTarget),
      firstBatchReleaseCount: input.firstBatchReleaseCount ?? null,
    };
    const expectedFingerprint = fingerprint({ kind: 'project:create', ...data });
    const result = await executeGuardedWrite<IdempotentResult<string>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'project', resourceId: `create:${input.code}` },
      idempotencyScope: 'property:project:create',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        try {
          const project = await tx.client.project.create({ data });
          return { fingerprint: expectedFingerprint, value: project.id };
        } catch (error) {
          if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
            throw new DomainHttpException(409, 'CONFLICT', '项目编码已存在');
          }
          throw error;
        }
      },
    });
    return this.readService.getProjectDetail(assertIdempotentResult(result, expectedFingerprint));
  }

  async createBuilding(projectId: string, input: BuildingCreateInput, idempotencyKey: string | undefined): Promise<BuildingPayload> {
    const expectedFingerprint = fingerprint({ kind: 'building:create', projectId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<BuildingPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'building', resourceId: `${projectId}:${input.code}` },
      idempotencyScope: 'property:building:create',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        try {
          const building = await tx.client.building.create({
            data: { projectId, code: input.code, name: input.name, floorCount: input.floorCount, roomsPerFloor: input.roomsPerFloor },
          });
          return { fingerprint: expectedFingerprint, value: toBuildingPayload(building) };
        } catch (error) {
          return mapUniqueViolation(error, 'BUILDING_CODE_DUPLICATED', '楼栋编号在项目内重复');
        }
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  async createRooms(projectId: string, command: RoomCreateCommand, idempotencyKey: string | undefined): Promise<RoomPayload[]> {
    const expectedFingerprint = fingerprint({ kind: 'room:create', projectId, ...command });
    const result = await executeGuardedWrite<IdempotentResult<RoomPayload[]>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'room_batch', resourceId: `${projectId}:${command.buildingId}` },
      idempotencyScope: 'property:room:create',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const building = await tx.client.building.findUnique({ where: { id: command.buildingId }, select: { id: true, code: true, projectId: true } });
        if (!building) throw new DomainHttpException(404, 'BUILDING_NOT_FOUND', '楼栋不存在');
        // RQ-002 §3.1：沿 BUILDING→PROJECT 反查，与路径 projectId 不一致即 403，不泄露存在性。
        if (building.projectId !== projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
        const resolved = command.rooms.map((room) => ({ ...room, roomNumber: room.roomNumber ?? this.generateRoomNumber(building.code, room.floor, room.unitNo) }));
        const seen = new Set<string>();
        for (const room of resolved) {
          if (seen.has(room.roomNumber)) throw new DomainHttpException(409, 'ROOM_NUMBER_DUPLICATED', '同一批次内房号重复');
          seen.add(room.roomNumber);
        }
        try {
          const created: RoomPayload[] = [];
          for (const room of resolved) {
            const entity = await tx.client.room.create({
              data: {
                projectId,
                buildingId: command.buildingId,
                roomNumber: room.roomNumber,
                floor: room.floor,
                unitNo: room.unitNo,
                layoutType: room.layoutType,
                areaSqm: toMoneyStr(toDecimal(room.areaSqm)),
                areaPending: room.areaPending ?? true,
                isFurnishedDecoration: room.isFurnishedDecoration ?? true,
              },
            });
            created.push(toRoomPayload(entity));
          }
          return { fingerprint: expectedFingerprint, value: created };
        } catch (error) {
          return mapUniqueViolation(error, 'ROOM_NUMBER_DUPLICATED', '房号在项目内重复或楼层/序号重复');
        }
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  async updateRoom(roomId: string, input: RoomUpdateInput, idempotencyKey: string | undefined) {
    const expectedFingerprint = fingerprint({ kind: 'room:update', roomId, ...input });
    const data: Prisma.RoomUpdateManyMutationInput = { version: { increment: 1 } };
    if (input.areaSqm !== undefined) data.areaSqm = toMoneyStr(toDecimal(input.areaSqm));
    if (input.areaPending !== undefined) data.areaPending = input.areaPending;
    if (input.isFurnishedDecoration !== undefined) data.isFurnishedDecoration = input.isFurnishedDecoration;
    const result = await executeGuardedWrite<IdempotentResult<string>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'room', resourceId: roomId },
      idempotencyScope: 'property:room:update',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const updated = await tx.client.room.updateMany({ where: { id: roomId, version: input.expectedVersion }, data });
        if (updated.count === 0) {
          const exists = await tx.client.room.findUnique({ where: { id: roomId }, select: { id: true } });
          if (!exists) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
          // 版本号由客户端显式携带，不匹配即 409 VERSION_CONFLICT（RQ-002 §6.4）。
          throw new DomainHttpException(409, 'VERSION_CONFLICT', '房间版本已变更，请刷新后重试');
        }
        return { fingerprint: expectedFingerprint, value: roomId };
      },
    });
    return this.readService.getRoomDetail(assertIdempotentResult(result, expectedFingerprint));
  }

  private generateRoomNumber(buildingCode: string, floor: number, unitNo: number): string {
    try {
      return DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode, floor, unitNo });
    } catch (error) {
      if (error instanceof RoomNumberError) throw new DomainHttpException(400, 'VALIDATION_ERROR', error.message);
      throw error;
    }
  }

  /**
   * PUT /rooms/:roomId/furniture-items（RQ-002 §4.3、§7 AC-2）：空清单 400 优先；在租/退租中 409 锁；
   * 保存与 furnitureVersion 递增、P-03 审计同事务；已就绪的 AVAILABLE 房因新增未配项回退时联动房态 UNCLEARED。
   */
  async replaceFurnitureItems(
    roomId: string,
    input: FurnitureItemsReplaceInput,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<FurnitureItemsPayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    if (input.items.length === 0) throw new DomainHttpException(400, 'FURNITURE_LIST_EMPTY', '家具家电清单为空，不可招租');
    const normalizedItems: FurnitureItemPayload[] = input.items.map((item) => ({
      name: item.name,
      category: item.category,
      quantity: item.quantity,
      brandModel: item.brandModel ?? null,
      status: item.status,
      referenceValue: item.referenceValue === undefined ? null : toMoneyStr(toDecimal(item.referenceValue)),
      note: item.note ?? null,
    }));
    const expectedFingerprint = fingerprint({ kind: 'room:furniture:replace', roomId, expectedVersion: input.expectedVersion, items: normalizedItems });
    const result = await executeGuardedWrite<IdempotentResult<FurnitureItemsPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'room', resourceId: roomId },
      idempotencyScope: 'property:room:furniture:replace',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const room = await tx.client.room.findUnique({
          where: { id: roomId },
          select: { id: true, projectId: true, status: true, readiness: true, furnitureVersion: true, version: true },
        });
        if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
        // 合同表（RQ-006）尚未合入，hasActiveContract 先以房态判定；见 PR「风险与回滚」。
        const modifiable = canModifyFurnitureList(room.status as PropertyRoomStatus, false);
        if (!modifiable.allowed) throw new DomainHttpException(409, modifiable.code, modifiable.message);
        try {
          validateFurnitureItems(normalizedItems);
        } catch (error) {
          mapFurnitureRuleViolation(error);
        }
        const evaluation = evaluateFurnitureReadiness({ items: normalizedItems });
        const beforeItemCount = await tx.client.roomFurnitureItem.count({ where: { roomId } });
        await tx.client.roomFurnitureItem.deleteMany({ where: { roomId } });
        await tx.client.roomFurnitureItem.createMany({
          data: normalizedItems.map((item) => ({
            projectId: room.projectId,
            roomId,
            name: item.name,
            category: item.category,
            quantity: item.quantity,
            brandModel: item.brandModel,
            status: item.status,
            referenceValue: item.referenceValue,
            isDraftSample: true,
            note: item.note,
          })),
        });
        const nextStatus = room.status === 'AVAILABLE' && room.readiness && !evaluation.ready ? 'UNCLEARED' : room.status;
        const updated = await tx.client.room.updateMany({
          where: { id: roomId, version: input.expectedVersion },
          data: { readiness: evaluation.ready, furnitureVersion: { increment: 1 }, version: { increment: 1 }, status: nextStatus },
        });
        if (updated.count === 0) throw new DomainHttpException(409, 'VERSION_CONFLICT', '房间版本已变更，请刷新后重试');
        const auditActor = { actorType: 'INTERNAL_STAFF' as const, actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles };
        await this.auditWriter.record(tx.client, {
          actor: auditActor,
          actionCode: 'room:furniture_update',
          resourceType: 'ROOM',
          resourceId: roomId,
          projectId: room.projectId,
          roomId,
          beforeSnapshot: { status: room.status, readiness: room.readiness, furnitureVersion: room.furnitureVersion, itemCount: beforeItemCount },
          afterSnapshot: { status: nextStatus, readiness: evaluation.ready, furnitureVersion: room.furnitureVersion + 1, itemCount: normalizedItems.length, missingCount: evaluation.missingCount },
          money: null,
          requestId,
          idempotencyKey: idempotencyKey ?? null,
          outcome: 'SUCCESS',
        });
        if (nextStatus !== room.status) {
          await this.auditWriter.record(tx.client, {
            actor: auditActor,
            actionCode: 'room:status_change',
            resourceType: 'ROOM',
            resourceId: roomId,
            projectId: room.projectId,
            roomId,
            beforeSnapshot: { status: room.status, readiness: room.readiness },
            afterSnapshot: { status: nextStatus, readiness: evaluation.ready, reason: 'FURNITURE_READINESS_ROLLBACK' },
            money: null,
            requestId,
            idempotencyKey: idempotencyKey ?? null,
            outcome: 'SUCCESS',
          });
        }
        return {
          fingerprint: expectedFingerprint,
          value: {
            roomId,
            status: nextStatus as FurnitureItemsPayload['status'],
            readiness: evaluation.ready,
            missingCount: evaluation.missingCount,
            furnitureVersion: room.furnitureVersion + 1,
            isDraftSample: true,
            items: normalizedItems,
            version: room.version + 1,
          },
        };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  /** RQ-002 §6.2：按当前清单复算配完准入，供招租/定价/签约入口置灰（只读，不改变任何状态）。 */
  async getRoomReadiness(roomId: string): Promise<RoomReadinessPayload> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        furnitureItems: {
          select: { name: true, category: true, quantity: true, brandModel: true, status: true, referenceValue: true },
          orderBy: { updatedAt: 'asc' },
        },
      },
    });
    if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
    const evaluation = evaluateFurnitureReadiness({ items: room.furnitureItems });
    return { roomId, readiness: evaluation.ready, missingCount: evaluation.missingCount, blockReason: evaluation.errorCode };
  }

  /**
   * POST /rooms/:roomId/broadband/actions（RQ-002 §4.4、§6.2）：状态机 + 'room' 咨询锁 + 幂等键 + version CAS；
   * 合法动作写 RoomBroadbandEvent（操作人/时间）并同事务写 room:broadband_update 审计。
   */
  async broadbandAction(
    roomId: string,
    input: BroadbandActionInput,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<BroadbandActionPayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    const expectedFingerprint = fingerprint({ kind: 'room:broadband:action', roomId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<BroadbandActionPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'room', resourceId: roomId },
      idempotencyScope: 'property:room:broadband:action',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const room = await tx.client.room.findUnique({
          where: { id: roomId },
          select: { id: true, projectId: true, broadbandStatus: true, broadbandPaymentMethod: true, version: true },
        });
        if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
        const decision = resolveBroadbandTransition({
          currentStatus: room.broadbandStatus as BroadbandStatus,
          action: input.action,
          paymentMethod: (input.paymentMethod ?? room.broadbandPaymentMethod) as BroadbandPaymentMethod | null,
        });
        if (!decision.ok || decision.errorCode !== null) {
          const errorCode = decision.errorCode ?? BROADBAND_RULE_ERROR_CODES.STATUS_TRANSITION_INVALID;
          const status = errorCode === BROADBAND_RULE_ERROR_CODES.PAYMENT_METHOD_REQUIRED ? 400 : 409;
          throw new DomainHttpException(status, errorCode, '宽带状态流转不合法');
        }
        const event = await tx.client.roomBroadbandEvent.create({
          data: {
            projectId: room.projectId,
            roomId,
            action: input.action,
            paymentMethod: decision.paymentMethod as BroadbandPaymentMethod,
            accountNo: input.accountNo ?? null,
            operatorId: actor.staffId,
            operatedAt: this.clock.now(),
            remark: input.remark ?? null,
          },
        });
        const updated = await tx.client.room.updateMany({
          where: { id: roomId, version: input.expectedVersion },
          data: { broadbandStatus: decision.nextStatus, broadbandPaymentMethod: decision.paymentMethod, version: { increment: 1 } },
        });
        if (updated.count === 0) throw new DomainHttpException(409, 'VERSION_CONFLICT', '房间版本已变更，请刷新后重试');
        const auditActor = { actorType: 'INTERNAL_STAFF' as const, actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles };
        await this.auditWriter.record(tx.client, {
          actor: auditActor,
          actionCode: 'room:broadband_update',
          resourceType: 'ROOM',
          resourceId: roomId,
          projectId: room.projectId,
          roomId,
          beforeSnapshot: { broadbandStatus: room.broadbandStatus, paymentMethod: room.broadbandPaymentMethod },
          afterSnapshot: { broadbandStatus: decision.nextStatus, paymentMethod: decision.paymentMethod },
          money: null,
          requestId,
          idempotencyKey: idempotencyKey ?? null,
          outcome: 'SUCCESS',
        });
        return {
          fingerprint: expectedFingerprint,
          value: { roomId, broadbandStatus: decision.nextStatus, paymentMethod: decision.paymentMethod, eventId: event.id, version: room.version + 1 },
        };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  /**
   * POST /rooms/:roomId/door-lock/{grant,revoke}（RQ-002 §4.4、§6.2、§7 AC-3）：门锁状态机 + 'room' 咨询锁 + 幂等键 + version CAS。
   * 网关超时/失败（模拟桩）不推进门锁状态与版本、不写成功事件、不写幂等记录（允许同键重试），
   * 另起独立事务落失败事件与 FAILURE 审计后再返回 504/502，避免回滚把失败证据一并抹掉。
   */
  async doorLockAction(
    roomId: string,
    action: 'GRANT' | 'REVOKE',
    input: DoorLockActionBody,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<DoorLockPayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    const expectedFingerprint = fingerprint({ kind: 'room:door_lock:action', roomId, action, ...input });
    const result = await executeGuardedWrite<IdempotentResult<DoorLockPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'room', resourceId: roomId },
      idempotencyScope: `property:room:door_lock:${action.toLowerCase()}`,
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const room = await tx.client.room.findUnique({
          where: { id: roomId },
          select: { id: true, projectId: true, doorLockStatus: true, version: true },
        });
        if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
        const decision = resolveDoorLockTransition({ currentStatus: room.doorLockStatus as DoorLockStatus, action });
        if (!decision.ok || decision.errorCode !== null) {
          throw new DomainHttpException(409, decision.errorCode ?? DOOR_LOCK_RULE_ERROR_CODES.ALREADY_REVOKED, '门锁状态流转不合法');
        }
        const command = { projectId: room.projectId, roomId, idempotencyKey: idempotencyKey ?? '' };
        let gateway: { gatewayRefId: string; credentialDigest: string | null };
        try {
          if (action === 'GRANT') {
            const granted = await this.doorLockGateway.grantPassword(command);
            gateway = { gatewayRefId: granted.gatewayRefId, credentialDigest: granted.credentialDigest };
          } else {
            const revokedResult = await this.doorLockGateway.revokePassword(command);
            gateway = { gatewayRefId: revokedResult.gatewayRefId, credentialDigest: null };
          }
        } catch (error) {
          const kind = error instanceof DoorLockGatewayError ? error.kind : 'FAILED';
          await this.recordDoorLockFailure(room, action, kind, input, actor, requestId, idempotencyKey);
          if (kind === 'TIMEOUT') throw new DomainHttpException(504, 'LOCK_GATEWAY_TIMEOUT', '门锁网关超时，请稍后重试');
          throw new DomainHttpException(502, 'LOCK_GATEWAY_FAILED', '门锁网关操作失败，请稍后重试');
        }
        const updated = await tx.client.room.updateMany({
          where: { id: roomId, version: input.expectedVersion },
          data: { doorLockStatus: decision.nextStatus, version: { increment: 1 } },
        });
        if (updated.count === 0) throw new DomainHttpException(409, 'VERSION_CONFLICT', '房间版本已变更，请刷新后重试');
        const event = await tx.client.roomDoorLockEvent.create({
          data: {
            projectId: room.projectId,
            roomId,
            contractId: input.contractId ?? null,
            action,
            gatewayResult: 'SUCCESS',
            gatewayRefId: gateway.gatewayRefId,
            credentialDigest: gateway.credentialDigest,
            operatorId: actor.staffId,
            operatedAt: this.clock.now(),
            remark: input.remark ?? null,
          },
        });
        const auditActor = { actorType: 'INTERNAL_STAFF' as const, actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles };
        await this.auditWriter.record(tx.client, {
          actor: auditActor,
          actionCode: action === 'GRANT' ? 'room:lock_grant' : 'room:lock_revoke',
          resourceType: 'ROOM',
          resourceId: roomId,
          projectId: room.projectId,
          roomId,
          beforeSnapshot: { doorLockStatus: room.doorLockStatus, version: room.version },
          afterSnapshot: { doorLockStatus: decision.nextStatus, version: room.version + 1 },
          money: null,
          requestId,
          idempotencyKey: idempotencyKey ?? null,
          outcome: 'SUCCESS',
        });
        return {
          fingerprint: expectedFingerprint,
          value: { roomId, doorLockStatus: decision.nextStatus, eventId: event.id, gatewayRefId: gateway.gatewayRefId, version: room.version + 1 },
        };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async recordDoorLockFailure(
    room: { id: string; projectId: string; doorLockStatus: string; version: number },
    action: 'GRANT' | 'REVOKE',
    kind: 'TIMEOUT' | 'FAILED',
    input: DoorLockActionBody,
    actor: InternalActorContext,
    requestId: string,
    idempotencyKey: string | undefined,
  ): Promise<void> {
    await this.prisma.$transaction(async (failureTx) => {
      await failureTx.roomDoorLockEvent.create({
        data: {
          projectId: room.projectId,
          roomId: room.id,
          contractId: input.contractId ?? null,
          action,
          gatewayResult: kind,
          gatewayRefId: null,
          credentialDigest: null,
          operatorId: actor.staffId,
          operatedAt: this.clock.now(),
          remark: input.remark ?? null,
        },
      });
      const auditActor = { actorType: 'INTERNAL_STAFF' as const, actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles };
      await this.auditWriter.record(failureTx, {
        actor: auditActor,
        actionCode: action === 'GRANT' ? 'room:lock_grant' : 'room:lock_revoke',
        resourceType: 'ROOM',
        resourceId: room.id,
        projectId: room.projectId,
        roomId: room.id,
        beforeSnapshot: { doorLockStatus: room.doorLockStatus, version: room.version },
        afterSnapshot: null,
        money: null,
        requestId,
        idempotencyKey: idempotencyKey ?? null,
        outcome: 'FAILURE',
        reason: kind,
      });
    });
  }

  /**
   * POST /projects/:projectId/handover-batches（RQ-002 §4.6、§6.2、§7 AC-5）：项目级移交批次登记。
   * 锁 ('project_handover_ledger', projectId) 内校验 Project.version CAS、以 addMoney 累计只增不减，
   * 批次插入 + Project.cumulativeHandoverAreaSqm/version 更新 + P-03 审计同事务；面积前后值入快照、money 为 null。
   * 附件 attachmentFileId 必须经 P-02 FileAssetBindingService.assertAndBindFile 在同一事务内校验归属/未抢占/
   * PROPERTY_ATTACHMENT 业务类型/ACTIVE/CLEAN 后绑定（bizRefId 为预生成批次 id），禁止未校验写入。
   */
  async createHandoverBatch(
    projectId: string,
    input: HandoverBatchCreateInput,
    idempotencyKey: string,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<HandoverBatchCreateResult> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    const expectedFingerprint = fingerprint({ kind: 'project:handover:create', projectId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<HandoverBatchCreateResult>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'project_handover_ledger', resourceId: projectId },
      idempotencyScope: 'property:project:handover:create',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const project = await tx.client.project.findUnique({
          where: { id: projectId },
          select: { id: true, cumulativeHandoverAreaSqm: true, version: true },
        });
        if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
        assertExpectedVersion(input.expectedVersion, project.version, '项目版本');
        const currentCumulative = toMoneyStr(project.cumulativeHandoverAreaSqm);
        let nextCumulative: string;
        try {
          nextCumulative = accumulateHandoverArea(currentCumulative, input.areaSqm);
        } catch (error) {
          if (error instanceof PropertyRuleError) throw new DomainHttpException(400, error.code, error.message);
          throw error;
        }
        const batchAreaSqm = toMoneyStr(toDecimal(input.areaSqm));
        const handoverDate = new Date(`${input.handoverDate}T00:00:00.000Z`);
        const duplicated = await tx.client.projectHandoverBatch.findFirst({
          where: { projectId, OR: [{ handoverDate }, { batchNo: input.batchNo }] },
          select: { id: true },
        });
        if (duplicated) throw new DomainHttpException(409, 'HANDOVER_BATCH_DUPLICATED', '同项目同移交日期或同批次号已登记');
        const attachmentFileId = input.attachmentFileId ?? null;
        // P-02：附件与批次同事务绑定（bizRefId = 预生成批次 id），防盗绑/未校验写入。
        let batchId: string | undefined;
        if (attachmentFileId !== null) {
          batchId = randomUUID();
          await this.fileBinding.assertAndBindFile(tx.client, {
            fileId: attachmentFileId,
            projectId,
            roomId: null,
            expectedBizType: 'PROPERTY_ATTACHMENT',
            bizRefId: batchId,
          });
        }
        const batch = await tx.client.projectHandoverBatch
          .create({
            data: {
              id: batchId,
              projectId,
              batchNo: input.batchNo,
              handoverDate,
              areaSqm: batchAreaSqm,
              cumulativeAreaSqm: nextCumulative,
              attachmentFileId,
              operatorId: actor.staffId,
              remark: input.remark ?? null,
            },
          })
          .catch((error: unknown) => mapUniqueViolation(error, 'HANDOVER_BATCH_DUPLICATED', '同项目同移交日期或同批次号已登记'));
        const updated = await tx.client.project.updateMany({
          where: { id: projectId, version: input.expectedVersion },
          data: { cumulativeHandoverAreaSqm: nextCumulative, version: { increment: 1 } },
        });
        if (updated.count === 0) throw new DomainHttpException(409, 'VERSION_CONFLICT', '项目版本已变更，请刷新后重试');
        const auditActor = { actorType: 'INTERNAL_STAFF' as const, actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles };
        await this.auditWriter.record(tx.client, {
          actor: auditActor,
          actionCode: 'project:handover_area_update',
          resourceType: 'PROJECT',
          resourceId: projectId,
          projectId,
          beforeSnapshot: { cumulativeHandoverAreaSqm: currentCumulative, projectVersion: project.version },
          afterSnapshot: {
            cumulativeHandoverAreaSqm: nextCumulative,
            batchNo: input.batchNo,
            handoverDate: input.handoverDate,
            batchAreaSqm,
            attachmentFileId,
            projectVersion: project.version + 1,
          },
          money: null,
          requestId,
          idempotencyKey: idempotencyKey ?? null,
          outcome: 'SUCCESS',
        });
        return {
          fingerprint: expectedFingerprint,
          value: {
            batch: toHandoverBatchPayload(batch),
            cumulativeHandoverAreaSqm: nextCumulative,
            projectVersion: project.version + 1,
          },
        };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }
}