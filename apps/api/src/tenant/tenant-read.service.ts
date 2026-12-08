import { Injectable } from '@nestjs/common';
import type { TenantQualificationStage } from '@prisma/client';
import { maskPerson } from '@sgx/domain-rules/masking';
import { decryptPii } from '../auth/auth-crypto';
import { paginated } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { TenantListQuery } from './tenant.schemas';

const ACTIVE_CONTRACT_STATUSES = ['ACTIVE', 'RENEWED'] as const;

export interface HouseholdOccupancyView { hasActiveLease: boolean; activeContractIds: string[] }

export interface TenantListItemView {
  id: string; projectId: string; archiveLabel: string; stage: TenantQualificationStage;
  masked: { name: string; idCard: string; phone: string };
  cohabitantCount: number; householdOccupancy: HouseholdOccupancyView; version: number; createdAt: Date;
}

interface TenantListRow {
  id: string; projectId: string; householdId: string; archiveLabel: string; stage: TenantQualificationStage;
  version: number; createdAt: Date; nameCipher: string; idCardCipher: string; phoneCipher: string;
  cohabitants: Array<{ id: string }>;
}

@Injectable()
export class TenantReadService {
  constructor(private readonly prisma: PrismaService) {}

  async listProjectTenants(projectId: string, query: TenantListQuery) {
    const where = {
      projectId,
      ...(query.stage ? { stage: query.stage } : {}),
      ...(query.keyword ? { archiveLabel: { contains: query.keyword } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.tenant.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true, projectId: true, householdId: true, archiveLabel: true, stage: true,
          version: true, createdAt: true, nameCipher: true, idCardCipher: true, phoneCipher: true,
          cohabitants: { select: { id: true } },
        },
      }),
      this.prisma.tenant.count({ where }),
    ]);
    const occupancy = await this.loadHouseholdOccupancy([...new Set(rows.map((row) => row.householdId))]);
    const items = rows.map((row) =>
      this.toView(row, occupancy.get(row.householdId) ?? { hasActiveLease: false, activeContractIds: [] }),
    );
    return paginated(items, query.page, query.pageSize, total);
  }

  private async loadHouseholdOccupancy(householdIds: string[]): Promise<Map<string, HouseholdOccupancyView>> {
    const occupancy = new Map<string, HouseholdOccupancyView>();
    if (householdIds.length === 0) return occupancy;
    const members = await this.prisma.tenant.findMany({
      where: { householdId: { in: householdIds } },
      select: { id: true, householdId: true },
    });
    if (members.length === 0) return occupancy;
    const householdByTenantId = new Map(members.map((member) => [member.id, member.householdId] as const));
    const contracts = await this.prisma.contract.findMany({
      where: { tenantRefId: { in: [...householdByTenantId.keys()] }, status: { in: [...ACTIVE_CONTRACT_STATUSES] } },
      select: { id: true, tenantRefId: true },
    });
    for (const contract of contracts) {
      const householdId = householdByTenantId.get(contract.tenantRefId);
      if (!householdId) continue;
      const current = occupancy.get(householdId) ?? { hasActiveLease: false, activeContractIds: [] };
      occupancy.set(householdId, { hasActiveLease: true, activeContractIds: [...current.activeContractIds, contract.id] });
    }
    return occupancy;
  }

  private toView(row: TenantListRow, householdOccupancy: HouseholdOccupancyView): TenantListItemView {
    return {
      id: row.id, projectId: row.projectId, archiveLabel: row.archiveLabel, stage: row.stage,
      masked: maskPerson({ name: decryptPii(row.nameCipher), idCard: decryptPii(row.idCardCipher), phone: decryptPii(row.phoneCipher) }),
      cohabitantCount: row.cohabitants.length, householdOccupancy, version: row.version, createdAt: row.createdAt,
    };
  }
}
