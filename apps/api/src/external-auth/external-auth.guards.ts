import { createHmac, timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ExternalSubjectRoleCode } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import type { FastifyRequest } from 'fastify';
import { ACCESS_TOKEN_AUDIENCE, ALLOW_REVOKED_SESSION_KEY } from '../auth/auth.constants';
import { verifyAuthJwt } from '../auth/auth-crypto';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { ALLOW_EXTERNAL_ROLES_KEY, EXTERNAL_ACCESS_TOKEN_AUDIENCE, type UnifiedActorContext } from './external-auth.constants';

export type ExternalAuthenticatedRequest = FastifyRequest & { actor?: UnifiedActorContext };
export interface ExternalJwtClaims { sub: string; sid: string; actorType: 'EXTERNAL_SUBJECT'; subjectType: ExternalSubjectRoleCode; tv: number; aud: string; jti?: string; iat: number; exp: number; }
const getJwtSecret = () => process.env.AUTH_JWT_SECRET || 'sgx-dev-internal-auth-jwt-secret-change-me';

export function verifyExternalJwt(token: string, nowSec: number, expectedAud: string, secret = getJwtSecret()): ExternalJwtClaims {
  const parts = token.split('.');
  if (parts.length !== 3) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '无效的认证凭据');
  const [h, p, sig] = parts;
  const expected = createHmac('sha256', secret)['update'](`${h}.${p}`).digest(), actual = Buffer.from(sig, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据签名无效');
  let parsed: ExternalJwtClaims;
  try { parsed = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as ExternalJwtClaims; }
  catch { throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据格式无效'); }
  if (!parsed || typeof parsed.sub !== 'string' || typeof parsed.sid !== 'string' || parsed.actorType !== 'EXTERNAL_SUBJECT' || (parsed.subjectType !== 'CLIENT_READONLY' && parsed.subjectType !== 'TENANT') || parsed.aud !== expectedAud || typeof parsed.tv !== 'number' || typeof parsed.exp !== 'number') {
    console.log('DIAGGUARD', JSON.stringify({ has: !!parsed, sub: typeof parsed?.sub, sid: typeof parsed?.sid, actorType: parsed?.actorType, subjectType: parsed?.subjectType, aud: parsed?.aud, expectedAud, tv: parsed?.tv, tvType: typeof parsed?.tv, exp: parsed?.exp, expType: typeof parsed?.exp }));
    throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据载荷无效');
  }
  if (nowSec >= parsed.exp) throw new DomainHttpException(401, 'AUTH_TOKEN_EXPIRED', '登录凭据已过期');
  return parsed;
}

function extractBearer(req: FastifyRequest): string {
  const h = req.headers.authorization, token = typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
  return token;
}

function peekAud(token: string): string {
  const p = token.split('.')[1];
  if (!p) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '无效的认证凭据');
  try { return (JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as { aud?: string }).aud ?? ''; }
  catch { throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据格式无效'); }
}

async function resolveExternalActor(prisma: PrismaService, token: string, now: Date, allowRevoked: boolean): Promise<UnifiedActorContext> {
  const claims = verifyExternalJwt(token, Math.floor(now.getTime() / 1000), EXTERNAL_ACCESS_TOKEN_AUDIENCE);
  const session = await prisma.externalSubjectSession.findFirst({ where: { id: claims.sid, subjectId: claims.sub }, include: { subject: { include: { projectScopes: true } } } });
  if (!session) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '会话不存在');
  if (now.getTime() >= session.expiresAt.getTime() || session.status === 'EXPIRED') throw new DomainHttpException(401, 'AUTH_TOKEN_EXPIRED', '登录凭据已过期');
  if (!allowRevoked && (session.status !== 'ACTIVE' || session.subject.status !== 'ACTIVE' || session.subject.tokenVersion !== claims.tv)) throw new DomainHttpException(401, 'AUTH_SESSION_REVOKED', '会话已失效，请重新登录');
  return {
    actorType: 'EXTERNAL_SUBJECT', actorId: session.subject.id, sessionId: session.id, roles: [session.subject.subjectType],
    projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: session.subject.projectScopes.map((s) => s.projectId) },
    permissions: [], externalSubjectType: session.subject.subjectType, tenantProfileId: session.subject.tenantProfileId, entrustPartyId: session.subject.entrustPartyId,
  };
}

async function resolveInternalActor(prisma: PrismaService, token: string, now: Date): Promise<UnifiedActorContext> {
  const claims = verifyAuthJwt(token, Math.floor(now.getTime() / 1000), ACCESS_TOKEN_AUDIENCE);
  const session = await prisma.staffSession.findFirst({ where: { id: claims.sid, staffId: claims.sub }, include: { staff: { include: { roleBindings: true, projectScopes: true } } } });
  if (!session) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '会话不存在');
  if (now.getTime() >= session.expiresAt.getTime() || session.status === 'EXPIRED') throw new DomainHttpException(401, 'AUTH_TOKEN_EXPIRED', '登录凭据已过期');
  if (session.status !== 'ACTIVE' || session.staff.status !== 'ACTIVE' || session.staff.tokenVersion !== claims.tv) throw new DomainHttpException(401, 'AUTH_SESSION_REVOKED', '会话已失效，请重新登录');
  return {
    actorType: 'INTERNAL_STAFF', actorId: session.staff.id, staffId: session.staff.id, sessionId: session.id,
    roles: session.staff.roleBindings.map((r) => r.roleCode),
    projectScope: { mode: session.staff.dataScopeMode, projectIds: session.staff.projectScopes.map((p) => p.projectId) }, permissions: [],
  };
}

@Injectable()
export class ExternalAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService, @Inject(CLOCK_PORT) private readonly clock: ClockPort) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ExternalAuthenticatedRequest>();
    const allowRevoked = !!this.reflector.getAllAndOverride<boolean>(ALLOW_REVOKED_SESSION_KEY, [context.getHandler(), context.getClass()]);
    const actor = await resolveExternalActor(this.prisma, extractBearer(req), this.clock.now(), allowRevoked);
    const allowedRoles = this.reflector.getAllAndOverride<ExternalSubjectRoleCode[]>(ALLOW_EXTERNAL_ROLES_KEY, [context.getHandler(), context.getClass()]);
    if (allowedRoles?.length && (!actor.externalSubjectType || !allowedRoles.includes(actor.externalSubjectType))) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前外部主体无权执行该操作');
    req.actor = actor;
    return true;
  }
}

@Injectable()
export class SharedStaffAndEntrustAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, @Inject(CLOCK_PORT) private readonly clock: ClockPort) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ExternalAuthenticatedRequest>(), token = extractBearer(req), aud = peekAud(token), now = this.clock.now();
    if (aud === ACCESS_TOKEN_AUDIENCE) { req.actor = await resolveInternalActor(this.prisma, token, now); return true; }
    if (aud === EXTERNAL_ACCESS_TOKEN_AUDIENCE) {
      const actor = await resolveExternalActor(this.prisma, token, now, false);
      if (actor.externalSubjectType !== 'CLIENT_READONLY') throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '仅内部员工与委托方只读主体可访问');
      req.actor = actor; return true;
    }
    throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据受众无效');
  }
}

@Injectable()
export class SharedPropertyReadAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, @Inject(CLOCK_PORT) private readonly clock: ClockPort) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ExternalAuthenticatedRequest>(), token = extractBearer(req), aud = peekAud(token), now = this.clock.now();
    if (aud === ACCESS_TOKEN_AUDIENCE) { req.actor = await resolveInternalActor(this.prisma, token, now); return true; }
    if (aud === EXTERNAL_ACCESS_TOKEN_AUDIENCE) { req.actor = await resolveExternalActor(this.prisma, token, now, false); return true; }
    throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据受众无效');
  }
}
