import type { PrismaService } from '../common/prisma.service';

const ACTIVE_CONTRACT_STATUSES = ['ACTIVE', 'RENEWED'] as const;

export interface HouseholdOccupancyView { hasActiveLease: boolean; activeContractIds: string[] }

export function emptyHouseholdOccupancy(): HouseholdOccupancyView {
  return { hasActiveLease: false, activeContractIds: [] };
}

/** 按户聚合家庭在租摘要：户内任一成员存在 ACTIVE/RENEWED 合同即视为家庭在租。 */
export async function loadHouseholdOccupancy(
  prisma: PrismaService,
  householdIds: string[],
): Promise<Map<string, HouseholdOccupancyView>> {
  const occupancy = new Map<string, HouseholdOccupancyView>();
  if (householdIds.length === 0) return occupancy;
  const members = await prisma.tenant.findMany({
    where: { householdId: { in: householdIds } },
    select: { id: true, householdId: true },
  });
  if (members.length === 0) return occupancy;
  const householdByTenantId = new Map(members.map((member) => [member.id, member.householdId] as const));
  const contracts = await prisma.contract.findMany({
    where: { tenantRefId: { in: [...householdByTenantId.keys()] }, status: { in: [...ACTIVE_CONTRACT_STATUSES] } },
    select: { id: true, tenantRefId: true },
  });
  for (const contract of contracts) {
    const householdId = householdByTenantId.get(contract.tenantRefId);
    if (!householdId) continue;
    const current = occupancy.get(householdId) ?? emptyHouseholdOccupancy();
    occupancy.set(householdId, { hasActiveLease: true, activeContractIds: [...current.activeContractIds, contract.id] });
  }
  return occupancy;
}
