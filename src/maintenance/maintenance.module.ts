import { Controller, Get, HttpCode, Injectable, Logger, Module, Post, Query } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { RequirePermissions } from '../common/auth.decorators.js';
import { PageQuery, toPage } from '../common/pagination.js';
import { notify } from '../notifications/notifications.js';
import { customerSearchWhere } from '../customers/customers.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { setting } from './schedule.js';

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

class DueQuery extends PageQuery {
  @ApiPropertyOptional({ default: 14, description: 'Devices due within this many days (overdue included)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365)
  days = 14;

  @ApiPropertyOptional({ description: 'Customer name / phone / card number' }) @IsOptional() @IsString()
  search?: string;
}

@Injectable()
export class MaintenanceService {
  private readonly log = new Logger('Maintenance');
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Reminds customers (in the app) N days before their device maintenance or a cartridge change is due,
   * and on the due day itself. Runs every morning; each device matches a given day window only once.
   */
  @Cron('0 9 * * *', { timeZone: 'Africa/Cairo' })
  async sendReminders() {
    const days = await setting(this.prisma, 'maintenance.reminderDays');
    const today = startOfDay(new Date());
    let sent = 0;
    for (const [offset, label] of [[days, `بعد ${days} أيام`], [0, 'اليوم']] as const) {
      const from = new Date(today.getTime() + offset * DAY);
      const to = new Date(from.getTime() + DAY);
      const devices = await this.prisma.customerDevice.findMany({
        where: { status: 'ACTIVE', nextMaintenanceAt: { gte: from, lt: to }, customer: { userId: { not: null } } },
        select: { id: true, modelName: true, customer: { select: { userId: true } } },
      });
      for (const d of devices) {
        await notify(this.prisma, d.customer.userId!, 'موعد صيانة جهازك قرب', `${d.modelName} — موعد الصيانة ${label}. احجز زيارتك من التطبيق.`, { deviceId: d.id });
        sent++;
      }
      const cartridges = await this.prisma.deviceCartridge.findMany({
        where: { removedAt: null, nextDueAt: { gte: from, lt: to }, device: { status: 'ACTIVE', customer: { userId: { not: null } } } },
        select: { deviceId: true, product: { select: { nameAr: true } }, device: { select: { modelName: true, customer: { select: { userId: true } } } } },
      });
      for (const c of cartridges) {
        await notify(this.prisma, c.device.customer.userId!, 'موعد تغيير الشمعات', `${c.product?.nameAr ?? 'الشمعة'} في ${c.device.modelName} — ${label}.`, { deviceId: c.deviceId });
        sent++;
      }
    }
    this.log.log(`maintenance reminders sent: ${sent}`);
    return { sent };
  }

  /** Office call list: devices due (or overdue) for maintenance, with any open request. */
  async due(q: DueQuery) {
    const until = new Date(startOfDay(new Date()).getTime() + (q.days + 1) * DAY);
    const where = {
      status: 'ACTIVE' as const,
      nextMaintenanceAt: { lt: until },
      ...(q.search?.trim() && { customer: customerSearchWhere(q.search) }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.customerDevice.findMany({
        where,
        orderBy: { nextMaintenanceAt: 'asc' },
        skip: q.skip,
        take: q.pageSize,
        select: {
          id: true, modelName: true, serialNumber: true, nextMaintenanceAt: true,
          customer: { select: { id: true, name: true, phone: true, userId: true } },
          address: { select: { city: true, area: true } },
          serviceRequests: {
            where: { status: { notIn: ['COMPLETED', 'CANCELLED'] } },
            select: { id: true, number: true, status: true },
            take: 1,
          },
        },
      }),
      this.prisma.customerDevice.count({ where }),
    ]);
    return toPage(items, total, q);
  }
}

@ApiTags('maintenance')
@ApiBearerAuth()
@Controller('maintenance')
export class MaintenanceController {
  constructor(private readonly svc: MaintenanceService) {}

  @Get('due')
  @RequirePermissions('service.read')
  due(@Query() q: DueQuery) {
    return this.svc.due(q);
  }

  /** Manual trigger (normally runs daily at 09:00 Cairo time). */
  @Post('reminders/run')
  @HttpCode(200)
  @RequirePermissions('settings.write')
  run() {
    return this.svc.sendReminders();
  }
}

@Module({ controllers: [MaintenanceController], providers: [MaintenanceService] })
export class MaintenanceModule {}
