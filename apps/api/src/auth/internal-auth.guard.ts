import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import type { FastifyRequest } from 'fastify';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { verifyAuthJwt } from './auth-crypto';
import { ACCESS_TOKEN_AUDIENCE, ALLOW_REVOKED_SESSION_KEY, IS_PUBLIC_KEY, type InternalActorContext } from './auth.constants';
import { permissionsForRoles } from './permission-matrix';

export type AuthenticatedRequest = FastifyRequest & { actor?: InternalActorContext };

@Injectable()
export class InternalAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService, @Inject(CLOCK_PORT) private readonly clock: ClockPort) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (isPublic || (req.url || '').split('?')[0] === '/api/v1/health') return true;
    const authHeader = req.headers.authorization;
    const token = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
    const now = this.clock.now();
    const claims = verifyAuthJwt(token, Math.floor(now.getTime() / 1000), ACCESS_TOKEN_AUDIENCE);
    const session = await this.prisma.staffSession.findFirst({ where: { id: claims.sid, staffId: claims.sub }, include: { staff: { include: { roleBindings: true, projectScopes: true } } } });
    if (!session) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '会话不存在');
    if (now.getTime() >= session.expiresAt.getTime() || session.status === 'EXPIRED') throw new DomainHttpException(401, 'AUTH_TOKEN_EXPIRED', '登录凭据已过期');
    const allowRevoked = this.reflector.getAllAndOverride<boolean>(ALLOW_REVOKED_SESSION_KEY, [context.getHandler(), context.getClass()]);
    if (!allowRevoked && (session.status !== 'ACTIVE' || session.staff.status !== 'ACTIVE' || session.staff.tokenVersion !== claims.tv)) {
      throw new DomainHttpException(401, 'AUTH_SESSION_REVOKED', '会话已失效，请重新登录');
    }
    const roles = session.staff.roleBindings.map((r) => r.roleCode);
    req.actor = {
      actorType: 'INTERNAL_STAFF', staffId: session.staff.id, sessionId: session.id, roles,
      projectScope: { mode: session.staff.dataScopeMode, projectIds: session.staff.projectScopes.map((p) => p.projectId) },
      permissions: permissionsForRoles(roles),
    };
    return true;
  }
}
