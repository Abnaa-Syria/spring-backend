import { BadRequestException, Body, Controller, Get, Injectable, Module, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PageQuery, toPage } from '../common/pagination.js';
import { logActivity } from '../customers/activity.js';
import { customerSearchWhere } from '../customers/customers.service.js';
import { collectInstallments, installmentSummary } from '../maintenance/installments.js';
import { PrismaService } from '../prisma/prisma.service.js';

const SEGMENTS = ['due', 'upcoming', 'settled'] as const;
type Segment = (typeof SEGMENTS)[number];
const ZERO = new Prisma.Decimal(0);

class InstallmentQuery extends PageQuery {
  @ApiPropertyOptional({ enum: SEGMENTS, default: 'due' }) @IsOptional() @IsIn(SEGMENTS)
  segment: Segment = 'due';

  @ApiPropertyOptional() @IsOptional() @IsString()
  line?: string;

  @ApiPropertyOptional({ description: 'Village / area / city' }) @IsOptional() @IsString()
  area?: string;

  @ApiPropertyOptional({ description: 'Customer name / phone / card number' }) @IsOptional() @IsString()
  search?: string;
}

class CollectDto {
  @ApiProperty({ example: 300 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1)
  amount: number;

  @ApiPropertyOptional({ description: 'Technician who collected it (goes into their cash custody); empty = paid at the office' })
  @IsOptional() @Type(() => Number) @IsInt()
  technicianId?: number;

  @ApiPropertyOptional({ description: 'When it was paid (defaults to now)' }) @IsOptional() @IsDateString()
  paidAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}

class CreatePlanDto {
  @ApiProperty() @Type(() => Number) @IsInt()
  deviceId: number;

  @ApiProperty({ example: 3600, description: 'Device price on installments' }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1)
  total: number;

  @ApiProperty({ example: 600 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  downPayment: number;

  @ApiProperty({ example: 10 }) @Type(() => Number) @IsInt() @Min(1) @Max(60)
  installmentCount: number;

  @ApiProperty({ example: '2027-01-01', description: 'Due date of the first installment; the rest are monthly' }) @IsDateString()
  startsAt: string;
}

class RescheduleDto {
  @ApiProperty({ example: '2027-02-01' }) @IsDateString()
  dueAt: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300)
  note?: string;
}

const today = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
};
const ymd = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class InstallmentsService {
  constructor(private readonly prisma: PrismaService) {}

  private get unpaid(): Prisma.InstallmentWhereInput {
    return { paidAmount: { lt: this.prisma.installment.fields.amount } };
  }

  /** Customers on installments: who owes now (overdue), who is still paying, who has finished. */
  async list(q: InstallmentQuery) {
    const now = today();
    const dueNow: Prisma.InstallmentWhereInput = { ...this.unpaid, dueAt: { lte: now } };
    const base: Prisma.InstallmentPlanWhereInput = {
      device: {
        ...(q.line && { line: q.line }),
        ...(q.search?.trim() && { customer: customerSearchWhere(q.search) }),
        ...(q.area?.trim() && {
          address: { OR: [{ area: { contains: q.area.trim() } }, { city: { contains: q.area.trim() } }, { street: { contains: q.area.trim() } }] },
        }),
      },
    };
    const segments: Record<Segment, Prisma.InstallmentPlanWhereInput> = {
      due: { AND: [base, { installments: { some: dueNow } }] },
      upcoming: { AND: [base, { installments: { some: this.unpaid } }, { installments: { none: dueNow } }] },
      settled: { AND: [base, { installments: { none: this.unpaid } }] },
    };
    const where = segments[q.segment];
    const [plans, total, due, upcoming, settled] = await this.prisma.$transaction([
      this.prisma.installmentPlan.findMany({
        where,
        // Oldest plans first on the overdue list: they are the furthest behind.
        orderBy: q.segment === 'settled' ? [{ updatedAt: 'desc' }, { id: 'desc' }] : [{ startsAt: 'asc' }, { id: 'asc' }],
        skip: q.skip,
        take: q.pageSize,
        include: {
          installments: { orderBy: { seq: 'asc' }, select: { seq: true, dueAt: true, amount: true, paidAmount: true, paidAt: true } },
          device: {
            select: {
              id: true, legacyDeviceId: true, line: true, modelName: true, status: true, lastActivityAt: true,
              customer: { select: { id: true, name: true, phone: true, altPhone: true, isBlacklisted: true } },
              address: { select: { city: true, area: true, street: true } },
              activities: {
                where: { kind: 'COLLECTION' },
                orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
                take: 1,
                select: { occurredAt: true, amount: true, text: true, staffName: true },
              },
            },
          },
        },
      }),
      this.prisma.installmentPlan.count({ where }),
      this.prisma.installmentPlan.count({ where: segments.due }),
      this.prisma.installmentPlan.count({ where: segments.upcoming }),
      this.prisma.installmentPlan.count({ where: segments.settled }),
    ]);

    return {
      ...toPage(
        plans.map(({ installments, device: { activities, ...device }, ...plan }) => {
          const summary = installmentSummary({ installmentCount: plan.installmentCount, installments }, now)!;
          const overdue = installments.filter((i) => i.paidAmount.lt(i.amount) && i.dueAt <= now);
          return {
            ...plan,
            device,
            ...summary,
            overdueCount: overdue.length,
            oldestDueAt: overdue[0]?.dueAt ?? null,
            lastCollection: activities[0] ?? null,
          };
        }),
        total,
        q,
      ),
      counts: { due, upcoming, settled },
    };
  }

  /** Money totals for the header: what is owed now, what is still outstanding, and what came in this month. */
  async totals() {
    const now = today();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [[owed], [collected]] = await Promise.all([
      this.prisma.$queryRaw<{ dueNow: Prisma.Decimal | null; remaining: Prisma.Decimal | null }[]>`
        SELECT SUM(CASE WHEN dueAt <= ${now} THEN amount - paidAmount ELSE 0 END) AS dueNow, SUM(amount - paidAmount) AS remaining
        FROM installments WHERE paidAmount < amount`,
      this.prisma.$queryRaw<{ amount: Prisma.Decimal | null }[]>`
        SELECT SUM(amount) AS amount FROM customer_activities
        WHERE kind = 'COLLECTION' AND isLegacy = false AND occurredAt >= ${monthStart}`,
    ]);
    return { dueNow: owed?.dueNow ?? ZERO, remaining: owed?.remaining ?? ZERO, collectedThisMonth: collected?.amount ?? ZERO };
  }

  /** One device's schedule, installment by installment. */
  async get(deviceId: number) {
    const plan = await this.prisma.installmentPlan.findUnique({
      where: { deviceId },
      include: {
        installments: { orderBy: { seq: 'asc' } },
        device: {
          select: {
            id: true, legacyDeviceId: true, modelName: true, paymentTerms: true,
            customer: { select: { id: true, name: true, phone: true } },
            activities: {
              where: { kind: 'COLLECTION' },
              orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
              take: 20,
              select: { id: true, occurredAt: true, amount: true, text: true, staffName: true, isLegacy: true },
            },
          },
        },
      },
    });
    if (!plan) throw new BadRequestException('الجهاز ده مالوش أقساط');
    return { ...plan, ...installmentSummary(plan, today()) };
  }

  /** Cash for installments, at the office or brought in by a technician. */
  async collect(deviceId: number, dto: CollectDto, user: AuthUser) {
    const at = dto.paidAt ? new Date(dto.paidAt) : new Date();
    if (at > new Date()) throw new BadRequestException('تاريخ الدفع مينفعش يكون بعد النهارده');
    const [staff, technician, device] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true } }),
      dto.technicianId
        ? this.prisma.technician.findUnique({ where: { id: dto.technicianId }, select: { id: true, user: { select: { name: true } } } })
        : null,
      this.prisma.customerDevice.findUniqueOrThrow({ where: { id: deviceId }, select: { customerId: true, legacyDeviceId: true } }),
    ]);
    if (dto.technicianId && !technician) throw new BadRequestException('الفني ده مش موجود');
    const by = technician ? `مع الفني ${technician.user.name}` : 'في المكتب';
    const reference = device.legacyDeviceId ? `كارت ${device.legacyDeviceId}` : `جهاز ${deviceId}`;

    return this.prisma.$transaction(async (tx) => {
      const r = await collectInstallments(tx, {
        deviceId, amount: dto.amount, technicianId: technician?.id, actorUserId: user.id, at, reference,
        note: `تحصيل ${by} ${ymd(at)}`,
      });
      await logActivity(tx, {
        customerId: device.customerId, deviceId, occurredAt: at, kind: 'COLLECTION', amount: r.amount,
        text: [`تحصيل أقساط ${by} (قسط ${r.seqs.join('، ')}) — المتبقي ${r.remaining} ج.م`, dto.note?.trim()].filter(Boolean).join(' — '),
        staffName: staff.name.slice(0, 80), createdById: user.id,
      });
      return r;
    });
  }

  /** A new installment sale: down payment now, then equal monthly installments (the last one takes the rounding). */
  async create(dto: CreatePlanDto, user: AuthUser) {
    const device = await this.prisma.customerDevice.findUniqueOrThrow({
      where: { id: dto.deviceId },
      select: { customerId: true, installmentPlan: { select: { id: true } } },
    });
    if (device.installmentPlan) throw new BadRequestException('الجهاز ده عليه خطة أقساط بالفعل');
    const total = new Prisma.Decimal(dto.total);
    const down = new Prisma.Decimal(dto.downPayment);
    if (down.gte(total)) throw new BadRequestException('المقدم لازم يكون أقل من الإجمالي');
    const financed = total.minus(down);
    const each = financed.dividedBy(dto.installmentCount).toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN);
    const last = financed.minus(each.times(dto.installmentCount - 1));
    const first = new Date(dto.startsAt);
    const staff = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true } });

    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.installmentPlan.create({
        data: {
          deviceId: dto.deviceId, total, downPayment: down, installmentCount: dto.installmentCount, installmentAmount: each, startsAt: first,
          installments: {
            create: Array.from({ length: dto.installmentCount }, (_, i) => ({
              seq: i + 1,
              dueAt: new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, first.getUTCDate())),
              amount: i === dto.installmentCount - 1 ? last : each,
            })),
          },
        },
        include: { installments: { orderBy: { seq: 'asc' } } },
      });
      const terms = `${down}+${dto.installmentCount}×${each}`;
      await tx.customerDevice.update({ where: { id: dto.deviceId }, data: { paymentType: 'INSTALLMENTS', paymentTerms: terms, price: total } });
      await logActivity(tx, {
        customerId: device.customerId, deviceId: dto.deviceId, occurredAt: new Date(), kind: 'CONTRACT',
        text: `خطة أقساط: إجمالي ${total} ج.م — مقدم ${down} — ${dto.installmentCount} قسط × ${each} من ${ymd(first)}`,
        amount: total, staffName: staff.name.slice(0, 80), createdById: user.id,
      });
      return plan;
    });
  }

  /** Moves one installment's due date (the customer asked for time). */
  async reschedule(id: number, dto: RescheduleDto, user: AuthUser) {
    const inst = await this.prisma.installment.findUniqueOrThrow({
      where: { id },
      include: { plan: { select: { device: { select: { id: true, customerId: true } } } } },
    });
    if (inst.paidAmount.gte(inst.amount)) throw new BadRequestException('القسط ده متدفع خلاص');
    const dueAt = new Date(dto.dueAt);
    const staff = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true } });
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.installment.update({ where: { id }, data: { dueAt, note: dto.note?.trim() || inst.note } });
      await logActivity(tx, {
        customerId: inst.plan.device.customerId, deviceId: inst.plan.device.id, occurredAt: new Date(), kind: 'NOTE',
        text: [`تأجيل القسط ${inst.seq} من ${ymd(inst.dueAt)} إلى ${ymd(dueAt)}`, dto.note?.trim()].filter(Boolean).join(' — '),
        staffName: staff.name.slice(0, 80), createdById: user.id,
      });
      return updated;
    });
  }
}

@ApiTags('installments')
@ApiBearerAuth()
@Controller('installments')
export class InstallmentsController {
  constructor(private readonly svc: InstallmentsService) {}

  @Get()
  @RequirePermissions('customer.read')
  list(@Query() q: InstallmentQuery) {
    return this.svc.list(q);
  }

  @Get('totals')
  @RequirePermissions('customer.read')
  totals() {
    return this.svc.totals();
  }

  @Get(':deviceId')
  @RequirePermissions('customer.read')
  get(@Param('deviceId', ParseIntPipe) deviceId: number) {
    return this.svc.get(deviceId);
  }

  @Post()
  @RequirePermissions('customer.write')
  create(@Body() dto: CreatePlanDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @Post(':deviceId/collect')
  @RequirePermissions('payment.verify')
  collect(@Param('deviceId', ParseIntPipe) deviceId: number, @Body() dto: CollectDto, @CurrentUser() user: AuthUser) {
    return this.svc.collect(deviceId, dto, user);
  }

  @Patch('items/:id')
  @RequirePermissions('customer.write')
  reschedule(@Param('id', ParseIntPipe) id: number, @Body() dto: RescheduleDto, @CurrentUser() user: AuthUser) {
    return this.svc.reschedule(id, dto, user);
  }
}

@Module({ controllers: [InstallmentsController], providers: [InstallmentsService] })
export class InstallmentsModule {}
