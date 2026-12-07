import { Controller, Get } from '@nestjs/common';

/**
 * 健康检查：不碰数据库，任何环境（含无 Postgres 的 CI）都必须能起。
 */
@Controller('api/v1')
export class HealthController {
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
