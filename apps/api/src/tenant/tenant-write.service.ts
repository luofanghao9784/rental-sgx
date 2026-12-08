import { Inject, Injectable } from '@nestjs/common';
import type { FileBizType, Prisma } from '@prisma/client';
import { maskIdCard, maskName, maskPhone } from '@sgx/domain-rules/masking';
import { PII_CRYPTO_PORT, assertPlaintextForPiiStorage, type PiiCryptoPort } from '@sgx/domain-rules/masking-guard';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter, assertCasUpdated, executeGuardedWrite,
  type AdvisoryLockKey, type IdempotencyStorePort, type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { TenantDetailService } from './tenant-detail.service';
import {
  TENANT_MATERIAL_BIZ_TYPE, deriveCohabitantPiiCrypto, deriveHouseholdKey, deriveTenantPiiCrypto, validateRegistrationInput,
} from './tenant-registration';
import type { HouseholdKeyCipherFields } from './tenant-registration';
import type { TenantCreateInput } from './tenant-write.schemas';

/** 幂等记录存储注入令牌：当前 main 无持久化幂等表，先用进程内存储（见 PR「风险与回滚」）。 */
export const TENANT_IDEMPOTENCY_STORE = Symbol('sgx:tenant:idempotencyStore');

interface IdempotentResult<T> { fingerprint: string; value: T }
const fingerprint = (payload: unknown): string => JSON.stringify(payload);
const OCCUPYING_STAGES: readonly string[] = ['PENDING_INITIAL', 'PENDING_FINAL', 'APPROVED'];
const ACTIVE_CONTRACT_STATUSES = ['ACTIVE', 'RENEWED'] as const;

function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
  return result.value;
}
function mapUniqueViolation(error: unknown, code: string, message: string): never {
  if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') throw new DomainHttpException(409, code, message);
  throw error;
}

@Injectable()
export class TenantWriteService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly detailService: TenantDetailService,
    @Inject(TENANT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    private readonly auditWriter: AuditLogWriter,
    private readonly fileBinding: FileAssetBindingService,
    @Inject(PII_CRYPTO_PORT) private readonly piiCrypto: PiiCryptoPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /**
   * POST /projects/:projectId/tenants（RQ-005 §6.1、§7 AC-1/AC-3/AC-4）：
   * 锁 id_card_blind_index（本次全部证件盲索引）+ household_blind_index（projectId:家庭盲索引）后，
   * 家庭占用校验、材料完整性/同住人/准入规则校验、家庭 version CAS、证件唯一登记、文件独占绑定与 P-03 审计同事务。
   */
  async createTenant(
    projectId: string,
    input: TenantCreateInput,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ) {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    const expectedFingerprint = fingerprint({ kind: 'tenant:register', projectId, ...input });
    // 盲索引在加锁前派生：同一证件号的所有写入方都按同一组盲索引字典序加锁，避免并发重复登记。
    const householdKey = await deriveHouseholdKey(this.piiCrypto, input.householdKey);
    const tenantPii = await deriveTenantPiiCrypto(this.piiCrypto, input);
    const cohabitantPii = await Promise.all(input.cohabitants.map((item) => deriveCohabitantPiiCrypto(this.piiCrypto, item)));
    const idCardLocks: AdvisoryLockKey[] = [tenantPii, ...cohabitantPii].map((pii) => ({ namespace: 'id_card_blind_index', resourceId: pii.idCardBlindIndex }));
    const lockKeys: AdvisoryLockKey[] = [
      ...idCardLocks,
      { namespace: 'household_blind_index', resourceId: projectId + ':' + householdKey.householdBlindIndex },
    ];
    const result = await executeGuardedWrite<IdempotentResult<string>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys,
      idempotencyScope: 'tenant:register',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const householdBusy = await this.isHouseholdOccupied(tx.client, projectId, householdKey.householdBlindIndex);
        validateRegistrationInput(input, { householdHasActiveOccupancy: householdBusy });
        const household = await this.upsertHousehold(tx.client, projectId, householdKey);
        await this.assertIdCardUnused(tx.client, idCardLocks.map((lock) => lock.resourceId));
        const tenant = await tx.client.tenant.create({
          data: {
            projectId, householdId: household.id, archiveLabel: input.archiveLabel, stage: 'PENDING_INITIAL',
            gender: input.gender, birthDate: new Date(input.birthDate + 'T00:00:00.000Z'), maritalStatus: input.maritalStatus,
            education: input.education ?? null, workCity: input.workCity, ownsHighTechZoneProperty: input.ownsHighTechZoneProperty,
            emergencyRelation: input.emergencyContact.relation,
            expectedMoveInDate: input.expectedMoveInDate ? new Date(input.expectedMoveInDate + 'T00:00:00.000Z') : null,
            householdAddressCipher: await this.encryptOptional('householdAddress', input.householdAddress),
            employerCipher: await this.encryptOptional('employer', input.employer),
            contactAddressCipher: await this.encryptOptional('contactAddress', input.contactAddress),
            ...tenantPii,
          },
          select: { id: true, projectId: true },
        });
        await this.createRegistry(tx.client, tenantPii.idCardBlindIndex, projectId, 'TENANT', tenant.id, tenant.id);
        for (const [index, pii] of cohabitantPii.entries()) {
          const member = input.cohabitants[index] as TenantCreateInput['cohabitants'][number];
          const cohabitant = await tx.client.cohabitant.create({
            data: { projectId, tenantRefId: tenant.id, relation: member.relation, ...pii },
            select: { id: true },
          });
          await this.createRegistry(tx.client, pii.idCardBlindIndex, projectId, 'COHABITANT', cohabitant.id, tenant.id);
        }
        for (const material of input.materials) {
          const fileId = material.fileId ?? '';
          if (fileId === '') throw new DomainHttpException(400, 'FILE_REQUIRED', '材料文件不能为空，请先上传');
          const fileBizType = TENANT_MATERIAL_BIZ_TYPE[material.materialType] as FileBizType;
          await this.fileBinding.assertAndBindFile(tx.client, { fileId, projectId, expectedBizType: fileBizType, bizRefId: tenant.id });
          await tx.client.tenantMaterial.create({ data: { projectId, tenantRefId: tenant.id, materialType: material.materialType, fileId, fileBizType, sealVerified: material.sealVerified === true } });
        }
        await this.auditWriter.record(tx.client, {
          actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
          actionCode: 'tenant:register',
          resourceType: 'TENANT',
          resourceId: tenant.id,
          projectId,
          beforeSnapshot: null,
          afterSnapshot: {
            tenantId: tenant.id, householdId: household.id, archiveLabel: input.archiveLabel, stage: 'PENDING_INITIAL',
            masked: { name: maskName(input.name), idCard: maskIdCard(input.idCard), phone: maskPhone(input.phone) },
            materialTypes: input.materials.map((material) => material.materialType), cohabitantCount: input.cohabitants.length,
          },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
        });
        return { fingerprint: expectedFingerprint, value: tenant.id };
      },
    });
    return this.detailService.getTenantDetail(assertIdempotentResult(result, expectedFingerprint));
  }

  /** §4.4：同项目同户已有在办申请（PENDING_INITIAL/PENDING_FINAL/APPROVED）或 ACTIVE/RENEWED 合同即占用。 */
  private async isHouseholdOccupied(tx: Prisma.TransactionClient, projectId: string, householdBlindIndex: string): Promise<boolean> {
    const household = await tx.tenantHousehold.findUnique({
      where: { projectId_householdBlindIndex: { projectId, householdBlindIndex } },
      select: { tenants: { select: { id: true, stage: true } } },
    });
    if (!household) return false;
    if (household.tenants.some((tenant) => OCCUPYING_STAGES.includes(tenant.stage))) return true;
    const tenantIds = household.tenants.map((tenant) => tenant.id);
    if (tenantIds.length === 0) return false;
    const activeContract = await tx.contract.findFirst({
      where: { tenantRefId: { in: tenantIds }, status: { in: [...ACTIVE_CONTRACT_STATUSES] } },
      select: { id: true },
    });
    return activeContract !== null;
  }

  /** 家庭键锁内复用或新建家庭：复用走 version CAS，避免同户并发登记互相覆盖。 */
  private async upsertHousehold(
    tx: Prisma.TransactionClient,
    projectId: string,
    householdKey: HouseholdKeyCipherFields,
  ): Promise<{ id: string; version: number }> {
    const existing = await tx.tenantHousehold.findUnique({
      where: { projectId_householdBlindIndex: { projectId, householdBlindIndex: householdKey.householdBlindIndex } },
      select: { id: true, version: true },
    });
    if (!existing) {
      return tx.tenantHousehold.create({
        data: { projectId, householdKeyCipher: householdKey.householdKeyCipher, householdBlindIndex: householdKey.householdBlindIndex },
        select: { id: true, version: true },
      });
    }
    const updated = await tx.tenantHousehold.updateMany({ where: { id: existing.id, version: existing.version }, data: { version: { increment: 1 } } });
    assertCasUpdated(updated.count, existing.version, '家庭');
    return { id: existing.id, version: existing.version + 1 };
  }

  /** §4.5：证件盲索引全库唯一（含跨项目），命中时只返回统一冲突码，不泄露对端项目/持有人信息。 */
  private async assertIdCardUnused(tx: Prisma.TransactionClient, blindIndexes: string[]): Promise<void> {
    const rows = await tx.identityCardRegistry.findMany({
      where: { idCardBlindIndex: { in: blindIndexes } },
      select: { holderType: true },
    });
    if (rows.length === 0) return;
    const hasTenant = rows.some((row) => row.holderType === 'TENANT');
    throw new DomainHttpException(409, hasTenant ? 'TENANT_ID_DUPLICATED' : 'COHABITANT_ID_DUPLICATED', '证件号已登记，禁止重复登记');
  }

  private async createRegistry(
    tx: Prisma.TransactionClient,
    idCardBlindIndex: string,
    projectId: string,
    holderType: 'TENANT' | 'COHABITANT',
    holderId: string,
    tenantRefId: string,
  ): Promise<void> {
    try {
      await tx.identityCardRegistry.create({ data: { idCardBlindIndex, projectId, holderType, holderId, tenantRefId } });
    } catch (error) {
      mapUniqueViolation(error, holderType === 'TENANT' ? 'TENANT_ID_DUPLICATED' : 'COHABITANT_ID_DUPLICATED', '证件号已登记，禁止重复登记');
    }
  }

  private async encryptOptional(field: string, value: string | undefined): Promise<string | null> {
    if (value === undefined || value === '') return null;
    return this.piiCrypto.encrypt(assertPlaintextForPiiStorage(value, field), { field });
  }
}
