import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toPage } from '../common/pagination.js';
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

  async createProduct({ imageUrls, businessLineId, ...dto }: CreateProductDto) {
    const lineId = businessLineId
      ?? (await this.prisma.businessLine.findFirstOrThrow({ orderBy: { id: 'asc' } })).id;
    return this.prisma.product.create({
      data: {
        ...dto,
        businessLineId: lineId,
        images: imageUrls && { create: imageUrls.map((url, sortOrder) => ({ url, sortOrder })) },
      },
      include: productInclude,
    });
  }

  updateProduct(id: number, { imageUrls, ...dto }: UpdateProductDto) {
    return this.prisma.product.update({
      where: { id },
      data: {
        ...dto,
        ...(imageUrls && {
          images: { deleteMany: {}, create: imageUrls.map((url, sortOrder) => ({ url, sortOrder })) },
        }),
      },
      include: productInclude,
    });
  }
}
