import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { compareMoney, toDecimal, toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import type { InternalActorContext } from '../auth/auth.constants';
import { PgAdvisoryLockAdapter, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { PropertyReadService } from './property-read.service';
import type { BuildingCreateInput, ProjectCreateInput } from './property-write.schemas';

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
}
