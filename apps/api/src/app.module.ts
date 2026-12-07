import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from './common/http-envelope';
import { PrismaService } from './common/prisma.service';
import { HealthController } from './health.controller';

@Module({
  controllers: [HealthController],
  providers: [
    PrismaService,
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
})
export class AppModule {}
