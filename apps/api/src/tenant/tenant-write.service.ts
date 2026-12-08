import { Inject, Injectable } from '@nestjs/common';
import type { FileBizType, Prisma } from '@prisma/client';
import { maskIdCard, maskName, maskPerson, maskPhone } from '@sgx/domain-rules/masking';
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
import type { CohabitantCreateInput, TenantCreateInput, TenantPatchInput } from './tenant-write.schemas';

/** 幂等记录存储注入令牌：当前 main 无持久化幂等表，先用进程内存储（见 PR「风险与回滚」）。 */
export const TENANT_IDEMPOTENCY_STORE = Symbol('sgx:tenant:idempotencyStore');

interface IdempotentResult<T> { fingerprint: string; value: T }
export interface CohabitantView { id: string; masked: { name: string; idCard: string; phone: string }; relation: string; version: number }
export interface CohabitantAddResult { cohabitant: CohabitantView; tenantVersion: number }
export interface CohabitantRemoveResult { removed: true; cohabitantId: string; tenantVersion: number }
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
  private async isHouseholdOccupied(tx: Prisma.TransactionClient, projectId: string, householdBlindIndex: string, excludeTenantId?: string): Promise<boolean> {
    const household = await tx.tenantHousehold.findUnique({
      where: { projectId_householdBlindIndex: { projectId, householdBlindIndex } },
      select: { tenants: { select: { id: true, stage: true } } },
    });
    if (!household) return false;
    const members = household.tenants.filter((tenant) => tenant.id !== excludeTenantId);
    if (members.some((tenant) => OCCUPYING_STAGES.includes(tenant.stage))) return true;
    const tenantIds = members.map((tenant) => tenant.id);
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
  private async assertIdCardUnused(tx: Prisma.TransactionClient, blindIndexes: string[], excludeTenantId?: string): Promise<void> {
    const rows = await tx.identityCardRegistry.findMany({
      where: {
        idCardBlindIndex: { in: blindIndexes },
        ...(excludeTenantId === undefined ? {} : { NOT: { holderType: 'TENANT' as const, tenantRefId: excludeTenantId } }),
      },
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

  /**
   * POST /tenants/:tenantId/cohabitants（RQ-005 §4.5、§6.1）：
   * 非 REJECTED 租客可维护同住人；锁 id_card_blind_index + tenant_qualification 后校验全库证件号唯一，
   * 创建同住人与证件占位、tenant.version CAS，并同事务写 cohabitant:add 审计。
   */
  async addCohabitant(tenantId: string, input: CohabitantCreateInput, idempotencyKey: string | undefined, actor: InternalActorContext | undefined, requestId: string): Promise<CohabitantAddResult> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, projectId: true, stage: true } });
    if (!tenant) throw new DomainHttpException(404, 'NOT_FOUND', '租客档案不存在');
    if (tenant.stage === 'REJECTED') throw new DomainHttpException(409, 'CONFLICT', '已驳回租客不可维护同住人');
    const expectedFingerprint = fingerprint({ kind: 'cohabitant:add', tenantId, ...input });
    const masked = maskPerson({ name: input.name, idCard: input.idCard, phone: input.phone });
    const pii = await deriveCohabitantPiiCrypto(this.piiCrypto, input);
    const result = await executeGuardedWrite<IdempotentResult<CohabitantAddResult>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [
        { namespace: 'id_card_blind_index', resourceId: pii.idCardBlindIndex },
        { namespace: 'tenant_qualification', resourceId: tenantId },
      ],
      idempotencyScope: 'cohabitant:add',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        await this.assertIdCardUnused(tx.client, [pii.idCardBlindIndex]);
        const tenantVersion = await this.bumpTenantVersion(tx.client, tenantId, input.expectedTenantVersion);
        const cohabitant = await tx.client.cohabitant.create({
          data: { projectId: tenant.projectId, tenantRefId: tenantId, relation: input.relation, ...pii },
          select: { id: true },
        });
        await this.createRegistry(tx.client, pii.idCardBlindIndex, tenant.projectId, 'COHABITANT', cohabitant.id, tenantId);
        await this.auditWriter.record(tx.client, {
          actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
          actionCode: 'cohabitant:add', resourceType: 'COHABITANT', resourceId: cohabitant.id, projectId: tenant.projectId,
          beforeSnapshot: null,
          afterSnapshot: { cohabitantId: cohabitant.id, tenantId, masked, relation: input.relation },
          money: null, requestId, idempotencyKey: key, outcome: 'SUCCESS',
        });
        return { fingerprint: expectedFingerprint, value: { cohabitant: { id: cohabitant.id, masked, relation: input.relation, version: 0 }, tenantVersion } };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  /**
   * DELETE /tenants/:tenantId/cohabitants/:cohabitantId（RQ-005 §4.5、§6.1）：
   * 强校验归属（不匹配 404 不误删他人记录），锁 tenant_qualification + 证件盲索引后 CAS 更新租客版本、
   * 删除同住人与证件占位、写 cohabitant:remove 审计（脱敏快照），全部同事务。
   */
  async removeCohabitant(tenantId: string, cohabitantId: string, expectedTenantVersion: number, idempotencyKey: string | undefined, actor: InternalActorContext | undefined, requestId: string): Promise<CohabitantRemoveResult> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, projectId: true } });
    if (!tenant) throw new DomainHttpException(404, 'NOT_FOUND', '租客档案不存在');
    const cohabitant = await this.prisma.cohabitant.findUnique({
      where: { id: cohabitantId },
      select: { id: true, projectId: true, tenantRefId: true, idCardBlindIndex: true, nameCipher: true, idCardCipher: true, phoneCipher: true, relation: true },
    });
    if (!cohabitant || cohabitant.tenantRefId !== tenantId || cohabitant.projectId !== tenant.projectId) throw new DomainHttpException(404, 'NOT_FOUND', '同住人不存在');
    const masked = maskPerson({
      name: await this.piiCrypto.decrypt(cohabitant.nameCipher, { field: 'name' }),
      idCard: await this.piiCrypto.decrypt(cohabitant.idCardCipher, { field: 'idCard' }),
      phone: await this.piiCrypto.decrypt(cohabitant.phoneCipher, { field: 'phone' }),
    });
    const expectedFingerprint = fingerprint({ kind: 'cohabitant:remove', tenantId, cohabitantId, expectedTenantVersion });
    const result = await executeGuardedWrite<IdempotentResult<CohabitantRemoveResult>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [
        { namespace: 'id_card_blind_index', resourceId: cohabitant.idCardBlindIndex },
        { namespace: 'tenant_qualification', resourceId: tenantId },
      ],
      idempotencyScope: 'cohabitant:remove',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const tenantVersion = await this.bumpTenantVersion(tx.client, tenantId, expectedTenantVersion);
        await tx.client.identityCardRegistry.deleteMany({ where: { idCardBlindIndex: cohabitant.idCardBlindIndex, holderType: 'COHABITANT', holderId: cohabitant.id } });
        await tx.client.cohabitant.delete({ where: { id: cohabitant.id } });
        await this.auditWriter.record(tx.client, {
          actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
          actionCode: 'cohabitant:remove', resourceType: 'COHABITANT', resourceId: cohabitant.id, projectId: tenant.projectId,
          beforeSnapshot: { cohabitantId: cohabitant.id, tenantId, masked, relation: cohabitant.relation },
          afterSnapshot: null, money: null, requestId, idempotencyKey: key, outcome: 'SUCCESS',
        });
        return { fingerprint: expectedFingerprint, value: { removed: true as const, cohabitantId: cohabitant.id, tenantVersion } };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  /**
   * PATCH /tenants/:tenantId（RQ-005 §6.1、§7 AC-2）：仅 PENDING_INITIAL 可改核心资料、材料清单、家庭标识与证件号，
   * 同一写事务内全量重跑材料齐全性与 FileAsset 独占绑定、四条准入条件、一家庭一间与全库证件号唯一性，任一失败整体回滚。
   */
  async updateTenant(
    tenantId: string,
    input: TenantPatchInput,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ) {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    const current = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        projectId: true, archiveLabel: true, stage: true, gender: true, birthDate: true, maritalStatus: true, education: true,
        workCity: true, ownsHighTechZoneProperty: true, expectedMoveInDate: true, idCardBlindIndex: true, nameCipher: true,
        idCardCipher: true, phoneCipher: true, emergencyNameCipher: true, emergencyPhoneCipher: true, emergencyRelation: true,
        householdAddressCipher: true, employerCipher: true, contactAddressCipher: true,
        tenantMaterials: { select: { materialType: true, fileId: true, sealVerified: true }, orderBy: { materialType: 'asc' } },
        household: { select: { householdKeyCipher: true } },
      },
    });
    if (!current) throw new DomainHttpException(404, 'NOT_FOUND', '租客档案不存在');
    if (current.stage !== 'PENDING_INITIAL') throw new DomainHttpException(409, 'REVIEW_ORDER_INVALID', '当前审核阶段不可修改租客资料');
    const expectedFingerprint = fingerprint({ kind: 'tenant:update', tenantId, ...input });
    const decrypt = async (ciphertext: string | null, field: string) => {
      if (ciphertext === null) throw new DomainHttpException(409, 'CONFLICT', '租客档案加密字段缺失，请联系管理员');
      return this.piiCrypto.decrypt(ciphertext, { field });
    };
    const decryptOptional = async (ciphertext: string | null, field: string) =>
      ciphertext === null ? undefined : this.piiCrypto.decrypt(ciphertext, { field });
    const old = {
      name: await decrypt(current.nameCipher, 'name'), idCard: await decrypt(current.idCardCipher, 'idCard'),
      phone: await decrypt(current.phoneCipher, 'phone'),
      emergencyName: await decrypt(current.emergencyNameCipher, 'emergencyName'),
      emergencyPhone: await decrypt(current.emergencyPhoneCipher, 'emergencyPhone'),
      householdKey: await decrypt(current.household.householdKeyCipher, 'household'),
      householdAddress: await decryptOptional(current.householdAddressCipher, 'householdAddress'),
      employer: await decryptOptional(current.employerCipher, 'employer'),
      contactAddress: await decryptOptional(current.contactAddressCipher, 'contactAddress'),
    };
    const registration: TenantCreateInput = {
      archiveLabel: input.archiveLabel ?? current.archiveLabel,
      name: input.name ?? old.name, idCard: input.idCard ?? old.idCard, phone: input.phone ?? old.phone,
      gender: input.gender ?? current.gender, birthDate: input.birthDate ?? current.birthDate.toISOString().slice(0, 10),
      maritalStatus: input.maritalStatus ?? current.maritalStatus, education: input.education ?? current.education ?? undefined,
      householdAddress: input.householdAddress ?? old.householdAddress, employer: input.employer ?? old.employer,
      workCity: input.workCity ?? current.workCity, ownsHighTechZoneProperty: input.ownsHighTechZoneProperty ?? current.ownsHighTechZoneProperty,
      contactAddress: input.contactAddress ?? old.contactAddress,
      emergencyContact: input.emergencyContact ?? { name: old.emergencyName, phone: old.emergencyPhone, relation: current.emergencyRelation },
      expectedMoveInDate: input.expectedMoveInDate ?? (current.expectedMoveInDate === null ? undefined : current.expectedMoveInDate.toISOString().slice(0, 10)),
      householdKey: input.householdKey ?? old.householdKey,
      materials: input.materials ?? current.tenantMaterials.map(({ materialType, fileId, sealVerified }) => ({ materialType, fileId, sealVerified })),
      cohabitants: [],
    };
    const householdKey = await deriveHouseholdKey(this.piiCrypto, registration.householdKey);
    const tenantPii = await deriveTenantPiiCrypto(this.piiCrypto, registration);
    const replaceMaterials = input.materials !== undefined;
    const beforeMasked = { name: maskName(old.name), idCard: maskIdCard(old.idCard), phone: maskPhone(old.phone) };
    const result = await executeGuardedWrite<IdempotentResult<string>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [
        { namespace: 'id_card_blind_index', resourceId: current.idCardBlindIndex },
        { namespace: 'id_card_blind_index', resourceId: tenantPii.idCardBlindIndex },
        { namespace: 'household_blind_index', resourceId: current.projectId + ':' + householdKey.householdBlindIndex },
        { namespace: 'tenant_qualification', resourceId: tenantId },
      ],
      idempotencyScope: 'tenant:update',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const fresh = await tx.client.tenant.findUnique({ where: { id: tenantId }, select: { stage: true } });
        if (!fresh) throw new DomainHttpException(404, 'NOT_FOUND', '租客档案不存在');
        if (fresh.stage !== 'PENDING_INITIAL') throw new DomainHttpException(409, 'REVIEW_ORDER_INVALID', '当前审核阶段不可修改租客资料');
        const householdBusy = await this.isHouseholdOccupied(tx.client, current.projectId, householdKey.householdBlindIndex, tenantId);
        validateRegistrationInput(registration, { householdHasActiveOccupancy: householdBusy });
        await this.assertIdCardUnused(tx.client, [tenantPii.idCardBlindIndex], tenantId);
        const household = await this.upsertHousehold(tx.client, current.projectId, householdKey);
        const tenantVersion = await this.bumpTenantVersion(tx.client, tenantId, input.expectedVersion);
        await tx.client.tenant.update({
          where: { id: tenantId },
          data: {
            householdId: household.id, archiveLabel: registration.archiveLabel, gender: registration.gender,
            birthDate: new Date(registration.birthDate + 'T00:00:00.000Z'), maritalStatus: registration.maritalStatus,
            education: registration.education ?? null, workCity: registration.workCity,
            ownsHighTechZoneProperty: registration.ownsHighTechZoneProperty, emergencyRelation: registration.emergencyContact.relation,
            expectedMoveInDate: registration.expectedMoveInDate === undefined ? null : new Date(registration.expectedMoveInDate + 'T00:00:00.000Z'),
            householdAddressCipher: await this.encryptOptional('householdAddress', registration.householdAddress),
            employerCipher: await this.encryptOptional('employer', registration.employer),
            contactAddressCipher: await this.encryptOptional('contactAddress', registration.contactAddress),
            ...tenantPii,
          },
        });
        const released = await tx.client.identityCardRegistry.updateMany({
          where: { holderType: 'TENANT', tenantRefId: tenantId },
          data: { idCardBlindIndex: tenantPii.idCardBlindIndex },
        });
        if (released.count === 0) {
          await this.createRegistry(tx.client, tenantPii.idCardBlindIndex, current.projectId, 'TENANT', tenantId, tenantId);
        }
        if (replaceMaterials) await tx.client.tenantMaterial.deleteMany({ where: { tenantRefId: tenantId } });
        for (const material of registration.materials) {
          const fileId = material.fileId ?? '';
          if (fileId === '') throw new DomainHttpException(400, 'FILE_REQUIRED', '材料文件不能为空，请先上传');
          const fileBizType = TENANT_MATERIAL_BIZ_TYPE[material.materialType] as FileBizType;
          await this.fileBinding.assertAndBindFile(tx.client, { fileId, projectId: current.projectId, expectedBizType: fileBizType, bizRefId: tenantId });
          if (replaceMaterials) {
            await tx.client.tenantMaterial.create({
              data: { projectId: current.projectId, tenantRefId: tenantId, materialType: material.materialType, fileId, fileBizType, sealVerified: material.sealVerified === true },
            });
          }
        }
        await this.auditWriter.record(tx.client, {
          actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
          actionCode: 'tenant:update', resourceType: 'TENANT', resourceId: tenantId, projectId: current.projectId,
          beforeSnapshot: { tenantId, archiveLabel: current.archiveLabel, stage: current.stage, masked: beforeMasked, materialTypes: current.tenantMaterials.map((material) => material.materialType) },
          afterSnapshot: {
            tenantId, archiveLabel: registration.archiveLabel, stage: 'PENDING_INITIAL',
            masked: { name: maskName(registration.name), idCard: maskIdCard(registration.idCard), phone: maskPhone(registration.phone) },
            materialTypes: registration.materials.map((material) => material.materialType), tenantVersion,
          },
          money: null, requestId, idempotencyKey: key, outcome: 'SUCCESS',
        });
        return { fingerprint: expectedFingerprint, value: tenantId };
      },
    });
    return this.detailService.getTenantDetail(assertIdempotentResult(result, expectedFingerprint));
  }
  /** 租客主表版本 CAS：增删同住人与后续资料更新统一入口，版本已被并发修改时返回 409 CONFLICT。 */
  private async bumpTenantVersion(tx: Prisma.TransactionClient, tenantId: string, expectedVersion: number): Promise<number> {
    const updated = await tx.tenant.updateMany({ where: { id: tenantId, version: expectedVersion }, data: { version: { increment: 1 } } });
    if (updated.count === 0) throw new DomainHttpException(409, 'CONFLICT', '租客档案版本已变化，请刷新后重试');
    return expectedVersion + 1;
  }
}
