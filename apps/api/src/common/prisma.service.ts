import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma 客户端包装。Prisma 是懒连接的：没有查询就不会建连接，
 * 所以骨架阶段即使没有 Postgres 也能起进程、健康检查也能过。
 *
 * 后续业务写操作必须通过事务 + `pg_advisory_xact_lock` + version CAS，
 * 不允许绕开这个服务直接 new PrismaClient。
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
