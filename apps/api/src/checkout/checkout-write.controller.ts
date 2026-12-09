import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { RequireAnyPermission, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { checkoutApplicationSchema, checkoutApprovalSchema, checkoutInspectionSchema, checkoutRefundSchema, checkoutSettlementSchema } from './checkout.schemas';
import { CheckoutApprovalService } from './checkout-approval.service';
import { CheckoutInspectionService } from './checkout-inspection.service';
import { CheckoutRefundService } from './checkout-refund.service';
import { CheckoutSettlementService } from './checkout-settlement.service';
import { CheckoutWriteService } from './checkout-write.service';

const resolveRequestId = (req: AuthenticatedRequest): string => req.id || String(req.headers['x-request-id'] ?? 'req-local');

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class CheckoutWriteController {
  constructor(
    private readonly checkoutWriteService: CheckoutWriteService,
    private readonly checkoutInspectionService: CheckoutInspectionService,
    private readonly checkoutSettlementService: CheckoutSettlementService,
    private readonly checkoutApprovalService: CheckoutApprovalService,
    private readonly checkoutRefundService: CheckoutRefundService,
  ) {}

  @Post('contracts/:contractId/checkouts')
  @HttpCode(201)
  @RequirePermission('checkout:inspect')
  async applyCheckout(@Req() req: AuthenticatedRequest, @Param('contractId') contractId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.checkoutWriteService.createCheckout(
      contractId,
      checkoutApplicationSchema.parse(body),
      idempotencyKey,
      req.actor,
      resolveRequestId(req),
    );
  }

  @Post('checkouts/:checkoutId/inspections')
  @HttpCode(201)
  @RequirePermission('checkout:inspect')
  async submitInspection(@Req() req: AuthenticatedRequest, @Param('checkoutId') checkoutId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.checkoutInspectionService.submitInspection(
      checkoutId,
      checkoutInspectionSchema.parse(body),
      idempotencyKey,
      req.actor,
      resolveRequestId(req),
    );
  }

  @Post('checkouts/:checkoutId/approvals')
  @HttpCode(200)
  @RequireAnyPermission('checkout:approve:node1', 'checkout:approve:node2', 'checkout:approve:node3', 'checkout:approve:node4')
  async submitApproval(@Req() req: AuthenticatedRequest, @Param('checkoutId') checkoutId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.checkoutApprovalService.submitApproval(
      checkoutId,
      checkoutApprovalSchema.parse(body),
      idempotencyKey,
      req.actor,
      resolveRequestId(req),
    );
  }

  @Post('checkouts/:checkoutId/refund')
  @HttpCode(200)
  @RequirePermission('checkout:refund')
  async refundCheckout(@Req() req: AuthenticatedRequest, @Param('checkoutId') checkoutId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.checkoutRefundService.refundCheckout(
      checkoutId,
      checkoutRefundSchema.parse(body),
      idempotencyKey,
      req.actor,
      resolveRequestId(req),
    );
  }

  @Post('checkouts/:checkoutId/settlement')
  @HttpCode(200)
  @RequirePermission('checkout:settle')
  async settleCheckout(@Req() req: AuthenticatedRequest, @Param('checkoutId') checkoutId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.checkoutSettlementService.createSettlement(
      checkoutId,
      checkoutSettlementSchema.parse(body),
      idempotencyKey,
      req.actor,
      resolveRequestId(req),
    );
  }
}