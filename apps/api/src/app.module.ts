import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { BillingModule } from './billing/billing.module';
import { CheckoutModule } from './checkout/checkout.module';
import { ContractsModule } from './contracts/contracts.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from './common/http-envelope';
import { PrismaService } from './common/prisma.service';
import { FilesModule } from './files/files.module';
import { HealthController } from './health.controller';
import { NotificationModule } from './notification/notification.module';
import { PricingModule } from './pricing/pricing.module';
import { PropertyModule } from './property/property.module';
import { RoomLifecycleModule } from './room-lifecycle/room-lifecycle.module';
import { SmartMeterModule } from './smart-meter/smart-meter.module';
import { TenantModule } from './tenant/tenant.module';
import { WorkOrderModule } from './work-order/work-order.module';

@Module({
  imports: [AuditModule.forRoot(), AuthModule.forRoot(), BillingModule.forRoot(), CheckoutModule.forRoot(), ContractsModule.forRoot(), FilesModule.forRoot(), NotificationModule.forRoot(), PricingModule.forRoot(), PropertyModule.forRoot(), RoomLifecycleModule.forRoot(), TenantModule.forRoot(), WorkOrderModule.forRoot(), SmartMeterModule.forRoot()],
  controllers: [HealthController],
  providers: [
    PrismaService,
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
})
export class AppModule {}
