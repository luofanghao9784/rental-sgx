import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { InternalActorContext } from '../auth/auth.constants';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { toMoneyStr } from '@sgx/domain-rules/money';
import {
  assertOperationAllowed, assertProjectVisible, requireInternalActor, type RoomExchangeChainPayload,
} from './room-lifecycle.contract-lifecycle';

const CHAIN_SELECT = {
  id: true, chainStatus: true, projectId: true, sourceContractId: true, sourceRoomId: true, targetRoomId: true,
  targetContractId: true, checkoutTriggerId: true, reasonCategory: true, houseIssueReason: true,
  evidenceFileId: true, serviceFee: true, version: true, createdAt: true,
} as const satisfies Prisma.RoomExchangeChainSelect;

@Injectable()
export class RoomLifecycleExchangeReadService {
  constructor(private readonly prisma: PrismaService) {}

  /** RQ-004 §6.1：GET /exchange-chains/:id，按项目范围校验后返回换房链快照。 */
  async getExchangeChain(chainId: string, actorInput: InternalActorContext | undefined): Promise<RoomExchangeChainPayload> {
    const actor = requireInternalActor(actorInput);
    assertOperationAllowed('room:exchange', actor);
    const chain = await this.prisma.roomExchangeChain.findUnique({ where: { id: chainId }, select: CHAIN_SELECT });
    if (!chain) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该换房链');
    assertProjectVisible(actor, chain.projectId);
    return {
      chainId: chain.id,
      chainStatus: chain.chainStatus,
      projectId: chain.projectId,
      sourceContractId: chain.sourceContractId,
      sourceRoomId: chain.sourceRoomId,
      targetRoomId: chain.targetRoomId,
      targetContractId: chain.targetContractId,
      checkoutTriggerId: chain.checkoutTriggerId,
      reasonCategory: chain.reasonCategory,
      houseIssueReason: chain.houseIssueReason,
      evidenceFileId: chain.evidenceFileId,
      serviceFee: toMoneyStr(chain.serviceFee),
      version: chain.version,
      createdAt: chain.createdAt.toISOString(),
    };
  }
}
