import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from './common/http-envelope';
import { PrismaService } from './common/prisma.service';
import { HealthController } from './health.controller';
import { NotificationModule } from './notification/notification.module';
import { PropertyModule } from './property/property.module';
import { SmartMeterModule } from './smart-meter/smart-meter.module';

@Module({
  imports: [AuditModule.forRoot(), AuthModule.forRoot(), NotificationModule.forRoot(), PropertyModule.forRoot(), SmartMeterModule.forRoot()],
  controllers: [HealthController],
  providers: [
    PrismaService,
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
})
export class AppModule {}
