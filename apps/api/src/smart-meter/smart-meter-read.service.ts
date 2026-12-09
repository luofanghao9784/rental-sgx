import { Inject, Injectable } from '@nestjs/common';
import type { MeterGatewayMode } from '@prisma/client';
import type { InternalRoleCode } from '@prisma/client';
import type { MeterPowerState, PendingMeterTariffField } from '@sgx/domain-rules/smart-meter';
import { evaluateTbdSmartMeterPermission } from '../auth/permission-matrix';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import { buildEffectiveMeterTariff, meterTariffRuleScopeFilter } from './effective-tariff';
import { SMART_METER_TENANT_ROOM_ACCESS_PORT, type MeterTenantRoomAccessPort } from './tenant-room-access.port';

export type MeterReaderKind = 'INTERNAL' | 'CLIENT_READONLY' | 'TENANT';

export interface RoomSmartMeterView {
  meterId: string;
  meterNo: string;
  gatewayMode: MeterGatewayMode;
  balanceYuan: string;
  lastReadingKwh: string;
  powerState: MeterPowerState;
  effectiveUnitPrice: string | null;
  utilityBasePrice: string | null;
  markupPerKwh: string;
  pendingCollectionFields: PendingMeterTariffField[];
}

/** 读接口主体分类：内部员工按权限矩阵；外部只读主体可读；租客仅本人绑定房间（端口判定）。 */
export function classifyMeterReader(actor: UnifiedActorContext | undefined): MeterReaderKind | null {
  if (!actor) return null;
  if (actor.actorType === 'INTERNAL_STAFF') return 'INTERNAL';
  if (actor.externalSubjectType === 'CLIENT_READONLY') return 'CLIENT_READONLY';
  if (actor.externalSubjectType === 'TENANT') return 'TENANT';
  return null;
}

/**
 * 读权限：内部 LEASING/FINANCE 由权限矩阵 ALLOW（其余角色 PENDING fail-closed -> 403）；
 * 外部 TENANT 必须由 MeterTenantRoomAccessPort 确认「本人绑定房间」，默认 fail-closed 拒绝；
 * 跨项目由 ProjectScopeGuard 先行统一 403（不区分存在与否）。
 */
export function assertActorProjectScope(actor: UnifiedActorContext, projectId: string): void {
  if (actor.projectScope.mode === 'ALL_PROJECTS' || actor.projectScope.projectIds.includes(projectId)) return;
  throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
}

export async function assertMeterReadAccess(
  actor: UnifiedActorContext | undefined,
  query: { projectId: string; roomId: string },
  tenantRoomAccessPort: MeterTenantRoomAccessPort,
): Promise<void> {
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
  assertActorProjectScope(actor, query.projectId);
  const kind = classifyMeterReader(actor);
  if (kind === 'INTERNAL') {
    if (evaluateTbdSmartMeterPermission('smart_meter:read', actor.roles as InternalRoleCode[]) === 'ALLOW') return;
    throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权读取智能电表');
  }
  if (kind === 'CLIENT_READONLY') return;
  if (kind === 'TENANT' && actor.tenantProfileId) {
    const allowed = await tenantRoomAccessPort.canAccessTenantRoom({
      tenantProfileId: actor.tenantProfileId,
      projectId: query.projectId,
      roomId: query.roomId,
    });
    if (allowed) return;
  }
  throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权读取该房间的智能电表');
}

@Injectable()
export class SmartMeterReadService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(SMART_METER_TENANT_ROOM_ACCESS_PORT) private readonly tenantRoomAccessPort: MeterTenantRoomAccessPort,
  ) {}

  async getRoomSmartMeter(roomId: string, actor: UnifiedActorContext | undefined): Promise<RoomSmartMeterView> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { id: true, projectId: true, buildingId: true },
    });
    // ProjectScopeGuard 应已先拒绝越权；此处兜底保持同一 403 错误体（不泄露存在性）。
    if (!room) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');

    await assertMeterReadAccess(actor, { projectId: room.projectId, roomId: room.id }, this.tenantRoomAccessPort);

    const meter = await this.prisma.smartMeter.findUnique({ where: { roomId: room.id } });
    if (!meter || meter.projectId !== room.projectId || meter.buildingId !== room.buildingId) {
      throw new DomainHttpException(404, 'METER_NOT_FOUND', '该房间尚未绑定智能电表');
    }

    const context = { projectId: meter.projectId, buildingId: meter.buildingId, roomId: meter.roomId };
    const rules = await this.prisma.meterTariffRule.findMany({ where: meterTariffRuleScopeFilter(context) });
    const tariff = buildEffectiveMeterTariff(rules, context);

    return {
      meterId: meter.id,
      meterNo: meter.meterNo,
      gatewayMode: meter.gatewayMode,
      balanceYuan: toMoneyStr(meter.balanceYuan),
      lastReadingKwh: toRateStr(meter.lastReadingKwh),
      powerState: meter.powerState,
      effectiveUnitPrice: tariff.effectiveUnitPrice,
      utilityBasePrice: tariff.utilityBasePrice,
      markupPerKwh: tariff.markupPerKwh,
      pendingCollectionFields: tariff.pendingCollectionFields,
    };
  }
}
