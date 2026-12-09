import { SetMetadata } from '@nestjs/common';
import type { DataScopeMode, InternalRoleCode } from '@prisma/client';

export const IS_PUBLIC_KEY = 'sgx:auth:isPublic';
export const ALLOW_REVOKED_SESSION_KEY = 'sgx:auth:allowRevokedSession';
export const ALLOW_PASSWORD_CHANGE_REQUIRED_KEY = 'sgx:auth:allowPasswordChangeRequired';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const AllowRevokedSession = () => SetMetadata(ALLOW_REVOKED_SESSION_KEY, true);
/** 强制改密期间仍放行的路由（me/logout/change-password）；其余业务路由返回 403 AUTH_PASSWORD_CHANGE_REQUIRED。 */
export const AllowPasswordChangeRequired = () => SetMetadata(ALLOW_PASSWORD_CHANGE_REQUIRED_KEY, true);
export const ACCESS_TOKEN_AUDIENCE = 'sgx-internal-api';
export const REFRESH_TOKEN_AUDIENCE = 'sgx-internal-refresh';
export const DEFAULT_ACCESS_TTL_SECONDS = 900;
export const DEFAULT_REFRESH_TTL_SECONDS = 7 * 24 * 3600;

export interface ProjectDataScope { mode: DataScopeMode; projectIds: string[]; }
export interface InternalActorContext { actorType: 'INTERNAL_STAFF'; staffId: string; sessionId: string; roles: InternalRoleCode[]; projectScope: ProjectDataScope; permissions: string[]; }
export interface AuthProfilePayload { memberId: string; sessionId: string; displayName: string; accountStatus: 'ACTIVE'; roles: InternalRoleCode[]; projectId: string | null; projectName: string | null; projectScope: ProjectDataScope; permissions: string[]; mustChangePassword: boolean; }
