import { Injectable } from '@nestjs/common';
import { maskName, maskPerson, maskPhone } from '@sgx/domain-rules/masking';
import { decryptPii } from '../auth/auth-crypto';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { emptyHouseholdOccupancy, loadHouseholdOccupancy } from './tenant-occupancy';

function toIsoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export interface TenantMaterialView {
  materialType: string; fileId: string; fileBizType: string; sealVerified: boolean;
}

export interface TenantReviewView {
  reviewStage: string; conclusion: string; opinion: string; reviewerRole: string;
  reviewerNameMasked: string; reviewedAt: Date;
}

@Injectable()
export class TenantDetailService {
  constructor(private readonly prisma: PrismaService) {}

  async getTenantDetail(tenantId: string) {
    const row = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true, projectId: true, householdId: true, archiveLabel: true, stage: true,
        version: true, createdAt: true, nameCipher: true, idCardCipher: true, phoneCipher: true,
        birthDate: true, maritalStatus: true, workCity: true, ownsHighTechZoneProperty: true,
        emergencyNameCipher: true, emergencyPhoneCipher: true, emergencyRelation: true,
        cohabitants: {
          select: { id: true, nameCipher: true, idCardCipher: true, phoneCipher: true, relation: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        tenantMaterials: {
          select: { materialType: true, fileId: true, fileBizType: true, sealVerified: true },
          orderBy: [{ materialType: 'asc' }, { createdAt: 'asc' }],
        },
        reviewRecords: {
          select: {
            reviewStage: true, conclusion: true, opinion: true, reviewerRole: true,
            reviewerNameMasked: true, reviewedAt: true,
          },
          orderBy: [{ reviewedAt: 'desc' }, { id: 'asc' }],
        },
      },
    });
    if (!row) throw new DomainHttpException(404, 'NOT_FOUND', '租客档案不存在');
    const occupancy =
      (await loadHouseholdOccupancy(this.prisma, [row.householdId])).get(row.householdId) ??
      emptyHouseholdOccupancy();
    return {
      id: row.id,
      projectId: row.projectId,
      archiveLabel: row.archiveLabel,
      stage: row.stage,
      masked: maskPerson({
        name: decryptPii(row.nameCipher),
        idCard: decryptPii(row.idCardCipher),
        phone: decryptPii(row.phoneCipher),
      }),
      emergencyContactMasked: {
        name: maskName(decryptPii(row.emergencyNameCipher)),
        phone: maskPhone(decryptPii(row.emergencyPhoneCipher)),
        relation: row.emergencyRelation,
      },
      birthDate: toIsoDate(row.birthDate),
      maritalStatus: row.maritalStatus,
      workCity: row.workCity,
      ownsHighTechZoneProperty: row.ownsHighTechZoneProperty,
      materials: row.tenantMaterials as TenantMaterialView[],
      householdOccupancy: occupancy,
      cohabitants: row.cohabitants.map((cohabitant) => ({
        id: cohabitant.id,
        masked: maskPerson({
          name: decryptPii(cohabitant.nameCipher),
          idCard: decryptPii(cohabitant.idCardCipher),
          phone: decryptPii(cohabitant.phoneCipher),
        }),
        relation: cohabitant.relation,
      })),
      reviews: row.reviewRecords as TenantReviewView[],
      version: row.version,
      createdAt: row.createdAt,
    };
  }
}
