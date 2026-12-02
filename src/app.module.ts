import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_FILTER } from '@nestjs/core';
import { AuthModule } from './auth/auth.module.js';
import { BillingModule } from './billing/billing.module.js';
import { CustodyModule } from './custody/custody.module.js';
import { TechnicianAppModule } from './technician-app/technician-app.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { PrismaExceptionFilter } from './common/prisma-exception.filter.js';
import { FollowUpsModule } from './follow-ups/follow-ups.module.js';
import { InstallmentsModule } from './installments/installments.module.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { LegalModule } from './legal/legal.module.js';
import { GeoModule } from './geo/geo.module.js';
import { ZonesModule } from './zones/zones.module.js';
import { CustomerAppModule } from './customer-app/customer-app.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { DashboardController } from './dashboard/dashboard.controller.js';
import { FilesModule } from './files/files.module.js';
import { HealthController } from './health/health.controller.js';
import { LeadsModule } from './leads/leads.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { ServiceRequestsModule } from './service-requests/service-requests.module.js';
import { TechniciansModule } from './technicians/technicians.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthModule,
    UsersModule,
    TechniciansModule,
    CatalogModule,
    CustomersModule,
    ServiceRequestsModule,
    InventoryModule,
    BillingModule,
    CustodyModule,
    TechnicianAppModule,
    FilesModule,
    NotificationsModule,
    LeadsModule,
    CustomerAppModule,
    OrdersModule,
    MaintenanceModule,
    FollowUpsModule,
    InstallmentsModule,
    ReportsModule,
    SettingsModule,
    LegalModule,
    GeoModule,
    ZonesModule,
  ],
  controllers: [HealthController, DashboardController],
  providers: [{ provide: APP_FILTER, useClass: PrismaExceptionFilter }],
})
export class AppModule {}
