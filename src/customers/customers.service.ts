import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toPage } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { logActivity } from './activity.js';
import { replaceAddress } from './address.js';
import { resolveAddressArea } from '../zones/pricing.js';
import {
  ActivityQuery, AddressDto, CreateActivityDto, CreateCustomerDto, CreateDeviceDto, CustomerQuery, UpdateCustomerDto,
} from './customers.dto.js';

const activeAddresses = { where: { archivedAt: null }, orderBy: { isDefault: 'desc' } } as const;

/** Search box: name / phone (partial), card number / contract number / serial / legacy id (exact). */
export function customerSearchWhere(raw: string): Prisma.CustomerWhereInput {
  const q = raw.trim();
  return {
    OR: [
      { name: { contains: q } },
      { phone: { contains: q } },
      { altPhone: { contains: q } },
      { legacyCustomerId: q },
      { devices: { some: { OR: [{ legacyDeviceId: q }, { contractNumber: q }, { serialNumber: q }] } } },
    ],
  };
}

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: CustomerQuery) {
    const flag: Record<string, Prisma.CustomerWhereInput> = {
      blacklisted: { isBlacklisted: true },
      external: { devices: { some: { isExternal: true } } },
      installments: { devices: { some: { paymentType: 'INSTALLMENTS' } } },
      app: { userId: { not: null } },
    };
    const where: Prisma.CustomerWhereInput = {
      AND: [
        q.search ? customerSearchWhere(q.search) : {},
        q.line ? { devices: { some: { line: q.line } } } : {},
        q.flag ? flag[q.flag] : {},
      ],
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.customer.findMany({
        where,
        skip: q.skip,
        take: q.pageSize,
        orderBy: { id: 'desc' },
        select: {
          id: true, name: true, phone: true, altPhone: true, legacyCustomerId: true,
          userId: true, isBlacklisted: true, createdAt: true,
          addresses: { ...activeAddresses, take: 1, select: { governorate: true, city: true, area: true } },
          devices: { orderBy: { id: 'asc' }, select: { legacyDeviceId: true, line: true, isExternal: true, contractedAt: true, installedAt: true } },
          _count: { select: { devices: true, serviceRequests: true, orders: true } },
        },
      }),
      this.prisma.customer.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async lines() {
    const rows = await this.prisma.customerDevice.groupBy({ by: ['line'], where: { line: { not: null } }, _count: { _all: true }, orderBy: { line: 'asc' } });
    return rows.map((r) => ({ line: r.line!, devices: r._count._all }));
  }

  async get(id: number) {
    const c = await this.prisma.customer.findUniqueOrThrow({
      where: { id },
      select: {
        id: true, name: true, phone: true, altPhone: true, legacyCustomerId: true,
        nationalIdLast4: true, loyaltyPoints: true, userId: true, createdAt: true,
        notes: true, isBlacklisted: true, blacklistReason: true,
        addresses: activeAddresses,
        devices: {
          orderBy: { id: 'asc' },
          include: {
            product: { select: { id: true, nameAr: true, sku: true } },
            cartridges: {
              where: { removedAt: null },
              orderBy: { stage: 'asc' },
              include: { product: { select: { nameAr: true } } },
            },
            installmentPlan: { include: { installments: { orderBy: { seq: 'asc' } } } },
            maintenance: {
              where: { OR: [{ tdsIn: { not: null } }, { tdsOut: { not: null } }] },
              orderBy: { performedAt: 'desc' },
              take: 12,
              select: { id: true, performedAt: true, tdsIn: true, tdsOut: true },
            },
            _count: { select: { activities: true } },
          },
        },
        serviceRequests: {
          orderBy: { id: 'desc' },
          take: 20,
          select: {
            id: true, number: true, kind: true, status: true, priority: true, scheduledAt: true, createdAt: true,
            technician: { select: { id: true, user: { select: { name: true } } } },
          },
        },
        orders: {
          orderBy: { id: 'desc' },
          take: 20,
          select: { id: true, number: true, status: true, total: true, createdAt: true },
        },
        invoices: {
          orderBy: { id: 'desc' },
          take: 20,
          select: { id: true, number: true, status: true, total: true, issuedAt: true, serviceRequestId: true, orderId: true },
        },
        user: { select: { isActive: true, phone: true, lastLoginAt: true, createdAt: true } },
      },
    });
    const { user, ...rest } = c;
    const sessions = user ? await this.prisma.session.count({ where: { userId: c.userId!, revokedAt: null, expiresAt: { gt: new Date() } } }) : 0;
    return { ...rest, appAccount: user && { ...user, activeSessions: sessions } };
  }

  /** The customer's activity log (calls, visits, collections, complaints…), newest first. */
  async activities(customerId: number, q: ActivityQuery) {
    const where: Prisma.CustomerActivityWhereInput = { customerId, deviceId: q.deviceId, kind: q.kind };
    const [items, total, last] = await this.prisma.$transaction([
      this.prisma.customerActivity.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.pageSize,
        select: {
          id: true, deviceId: true, occurredAt: true, kind: true, text: true, amount: true, staffName: true, isLegacy: true,
          createdBy: { select: { name: true } },
        },
      }),
      this.prisma.customerActivity.count({ where }),
      this.prisma.customerActivity.findFirst({ where: { customerId }, orderBy: { occurredAt: 'desc' }, select: { occurredAt: true } }),
    ]);
    return { ...toPage(items, total, q), lastActivityAt: last?.occurredAt ?? null };
  }

  async addActivity(customerId: number, dto: CreateActivityDto, actorId: number) {
    await this.prisma.customer.findUniqueOrThrow({ where: { id: customerId }, select: { id: true } });
    if (dto.deviceId) await this.prisma.customerDevice.findFirstOrThrow({ where: { id: dto.deviceId, customerId } });
    const actor = await this.prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { id: true, name: true } });
    return this.prisma.$transaction((tx) => logActivity(tx, {
      customerId, deviceId: dto.deviceId, kind: dto.kind, text: dto.text.trim(), amount: dto.amount,
      occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : new Date(),
      createdById: actor.id, staffName: actor.name.slice(0, 80),
    }));
  }

  /** Suspends or re-activates the customer's app login. Suspending signs them out everywhere. */
  async setAppAccess(id: number, active: boolean, actorId: number) {
    const c = await this.prisma.customer.findUniqueOrThrow({ where: { id } });
    if (!c.userId) throw new BadRequestException('العميل ده لسه معملش حساب على التطبيق');
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: c.userId }, data: { isActive: active } }),
      ...(active ? [] : [
        this.prisma.session.updateMany({ where: { userId: c.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
        this.prisma.pushToken.deleteMany({ where: { userId: c.userId } }),
      ]),
      this.prisma.auditLog.create({ data: { actorId, action: active ? 'customer.app_enabled' : 'customer.app_suspended', entity: 'Customer', entityId: String(id) } }),
    ]);
    return this.get(id);
  }

  /** Ends every app session (e.g. a lost phone); the customer signs in again with an SMS code. */
  async signOutEverywhere(id: number, actorId: number) {
    const c = await this.prisma.customer.findUniqueOrThrow({ where: { id } });
    if (!c.userId) throw new BadRequestException('العميل ده لسه معملش حساب على التطبيق');
    await this.prisma.$transaction([
      this.prisma.session.updateMany({ where: { userId: c.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.prisma.pushToken.deleteMany({ where: { userId: c.userId } }),
      this.prisma.auditLog.create({ data: { actorId, action: 'customer.app_signout', entity: 'Customer', entityId: String(id) } }),
    ]);
    return this.get(id);
  }

  async create({ address, ...dto }: CreateCustomerDto) {
    if (address) address = await resolveAddressArea(this.prisma, address);
    return this.prisma.customer.create({
      data: { ...dto, addresses: address && { create: { ...address, isDefault: true } } },
      include: { addresses: true },
    });
  }

  /** A new mobile number also becomes the customer's app login. */
  async update(id: number, { address: _ignored, ...dto }: UpdateCustomerDto) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.customer.findUniqueOrThrow({ where: { id } });
      if (dto.phone && dto.phone !== c.phone && c.userId) {
        const taken = await tx.user.findFirst({ where: { phone: dto.phone, id: { not: c.userId } } });
        if (taken) throw new ConflictException('الرقم ده مستخدم في حساب تاني على التطبيق');
        await tx.user.update({ where: { id: c.userId }, data: { phone: dto.phone } });
      }
      if (dto.name && c.userId) await tx.user.update({ where: { id: c.userId }, data: { name: dto.name } });
      return tx.customer.update({ where: { id }, data: dto });
    });
  }

  async addAddress(customerId: number, dto: AddressDto, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.address.updateMany({ where: { customerId }, data: { isDefault: false } });
      }
      return tx.address.create({ data: { ...(await resolveAddressArea(tx, dto)), customerId, createdById: actorId } });
    });
  }

  replaceAddress(customerId: number, addressId: number, dto: AddressDto, actorId: number) {
    return this.prisma.$transaction((tx) => replaceAddress(tx, customerId, addressId, dto, actorId));
  }

  async addDevice(customerId: number, dto: CreateDeviceDto) {
    let modelName = dto.modelName;
    if (dto.productId) {
      const product = await this.prisma.product.findUniqueOrThrow({ where: { id: dto.productId } });
      modelName ??= product.nameAr;
    }
    if (!modelName) throw new BadRequestException('modelName or productId is required');
    if (dto.addressId) {
      await this.prisma.address.findFirstOrThrow({ where: { id: dto.addressId, customerId } });
    }
    return this.prisma.customerDevice.create({
      data: {
        customerId,
        productId: dto.productId,
        addressId: dto.addressId,
        modelName,
        serialNumber: dto.serialNumber,
        installedAt: dto.installedAt && new Date(dto.installedAt),
        nextMaintenanceAt: dto.nextMaintenanceAt && new Date(dto.nextMaintenanceAt),
      },
    });
  }
}
