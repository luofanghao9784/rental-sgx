import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { compareMoney, toDecimal, toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import { DEFAULT_ROOM_NUMBER_GENERATOR, RoomNumberError } from '@sgx/domain-rules/room-numbering';
import type { InternalActorContext } from '../auth/auth.constants';
import { PgAdvisoryLockAdapter, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { PropertyReadService } from './property-read.service';
import type { BuildingCreateInput, ProjectCreateInput, RoomCreateCommand, RoomUpdateInput } from './property-write.schemas';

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

@Injectable()
export class PropertyWriteService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    prisma: PrismaService,
    private readonly readService: PropertyReadService,
    @Inject(PROPERTY_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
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
}
