import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toPage } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { replaceAddress } from './address.js';
import { resolveAddressArea } from '../zones/pricing.js';
import {
  AddressDto, CreateCustomerDto, CreateDeviceDto, CustomerQuery, UpdateCustomerDto,
} from './customers.dto.js';

const activeAddresses = { where: { archivedAt: null }, orderBy: { isDefault: 'desc' } } as const;

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: CustomerQuery) {
    const where: Prisma.CustomerWhereInput = q.search
      ? {
          OR: [
            { name: { contains: q.search } },
            { phone: { contains: q.search } },
            { altPhone: { contains: q.search } },
            { legacyCustomerId: q.search },
          ],
        }
      : {};
    const [items, total] = await this.prisma.$transaction([
      this.prisma.customer.findMany({
        where,
        skip: q.skip,
        take: q.pageSize,
        orderBy: { id: 'desc' },
        select: {
          id: true, name: true, phone: true, altPhone: true, legacyCustomerId: true,
          userId: true, createdAt: true,
          addresses: { ...activeAddresses, take: 1, select: { governorate: true, city: true, area: true } },
          _count: { select: { devices: true, serviceRequests: true, orders: true } },
        },
      }),
      this.prisma.customer.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  get(id: number) {
    return this.prisma.customer.findUniqueOrThrow({
      where: { id },
      select: {
        id: true, name: true, phone: true, altPhone: true, legacyCustomerId: true,
        nationalIdLast4: true, loyaltyPoints: true, userId: true, createdAt: true,
        addresses: activeAddresses,
        devices: {
          orderBy: { id: 'desc' },
          include: {
            product: { select: { id: true, nameAr: true, sku: true } },
            cartridges: {
              where: { removedAt: null },
              orderBy: { stage: 'asc' },
              include: { product: { select: { nameAr: true } } },
            },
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
      },
    });
  }

  async create({ address, ...dto }: CreateCustomerDto) {
    if (address) address = await resolveAddressArea(this.prisma, address);
    return this.prisma.customer.create({
      data: { ...dto, addresses: address && { create: { ...address, isDefault: true } } },
      include: { addresses: true },
    });
  }

  update(id: number, { address: _ignored, ...dto }: UpdateCustomerDto) {
    return this.prisma.customer.update({ where: { id }, data: dto });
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
