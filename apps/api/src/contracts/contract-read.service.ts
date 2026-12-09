import { Injectable } from '@nestjs/common';
import type { InternalRoleCode } from '@prisma/client';
import { decryptPii } from '../auth/auth-crypto';
import { evaluatePermission } from '../auth/permission-matrix';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { contractIdSchema } from './contract.schemas';
import { toContractDetailPayload, type ContractDetailPayload } from './contract-signing';

const READ_OPERATION = 'contract:read';
/** RQ-006 §3.1：TENANT 仅允许查本人有效合同（ACTIVE/RENEWED）。 */
const TENANT_VISIBLE_STATUSES = new Set(['ACTIVE', 'RENEWED']);

/** RQ-006 §3.1/§6.2：合同详情读取；内部按权限矩阵 + 项目范围，TENANT 仅本人有效合同，委托方只读按项目范围。 */
@Injectable()
export class ContractReadService {
  constructor(private readonly prisma: PrismaService) {}

  async getContractDetail(contractId: string, actor: UnifiedActorContext | undefined): Promise<ContractDetailPayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
    const id = parseContractId(contractId);
    const row = await this.prisma.contract.findUnique({
      where: { id },
      include: { room: true, tenant: true, entrustParty: true },
    });
    if (!row) throw new DomainHttpException(404, 'NOT_FOUND', '合同不存在');
    assertCanReadContract(row, actor);
    return toContractDetailPayload(
      row,
      {
        id: row.tenant.id,
        name: decryptPii(row.tenant.nameCipher),
        idCard: decryptPii(row.tenant.idCardCipher),
        phone: decryptPii(row.tenant.phoneCipher),
      },
      { id: row.room.id, roomNumber: row.room.roomNumber },
      {
        id: row.entrustParty.id,
        oralName: row.entrustParty.oralName,
        agreementPartyName: row.entrustParty.agreementPartyName,
        verificationStatus: row.entrustParty.verificationStatus,
      },
    );
  }
}

function parseContractId(value: string): string {
  try {
    return contractIdSchema.parse(value);
  } catch {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', '合同标识不合法');
  }
}

function forbidden(): DomainHttpException {
  return new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权查看该合同');
}

function assertProjectVisible(projectId: string, actor: UnifiedActorContext): void {
  const scope = actor.projectScope;
  if (scope.mode === 'ASSIGNED_PROJECTS' && !scope.projectIds.includes(projectId)) throw forbidden();
}

function assertCanReadContract(contract: { projectId: string; tenantRefId: string; status: string }, actor: UnifiedActorContext): void {
  if (actor.actorType === 'INTERNAL_STAFF') {
    if (evaluatePermission(READ_OPERATION, actor.roles as InternalRoleCode[]) !== 'ALLOW') throw forbidden();
    assertProjectVisible(contract.projectId, actor);
    return;
  }
  assertProjectVisible(contract.projectId, actor);
  if (actor.externalSubjectType === 'TENANT' && (contract.tenantRefId !== actor.tenantProfileId || !TENANT_VISIBLE_STATUSES.has(contract.status))) {
    throw forbidden();
  }
}
