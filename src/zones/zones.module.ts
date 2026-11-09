import { Body, Controller, Get, Module, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, Max, Min, ValidateNested,
} from 'class-validator';
import { CurrentUser, Public, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { EGYPT_GOVERNORATES } from '../common/governorates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { allZones, serviceFees } from './pricing.js';

const OPEN = ['PENDING', 'SCHEDULED', 'ASSIGNED', 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'] as const;

class ZoneDto {
  @ApiProperty() @IsIn(EGYPT_GOVERNORATES as unknown as string[], { message: 'محافظة غير معروفة' })
  governorate: string;

  @ApiProperty() @IsBoolean() serviceEnabled: boolean;
  @ApiProperty() @IsBoolean() deliveryEnabled: boolean;

  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) @Max(100000)
  deliveryFee: number;

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1000000)
  freeDeliveryOver?: number | null;

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(60)
  deliveryDays?: number | null;
}

class UpdateZonesDto {
  @ApiProperty({ type: [ZoneDto] }) @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => ZoneDto)
  zones: ZoneDto[];
}

@ApiTags('zones')
@Controller()
export class ZonesController {
  constructor(private readonly prisma: PrismaService) {}

  /** What the apps need: served governorates, delivery fees and visit fees. */
  @Public()
  @Get('coverage')
  async coverage() {
    const [zones, fees, free] = await Promise.all([
      allZones(this.prisma),
      serviceFees(this.prisma),
      this.prisma.setting.findUnique({ where: { key: 'delivery.freeOver' } }),
    ]);
    const freeOver = Number(free?.value);
    return {
      zones: zones.map(({ configured: _c, ...z }) => z),
      freeDeliveryOver: Number.isFinite(freeOver) && freeOver > 0 ? freeOver : null,
      serviceFees: fees,
    };
  }

  @ApiBearerAuth()
  @Get('zones')
  @RequirePermissions('service.read')
  zones() {
    return allZones(this.prisma);
  }

  @ApiBearerAuth()
  @Put('zones')
  @RequirePermissions('settings.write')
  async update(@Body() dto: UpdateZonesDto, @CurrentUser() user: AuthUser) {
    await this.prisma.$transaction([
      ...dto.zones.map((z) => {
        const data = {
          serviceEnabled: z.serviceEnabled,
          deliveryEnabled: z.deliveryEnabled,
          deliveryFee: z.deliveryFee,
          freeDeliveryOver: z.freeDeliveryOver ?? null,
          deliveryDays: z.deliveryDays ?? null,
        };
        return this.prisma.serviceZone.upsert({ where: { governorate: z.governorate }, update: data, create: { governorate: z.governorate, ...data } });
      }),
      this.prisma.auditLog.create({
        data: { actorId: user.id, action: 'zones.update', entity: 'ServiceZone', entityId: dto.zones.map((z) => z.governorate).join(',').slice(0, 190), data: dto.zones as unknown as Prisma.InputJsonValue },
      }),
    ]);
    return allZones(this.prisma);
  }

  /** Where the work is: per-governorate counts and map pins for open visits and customer addresses. */
  @ApiBearerAuth()
  @Get('zones/overview')
  @RequirePermissions('service.read')
  async overview() {
    const [addresses, open, techs] = await Promise.all([
      this.prisma.address.findMany({
        where: { archivedAt: null, customer: { phone: { not: { startsWith: 'deleted-' } } } },
        select: { governorate: true, customerId: true, latitude: true, longitude: true, customer: { select: { name: true } } },
      }),
      this.prisma.serviceRequest.findMany({
        where: { status: { in: [...OPEN] } },
        select: {
          id: true, number: true, status: true, kind: true, priority: true,
          customer: { select: { name: true } },
          address: { select: { governorate: true, latitude: true, longitude: true } },
        },
      }),
      this.prisma.technician.findMany({ where: { user: { isActive: true } }, select: { governorates: true } }),
    ]);

    const stats = new Map<string, { customers: Set<number>; openRequests: number; technicians: number }>();
    const s = (g: string) => {
      if (!stats.has(g)) stats.set(g, { customers: new Set(), openRequests: 0, technicians: 0 });
      return stats.get(g)!;
    };
    for (const a of addresses) s(a.governorate).customers.add(a.customerId);
    for (const r of open) s(r.address.governorate).openRequests++;
    for (const t of techs) for (const g of Array.isArray(t.governorates) ? (t.governorates as string[]) : []) s(g).technicians++;

    return {
      byGovernorate: [...stats.entries()]
        .map(([governorate, v]) => ({ governorate, customers: v.customers.size, openRequests: v.openRequests, technicians: v.technicians }))
        .sort((a, b) => b.customers - a.customers),
      requests: open
        .filter((r) => r.address.latitude != null && r.address.longitude != null)
        .map((r) => ({
          id: r.id, number: r.number, status: r.status, kind: r.kind, priority: r.priority, customer: r.customer.name,
          lat: Number(r.address.latitude), lng: Number(r.address.longitude),
        })),
      customers: addresses
        .filter((a) => a.latitude != null && a.longitude != null)
        .slice(0, 3000)
        .map((a) => ({ customerId: a.customerId, name: a.customer.name, lat: Number(a.latitude), lng: Number(a.longitude) })),
      pinned: addresses.filter((a) => a.latitude != null).length,
      totalAddresses: addresses.length,
    };
  }
}

@Module({ controllers: [ZonesController] })
export class ZonesModule {}
