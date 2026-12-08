import { Inject, Injectable } from '@nestjs/common';
import type { Room, RoomLayoutType, RoomStatus } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import { computeProjectOccupancy } from '@sgx/domain-rules/project-occupancy';
import { computeVacantDays } from '@sgx/domain-rules/vacant-days';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';

export interface RoomListFilters {
  buildingId?: string;
  floor?: number;
  layoutType?: RoomLayoutType;
  status?: RoomStatus;
  readiness?: boolean;
}

type RoomWithBuilding = Room & { building: { code: string; name: string } };

const dateOnly = (value: Date): string => value.toISOString().slice(0, 10);
const nullableMoney = (value: { toString(): string } | null): string | null =>
  value === null ? null : toMoneyStr(value);

@Injectable()
export class PropertyReadService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {}

  private toRoomSummary(room: RoomWithBuilding) {
    return {
      id: room.id,
      projectId: room.projectId,
      buildingId: room.buildingId,
      buildingCode: room.building.code,
      buildingName: room.building.name,
      roomNumber: room.roomNumber,
      floor: room.floor,
      unitNo: room.unitNo,
      layoutType: room.layoutType,
      areaSqm: toMoneyStr(room.areaSqm),
      areaPending: room.areaPending,
      isFurnishedDecoration: room.isFurnishedDecoration,
      status: room.status,
      readiness: room.readiness,
      version: room.version,
    };
  }

  async getProjectDetail(projectId: string) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId } });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    const [rooms, areaSum] = await Promise.all([
      this.prisma.room.findMany({ where: { projectId }, select: { status: true, readiness: true } }),
      this.prisma.room.aggregate({ where: { projectId }, _sum: { areaSqm: true } }),
    ]);
    const countStatus = (status: RoomStatus) => rooms.filter((room) => room.status === status).length;
    const occupancyTarget = project.occupancyTarget === null ? null : toRateStr(project.occupancyTarget);
    return {
      id: project.id,
      code: project.code,
      name: project.name,
      contractedAreaSqm: toMoneyStr(project.contractedAreaSqm),
      cumulativeHandoverAreaSqm: toMoneyStr(project.cumulativeHandoverAreaSqm),
      roomAreaSumSqm: toMoneyStr(areaSum._sum.areaSqm ?? '0'),
      handoverDate: dateOnly(project.handoverDate),
      firstBatchPriceLow: nullableMoney(project.firstBatchPriceLow),
      firstBatchPriceHigh: nullableMoney(project.firstBatchPriceHigh),
      firstBatchReleaseCount: project.firstBatchReleaseCount,
      occupancyTarget,
      version: project.version,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
      occupancy: computeProjectOccupancy({
        totalRooms: rooms.length,
        readyRooms: rooms.filter((room) => room.readiness).length,
        occupiedRooms: countStatus('OCCUPIED'),
        availableRooms: countStatus('AVAILABLE'),
        unclearedRooms: countStatus('UNCLEARED'),
        occupancyTarget,
      }),
    };
  }

  async listRooms(projectId: string, filters: RoomListFilters) {
    if (filters.buildingId) {
      const building = await this.prisma.building.findUnique({ where: { id: filters.buildingId }, select: { projectId: true } });
      if (!building || building.projectId !== projectId) {
        throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
      }
    }
    const rooms = await this.prisma.room.findMany({
      where: {
        projectId,
        buildingId: filters.buildingId,
        floor: filters.floor,
        layoutType: filters.layoutType,
        status: filters.status,
        readiness: filters.readiness,
      },
      orderBy: [{ buildingId: 'asc' }, { floor: 'asc' }, { unitNo: 'asc' }],
      include: { building: { select: { code: true, name: true } } },
    });
    return { items: rooms.map((room) => this.toRoomSummary(room)), total: rooms.length };
  }

  async getRoomDetail(roomId: string, today?: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: { building: { select: { code: true, name: true } }, roomPricing: { select: { monthlyRent: true } } },
    });
    if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
    const todayIso = today ?? this.clock.todayIso();
    let vacantDays: number;
    try {
      // 承租人摘要与退租日期依赖 #181 contracts/tenants 表（尚未合入 main），先按“无有效合同/无退租日”投影，不臆造数据。
      vacantDays = computeVacantDays({ roomStatus: room.status, hasActiveContract: false, lastLeaseEndedDate: null }, todayIso);
    } catch {
      throw new DomainHttpException(400, 'VALIDATION_ERROR', 'today 必须为合法日期（YYYY-MM-DD）');
    }
    return {
      ...this.toRoomSummary(room),
      today: todayIso,
      vacantDays,
      monthlyRent: room.roomPricing?.monthlyRent == null ? null : toMoneyStr(room.roomPricing.monthlyRent),
      tenantSummary: null,
    };
  }

  // RQ-002 §6.2 GET /projects/:projectId/handover-batches：批次明细 + 最新累计移交面积与项目版本（只读投影）。
  async listHandoverBatches(projectId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, cumulativeHandoverAreaSqm: true, version: true },
    });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    const batches = await this.prisma.projectHandoverBatch.findMany({
      where: { projectId },
      orderBy: [{ handoverDate: 'asc' }, { createdAt: 'asc' }],
    });
    return {
      projectId,
      cumulativeHandoverAreaSqm: toMoneyStr(project.cumulativeHandoverAreaSqm),
      projectVersion: project.version,
      total: batches.length,
      items: batches.map((batch) => ({
        id: batch.id,
        batchNo: batch.batchNo,
        handoverDate: dateOnly(batch.handoverDate),
        areaSqm: toMoneyStr(batch.areaSqm),
        cumulativeAreaSqm: toMoneyStr(batch.cumulativeAreaSqm),
        attachmentFileId: batch.attachmentFileId,
        operatorId: batch.operatorId,
        remark: batch.remark,
        createdAt: batch.createdAt.toISOString(),
      })),
    };
  }
}