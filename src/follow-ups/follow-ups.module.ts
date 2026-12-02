import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { CallOutcome, Prisma, ServiceKind } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PageQuery, toPage } from '../common/pagination.js';
import { logActivity } from '../customers/activity.js';
import { customerSearchWhere } from '../customers/customers.service.js';
import { setting } from '../maintenance/schedule.js';
import { stageName } from '../maintenance/stages.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ServiceRequestsModule } from '../service-requests/service-requests.module.js';
import { ServiceRequestsService } from '../service-requests/service-requests.service.js';

const DAY = 86_400_000;
const SEGMENTS = ['active', 'dormant', 'postponed'] as const;
type Segment = (typeof SEGMENTS)[number];

export const OUTCOME_LABEL: Record<CallOutcome, string> = {
  BOOKED: 'تم الاتصال وحجز زيارة',
  NO_ANSWER: 'تم الاتصال: مش بيرد',
  POSTPONED: 'تم الاتصال: أجّل',
  WRONG_NUMBER: 'تم الاتصال: الرقم غلط / مش مجمّع',
  SWITCHED_COMPANY: 'تم الاتصال: بيتعامل مع شركة تانية',
  REFUSED: 'تم الاتصال: مش عايز يغيّر دلوقتي',
};

class FollowUpQuery extends PageQuery {
  @ApiPropertyOptional({ enum: SEGMENTS, default: 'active' }) @IsOptional() @IsIn(SEGMENTS)
  segment: Segment = 'active';

  @ApiPropertyOptional({ default: 7, description: 'Devices due within this many days (overdue included)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(90)
  days = 7;

  @ApiPropertyOptional() @IsOptional() @IsString()
  line?: string;

  @ApiPropertyOptional({ description: 'Village / area / city' }) @IsOptional() @IsString()
  area?: string;

  @ApiPropertyOptional({ description: 'Customer name / phone / card number' }) @IsOptional() @IsString()
  search?: string;
}

class BookingDto {
  @ApiPropertyOptional({ enum: ServiceKind, default: 'CARTRIDGE_REPLACEMENT' }) @IsOptional() @IsEnum(ServiceKind)
  kind?: ServiceKind;

  @ApiPropertyOptional({ example: '2026-12-10' }) @IsOptional() @IsDateString()
  preferredDate?: string;

  @ApiPropertyOptional({ example: '09:00-12:00' }) @IsOptional() @Matches(/^\d{2}:\d{2}-\d{2}:\d{2}$/)
  preferredSlot?: string;
}

class FollowUpOutcomeDto {
  @ApiProperty({ enum: CallOutcome }) @IsEnum(CallOutcome)
  outcome: CallOutcome;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000)
  note?: string;

  @ApiPropertyOptional({ description: 'When to call again (required for POSTPONED; REFUSED defaults to 3 months)' })
  @IsOptional() @IsDateString()
  followUpAt?: string;

  @ApiPropertyOptional({ type: BookingDto }) @IsOptional() @ValidateNested() @Type(() => BookingDto)
  booking?: BookingDto;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

@Injectable()
export class FollowUpsService {
  constructor(private readonly prisma: PrismaService, private readonly requests: ServiceRequestsService) {}

  /**
   * The call-center list: devices whose stages are due, with no open visit, not blacklisted and not postponed.
   * "active" = any call, visit or collection (or the installation) within the dormant window; the rest are "dormant".
   */
  async list(q: FollowUpQuery) {
    const now = new Date();
    const until = new Date(startOfDay(now).getTime() + (q.days + 1) * DAY);
    const since = new Date(now);
    since.setMonth(since.getMonth() - (await setting(this.prisma, 'followUp.dormantMonths')));

    const base: Prisma.CustomerDeviceWhereInput = {
      status: 'ACTIVE',
      nextMaintenanceAt: { lt: until },
      customer: { isBlacklisted: false, ...(q.search?.trim() && customerSearchWhere(q.search)) },
      serviceRequests: { none: { status: { notIn: ['COMPLETED', 'CANCELLED'] } } },
      ...(q.line && { line: q.line }),
      ...(q.area?.trim() && {
        address: { OR: [{ area: { contains: q.area.trim() } }, { city: { contains: q.area.trim() } }, { street: { contains: q.area.trim() } }] },
      }),
    };
    const callable: Prisma.CustomerDeviceWhereInput = { OR: [{ followUpAt: null }, { followUpAt: { lte: now } }] };
    const recent: Prisma.CustomerDeviceWhereInput = { OR: [{ lastActivityAt: { gte: since } }, { installedAt: { gte: since } }] };
    const segments: Record<Segment, Prisma.CustomerDeviceWhereInput> = {
      active: { AND: [base, callable, recent] },
      // Spelled out instead of NOT(recent): NOT over a NULL date would drop devices that never had a contact.
      dormant: {
        AND: [
          base, callable,
          { OR: [{ lastActivityAt: null }, { lastActivityAt: { lt: since } }] },
          { OR: [{ installedAt: null }, { installedAt: { lt: since } }] },
        ],
      },
      postponed: { AND: [base, { followUpAt: { gt: now } }] },
    };
    const orderBy: Record<Segment, Prisma.CustomerDeviceOrderByWithRelationInput[]> = {
      // Just-due first: very old due dates usually mean the card was not kept up to date.
      active: [{ nextMaintenanceAt: 'desc' }, { id: 'asc' }],
      dormant: [{ lastActivityAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
      postponed: [{ followUpAt: 'asc' }, { id: 'asc' }],
    };
    const where = segments[q.segment];

    const [items, total, active, dormant, postponed] = await this.prisma.$transaction([
      this.prisma.customerDevice.findMany({
        where,
        orderBy: orderBy[q.segment],
        skip: q.skip,
        take: q.pageSize,
        select: {
          id: true, legacyDeviceId: true, line: true, modelName: true, isExternal: true, installedAt: true,
          nextMaintenanceAt: true, followUpAt: true, lastActivityAt: true,
          customer: { select: { id: true, name: true, phone: true, altPhone: true } },
          address: { select: { city: true, area: true, street: true } },
          cartridges: { where: { removedAt: null, nextDueAt: { lt: until } }, orderBy: { stage: 'asc' }, select: { stage: true, nextDueAt: true } },
          installmentPlan: { select: { installments: { where: { dueAt: { lte: now } }, select: { amount: true, paidAmount: true } } } },
          activities: {
            orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
            take: 1,
            select: { occurredAt: true, kind: true, callOutcome: true, text: true, staffName: true },
          },
        },
      }),
      this.prisma.customerDevice.count({ where }),
      this.prisma.customerDevice.count({ where: segments.active }),
      this.prisma.customerDevice.count({ where: segments.dormant }),
      this.prisma.customerDevice.count({ where: segments.postponed }),
    ]);

    return {
      ...toPage(
        items.map(({ cartridges, installmentPlan, activities, ...d }) => ({
          ...d,
          dueStages: cartridges.map((c) => ({ stage: c.stage, name: stageName(c.stage), dueAt: c.nextDueAt })),
          installmentsDue: (installmentPlan?.installments ?? []).reduce((s, i) => s.plus(i.amount.minus(i.paidAmount)), new Prisma.Decimal(0)),
          lastActivity: activities[0] ?? null,
        })),
        total,
        q,
      ),
      counts: { active, dormant, postponed },
    };
  }

  /** Records the result of a call: logs it on the card, books the visit or decides when to call again. */
  async outcome(deviceId: number, dto: FollowUpOutcomeDto, user: AuthUser) {
    const device = await this.prisma.customerDevice.findUniqueOrThrow({
      where: { id: deviceId },
      include: {
        customer: { select: { id: true, addresses: { where: { archivedAt: null }, orderBy: { isDefault: 'desc' }, take: 1, select: { id: true } } } },
        cartridges: { where: { removedAt: null, nextDueAt: { lte: new Date() } }, select: { stage: true } },
      },
    });
    const now = new Date();
    const inDays = (n: number) => new Date(now.getTime() + n * DAY);

    let followUpAt: Date | null = null;
    let request: { id: number; number: string } | null = null;
    switch (dto.outcome) {
      case 'BOOKED': {
        if (!user.permissions.includes('service.write')) throw new ForbiddenException('حجز الزيارات محتاج صلاحية طلبات الخدمة');
        const addressId = device.addressId ?? device.customer.addresses[0]?.id;
        if (!addressId) throw new BadRequestException('العميل مالوش عنوان: ضيف عنوان من صفحة العميل الأول');
        const due = device.cartridges.map((c) => stageName(c.stage)).join(' + ');
        const r = await this.requests.create({
          customerId: device.customerId, addressId, deviceId, kind: dto.booking?.kind ?? 'CARTRIDGE_REPLACEMENT',
          preferredDate: dto.booking?.preferredDate, preferredSlot: dto.booking?.preferredSlot,
          description: [due && `مستحق: ${due}`, dto.note?.trim()].filter(Boolean).join('\n') || undefined,
        }, user.id);
        request = { id: r.id, number: r.number };
        break;
      }
      case 'NO_ANSWER':
        followUpAt = inDays(await setting(this.prisma, 'followUp.noAnswerDays'));
        break;
      case 'POSTPONED':
        if (!dto.followUpAt) throw new BadRequestException('حدد ميعاد الاتصال الجاي');
        followUpAt = new Date(dto.followUpAt);
        if (followUpAt <= now) throw new BadRequestException('ميعاد الاتصال الجاي لازم يكون بعد النهارده');
        break;
      case 'WRONG_NUMBER':
        followUpAt = inDays(30);
        break;
      case 'REFUSED':
        followUpAt = dto.followUpAt ? new Date(dto.followUpAt) : inDays(90);
        break;
      case 'SWITCHED_COMPANY':
        break;
    }

    const staff = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true } });
    const when = followUpAt && dto.outcome === 'POSTPONED' ? ` لحد ${followUpAt.toISOString().slice(0, 10)}` : '';
    const text = [`${OUTCOME_LABEL[dto.outcome]}${when}${request ? ` (${request.number})` : ''}`, dto.note?.trim()].filter(Boolean).join(' — ');
    await this.prisma.$transaction(async (tx) => {
      await logActivity(tx, {
        customerId: device.customerId, deviceId, occurredAt: now, kind: 'FOLLOW_UP', callOutcome: dto.outcome, text,
        staffName: staff.name.slice(0, 80), createdById: user.id, serviceRequestId: request?.id,
      });
      await tx.customerDevice.update({
        where: { id: deviceId },
        // The customer moved to another company: the device leaves the list and the reminders.
        data: { followUpAt, ...(dto.outcome === 'SWITCHED_COMPANY' && { status: 'INACTIVE' }) },
      });
    });
    return { deviceId, outcome: dto.outcome, followUpAt, serviceRequest: request };
  }
}

@ApiTags('follow-ups')
@ApiBearerAuth()
@Controller('follow-ups')
export class FollowUpsController {
  constructor(private readonly svc: FollowUpsService) {}

  @Get()
  @RequirePermissions('customer.read')
  list(@Query() q: FollowUpQuery) {
    return this.svc.list(q);
  }

  @Post(':deviceId/outcome')
  @RequirePermissions('customer.read')
  outcome(@Param('deviceId', ParseIntPipe) deviceId: number, @Body() dto: FollowUpOutcomeDto, @CurrentUser() user: AuthUser) {
    return this.svc.outcome(deviceId, dto, user);
  }
}

@Module({
  imports: [ServiceRequestsModule],
  controllers: [FollowUpsController],
  providers: [FollowUpsService],
})
export class FollowUpsModule {}
