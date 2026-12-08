import { SetMetadata } from '@nestjs/common';
import type { ExternalSubjectRoleCode, Prisma } from '@prisma/client';
import type { ProjectDataScope } from '../auth/auth.constants';

export const EXTERNAL_ACCESS_TOKEN_AUDIENCE = 'sgx-external-api';
export const EXTERNAL_REFRESH_TOKEN_AUDIENCE = 'sgx-external-refresh';
export const ALLOW_EXTERNAL_ROLES_KEY = 'sgx:externalAuth:allowRoles';
export const AllowExternalRoles = (...roles: ExternalSubjectRoleCode[]) => SetMetadata(ALLOW_EXTERNAL_ROLES_KEY, roles);
export const EXTERNAL_CREDENTIAL_VERIFIER_PORT = Symbol('EXTERNAL_CREDENTIAL_VERIFIER_PORT');
export const EXTERNAL_AUDIT_WRITER_PORT = Symbol('EXTERNAL_AUDIT_WRITER_PORT');
export const DEFAULT_CAPABILITY_SWITCHES = { entrustCanViewOriginalDocs: false, tenantOnlinePaymentExemptApproval: true } as const;

export interface ExternalCapabilitySwitches { entrustCanViewOriginalDocs: boolean; tenantOnlinePaymentExemptApproval: boolean; }
export interface UnifiedActorContext {
  actorType: 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT'; actorId: string; staffId?: string; sessionId: string;
  roles: string[]; projectScope: ProjectDataScope; permissions: string[];
  externalSubjectType?: ExternalSubjectRoleCode; tenantProfileId?: string | null; entrustPartyId?: string | null;
}
export interface ExternalCredentialInput { credentialType: 'PASSWORD' | 'WECHAT_CODE' | 'SMS_CODE'; identifier: string; secretOrCode: string; }
export interface ExternalCredentialVerifierPort { verify(tx: Prisma.TransactionClient, input: ExternalCredentialInput): Promise<{ subjectId: string } | null>; }
export interface ExternalAuditEvent {
  actor: { actorType: 'INTERNAL_STAFF' | 'SYSTEM'; actorId: string; actorNameMasked: string; roles: string[] };
  occurredAt: Date; actionCode: string; resourceType: 'EXTERNAL_SUBJECT' | 'ENTRUST_PARTY'; resourceId: string;
  beforeSnapshot: Prisma.InputJsonValue | null; afterSnapshot: Prisma.InputJsonValue | null; requestId: string; idempotencyKey?: string;
}
export interface ExternalAuditWriterPort { record(tx: Prisma.TransactionClient, event: ExternalAuditEvent): Promise<void>; }
