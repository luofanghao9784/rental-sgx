import { Body, Controller, HttpCode, Param, Patch, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { InternalActorContext } from '../auth/auth.constants';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { UuidSchema } from '../files/files.schemas';
import { InvoiceMarkBodySchema } from './billing-finance.schemas';
import { BillingFinanceService } from './billing-finance.service';
import type { BillingActor } from './billing.service';

function resolveRequestId(request: FastifyRequest): string {
  return request.id || String(request.headers['x-request-id'] ?? 'req-local');
}

function requireBillingActor(request: FastifyRequest): BillingActor {
  const actor = (request as FastifyRequest & { actor?: InternalActorContext }).actor;
  if (!actor || actor.actorType !== 'INTERNAL_STAFF') throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
  return { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, roles: actor.roles, projectScope: actor.projectScope };
}

/** RQ-008 §6.1 #74 发票标记 HTTP 契约（P-05 内部员工通道，权限矩阵 billing:invoice_mark 仅 FINANCE ALLOW）。 */
@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class InternalBillingFinanceController {
  constructor(private readonly finance: BillingFinanceService) {}

  @Patch('bills/:billId/invoice-mark')
  @HttpCode(200)
  @RequirePermission('billing:invoice_mark')
  markInvoice(@Param('billId') billId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const payload = InvoiceMarkBodySchema.parse(body);
    return this.finance.markInvoice(UuidSchema.parse(billId), {
      actor: requireBillingActor(request),
      body: payload,
      idempotencyKey: extractIdempotencyKey(request.headers),
      requestId: resolveRequestId(request),
    });
  }
}
