import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { DataScopeMode, InternalRoleCode, Prisma, StaffAccountStatus } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { PII_CRYPTO_PORT, encryptPiiWithBlindIndex, type PiiCryptoPort } from '@sgx/domain-rules/masking-guard';
import { maskName, maskPhone } from '@sgx/domain-rules/masking';
import { AuditLogWriter, type AuditActorSnapshot } from '../audit/audit-log.writer';
import { InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL, type HeaderContainer, extractIdempotencyKey } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { decryptPii, hashPassword, sha256Hex, signAuthJwt, verifyAuthJwt, verifyPassword } from './auth-crypto';
import { ACCESS_TOKEN_AUDIENCE, type AuthProfilePayload, DEFAULT_ACCESS_TTL_SECONDS, DEFAULT_REFRESH_TTL_SECONDS, type InternalActorContext, type ProjectDataScope, REFRESH_TOKEN_AUDIENCE } from './auth.constants';
import { permissionsForRoles } from './permission-matrix';
import { assertStaffPassword } from './staff-password-policy';

const ttl = (name: string, fallback: number) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback; };

/** 员工角色/项目范围分配后的脱敏摘要（P-01 §6.2）。 */
export interface StaffAccessSummary { staffId: string; displayName: string; accountStatus: StaffAccountStatus; roles: InternalRoleCode[]; projectScope: ProjectDataScope; version: number; }

/** 建档/列表/状态变更返回的脱敏员工摘要（P-01 §6.2；绝不包含密码哈希、密文或盲索引）。 */
export interface StaffSummary { staffId: string; username: string; displayName: string; phone: string; accountStatus: StaffAccountStatus; roles: InternalRoleCode[]; projectScope: ProjectDataScope; version: number; }

@Injectable()
export class AuthService {
  private readonly idempotencyStore = new InMemoryIdempotencyStore();
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    private readonly auditWriter: AuditLogWriter,
    @Inject(PII_CRYPTO_PORT) private readonly piiCrypto: PiiCryptoPort,
  ) {}

  private withAdvisoryLock<T>(namespace: string, resourceId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, namespace, resourceId); return work(tx); });
  }

  private buildProfile(staff: { id: string; nameCipher: string; dataScopeMode: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS'; mustChangePassword: boolean; roleBindings: { roleCode: 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER' }[]; projectScopes: { projectId: string }[] }, sessionId: string): AuthProfilePayload {
    const projectIds = staff.projectScopes.map((p) => p.projectId), roles = staff.roleBindings.map((r) => r.roleCode);
    return { memberId: staff.id, sessionId, displayName: maskName(decryptPii(staff.nameCipher)), accountStatus: 'ACTIVE', roles, projectId: projectIds[0] ?? null, projectName: null, projectScope: { mode: staff.dataScopeMode, projectIds }, permissions: permissionsForRoles(roles), mustChangePassword: staff.mustChangePassword };
  }

  private issueTokenPair(staffId: string, sessionId: string, tokenVersion: number, nowSec: number) {
    const accessTtl = ttl('AUTH_ACCESS_TTL_SECONDS', DEFAULT_ACCESS_TTL_SECONDS), refreshTtl = ttl('AUTH_REFRESH_TTL_SECONDS', DEFAULT_REFRESH_TTL_SECONDS);
    return {
      accessToken: signAuthJwt({ sub: staffId, sid: sessionId, actorType: 'INTERNAL_STAFF', tv: tokenVersion, aud: ACCESS_TOKEN_AUDIENCE }, nowSec, accessTtl),
      refreshToken: signAuthJwt({ sub: staffId, sid: sessionId, actorType: 'INTERNAL_STAFF', tv: tokenVersion, aud: REFRESH_TOKEN_AUDIENCE, jti: randomUUID() }, nowSec, refreshTtl),
      accessTtl, refreshTtl,
    };
  }

  async login(username: string, password: string) {
    const staff = await this.prisma.staffAccount.findUnique({ where: { username }, include: { roleBindings: true, projectScopes: true } });
    if (!staff || !verifyPassword(password, staff.passwordHash)) throw new DomainHttpException(401, 'AUTH_INVALID_CREDENTIALS', '账号或密码错误');
    if (staff.status !== 'ACTIVE') throw new DomainHttpException(401, 'AUTH_ACCOUNT_INACTIVE', '账号已停用或离职');
    const now = this.clock.now(), sessionId = randomUUID();
    const { accessToken, refreshToken, accessTtl, refreshTtl } = this.issueTokenPair(staff.id, sessionId, staff.tokenVersion, Math.floor(now.getTime() / 1000));
    await this.prisma.staffSession.create({ data: { id: sessionId, staffId: staff.id, refreshTokenHash: sha256Hex(refreshToken), status: 'ACTIVE', issuedAt: now, expiresAt: new Date(now.getTime() + refreshTtl * 1000) } });
    return { sessionId, accessToken, refreshToken, expiresInSeconds: accessTtl, mustChangePassword: staff.mustChangePassword, profile: this.buildProfile(staff, sessionId) };
  }

  async refresh(rawRefreshToken: string) {
    const now = this.clock.now(), nowSec = Math.floor(now.getTime() / 1000);
    const claims = verifyAuthJwt(rawRefreshToken, nowSec, REFRESH_TOKEN_AUDIENCE), tokenHash = sha256Hex(rawRefreshToken);
    const outcome = await this.withAdvisoryLock('staff_session', claims.sid, async (tx) => {
      const session = await tx.staffSession.findFirst({ where: { id: claims.sid, staffId: claims.sub }, include: { staff: true } });
      if (!session) return { ok: false as const, code: 'AUTH_UNAUTHORIZED', message: '会话不存在' };
      if (now.getTime() >= session.expiresAt.getTime() || session.status === 'EXPIRED') {
        if (session.status === 'ACTIVE') await tx.staffSession.updateMany({ where: { id: session.id, status: 'ACTIVE' }, data: { status: 'EXPIRED' } });
        return { ok: false as const, code: 'AUTH_TOKEN_EXPIRED', message: '刷新凭据已过期' };
      }
      if (session.status === 'REVOKED' || session.staff.status !== 'ACTIVE' || session.staff.tokenVersion !== claims.tv) return { ok: false as const, code: 'AUTH_SESSION_REVOKED', message: '会话已失效，请重新登录' };
      if (session.refreshTokenHash !== tokenHash) {
        await tx.staffSession.updateMany({ where: { id: session.id, status: 'ACTIVE' }, data: { status: 'REVOKED', revokeReason: 'REFRESH_REUSE_DETECTED', revokedAt: now } });
        return { ok: false as const, code: 'AUTH_SESSION_REVOKED', message: '刷新凭据已被重放，会话已撤销' };
      }
      const { accessToken, refreshToken, accessTtl } = this.issueTokenPair(session.staff.id, session.id, session.staff.tokenVersion, nowSec);
      await tx.staffSession.update({ where: { id: session.id }, data: { previousTokenHash: tokenHash, refreshTokenHash: sha256Hex(refreshToken), lastRefreshedAt: now } });
      return { ok: true as const, accessToken, refreshToken, expiresInSeconds: accessTtl };
    });
    if (!outcome.ok) throw new DomainHttpException(401, outcome.code, outcome.message);
    return { accessToken: outcome.accessToken, refreshToken: outcome.refreshToken, expiresInSeconds: outcome.expiresInSeconds };
  }

  async logout(actor: InternalActorContext) {
    const now = this.clock.now();
    await this.withAdvisoryLock('staff_session', actor.sessionId, async (tx) => {
      await tx.staffSession.updateMany({ where: { id: actor.sessionId, staffId: actor.staffId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokeReason: 'LOGOUT', revokedAt: now } });
    });
    return { revoked: true as const, sessionId: actor.sessionId };
  }

  async getMe(actor: InternalActorContext): Promise<AuthProfilePayload> {
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: actor.staffId }, include: { roleBindings: true, projectScopes: true } });
    if (!staff || staff.status !== 'ACTIVE') throw new DomainHttpException(401, 'AUTH_SESSION_REVOKED', '会话已失效');
    return this.buildProfile(staff, actor.sessionId);
  }

  /**
   * 自助修改密码（P-01 §4/§6.2/AC-8）：先校验当前密码与新密码策略，再在 advisory lock 事务内
   * version CAS 更新密码并清除强制改密标记；同事务撤销该员工全部 `ACTIVE` 会话（`PASSWORD_CHANGED`）
   * 并以新令牌对重建会话，写 `auth:password_change` 审计。响应即新会话，无需重新登录。
   */
  async changePassword(actor: InternalActorContext, input: { currentPassword: string; newPassword: string }, requestId: string): Promise<{ sessionId: string; accessToken: string; refreshToken: string; expiresInSeconds: number; mustChangePassword: false; profile: AuthProfilePayload }> {
    const now = this.clock.now(), nowSec = Math.floor(now.getTime() / 1000);
    return this.withAdvisoryLock('staff_account', actor.staffId, async (tx) => {
      const staff = await tx.staffAccount.findUnique({ where: { id: actor.staffId }, include: { roleBindings: true, projectScopes: true } });
      if (!staff || staff.status !== 'ACTIVE') throw new DomainHttpException(401, 'AUTH_SESSION_REVOKED', '会话已失效，请重新登录');
      if (!verifyPassword(input.currentPassword, staff.passwordHash)) throw new DomainHttpException(400, 'AUTH_CURRENT_PASSWORD_INVALID', '当前密码不正确');
      assertStaffPassword(input.newPassword, { username: staff.username, name: decryptPii(staff.nameCipher) });
      if (verifyPassword(input.newPassword, staff.passwordHash)) throw new DomainHttpException(400, 'VALIDATION_ERROR', '新密码不得与当前密码相同', [{ field: 'newPassword' }]);
      const nextVersion = staff.version + 1, nextTokenVersion = staff.tokenVersion + 1;
      const updated = await tx.staffAccount.updateMany({ where: { id: staff.id, version: staff.version, tokenVersion: staff.tokenVersion }, data: { passwordHash: hashPassword(input.newPassword), mustChangePassword: false, tokenVersion: nextTokenVersion, version: nextVersion } });
      if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '账号状态已变更，请重新登录后重试');
      const revoked = await tx.staffSession.updateMany({ where: { staffId: staff.id, status: 'ACTIVE' }, data: { status: 'REVOKED', revokeReason: 'PASSWORD_CHANGED', revokedAt: now } });
      const sessionId = randomUUID();
      const { accessToken, refreshToken, accessTtl, refreshTtl } = this.issueTokenPair(staff.id, sessionId, nextTokenVersion, nowSec);
      await tx.staffSession.create({ data: { id: sessionId, staffId: staff.id, refreshTokenHash: sha256Hex(refreshToken), status: 'ACTIVE', issuedAt: now, expiresAt: new Date(now.getTime() + refreshTtl * 1000) } });
      await this.auditWriter.record(tx, {
        actor: await this.auditActorSnapshot(tx, actor),
        actionCode: 'auth:password_change',
        resourceType: 'STAFF_ACCOUNT',
        resourceId: staff.id,
        projectId: null,
        // 快照用 `mustChangePending` 而非 `mustChangePassword`：审计脱敏会按 `password` 后缀剥离凭据类键（P-03 §4.4），
        // 直接写字段名会被 fail-closed 滤掉、丢失本次改密前后状态，故用语义等价且不命中凭据规则的键名。
        beforeSnapshot: { version: staff.version, tokenVersion: staff.tokenVersion, mustChangePending: staff.mustChangePassword },
        afterSnapshot: { version: nextVersion, tokenVersion: nextTokenVersion, mustChangePending: false, revokedSessionCount: revoked.count },
        requestId,
        outcome: 'SUCCESS',
      });
      return { sessionId, accessToken, refreshToken, expiresInSeconds: accessTtl, mustChangePassword: false as const, profile: this.buildProfile({ ...staff, mustChangePassword: false }, sessionId) };
    });
  }

  private staffAccessSummary(staff: { id: string; nameCipher: string; status: StaffAccountStatus }, roles: InternalRoleCode[], projectScope: ProjectDataScope, version: number): StaffAccessSummary {
    return { staffId: staff.id, displayName: maskName(decryptPii(staff.nameCipher)), accountStatus: staff.status, roles, projectScope, version };
  }

  /** 替换员工角色绑定（P-01 §6.2）：同一事务内 advisory lock + version CAS，幂等键重放返回首次结果。 */
  async updateStaffRoles(staffId: string, input: { roleCodes: InternalRoleCode[]; expectedVersion: number }, headers: HeaderContainer, operatorId: string): Promise<StaffAccessSummary> {
    const idempotencyKey = extractIdempotencyKey(headers), scope = `staff:roles:${staffId}`;
    return this.withAdvisoryLock('staff_account', staffId, async (tx) => {
      const existing = await this.idempotencyStore.find<StaffAccessSummary>(scope, idempotencyKey);
      if (existing) return existing.result;
      const staff = await tx.staffAccount.findUnique({ where: { id: staffId } });
      if (!staff) throw new DomainHttpException(404, 'NOT_FOUND', '员工账号不存在');
      if (staff.status === 'RESIGNED') throw new DomainHttpException(409, 'CONFLICT', '已离职员工账号为终态，不可调整角色');
      if (staff.version !== input.expectedVersion) throw new DomainHttpException(409, 'CONFLICT', '员工账号版本冲突，请刷新后重试');
      const roleCodes = [...new Set(input.roleCodes)], nextVersion = staff.version + 1;
      const updated = await tx.staffAccount.updateMany({ where: { id: staffId, version: input.expectedVersion }, data: { version: nextVersion } });
      if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '员工账号版本冲突，请刷新后重试');
      await tx.staffRoleBinding.deleteMany({ where: { staffId } });
      if (roleCodes.length > 0) await tx.staffRoleBinding.createMany({ data: roleCodes.map((roleCode) => ({ staffId, roleCode, createdBy: operatorId })) });
      const projectIds = (await tx.staffProjectScope.findMany({ where: { staffId }, select: { projectId: true } })).map((p) => p.projectId);
      const result = this.staffAccessSummary(staff, roleCodes, { mode: staff.dataScopeMode, projectIds }, nextVersion);
      await this.idempotencyStore.save({ scope, key: idempotencyKey, result, createdAtMs: 0 });
      return result;
    });
  }

  /** 替换员工项目数据范围（P-01 §6.2/§3.2）：默认 ASSIGNED_PROJECTS，空 projectIds 即零权限。 */
  async updateStaffProjectScopes(staffId: string, input: { mode: DataScopeMode; projectIds: string[]; expectedVersion: number }, headers: HeaderContainer, operatorId: string): Promise<StaffAccessSummary> {
    const idempotencyKey = extractIdempotencyKey(headers), scope = `staff:scopes:${staffId}`;
    return this.withAdvisoryLock('staff_account', staffId, async (tx) => {
      const existing = await this.idempotencyStore.find<StaffAccessSummary>(scope, idempotencyKey);
      if (existing) return existing.result;
      const staff = await tx.staffAccount.findUnique({ where: { id: staffId } });
      if (!staff) throw new DomainHttpException(404, 'NOT_FOUND', '员工账号不存在');
      if (staff.status === 'RESIGNED') throw new DomainHttpException(409, 'CONFLICT', '已离职员工账号为终态，不可调整数据范围');
      if (staff.version !== input.expectedVersion) throw new DomainHttpException(409, 'CONFLICT', '员工账号版本冲突，请刷新后重试');
      const projectIds = [...new Set(input.projectIds)], nextVersion = staff.version + 1;
      const updated = await tx.staffAccount.updateMany({ where: { id: staffId, version: input.expectedVersion }, data: { dataScopeMode: input.mode, version: nextVersion } });
      if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '员工账号版本冲突，请刷新后重试');
      await tx.staffProjectScope.deleteMany({ where: { staffId } });
      if (projectIds.length > 0) await tx.staffProjectScope.createMany({ data: projectIds.map((projectId) => ({ staffId, projectId, createdBy: operatorId })) });
      const roles = (await tx.staffRoleBinding.findMany({ where: { staffId }, select: { roleCode: true } })).map((r) => r.roleCode);
      const result = this.staffAccessSummary(staff, roles, { mode: input.mode, projectIds }, nextVersion);
      await this.idempotencyStore.save({ scope, key: idempotencyKey, result, createdAtMs: 0 });
      return result;
    });
  }

  async updateStaffStatus(staffId: string, input: { status: StaffAccountStatus; reason: string; expectedVersion: number }, headers: HeaderContainer) {
    const idempotencyKey = extractIdempotencyKey(headers), scope = `staff:status:${staffId}`, now = this.clock.now();
    return this.withAdvisoryLock('staff_account', staffId, async (tx) => {
      const existing = await this.idempotencyStore.find<{ staffId: string; status: StaffAccountStatus; revokedSessionCount: number; version: number }>(scope, idempotencyKey);
      if (existing) return existing.result;
      const staff = await tx.staffAccount.findUnique({ where: { id: staffId } });
      if (!staff) throw new DomainHttpException(404, 'NOT_FOUND', '员工账号不存在');
      if (staff.status === 'RESIGNED') throw new DomainHttpException(409, 'CONFLICT', '已离职员工账号为终态，不可再次流转');
      if (staff.version !== input.expectedVersion) throw new DomainHttpException(409, 'CONFLICT', '员工账号版本冲突，请刷新后重试');
      const revoking = input.status === 'DISABLED' || input.status === 'RESIGNED', nextVersion = staff.version + 1;
      const updated = await tx.staffAccount.updateMany({ where: { id: staffId, version: input.expectedVersion }, data: { status: input.status, version: nextVersion, tokenVersion: revoking ? staff.tokenVersion + 1 : staff.tokenVersion, disabledAt: input.status === 'DISABLED' ? now : staff.disabledAt, resignedAt: input.status === 'RESIGNED' ? now : staff.resignedAt } });
      if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '员工账号版本冲突，请刷新后重试');
      const revoked = revoking ? await tx.staffSession.updateMany({ where: { staffId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokeReason: input.status === 'DISABLED' ? 'STAFF_DISABLED' : 'STAFF_RESIGNED', revokedAt: now } }) : { count: 0 };
      const result = { staffId, status: input.status, revokedSessionCount: revoked.count, version: nextVersion };
      await this.idempotencyStore.save({ scope, key: idempotencyKey, result, createdAtMs: 0 });
      return result;
    });
  }

  private async auditActorSnapshot(tx: Prisma.TransactionClient, actor: InternalActorContext): Promise<AuditActorSnapshot> {
    const operator = await tx.staffAccount.findUnique({ where: { id: actor.staffId }, select: { nameCipher: true } });
    return { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: operator ? decryptPii(operator.nameCipher) : '', actorRoles: actor.roles };
  }

  private staffSummary(staff: { id: string; username: string; nameCipher: string; phoneCipher: string; status: StaffAccountStatus; dataScopeMode: DataScopeMode }, roles: InternalRoleCode[], projectScope: ProjectDataScope, version: number): StaffSummary {
    return { staffId: staff.id, username: staff.username, displayName: maskName(decryptPii(staff.nameCipher)), phone: maskPhone(decryptPii(staff.phoneCipher)), accountStatus: staff.status, roles, projectScope, version };
  }

  /**
   * 管理员建档（P-01 §6.2 / AC-7）：advisory lock + 唯一约束兜底；姓名/手机号经 `encryptPiiWithBlindIndex`
   * 加密并写盲索引；同一事务写 `staff:create` 审计。返回脱敏摘要（version 固定为 0）。
   */
  async createStaff(input: { username: string; name: string; phone: string; initialPassword: string; roleCodes: InternalRoleCode[]; dataScopeMode?: DataScopeMode; projectIds?: string[] }, headers: HeaderContainer, actor: InternalActorContext, requestId: string): Promise<StaffSummary> {
    const idempotencyKey = extractIdempotencyKey(headers), username = input.username, scope = `staff:create:${username}`;
    const roleCodes = [...new Set(input.roleCodes)], projectIds = [...new Set(input.projectIds ?? [])], dataScopeMode = input.dataScopeMode ?? 'ASSIGNED_PROJECTS';
    assertStaffPassword(input.initialPassword, { username, name: input.name });
    return this.withAdvisoryLock('staff_account', `create:${username}`, async (tx) => {
      const existing = await this.idempotencyStore.find<StaffSummary>(scope, idempotencyKey);
      if (existing) return existing.result;
      if (await tx.staffAccount.findUnique({ where: { username } })) throw new DomainHttpException(409, 'CONFLICT', '用户名已存在');
      const name = await encryptPiiWithBlindIndex(this.piiCrypto, input.name, { field: 'name' });
      const phone = await encryptPiiWithBlindIndex(this.piiCrypto, input.phone, { field: 'phone' });
      if (await tx.staffAccount.findUnique({ where: { phoneBlindIndex: phone.blindIndex } })) throw new DomainHttpException(409, 'CONFLICT', '手机号已存在');
      if (projectIds.length > 0) {
        const existingProjects = await tx.project.count({ where: { id: { in: projectIds } } });
        if (existingProjects !== projectIds.length) throw new DomainHttpException(400, 'VALIDATION_ERROR', '项目范围包含不存在的项目', [{ field: 'projectIds' }]);
      }
      const created = await tx.staffAccount.create({ data: {
        username,
        passwordHash: hashPassword(input.initialPassword),
        nameCipher: name.ciphertext,
        nameBlindIndex: name.blindIndex,
        phoneCipher: phone.ciphertext,
        phoneBlindIndex: phone.blindIndex,
        status: 'ACTIVE',
        dataScopeMode,
        mustChangePassword: true,
        roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: actor.staffId })) },
        ...(projectIds.length > 0 ? { projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: actor.staffId })) } } : {}),
      } });
      const result = this.staffSummary(created, roleCodes, { mode: dataScopeMode, projectIds }, created.version);
      await this.auditWriter.record(tx, {
        actor: await this.auditActorSnapshot(tx, actor),
        actionCode: 'staff:create',
        resourceType: 'STAFF_ACCOUNT',
        resourceId: created.id,
        projectId: null,
        beforeSnapshot: null,
        afterSnapshot: { username, displayName: result.displayName, phone: result.phone, roles: roleCodes, dataScopeMode, projectIds, status: 'ACTIVE', version: 0 },
        requestId,
        idempotencyKey,
        outcome: 'SUCCESS',
      });
      await this.idempotencyStore.save({ scope, key: idempotencyKey, result, createdAtMs: 0 });
      return result;
    });
  }

  /** 管理员查看脱敏员工列表（P-01 §6.2）：按 createdAt 倒序；绝不返回密码哈希、密文或盲索引。 */
  async listStaff(query: { page: number; pageSize: number; status?: StaffAccountStatus }): Promise<{ items: StaffSummary[]; total: number; page: number; pageSize: number }> {
    const where: Prisma.StaffAccountWhereInput = query.status ? { status: query.status } : {};
    const [staff, total] = await Promise.all([
      this.prisma.staffAccount.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (query.page - 1) * query.pageSize, take: query.pageSize, include: { roleBindings: true, projectScopes: true } }),
      this.prisma.staffAccount.count({ where }),
    ]);
    const items = staff.map((item) => this.staffSummary(item, item.roleBindings.map((binding) => binding.roleCode), { mode: item.dataScopeMode, projectIds: item.projectScopes.map((projectScope) => projectScope.projectId) }, item.version));
    return { items, total, page: query.page, pageSize: query.pageSize };
  }

  /**
   * 管理员重置密码（P-01 §6.2）：`RESIGNED` 不可重置（409）；同事务更新 scrypt 哈希、`tokenVersion + 1`、
   * 撤销全部 `ACTIVE` 会话（`revokeReason = 'PASSWORD_RESET'`）、`version + 1` 并写 `staff:password_reset` 审计。
   */
  async resetStaffPassword(staffId: string, input: { newPassword: string; expectedVersion: number }, headers: HeaderContainer, actor: InternalActorContext, requestId: string): Promise<{ staffId: string; version: number; revokedSessionCount: number }> {
    const idempotencyKey = extractIdempotencyKey(headers), scope = `staff:password:${staffId}`, now = this.clock.now();
    return this.withAdvisoryLock('staff_account', staffId, async (tx) => {
      const existing = await this.idempotencyStore.find<{ staffId: string; version: number; revokedSessionCount: number }>(scope, idempotencyKey);
      if (existing) return existing.result;
      const staff = await tx.staffAccount.findUnique({ where: { id: staffId } });
      if (!staff) throw new DomainHttpException(404, 'NOT_FOUND', '员工账号不存在');
      if (staff.status === 'RESIGNED') throw new DomainHttpException(409, 'CONFLICT', '已离职员工账号为终态，不可重置密码');
      if (staff.version !== input.expectedVersion) throw new DomainHttpException(409, 'CONFLICT', '员工账号版本冲突，请刷新后重试');
      assertStaffPassword(input.newPassword, { username: staff.username, name: decryptPii(staff.nameCipher) });
      const nextVersion = staff.version + 1, nextTokenVersion = staff.tokenVersion + 1;
      const updated = await tx.staffAccount.updateMany({ where: { id: staffId, version: input.expectedVersion }, data: { passwordHash: hashPassword(input.newPassword), tokenVersion: nextTokenVersion, version: nextVersion, mustChangePassword: true } });
      if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '员工账号版本冲突，请刷新后重试');
      const revoked = await tx.staffSession.updateMany({ where: { staffId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokeReason: 'PASSWORD_RESET', revokedAt: now } });
      const result = { staffId, version: nextVersion, revokedSessionCount: revoked.count };
      await this.auditWriter.record(tx, {
        actor: await this.auditActorSnapshot(tx, actor),
        actionCode: 'staff:password_reset',
        resourceType: 'STAFF_ACCOUNT',
        resourceId: staffId,
        projectId: null,
        beforeSnapshot: { version: staff.version, tokenVersion: staff.tokenVersion },
        afterSnapshot: { version: nextVersion, tokenVersion: nextTokenVersion, revokedSessionCount: revoked.count },
        requestId,
        idempotencyKey,
        outcome: 'SUCCESS',
      });
      await this.idempotencyStore.save({ scope, key: idempotencyKey, result, createdAtMs: 0 });
      return result;
    });
  }
}
