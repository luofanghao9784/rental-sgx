import { createHmac, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { EntrustVerificationStatus, ExternalAccountStatus, ExternalSubjectRoleCode, Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { isMaskedPlaceholder, normalizeContactStorageValue } from '@sgx/domain-rules/masked-placeholder';
import { maskName, maskPhone } from '@sgx/domain-rules/masking';
import { DEFAULT_ACCESS_TTL_SECONDS, DEFAULT_REFRESH_TTL_SECONDS, type InternalActorContext } from '../auth/auth.constants';
import { decryptPii, encryptPii, hashPassword, sha256Hex, signAuthJwt, verifyPassword } from '../auth/auth-crypto';
import { assertCasUpdated, assertExpectedVersion, extractIdempotencyKey, type HeaderContainer, InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  DEFAULT_CAPABILITY_SWITCHES, EXTERNAL_ACCESS_TOKEN_AUDIENCE, EXTERNAL_AUDIT_WRITER_PORT,
  EXTERNAL_CREDENTIAL_VERIFIER_PORT, EXTERNAL_REFRESH_TOKEN_AUDIENCE, type ExternalAuditEvent,
  type ExternalAuditWriterPort, type ExternalCredentialInput, type ExternalCredentialVerifierPort, type UnifiedActorContext,
} from './external-auth.constants';
import { verifyExternalJwt } from './external-auth.guards';

const blindIndex = (v: string) => createHmac('sha256', process.env.AUTH_PII_KEY || 'sgx-dev-internal-pii-aes-256-key!')['update'](normalizeContactStorageValue(v)).digest('hex');
const envBool = (name: string, fallback: boolean) => (process.env[name] === undefined ? fallback : process.env[name] === 'true');
const ttl = (name: string, fallback: number) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback; };
const switches = () => ({ entrustCanViewOriginalDocs: envBool('ENTRUST_CAN_VIEW_ORIGINAL_DOCS', DEFAULT_CAPABILITY_SWITCHES.entrustCanViewOriginalDocs), tenantOnlinePaymentExemptApproval: envBool('TENANT_ONLINE_PAYMENT_EXEMPT_APPROVAL', DEFAULT_CAPABILITY_SWITCHES.tenantOnlinePaymentExemptApproval) });

@Injectable()
export class ExternalAuthService {
  private readonly idempotencyStore = new InMemoryIdempotencyStore();
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Optional() @Inject(EXTERNAL_CREDENTIAL_VERIFIER_PORT) private readonly verifier?: ExternalCredentialVerifierPort,
    @Optional() @Inject(EXTERNAL_AUDIT_WRITER_PORT) private readonly auditWriter?: ExternalAuditWriterPort,
  ) {}

  private withAdvisoryLock<T>(namespace: string, resourceId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, namespace, resourceId); return work(tx); });
  }

  private async writeAudit(tx: Prisma.TransactionClient, ev: ExternalAuditEvent) {
    if (this.auditWriter) return this.auditWriter.record(tx, ev);
    await tx.auditLog.create({
      data: {
        actorType: ev.actor.actorType, actorId: ev.actor.actorId, actorNameMasked: ev.actor.actorNameMasked, actorRolesSnapshot: ev.actor.roles,
        occurredAt: ev.occurredAt, actionCode: ev.actionCode, resourceType: ev.resourceType, resourceId: ev.resourceId,
        beforeSnapshot: ev.beforeSnapshot ?? undefined, afterSnapshot: ev.afterSnapshot ?? undefined,
        amountBefore: null, amountAfter: null, deltaAmount: null, requestId: ev.requestId, idempotencyKey: ev.idempotencyKey,
        outcome: 'SUCCESS', payloadHash: sha256Hex(JSON.stringify(ev)), chainScopeKey: 'EXTERNAL_SUBJECT',
      },
    });
  }

  private buildProfile(s: { id: string; subjectType: ExternalSubjectRoleCode; displayNameCipher: string; phoneCipher: string; tenantProfileId: string | null; projectScopes: { projectId: string }[]; entrustParty: { id: string; oralName: string; agreementPartyName: string; verificationStatus: EntrustVerificationStatus } | null }, sessionId: string) {
    return {
      subjectId: s.id, sessionId, subjectType: s.subjectType, displayName: maskName(decryptPii(s.displayNameCipher)), phoneMasked: maskPhone(decryptPii(s.phoneCipher)),
      accountStatus: 'ACTIVE' as const, projectIds: s.projectScopes.map((p) => p.projectId), tenantProfileId: s.tenantProfileId,
      entrustParty: s.entrustParty ? { id: s.entrustParty.id, oralName: s.entrustParty.oralName, agreementPartyName: s.entrustParty.agreementPartyName, verificationStatus: s.entrustParty.verificationStatus } : null,
      switches: switches(),
    };
  }

  private issuePair(subjectId: string, subjectType: ExternalSubjectRoleCode, sessionId: string, tv: number, nowSec: number) {
    const accessTtl = ttl('EXTERNAL_ACCESS_TTL_SECONDS', DEFAULT_ACCESS_TTL_SECONDS), refreshTtl = ttl('EXTERNAL_REFRESH_TTL_SECONDS', DEFAULT_REFRESH_TTL_SECONDS);
    return {
      accessToken: signAuthJwt({ sub: subjectId, sid: sessionId, actorType: 'EXTERNAL_SUBJECT', subjectType, tv, aud: EXTERNAL_ACCESS_TOKEN_AUDIENCE } as never, nowSec, accessTtl),
      refreshToken: signAuthJwt({ sub: subjectId, sid: sessionId, actorType: 'EXTERNAL_SUBJECT', subjectType, tv, aud: EXTERNAL_REFRESH_TOKEN_AUDIENCE, jti: randomUUID() } as never, nowSec, refreshTtl),
      accessTtl, refreshTtl,
    };
  }

  async login(input: ExternalCredentialInput) {
    const subjectId = this.verifier
      ? (await this.withAdvisoryLock('external_login', input.identifier, (tx) => this.verifier!.verify(tx, input)))?.subjectId
      : await (async () => {
          if (input.credentialType !== 'PASSWORD') throw new DomainHttpException(400, 'VALIDATION_ERROR', '当前环境仅支持 PASSWORD 凭据');
          const acc = await this.prisma.externalSubjectAccount.findUnique({ where: { username: input.identifier } });
          return acc?.passwordHash && verifyPassword(input.secretOrCode, acc.passwordHash) ? acc.id : undefined;
        })();
    if (!subjectId) throw new DomainHttpException(401, 'AUTH_INVALID_CREDENTIALS', '外部账号或凭据无效');
    const subject = await this.prisma.externalSubjectAccount.findUnique({ where: { id: subjectId }, include: { projectScopes: true, entrustParty: true } });
    if (!subject) throw new DomainHttpException(401, 'AUTH_INVALID_CREDENTIALS', '外部账号或凭据无效');
    if (subject.status !== 'ACTIVE') throw new DomainHttpException(401, 'AUTH_ACCOUNT_INACTIVE', '外部账号已停用或注销');
    const now = this.clock.now(), sessionId = randomUUID(), pair = this.issuePair(subject.id, subject.subjectType, sessionId, subject.tokenVersion, Math.floor(now.getTime() / 1000));
    await this.prisma.externalSubjectSession.create({ data: { id: sessionId, subjectId: subject.id, refreshTokenHash: sha256Hex(pair.refreshToken), status: 'ACTIVE', issuedAt: now, expiresAt: new Date(now.getTime() + pair.refreshTtl * 1000) } });
    return { sessionId, accessToken: pair.accessToken, refreshToken: pair.refreshToken, expiresInSeconds: pair.accessTtl, profile: this.buildProfile(subject, sessionId) };
  }

  async refresh(rawRefreshToken: string) {
    const now = this.clock.now(), nowSec = Math.floor(now.getTime() / 1000), claims = verifyExternalJwt(rawRefreshToken, nowSec, EXTERNAL_REFRESH_TOKEN_AUDIENCE), tokenHash = sha256Hex(rawRefreshToken);
    const outcome = await this.withAdvisoryLock('external_session', claims.sid, async (tx) => {
      const session = await tx.externalSubjectSession.findFirst({ where: { id: claims.sid, subjectId: claims.sub }, include: { subject: true } });
      if (!session) return { ok: false as const, code: 'AUTH_UNAUTHORIZED', message: '会话不存在' };
      if (now.getTime() >= session.expiresAt.getTime() || session.status === 'EXPIRED') {
        if (session.status === 'ACTIVE') await tx.externalSubjectSession.updateMany({ where: { id: session.id, status: 'ACTIVE' }, data: { status: 'EXPIRED' } });
        return { ok: false as const, code: 'AUTH_TOKEN_EXPIRED', message: '刷新凭据已过期' };
      }
      if (session.status === 'REVOKED' || session.subject.status !== 'ACTIVE' || session.subject.tokenVersion !== claims.tv) return { ok: false as const, code: 'AUTH_SESSION_REVOKED', message: '会话已失效，请重新登录' };
      if (session.refreshTokenHash !== tokenHash) {
        await tx.externalSubjectSession.updateMany({ where: { id: session.id, status: 'ACTIVE' }, data: { status: 'REVOKED', revokeReason: 'REFRESH_REUSE_DETECTED', revokedAt: now } });
        return { ok: false as const, code: 'AUTH_SESSION_REVOKED', message: '刷新凭据已被重放，会话已撤销' };
      }
      const pair = this.issuePair(session.subject.id, session.subject.subjectType, session.id, session.subject.tokenVersion, nowSec);
      await tx.externalSubjectSession.update({ where: { id: session.id }, data: { previousTokenHash: tokenHash, refreshTokenHash: sha256Hex(pair.refreshToken), lastRefreshedAt: now } });
      return { ok: true as const, accessToken: pair.accessToken, refreshToken: pair.refreshToken, expiresInSeconds: pair.accessTtl };
    });
    if (!outcome.ok) throw new DomainHttpException(401, outcome.code, outcome.message);
    return { accessToken: outcome.accessToken, refreshToken: outcome.refreshToken, expiresInSeconds: outcome.expiresInSeconds };
  }

  async logout(actor: UnifiedActorContext) {
    const now = this.clock.now();
    await this.withAdvisoryLock('external_session', actor.sessionId, async (tx) => {
      await tx.externalSubjectSession.updateMany({ where: { id: actor.sessionId, subjectId: actor.actorId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokeReason: 'LOGOUT', revokedAt: now } });
    });
    return { revoked: true as const, sessionId: actor.sessionId };
  }

  async getMe(actor: UnifiedActorContext) {
    const s = await this.prisma.externalSubjectAccount.findUnique({ where: { id: actor.actorId }, include: { projectScopes: true, entrustParty: true } });
    if (!s || s.status !== 'ACTIVE') throw new DomainHttpException(401, 'AUTH_SESSION_REVOKED', '会话已失效');
    return this.buildProfile(s, actor.sessionId);
  }

  async createSubject(input: { subjectType: ExternalSubjectRoleCode; username?: string; password?: string; displayName: string; phone: string; tenantProfileId?: string; entrustPartyId?: string; projectIds?: string[] }, headers: HeaderContainer, actor: InternalActorContext, requestId = 'req-local') {
    const key = extractIdempotencyKey(headers);
    if (isMaskedPlaceholder(input.displayName) || isMaskedPlaceholder(input.phone, { normalizedPhone: true })) throw new DomainHttpException(400, 'VALIDATION_ERROR', '禁止写入脱敏或掩码占位文本');
    if (input.subjectType === 'TENANT' && !input.tenantProfileId) throw new DomainHttpException(400, 'VALIDATION_ERROR', '租客主体必须绑定 tenantProfileId');
    const phoneBi = blindIndex(input.phone), scope = `ext:create:${input.subjectType}`;
    return this.withAdvisoryLock(input.tenantProfileId ? 'external_subject_tenant' : 'external_subject_create', input.tenantProfileId ?? phoneBi, async (tx) => {
      const hit = await this.idempotencyStore.find<Record<string, unknown>>(scope, key);
      if (hit) return hit.result;
      const dup = await tx.externalSubjectAccount.findFirst({ where: { OR: [...(input.tenantProfileId ? [{ tenantProfileId: input.tenantProfileId }] : []), ...(input.username ? [{ username: input.username }] : []), { subjectType: input.subjectType, phoneBlindIndex: phoneBi }] } });
      if (dup) throw new DomainHttpException(409, 'EXTERNAL_SUBJECT_BINDING_CONFLICT', '外部主体档案或手机号绑定冲突');
      const created = await tx.externalSubjectAccount.create({ data: { subjectType: input.subjectType, username: input.username, passwordHash: input.password ? hashPassword(input.password) : undefined, displayNameCipher: encryptPii(input.displayName), displayNameBlindIndex: blindIndex(input.displayName), phoneCipher: encryptPii(normalizeContactStorageValue(input.phone)), phoneBlindIndex: phoneBi, tenantProfileId: input.tenantProfileId, entrustPartyId: input.entrustPartyId, ...(input.projectIds?.length ? { projectScopes: { create: input.projectIds.map((projectId) => ({ projectId, createdBy: actor.staffId })) } } : {}) } });
      const result = { subjectId: created.id, subjectType: created.subjectType, displayName: maskName(input.displayName), phoneMasked: maskPhone(input.phone), status: created.status, version: created.version };
      await this.writeAudit(tx, { actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId), roles: actor.roles }, occurredAt: this.clock.now(), actionCode: 'external_subject:create', resourceType: 'EXTERNAL_SUBJECT', resourceId: created.id, beforeSnapshot: null, afterSnapshot: result, requestId, idempotencyKey: key });
      await this.idempotencyStore.save({ scope, key, result, createdAtMs: 0 });
      return result;
    });
  }

  async updateSubjectStatus(subjectId: string, input: { status: ExternalAccountStatus; reason: string; expectedVersion: number }, headers: HeaderContainer, actor: InternalActorContext, requestId = 'req-local') {
    const key = extractIdempotencyKey(headers), scope = `ext:status:${subjectId}`, now = this.clock.now();
    return this.withAdvisoryLock('external_subject', subjectId, async (tx) => {
      const hit = await this.idempotencyStore.find<Record<string, unknown>>(scope, key);
      if (hit) return hit.result;
      const cur = await tx.externalSubjectAccount.findUnique({ where: { id: subjectId } });
      if (!cur) throw new DomainHttpException(404, 'NOT_FOUND', '外部主体账号不存在');
      if (cur.status === 'REVOKED') throw new DomainHttpException(409, 'CONFLICT', '已注销外部账号为终态，不可再次流转');
      assertExpectedVersion(input.expectedVersion, cur.version, '外部主体账号');
      const revoking = input.status === 'DISABLED' || input.status === 'REVOKED', nextVer = cur.version + 1;
      assertCasUpdated((await tx.externalSubjectAccount.updateMany({ where: { id: subjectId, version: input.expectedVersion }, data: { status: input.status, version: nextVer, tokenVersion: revoking ? cur.tokenVersion + 1 : cur.tokenVersion, disabledAt: input.status === 'DISABLED' ? now : cur.disabledAt, revokedAt: input.status === 'REVOKED' ? now : cur.revokedAt } })).count, input.expectedVersion, '外部主体账号');
      const revoked = revoking ? await tx.externalSubjectSession.updateMany({ where: { subjectId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokeReason: `SUBJECT_${input.status}`, revokedAt: now } }) : { count: 0 };
      const result = { subjectId, status: input.status, revokedSessionCount: revoked.count, version: nextVer };
      await this.writeAudit(tx, { actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId), roles: actor.roles }, occurredAt: now, actionCode: 'external_subject:status_change', resourceType: 'EXTERNAL_SUBJECT', resourceId: subjectId, beforeSnapshot: { status: cur.status, version: cur.version }, afterSnapshot: result, requestId, idempotencyKey: key });
      await this.idempotencyStore.save({ scope, key, result, createdAtMs: 0 });
      return result;
    });
  }

  async updateProjectScopes(subjectId: string, input: { projectIds: string[]; expectedVersion: number }, headers: HeaderContainer, actor: InternalActorContext, requestId = 'req-local') {
    const key = extractIdempotencyKey(headers), scope = `ext:scopes:${subjectId}`, now = this.clock.now();
    return this.withAdvisoryLock('external_subject', subjectId, async (tx) => {
      const hit = await this.idempotencyStore.find<Record<string, unknown>>(scope, key);
      if (hit) return hit.result;
      const cur = await tx.externalSubjectAccount.findUnique({ where: { id: subjectId }, include: { projectScopes: true } });
      if (!cur) throw new DomainHttpException(404, 'NOT_FOUND', '外部主体账号不存在');
      assertExpectedVersion(input.expectedVersion, cur.version, '外部主体账号');
      const nextVer = cur.version + 1;
      assertCasUpdated((await tx.externalSubjectAccount.updateMany({ where: { id: subjectId, version: input.expectedVersion }, data: { version: nextVer } })).count, input.expectedVersion, '外部主体账号');
      await tx.externalSubjectProjectScope.deleteMany({ where: { subjectId } });
      if (input.projectIds.length) await tx.externalSubjectProjectScope.createMany({ data: input.projectIds.map((projectId) => ({ subjectId, projectId, createdBy: actor.staffId })) });
      const result = { subjectId, projectIds: input.projectIds, version: nextVer };
      await this.writeAudit(tx, { actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId), roles: actor.roles }, occurredAt: now, actionCode: 'external_subject:project_scopes_update', resourceType: 'EXTERNAL_SUBJECT', resourceId: subjectId, beforeSnapshot: { projectIds: cur.projectScopes.map((p) => p.projectId) }, afterSnapshot: result, requestId, idempotencyKey: key });
      await this.idempotencyStore.save({ scope, key, result, createdAtMs: 0 });
      return result;
    });
  }

  async updateEntrustParty(partyId: string, input: { oralName?: string; agreementPartyName?: string; legalName?: string; verificationStatus?: EntrustVerificationStatus; expectedVersion: number }, headers: HeaderContainer, actor: InternalActorContext, requestId = 'req-local') {
    const key = extractIdempotencyKey(headers), scope = `entrust:update:${partyId}`, now = this.clock.now();
    return this.withAdvisoryLock('entrust_party', partyId, async (tx) => {
      const hit = await this.idempotencyStore.find<Record<string, unknown>>(scope, key);
      if (hit) return hit.result;
      const cur = await tx.entrustParty.findUnique({ where: { id: partyId } });
      if (!cur) throw new DomainHttpException(404, 'NOT_FOUND', '委托方主体不存在');
      assertExpectedVersion(input.expectedVersion, cur.version, '委托方主体');
      const nextVer = cur.version + 1;
      assertCasUpdated((await tx.entrustParty.updateMany({ where: { id: partyId, version: input.expectedVersion }, data: { ...(input.oralName !== undefined ? { oralName: input.oralName } : {}), ...(input.agreementPartyName !== undefined ? { agreementPartyName: input.agreementPartyName } : {}), ...(input.legalName !== undefined ? { legalName: input.legalName } : {}), ...(input.verificationStatus !== undefined ? { verificationStatus: input.verificationStatus } : {}), version: nextVer } })).count, input.expectedVersion, '委托方主体');
      const updated = await tx.entrustParty.findUniqueOrThrow({ where: { id: partyId } });
      const result = { id: updated.id, oralName: updated.oralName, agreementPartyName: updated.agreementPartyName, legalName: updated.legalName, verificationStatus: updated.verificationStatus, version: updated.version };
      await this.writeAudit(tx, { actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId), roles: actor.roles }, occurredAt: now, actionCode: 'entrust_party:update', resourceType: 'ENTRUST_PARTY', resourceId: partyId, beforeSnapshot: { oralName: cur.oralName, agreementPartyName: cur.agreementPartyName, verificationStatus: cur.verificationStatus, version: cur.version }, afterSnapshot: result, requestId, idempotencyKey: key });
      await this.idempotencyStore.save({ scope, key, result, createdAtMs: 0 });
      return result;
    });
  }
}
