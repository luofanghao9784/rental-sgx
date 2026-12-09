import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { RequirePermission } from '../auth/rbac.guards';
import { CheckoutReadService } from './checkout-read.service';

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class CheckoutReadController {
  constructor(private readonly checkoutReadService: CheckoutReadService) {}

  @Get('checkouts/:checkoutId')
  @RequirePermission('checkout:read')
  async getCheckout(@Req() req: AuthenticatedRequest, @Param('checkoutId') checkoutId: string) {
    return this.checkoutReadService.getCheckoutDetail(checkoutId, req.actor);
  }
}