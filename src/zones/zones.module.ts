import {
  Body, ConflictException, Controller, Delete, Get, HttpCode, Module, NotFoundException, Param, ParseIntPipe, Patch, Post, Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min, ValidateNested,
} from 'class-validator';
import { CurrentUser, Public, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { serviceFees } from './pricing.js';

const OPEN = ['PENDING', 'SCHEDULED', 'ASSIGNED', 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'] as const;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value);
const num = (v: Prisma.Decimal | null | undefined) => (v == null ? null : v.toNumber());

class GovernorateSettingsDto {
  @ApiProperty() @IsInt() id: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() serviceEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() deliveryEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(100000) deliveryFee?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1000000) freeDeliveryOver?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(60) deliveryDays?: number | null;
}

class UpdateGovernoratesDto {
  @ApiProperty({ type: [GovernorateSettingsDto] }) @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => GovernorateSettingsDto)
  governorates: GovernorateSettingsDto[];
}

class CreateGovernorateDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(2, 60, { message: 'اسم المحافظة من 2 لـ 60 حرف' })
  name: string;
}

class UpdateGovernorateDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(2, 60, { message: 'اسم المحافظة من 2 لـ 60 حرف' })
  name?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
}

class AreaDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(2, 80, { message: 'اسم المنطقة من 2 لـ 80 حرف' })
  name: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  /** null = same as the governorate */
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsBoolean() serviceEnabled?: boolean | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsBoolean() deliveryEnabled?: boolean | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(100000) deliveryFee?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(60) deliveryDays?: number | null;
}

class UpdateAreaDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(2, 80, { message: 'اسم المنطقة من 2 لـ 80 حرف' })
  name?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsBoolean() serviceEnabled?: boolean | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsBoolean() deliveryEnabled?: boolean | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(100000) deliveryFee?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(60) deliveryDays?: number | null;
}

/** Keeps only the keys the client actually sent (an explicit null clears an area override). */
const sent = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

@ApiTags('zones')
@Controller()
export class ZonesController {
  constructor(private readonly prisma: PrismaService) {}

  private audit(actorId: number, action: string, entityId: string | number, data: unknown) {
    return this.prisma.auditLog.create({ data: { actorId, action, entity: 'Governorate', entityId: String(entityId), data: data as Prisma.InputJsonValue } });
  }

  /** What the apps need: active governorates with their areas (effective settings), delivery and visit fees. */
  @Public()
  @Get('coverage')
  async coverage() {
    const [govs, fees, free] = await Promise.all([
      this.prisma.governorate.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { areas: { where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] } },
      }),
      serviceFees(this.prisma),
      this.prisma.setting.findUnique({ where: { key: 'delivery.freeOver' } }),
    ]);
    const freeOver = Number(free?.value);
    const governorates = govs.map((g) => ({
      id: g.id,
      name: g.name,
      serviceEnabled: g.serviceEnabled,
      deliveryEnabled: g.deliveryEnabled,
      deliveryFee: g.deliveryFee.toNumber(),
      freeDeliveryOver: num(g.freeDeliveryOver),
      deliveryDays: g.deliveryDays,
      areas: g.areas.map((a) => ({
        id: a.id,
        name: a.name,
        serviceEnabled: a.serviceEnabled ?? g.serviceEnabled,
        deliveryEnabled: a.deliveryEnabled ?? g.deliveryEnabled,
        deliveryFee: a.deliveryFee != null ? a.deliveryFee.toNumber() : g.deliveryFee.toNumber(),
        deliveryDays: a.deliveryDays ?? g.deliveryDays,
      })),
    }));
    return {
      governorates,
      // Older app versions read this flat list.
      zones: governorates.map((g) => ({ governorate: g.name, serviceEnabled: g.serviceEnabled, deliveryEnabled: g.deliveryEnabled, deliveryFee: g.deliveryFee, deliveryDays: g.deliveryDays, freeDeliveryOver: g.freeDeliveryOver })),
      freeDeliveryOver: Number.isFinite(freeOver) && freeOver > 0 ? freeOver : null,
      serviceFees: fees,
    };
  }

  /** Every governorate (active or not) with raw area settings, for the dashboard. */
  @ApiBearerAuth()
  @Get('zones')
  @RequirePermissions('service.read')
  async list() {
    const govs = await this.prisma.governorate.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { areas: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { _count: { select: { addresses: { where: { archivedAt: null } } } } } } },
    });
    return govs.map((g) => ({
      id: g.id, name: g.name, sortOrder: g.sortOrder, isActive: g.isActive,
      serviceEnabled: g.serviceEnabled, deliveryEnabled: g.deliveryEnabled, deliveryFee: g.deliveryFee.toNumber(),
      freeDeliveryOver: num(g.freeDeliveryOver), deliveryDays: g.deliveryDays,
      areas: g.areas.map((a) => ({
        id: a.id, name: a.name, isActive: a.isActive, serviceEnabled: a.serviceEnabled, deliveryEnabled: a.deliveryEnabled,
        deliveryFee: num(a.deliveryFee), deliveryDays: a.deliveryDays, addresses: a._count.addresses,
      })),
    }));
  }

  /** Bulk edit of the governorates table. */
  @ApiBearerAuth()
  @Put('zones')
  @RequirePermissions('settings.write')
  async update(@Body() dto: UpdateGovernoratesDto, @CurrentUser() user: AuthUser) {
    await this.prisma.$transaction([
      ...dto.governorates.map(({ id, ...rest }) => this.prisma.governorate.update({ where: { id }, data: sent(rest) })),
      this.audit(user.id, 'zones.update', dto.governorates.map((g) => g.id).join(',').slice(0, 190), dto.governorates),
    ]);
    return this.list();
  }

  @ApiBearerAuth()
  @Post('zones/governorates')
  @RequirePermissions('settings.write')
  async addGovernorate(@Body() dto: CreateGovernorateDto, @CurrentUser() user: AuthUser) {
    if (await this.prisma.governorate.findUnique({ where: { name: dto.name } })) throw new ConflictException('المحافظة دي موجودة بالفعل');
    const last = await this.prisma.governorate.aggregate({ _max: { sortOrder: true } });
    const g = await this.prisma.governorate.create({ data: { name: dto.name, sortOrder: (last._max.sortOrder ?? 0) + 10 } });
    await this.audit(user.id, 'zones.governorate.create', g.id, { name: g.name });
    return g;
  }

  /** Renaming updates the addresses and technicians that carry the old name. */
  @ApiBearerAuth()
  @Patch('zones/governorates/:id')
  @RequirePermissions('settings.write')
  async updateGovernorate(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateGovernorateDto, @CurrentUser() user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const g = await tx.governorate.findUnique({ where: { id } });
      if (!g) throw new NotFoundException();
      if (dto.name && dto.name !== g.name) {
        if (await tx.governorate.findUnique({ where: { name: dto.name } })) throw new ConflictException('فيه محافظة تانية بنفس الاسم');
        await tx.address.updateMany({ where: { governorate: g.name }, data: { governorate: dto.name } });
        const techs = await tx.technician.findMany({ select: { id: true, governorates: true } });
        for (const t of techs) {
          const list = Array.isArray(t.governorates) ? (t.governorates as string[]) : [];
          if (list.includes(g.name)) await tx.technician.update({ where: { id: t.id }, data: { governorates: list.map((x) => (x === g.name ? dto.name! : x)) } });
        }
      }
      const updated = await tx.governorate.update({ where: { id }, data: sent(dto) });
      await tx.auditLog.create({ data: { actorId: user.id, action: 'zones.governorate.update', entity: 'Governorate', entityId: String(id), data: { from: g.name, ...dto } } });
      return updated;
    });
  }

  /** Only unused governorates can be deleted; ones with addresses are switched off instead. */
  @ApiBearerAuth()
  @Delete('zones/governorates/:id')
  @HttpCode(204)
  @RequirePermissions('settings.write')
  async deleteGovernorate(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    const g = await this.prisma.governorate.findUnique({ where: { id } });
    if (!g) throw new NotFoundException();
    const used = await this.prisma.address.count({ where: { governorate: g.name } });
    if (used) throw new ConflictException(`المحافظة دي عليها ${used} عنوان؛ اقفلها (إخفاء) بدل ما تمسحها`);
    await this.prisma.$transaction([this.prisma.governorate.delete({ where: { id } }), this.audit(user.id, 'zones.governorate.delete', id, { name: g.name })]);
  }

  @ApiBearerAuth()
  @Post('zones/governorates/:id/areas')
  @RequirePermissions('settings.write')
  async addArea(@Param('id', ParseIntPipe) id: number, @Body() dto: AreaDto, @CurrentUser() user: AuthUser) {
    const g = await this.prisma.governorate.findUnique({ where: { id } });
    if (!g) throw new NotFoundException();
    if (await this.prisma.serviceArea.findUnique({ where: { governorateId_name: { governorateId: id, name: dto.name } } })) {
      throw new ConflictException('المنطقة دي موجودة بالفعل في المحافظة');
    }
    const last = await this.prisma.serviceArea.aggregate({ where: { governorateId: id }, _max: { sortOrder: true } });
    const a = await this.prisma.serviceArea.create({ data: { ...sent(dto), name: dto.name, governorateId: id, sortOrder: (last._max.sortOrder ?? 0) + 10 } });
    // Link existing addresses that already typed this area name.
    await this.prisma.address.updateMany({ where: { governorate: g.name, area: a.name, areaId: null }, data: { areaId: a.id } });
    await this.audit(user.id, 'zones.area.create', a.id, { governorate: g.name, ...dto });
    return a;
  }

  @ApiBearerAuth()
  @Patch('zones/areas/:id')
  @RequirePermissions('settings.write')
  async updateArea(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAreaDto, @CurrentUser() user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.serviceArea.findUnique({ where: { id } });
      if (!a) throw new NotFoundException();
      if (dto.name && dto.name !== a.name) {
        if (await tx.serviceArea.findUnique({ where: { governorateId_name: { governorateId: a.governorateId, name: dto.name } } })) {
          throw new ConflictException('فيه منطقة تانية بنفس الاسم في المحافظة');
        }
        await tx.address.updateMany({ where: { areaId: id }, data: { area: dto.name } });
      }
      const updated = await tx.serviceArea.update({ where: { id }, data: sent(dto) });
      await tx.auditLog.create({ data: { actorId: user.id, action: 'zones.area.update', entity: 'ServiceArea', entityId: String(id), data: { from: a.name, ...dto } as Prisma.InputJsonValue } });
      return updated;
    });
  }

  /** Addresses keep the area name as text; technicians stop covering it. */
  @ApiBearerAuth()
  @Delete('zones/areas/:id')
  @HttpCode(204)
  @RequirePermissions('settings.write')
  async deleteArea(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    const a = await this.prisma.serviceArea.findUnique({ where: { id } });
    if (!a) throw new NotFoundException();
    await this.prisma.$transaction(async (tx) => {
      const techs = await tx.technician.findMany({ select: { id: true, areaIds: true } });
      for (const t of techs) {
        const list = Array.isArray(t.areaIds) ? (t.areaIds as number[]) : [];
        if (list.includes(id)) await tx.technician.update({ where: { id: t.id }, data: { areaIds: list.filter((x) => x !== id) } });
      }
      await tx.serviceArea.delete({ where: { id } });
      await tx.auditLog.create({ data: { actorId: user.id, action: 'zones.area.delete', entity: 'ServiceArea', entityId: String(id), data: { name: a.name } } });
    });
  }

  /** Where the work is: per-governorate and per-area counts, and map pins for open visits and customer addresses. */
  @ApiBearerAuth()
  @Get('zones/overview')
  @RequirePermissions('service.read')
  async overview() {
    const [addresses, open, techs] = await Promise.all([
      this.prisma.address.findMany({
        where: { archivedAt: null, customer: { phone: { not: { startsWith: 'deleted-' } } } },
        select: { governorate: true, areaId: true, customerId: true, latitude: true, longitude: true, customer: { select: { name: true } } },
      }),
      this.prisma.serviceRequest.findMany({
        where: { status: { in: [...OPEN] } },
        select: {
          id: true, number: true, status: true, kind: true, priority: true,
          customer: { select: { name: true } },
          address: { select: { governorate: true, areaId: true, latitude: true, longitude: true } },
        },
      }),
      this.prisma.technician.findMany({ where: { user: { isActive: true } }, select: { governorates: true, areaIds: true } }),
    ]);

    type Stat = { customers: Set<number>; openRequests: number; technicians: number };
    const byGov = new Map<string, Stat>();
    const byArea = new Map<number, Stat>();
    const stat = <K>(m: Map<K, Stat>, k: K) => {
      if (!m.has(k)) m.set(k, { customers: new Set(), openRequests: 0, technicians: 0 });
      return m.get(k)!;
    };
    for (const a of addresses) {
      stat(byGov, a.governorate).customers.add(a.customerId);
      if (a.areaId) stat(byArea, a.areaId).customers.add(a.customerId);
    }
    for (const r of open) {
      stat(byGov, r.address.governorate).openRequests++;
      if (r.address.areaId) stat(byArea, r.address.areaId).openRequests++;
    }
    for (const t of techs) {
      for (const g of Array.isArray(t.governorates) ? (t.governorates as string[]) : []) stat(byGov, g).technicians++;
      for (const id of Array.isArray(t.areaIds) ? (t.areaIds as number[]) : []) stat(byArea, id).technicians++;
    }
    const flat = <K>(m: Map<K, Stat>) => [...m.entries()].map(([k, v]) => ({ key: k, customers: v.customers.size, openRequests: v.openRequests, technicians: v.technicians }));

    return {
      byGovernorate: flat(byGov).map(({ key, ...v }) => ({ governorate: key, ...v })).sort((a, b) => b.customers - a.customers),
      byArea: flat(byArea).map(({ key, ...v }) => ({ areaId: key, ...v })),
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
