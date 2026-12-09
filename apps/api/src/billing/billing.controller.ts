import { Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { InternalActorContext } from '../auth/auth.constants';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { UuidSchema } from '../files/files.schemas';
import { AccrueLateFeeBodySchema, CollectBillBodySchema, GenerateBillsBodySchema, SigningCollectionBodySchema, WaiveBillBodySchema } from './billing.schemas';
import { BillingService, type BillingActor } from './billing.service';

function resolveRequestId(request: FastifyRequest): string {
  return request.id || String(request.headers['x-request-id'] ?? 'req-local');
}

function requireBillingActor(request: FastifyRequest): BillingActor {
  const actor = (request as FastifyRequest & { actor?: InternalActorContext }).actor;
  if (!actor || actor.actorType !== 'INTERNAL_STAFF') throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
  return { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, roles: actor.roles, projectScope: actor.projectScope };
}

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class InternalBillingController {
  constructor(private readonly billing: BillingService) {}

  @Post('contracts/:contractId/bills/generate')
  @HttpCode(201)
  @RequirePermission('billing:generate')
  generateBills(@Param('contractId') contractId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const payload = GenerateBillsBodySchema.parse(body);
    return this.billing.generateBills(UuidSchema.parse(contractId), {
      actor: requireBillingActor(request),
      body: payload,
      idempotencyKey: extractIdempotencyKey(request.headers),
      requestId: resolveRequestId(request),
    });
  }

  @Get('contracts/:contractId/bills')
  @RequirePermission('billing:read')
  listBills(@Param('contractId') contractId: string, @Req() request: FastifyRequest) {
    return this.billing.listBills(UuidSchema.parse(contractId), requireBillingActor(request));
  }

  @Post('contracts/:contractId/signing-collections')
  @HttpCode(201)
  @RequirePermission('billing:collect')
  createSigningCollections(@Param('contractId') contractId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const payload = SigningCollectionBodySchema.parse(body);
    return this.billing.createSigningCollections(UuidSchema.parse(contractId), {
      actor: requireBillingActor(request),
      body: payload,
      idempotencyKey: extractIdempotencyKey(request.headers),
      requestId: resolveRequestId(request),
    });
  }

  @Post('bills/:billId/collections')
  @HttpCode(201)
  @RequirePermission('billing:collect')
  collectBill(@Param('billId') billId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const payload = CollectBillBodySchema.parse(body);
    return this.billing.collectBill(UuidSchema.parse(billId), {
      actor: requireBillingActor(request),
      body: payload,
      idempotencyKey: extractIdempotencyKey(request.headers),
      requestId: resolveRequestId(request),
    });
  }

  @Post('bills/:billId/late-fee/accrue')
  @HttpCode(200)
  @RequirePermission('billing:collect')
  accrueLateFee(@Param('billId') billId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const payload = AccrueLateFeeBodySchema.parse(body);
    return this.billing.accrueLateFee(UuidSchema.parse(billId), {
      actor: requireBillingActor(request),
      body: payload,
      idempotencyKey: extractIdempotencyKey(request.headers),
      requestId: resolveRequestId(request),
    });
  }

  @Post('bills/:billId/waivers')
  @HttpCode(201)
  @RequirePermission('billing:waive')
  waiveBill(@Param('billId') billId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const payload = WaiveBillBodySchema.parse(body);
    return this.billing.waiveBill(UuidSchema.parse(billId), {
      actor: requireBillingActor(request),
      body: payload,
      idempotencyKey: extractIdempotencyKey(request.headers),
      requestId: resolveRequestId(request),
    });
  }
}
