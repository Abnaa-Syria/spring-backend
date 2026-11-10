import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { nextDocumentNumber } from '../common/document-number.js';
import { PageQuery, toPage } from '../common/pagination.js';
import { notifyStaff } from '../notifications/notifications.js';
import { deliveryQuote } from '../zones/pricing.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CustomerAppService } from './customer-app.service.js';
import { CheckoutDto, ShopQuery } from './dto.js';

const onSale: Prisma.ProductWhereInput = { isActive: true, isSoldOnline: true };

const productListSelect = {
  id: true, sku: true, type: true, nameAr: true, nameEn: true, subtitleAr: true, price: true, compareAtPrice: true, warrantyMonths: true,
  category: { select: { id: true, nameAr: true } },
  images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } },
} satisfies Prisma.ProductSelect;

/** Store, cart, favorites and orders for the customer app. */
@Injectable()
export class CommerceService {
  constructor(private readonly prisma: PrismaService, private readonly customers: CustomerAppService) {}

  /** Units available to sell online = stock in main warehouses (technician custody is excluded). */
  private async onlineStock(productIds: number[]) {
    const rows = await this.prisma.stockBalance.groupBy({
      by: ['productId'],
      where: { productId: { in: productIds }, warehouse: { type: 'MAIN', isActive: true } },
      _sum: { quantity: true },
    });
    return new Map(rows.map((r) => [r.productId, r._sum.quantity ?? 0]));
  }

  // ── Catalog (public) ──

  /** Categories that have something to sell; the thumbnail is the first product image in the category. */
  async categories() {
    const rows = await this.prisma.productCategory.findMany({
      where: { isActive: true, products: { some: onSale } },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true, nameAr: true, parentId: true,
        products: {
          where: { ...onSale, images: { some: {} } },
          take: 1,
          orderBy: { id: 'asc' },
          select: { images: { take: 1, orderBy: { sortOrder: 'asc' }, select: { url: true } } },
        },
      },
    });
    return rows.map(({ products, ...c }) => ({ ...c, image: products[0]?.images[0]?.url ?? null }));
  }

  async products(q: ShopQuery) {
    const where: Prisma.ProductWhereInput = {
      ...onSale,
      ...(q.categoryId && { categoryId: q.categoryId }),
      ...(q.type && { type: q.type }),
      ...(q.ids?.length && { id: { in: q.ids } }),
      ...(q.search && { OR: [{ nameAr: { contains: q.search } }, { nameEn: { contains: q.search } }, { sku: { contains: q.search } }] }),
    };
    const orderBy: Prisma.ProductOrderByWithRelationInput =
      q.sort === 'price_asc' ? { price: 'asc' } : q.sort === 'price_desc' ? { price: 'desc' } : { id: 'desc' };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({ where, select: productListSelect, orderBy, skip: q.skip, take: q.pageSize }),
      this.prisma.product.count({ where }),
    ]);
    const stock = await this.onlineStock(rows.map((r) => r.id));
    return toPage(rows.map((p) => ({ ...p, inStock: (stock.get(p.id) ?? 0) > 0 })), total, q);
  }

  async product(id: number) {
    const p = await this.prisma.product.findFirst({
      where: { id, ...onSale },
      select: {
        ...productListSelect, descriptionAr: true, replacementIntervalDays: true, features: true, specs: true,
        images: { orderBy: { sortOrder: 'asc' }, select: { url: true } },
      },
    });
    if (!p) throw new NotFoundException();
    // "منتجات مشابهة": same category first, then the same type, newest first.
    const similar = await this.prisma.product.findMany({
      where: {
        ...onSale,
        id: { not: id },
        OR: [...(p.category ? [{ categoryId: p.category.id }] : []), { type: p.type }],
      },
      orderBy: { id: 'desc' },
      take: 8,
      select: productListSelect,
    });
    const stock = await this.onlineStock([id, ...similar.map((s) => s.id)]);
    return {
      ...p,
      // null = never set (the app shows sensible defaults); [] = deliberately none.
      features: Array.isArray(p.features) ? p.features : null,
      specs: Array.isArray(p.specs) ? p.specs : [],
      inStock: (stock.get(id) ?? 0) > 0,
      similar: similar
        .sort((a, b) => Number(b.category?.id === p.category?.id) - Number(a.category?.id === p.category?.id))
        .map((s) => ({ ...s, inStock: (stock.get(s.id) ?? 0) > 0 })),
    };
  }

  // ── Favorites ──

  async favorites(userId: number) {
    const c = await this.customers.customerOf(userId);
    const favs = await this.prisma.favorite.findMany({
      where: { customerId: c.id, product: onSale },
      orderBy: { createdAt: 'desc' },
      select: { product: { select: productListSelect } },
    });
    return favs.map((f) => f.product);
  }

  async setFavorite(userId: number, productId: number, on: boolean) {
    const c = await this.customers.customerOf(userId);
    if (on) {
      await this.prisma.product.findFirstOrThrow({ where: { id: productId, ...onSale } });
      await this.prisma.favorite.upsert({
        where: { customerId_productId: { customerId: c.id, productId } },
        update: {},
        create: { customerId: c.id, productId },
      });
    } else {
      await this.prisma.favorite.deleteMany({ where: { customerId: c.id, productId } });
    }
  }

  // ── Cart ──

  /** Cart with the delivery fee for the chosen address (or the default one). */
  async cart(userId: number, addressId?: number) {
    const c = await this.customers.customerOf(userId);
    const cart = await this.prisma.cart.findUnique({
      where: { customerId: c.id },
      include: { items: { include: { product: { select: { ...productListSelect, isActive: true, isSoldOnline: true } } } } },
    });
    const items = (cart?.items ?? []).map((i) => ({
      productId: i.productId,
      quantity: i.quantity,
      product: i.product,
      available: i.product.isActive && i.product.isSoldOnline,
      lineTotal: i.product.price.mul(i.quantity),
    }));
    const subtotal = items.filter((i) => i.available).reduce((s, i) => s.plus(i.lineTotal), new Prisma.Decimal(0));
    const address = await this.prisma.address.findFirst({
      where: { customerId: c.id, archivedAt: null, ...(addressId ? { id: addressId } : {}) },
      orderBy: [{ isDefault: 'desc' }, { id: 'desc' }],
    });
    const delivery = address ? await deliveryQuote(this.prisma, address.governorate, subtotal, address.areaId) : null;
    const deliveryFee = new Prisma.Decimal(delivery?.fee ?? 0);
    return {
      items, subtotal, discount: 0, deliveryFee, total: subtotal.plus(deliveryFee), loyaltyPoints: c.loyaltyPoints,
      delivery: delivery && { ...delivery, addressId: address!.id },
    };
  }

  async setCartItem(userId: number, productId: number, quantity: number) {
    const c = await this.customers.customerOf(userId);
    const cart = await this.prisma.cart.upsert({ where: { customerId: c.id }, update: {}, create: { customerId: c.id } });
    if (quantity === 0) {
      await this.prisma.cartItem.deleteMany({ where: { cartId: cart.id, productId } });
    } else {
      await this.prisma.product.findFirstOrThrow({ where: { id: productId, ...onSale } });
      await this.prisma.cartItem.upsert({
        where: { cartId_productId: { cartId: cart.id, productId } },
        update: { quantity },
        create: { cartId: cart.id, productId, quantity },
      });
    }
    return this.cart(userId);
  }

  async clearCart(userId: number) {
    const c = await this.customers.customerOf(userId);
    await this.prisma.cartItem.deleteMany({ where: { cart: { customerId: c.id } } });
  }

  // ── Orders ──

  /**
   * Turns the cart into an order at today's prices. Online payment isn't connected yet,
   * so only cash on delivery is accepted. Same idempotency key → same order (no double orders on retry).
   */
  async checkout(userId: number, dto: CheckoutDto) {
    const c = await this.customers.customerOf(userId);
    const existing = await this.prisma.order.findUnique({ where: { idempotencyKey: dto.idempotencyKey } });
    if (existing) {
      if (existing.customerId !== c.id) throw new ConflictException('Idempotency key reused');
      return this.order(userId, existing.id);
    }
    if (dto.paymentMethod !== 'CASH') throw new BadRequestException('الدفع الإلكتروني غير متاح حالياً، اختر الدفع عند الاستلام');
    const address = await this.prisma.address.findFirst({ where: { id: dto.addressId, customerId: c.id, archivedAt: null } });
    if (!address) throw new BadRequestException('اختر عنوان التوصيل');

    const order = await this.prisma.$transaction(async (tx) => {
      const cart = await tx.cart.findUnique({ where: { customerId: c.id }, include: { items: { include: { product: true } } } });
      const lines = (cart?.items ?? []).filter((i) => i.product.isActive && i.product.isSoldOnline);
      if (!lines.length) throw new BadRequestException('السلة فارغة');
      const subtotal = lines.reduce((s, i) => s.plus(i.product.price.mul(i.quantity)), new Prisma.Decimal(0));
      const quote = await deliveryQuote(tx, address.governorate, subtotal, address.areaId);
      if (!quote.available) throw new BadRequestException(`للأسف لسه مش بنوصّل لـ${quote.area ? `منطقة ${quote.area}` : `محافظة ${address.governorate}`}`);
      const deliveryFee = new Prisma.Decimal(quote.fee);
      const created = await tx.order.create({
        data: {
          number: await nextDocumentNumber(tx, 'ORD'),
          customerId: c.id,
          addressId: address.id,
          paymentMethod: dto.paymentMethod,
          subtotal,
          deliveryFee,
          total: subtotal.plus(deliveryFee),
          notes: dto.notes,
          idempotencyKey: dto.idempotencyKey,
          items: {
            create: lines.map((i) => ({
              productId: i.productId,
              nameAr: i.product.nameAr,
              unitPrice: i.product.price,
              quantity: i.quantity,
              lineTotal: i.product.price.mul(i.quantity),
            })),
          },
          statusHistory: { create: { toStatus: 'NEW', changedById: userId } },
        },
      });
      await tx.cartItem.deleteMany({ where: { cartId: cart!.id } });
      await notifyStaff(tx, 'order.read', 'طلب شراء جديد من المتجر', `${created.number} — ${c.name} — ${subtotal} ج.م`, { orderId: created.id });
      return created;
    });
    return this.order(userId, order.id);
  }

  async orders(userId: number, q: PageQuery) {
    const c = await this.customers.customerOf(userId);
    const where = { customerId: c.id };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
        select: {
          id: true, number: true, status: true, total: true, createdAt: true,
          items: { select: { nameAr: true, quantity: true, product: { select: { images: { take: 1, select: { url: true } } } } } },
        },
      }),
      this.prisma.order.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async order(userId: number, id: number) {
    const c = await this.customers.customerOf(userId);
    const o = await this.prisma.order.findFirst({
      where: { id, customerId: c.id },
      include: {
        address: true,
        items: { include: { product: { select: { images: { take: 1, select: { url: true } } } } } },
        statusHistory: { orderBy: { id: 'asc' }, select: { toStatus: true, createdAt: true } },
        invoice: { select: { id: true, number: true } },
      },
    });
    if (!o) throw new NotFoundException();
    return { ...o, canCancel: o.status === 'NEW' };
  }

  async cancelOrder(userId: number, id: number) {
    const c = await this.customers.customerOf(userId);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
      const o = await tx.order.findFirst({ where: { id, customerId: c.id } });
      if (!o) throw new NotFoundException();
      if (o.status !== 'NEW') throw new ConflictException('لا يمكن إلغاء الطلب بعد بدء تجهيزه، تواصل مع خدمة العملاء');
      await tx.order.update({ where: { id }, data: { status: 'CANCELLED' } });
      await tx.orderStatusHistory.create({ data: { orderId: id, fromStatus: 'NEW', toStatus: 'CANCELLED', changedById: userId, note: 'إلغاء من العميل' } });
      await notifyStaff(tx, 'order.read', 'العميل ألغى طلب شراء', `${o.number} — ${c.name}`, { orderId: id });
      return { id, status: 'CANCELLED' as const };
    });
  }
}
