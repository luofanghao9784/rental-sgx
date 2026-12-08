import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { checkoutApplicationSchema } from './checkout.schemas';
import { CheckoutWriteService } from './checkout-write.service';

const resolveRequestId = (req: AuthenticatedRequest): string => req.id || String(req.headers['x-request-id'] ?? 'req-local');

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class CheckoutWriteController {
  constructor(private readonly checkoutWriteService: CheckoutWriteService) {}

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
}