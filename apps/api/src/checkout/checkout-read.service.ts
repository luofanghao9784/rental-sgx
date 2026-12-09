import { Injectable } from '@nestjs/common';
import { maskName } from '@sgx/domain-rules/masking';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { decryptPii } from '../auth/auth-crypto';
import type { InternalActorContext } from '../auth/auth.constants';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { assertProjectVisible, requireInternalActor, toIsoDate } from '../room-lifecycle/room-lifecycle.contract-lifecycle';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN_MESSAGE = '无权访问该项目合同';

export interface CheckoutInspectionItemDetail {
  id: string;
  handoverItemId: string | null;
  itemName: string;
  isIntact: boolean;
  damageAmount: string;
  evidenceFileId: string | null;
  remark: string | null;
}

export interface CheckoutInspectionDetail {
  inspectionId: string;
  inspectionVersion: number;
  inspectedDate: string;
  meterReading: string;
  isLatest: boolean;
  reinspectReason: string | null;
  items: CheckoutInspectionItemDetail[];
}

export interface CheckoutSettlementDetail {
  settlementId: string;
  inspectionVersion: number;
  depositAmount: string;
  unpaidRentFee: string;
  overdueFee: string;
  cleaningFee: string;
  damageFee: string;
  exchangeServiceFee: string;
  deductionTotal: string;
  electricBalance: string;
  unearnedRentRefund: string;
  refundableAmount: string;
  supplementAmount: string;
  version: number;
}

export interface CheckoutApprovalNodeDetail {
  nodeOrder: number;
  roleCode: string;
  status: string;
  actorNameMasked: string | null;
  comment: string | null;
  actedAt: string | null;
}

export interface CheckoutDetailPayload {
  checkoutId: string;
  checkoutNo: string;
  projectId: string;
  roomId: string;
  contractId: string;
  contractNo: string;
  roomNumber: string;
  tenantNameMasked: string;
  checkoutType: string;
  status: string;
  applyDate: string;
  expectedDate: string;
  noticeDays: number;
  earlyTermination: boolean;
  amountPendingConfirm: boolean;
  currentApprovalNode: number | null;
  refundDeadline: string | null;
  replenishDeadline: string | null;
  version: number;
  createdAt: string;
  inspection: CheckoutInspectionDetail | null;
  settlement: CheckoutSettlementDetail | null;
  approvalNodes: CheckoutApprovalNodeDetail[];
}

@Injectable()
export class CheckoutReadService {
  constructor(private readonly prisma: PrismaService) {}

  async getCheckoutDetail(checkoutId: string, actorInput: InternalActorContext | undefined): Promise<CheckoutDetailPayload> {
    const actor = requireInternalActor(actorInput);
    if (!UUID_PATTERN.test(checkoutId)) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', FORBIDDEN_MESSAGE);
    const order = await this.prisma.checkoutOrder.findUnique({
      where: { id: checkoutId },
      select: {
        id: true, checkoutNo: true, projectId: true, roomId: true, contractId: true, checkoutType: true,
        status: true, applyDate: true, expectedDate: true, noticeDays: true, earlyTermination: true,
        amountPendingConfirm: true, currentApprovalNode: true, refundDeadline: true, replenishDeadline: true,
        version: true, createdAt: true,
        contract: { select: { contractNo: true, tenant: { select: { nameCipher: true } } } },
        room: { select: { roomNumber: true } },
        approvalNodes: {
          select: { nodeOrder: true, roleCode: true, status: true, actorNameMasked: true, comment: true, actedAt: true },
          orderBy: { nodeOrder: 'asc' },
        },
        settlement: {
          select: {
            id: true, inspectionVersion: true, depositAmount: true, unpaidRentFee: true, overdueFee: true,
            cleaningFee: true, damageFee: true, exchangeServiceFee: true, deductionTotal: true,
            electricBalance: true, unearnedRentRefund: true, refundableAmount: true, supplementAmount: true, version: true,
          },
        },
      },
    });
    if (order === null) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', FORBIDDEN_MESSAGE);
    assertProjectVisible(actor, order.projectId);
    const inspection = await this.prisma.checkoutInspection.findFirst({
      where: { checkoutId, isLatest: true },
      select: {
        id: true, inspectionVersion: true, inspectedDate: true, meterReading: true, isLatest: true,
        reinspectReason: true,
        items: {
          select: {
            id: true, handoverItemId: true, itemName: true, isIntact: true, damageAmount: true,
            evidenceFileId: true, remark: true,
          },
          orderBy: { id: 'asc' },
        },
      },
      orderBy: { inspectionVersion: 'desc' },
    });
    const settlement = order.settlement;
    return {
      checkoutId: order.id,
      checkoutNo: order.checkoutNo,
      projectId: order.projectId,
      roomId: order.roomId,
      contractId: order.contractId,
      contractNo: order.contract.contractNo,
      roomNumber: order.room.roomNumber,
      tenantNameMasked: maskName(decryptPii(order.contract.tenant.nameCipher)),
      checkoutType: order.checkoutType,
      status: order.status,
      applyDate: toIsoDate(order.applyDate),
      expectedDate: toIsoDate(order.expectedDate),
      noticeDays: order.noticeDays,
      earlyTermination: order.earlyTermination,
      amountPendingConfirm: order.amountPendingConfirm,
      currentApprovalNode: order.currentApprovalNode,
      refundDeadline: order.refundDeadline === null ? null : toIsoDate(order.refundDeadline),
      replenishDeadline: order.replenishDeadline === null ? null : toIsoDate(order.replenishDeadline),
      version: order.version,
      createdAt: order.createdAt.toISOString(),
      inspection: inspection === null ? null : {
        inspectionId: inspection.id,
        inspectionVersion: inspection.inspectionVersion,
        inspectedDate: toIsoDate(inspection.inspectedDate),
        meterReading: toMoneyStr(inspection.meterReading),
        isLatest: inspection.isLatest,
        reinspectReason: inspection.reinspectReason,
        items: inspection.items.map((item) => ({
          id: item.id,
          handoverItemId: item.handoverItemId,
          itemName: item.itemName,
          isIntact: item.isIntact,
          damageAmount: toMoneyStr(item.damageAmount),
          evidenceFileId: item.evidenceFileId,
          remark: item.remark,
        })),
      },
      settlement: settlement === null ? null : {
        settlementId: settlement.id,
        inspectionVersion: settlement.inspectionVersion,
        depositAmount: toMoneyStr(settlement.depositAmount),
        unpaidRentFee: toMoneyStr(settlement.unpaidRentFee),
        overdueFee: toMoneyStr(settlement.overdueFee),
        cleaningFee: toMoneyStr(settlement.cleaningFee),
        damageFee: toMoneyStr(settlement.damageFee),
        exchangeServiceFee: toMoneyStr(settlement.exchangeServiceFee),
        deductionTotal: toMoneyStr(settlement.deductionTotal),
        electricBalance: toMoneyStr(settlement.electricBalance),
        unearnedRentRefund: toMoneyStr(settlement.unearnedRentRefund),
        refundableAmount: toMoneyStr(settlement.refundableAmount),
        supplementAmount: toMoneyStr(settlement.supplementAmount),
        version: settlement.version,
      },
      approvalNodes: order.approvalNodes.map((node) => ({
        nodeOrder: node.nodeOrder,
        roleCode: node.roleCode,
        status: node.status,
        actorNameMasked: node.actorNameMasked,
        comment: node.comment,
        actedAt: node.actedAt === null ? null : node.actedAt.toISOString(),
      })),
    };
  }
}