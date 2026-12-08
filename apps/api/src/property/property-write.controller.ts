import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { assertNoVacantDays, projectCreateSchema } from './property-write.schemas';
import { PropertyWriteService } from './property-write.service';

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class PropertyWriteController {
  constructor(private readonly service: PropertyWriteService) {}

  @Post('projects')
  @HttpCode(201)
  @RequirePermission('project:create')
  async createProject(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.createProject(projectCreateSchema.parse(body), idempotencyKey, req.actor);
  }
}
