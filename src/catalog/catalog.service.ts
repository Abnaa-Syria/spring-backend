import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toPage } from '../common/pagination.js';
import { recordMovement } from '../inventory/stock-ledger.js';
import { setting } from '../maintenance/schedule.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  CategoryDto, CreateProductDto, ProductQuery, UpdateCategoryDto, UpdateProductDto,
} from './catalog.dto.js';

const productInclude = {
  category: { select: { id: true, nameAr: true } },
  images: { orderBy: { sortOrder: 'asc' }, select: { id: true, url: true } },
} satisfies Prisma.ProductInclude;

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  businessLines() {
    return this.prisma.businessLine.findMany({ orderBy: { id: 'asc' } });
  }

  categories() {
    return this.prisma.productCategory.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      include: { _count: { select: { products: true } } },
    });
  }

  createCategory(dto: CategoryDto) {
    return this.prisma.productCategory.create({ data: dto });
  }

  updateCategory(id: number, dto: UpdateCategoryDto) {
    return this.prisma.productCategory.update({ where: { id }, data: dto });
  }

  async products(q: ProductQuery) {
    const where: Prisma.ProductWhereInput = {
      ...(q.categoryId && { categoryId: q.categoryId }),
      ...(q.type && { type: q.type }),
      ...(q.isActive !== undefined && { isActive: q.isActive }),
      ...(q.search && {
        OR: [{ nameAr: { contains: q.search } }, { nameEn: { contains: q.search } }, { sku: { contains: q.search } }],
      }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where, include: productInclude, skip: q.skip, take: q.pageSize, orderBy: { id: 'desc' },
      }),
      this.prisma.product.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  product(id: number) {
    return this.prisma.product.findUniqueOrThrow({ where: { id }, include: productInclude });
  }

  /**
   * Creates the product; an opening quantity is received into the main warehouse in the same
   * transaction, through the stock ledger like any other receipt.
   */
  async createProduct({ imageUrls, businessLineId, openingStock, features, specs, ...dto }: CreateProductDto, actorId: number) {
    const lineId = businessLineId
      ?? (await this.prisma.businessLine.findFirstOrThrow({ orderBy: { id: 'asc' } })).id;
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          ...dto,
          features: features as Prisma.InputJsonValue | undefined,
          specs: specs as unknown as Prisma.InputJsonValue | undefined,
          businessLineId: lineId,
          images: imageUrls && { create: imageUrls.map((url, sortOrder) => ({ url, sortOrder })) },
        },
        include: productInclude,
      });
      if (openingStock) {
        const main = await tx.warehouse.findFirst({ where: { type: 'MAIN', isActive: true }, orderBy: { id: 'asc' } });
        if (!main) throw new BadRequestException('لا يوجد مخزن رئيسي مفعل لاستلام الرصيد الافتتاحي');
        await recordMovement(tx, {
          type: 'RECEIPT', productId: product.id, quantity: openingStock, toWarehouseId: main.id,
          note: 'رصيد افتتاحي عند إضافة المنتج', createdById: actorId,
        });
      }
      return product;
    });
  }

  updateProduct(id: number, { imageUrls, features, specs, ...dto }: UpdateProductDto) {
    return this.prisma.product.update({
      where: { id },
      data: {
        ...dto,
        ...(features !== undefined && { features: features as Prisma.InputJsonValue }),
        ...(specs !== undefined && { specs: specs as unknown as Prisma.InputJsonValue }),
        ...(imageUrls && {
          images: { deleteMany: {}, create: imageUrls.map((url, sortOrder) => ({ url, sortOrder })) },
        }),
      },
      include: productInclude,
    });
  }

  /** Where the product is: main warehouse(s) and each technician's custody. */
  async productStock(id: number) {
    await this.prisma.product.findUniqueOrThrow({ where: { id }, select: { id: true } });
    const rows = await this.prisma.stockBalance.findMany({
      where: { productId: id, quantity: { gt: 0 } },
      select: {
        quantity: true,
        warehouse: { select: { id: true, name: true, type: true, technician: { select: { id: true, user: { select: { name: true } } } } } },
      },
      orderBy: { quantity: 'desc' },
    });
    const main = rows.filter((r) => r.warehouse.type === 'MAIN').reduce((s, r) => s + r.quantity, 0);
    const custody = rows.filter((r) => r.warehouse.type !== 'MAIN').reduce((s, r) => s + r.quantity, 0);
    return {
      main,
      custody,
      total: main + custody,
      lowStockThreshold: await setting(this.prisma, 'inventory.lowStockThreshold'),
      warehouses: rows.map((r) => ({
        id: r.warehouse.id,
        name: r.warehouse.type === 'MAIN' ? r.warehouse.name : (r.warehouse.technician?.user.name ?? r.warehouse.name),
        type: r.warehouse.type,
        technicianId: r.warehouse.technician?.id ?? null,
        quantity: r.quantity,
      })),
    };
  }
}
