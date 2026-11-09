import { BadRequestException, Body, Controller, Get, Injectable, Module, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { CurrentUser, Public, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';

type Kind = 'int' | 'phone' | 'text' | 'email' | 'money' | 'bool';

/** The only settings the dashboard may change, with their defaults and validation. */
export const SETTINGS: Record<string, { kind: Kind; default: number | string | boolean; min?: number; max?: number; public?: boolean }> = {
  'maintenance.intervalDays': { kind: 'int', default: 90, min: 7, max: 730 },
  'maintenance.reminderDays': { kind: 'int', default: 7, min: 1, max: 60 },
  'company.name': { kind: 'text', default: 'Spring', public: true },
  'company.supportPhone': { kind: 'phone', default: '', public: true },
  'company.whatsapp': { kind: 'phone', default: '', public: true },
  'company.email': { kind: 'email', default: '', public: true },
  'inventory.lowStockThreshold': { kind: 'int', default: 5, min: 0, max: 1000 },
  // Visit fee per service kind, added to the visit invoice and shown when booking.
  'fees.INSTALLATION': { kind: 'money', default: 0, max: 100000, public: true },
  'fees.PERIODIC_MAINTENANCE': { kind: 'money', default: 0, max: 100000, public: true },
  'fees.CARTRIDGE_REPLACEMENT': { kind: 'money', default: 0, max: 100000, public: true },
  'fees.FAULT_REPORT': { kind: 'money', default: 0, max: 100000, public: true },
  /** Installing a device bought from the store is free. */
  'fees.freeInstallForStoreDevices': { kind: 'bool', default: true },
  /** Store orders at or above this subtotal ship free (0 = never). A governorate can override it. */
  'delivery.freeOver': { kind: 'money', default: 0, max: 1000000, public: true },
};

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async all() {
    const rows = await this.prisma.setting.findMany({ where: { key: { in: Object.keys(SETTINGS) } } });
    return Object.fromEntries(Object.entries(SETTINGS).map(([k, def]) => {
      const v = rows.find((r) => r.key === k)?.value ?? def.default;
      return [k, def.kind === 'bool' ? v === true || v === 1 : v];
    }));
  }

  async publicConfig() {
    const all = await this.all();
    return Object.fromEntries(Object.entries(all).filter(([k]) => SETTINGS[k].public));
  }

  async update(values: Record<string, unknown>, actorId: number) {
    const clean: Record<string, number | string> = {}; // bools are stored as 1/0
    for (const [k, v] of Object.entries(values)) {
      const def = SETTINGS[k];
      if (!def) throw new BadRequestException(`إعداد غير معروف: ${k}`);
      if (def.kind === 'int') {
        const n = Number(v);
        if (!Number.isInteger(n) || n < (def.min ?? 0) || n > (def.max ?? Infinity)) {
          throw new BadRequestException(`قيمة غير صحيحة لـ ${k} (من ${def.min} إلى ${def.max})`);
        }
        clean[k] = n;
      } else if (def.kind === 'phone') {
        const s = String(v ?? '').replace(/\s/g, '');
        if (s && !/^\+?\d{3,15}$/.test(s)) throw new BadRequestException(`رقم غير صحيح لـ ${k}`);
        clean[k] = s;
      } else if (def.kind === 'money') {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0 || n > (def.max ?? Infinity)) throw new BadRequestException(`مبلغ غير صحيح لـ ${k}`);
        clean[k] = Math.round(n * 100) / 100;
      } else if (def.kind === 'bool') {
        clean[k] = v === true || v === 'true' || v === 1 ? 1 : 0;
      } else if (def.kind === 'email') {
        const e = String(v ?? '').trim();
        if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new BadRequestException('بريد إلكتروني غير صحيح');
        clean[k] = e.slice(0, 120);
      } else {
        clean[k] = String(v ?? '').trim().slice(0, 120);
      }
    }
    await this.prisma.$transaction([
      ...Object.entries(clean).map(([key, value]) =>
        this.prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value } }),
      ),
      this.prisma.auditLog.create({
        data: { actorId, action: 'settings.update', entity: 'Setting', entityId: Object.keys(clean).join(','), data: clean as Prisma.InputJsonValue },
      }),
    ]);
    return this.all();
  }
}

@ApiTags('settings')
@Controller()
export class SettingsController {
  constructor(private readonly svc: SettingsService) {}

  /** Public values the apps show (company name, support numbers). */
  @Public()
  @Get('config')
  config() {
    return this.svc.publicConfig();
  }

  @ApiBearerAuth()
  @Get('settings')
  @RequirePermissions('settings.write')
  all() {
    return this.svc.all();
  }

  @ApiBearerAuth()
  @Put('settings')
  @RequirePermissions('settings.write')
  update(@Body() body: Record<string, unknown>, @CurrentUser() user: AuthUser) {
    return this.svc.update(body, user.id);
  }
}

@Module({ controllers: [SettingsController], providers: [SettingsService], exports: [SettingsService] })
export class SettingsModule {}
