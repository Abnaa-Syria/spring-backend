import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Module, Param, ParseIntPipe,
  Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString } from 'class-validator';
import { OrderStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { nextDocumentNumber } from '../common/document-number.js';
import { PageQuery, toPage } from '../common/pagination.js';
import { recordMovement } from '../inventory/stock-ledger.js';
import { notifyCustomer } from '../notifications/notify-customer.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { feeForNewRequest } from '../zones/pricing.js';

class OrderQuery extends PageQuery {
  @ApiPropertyOptional({ enum: OrderStatus }) @IsOptional() @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional() @IsOptional() @IsString()
  search?: string;
}

class OrderStatusDto {
  @ApiProperty({ enum: OrderStatus }) @IsEnum(OrderStatus)
  status: OrderStatus;

  @ApiPropertyOptional({ description: 'Main warehouse to ship from (defaults to the first one)' })
  @IsOptional() @IsInt()
  warehouseId?: number;

  @ApiPropertyOptional() @IsOptional() @IsString()
  note?: string;
}

const NEXT: Record<OrderStatus, OrderStatus[]> = {
  NEW: ['PREPARING', 'CANCELLED'],
  PREPARING: ['OUT_FOR_DELIVERY', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'CANCELLED'],
  DELIVERED: [],
  CANCELLED: [],
};

const CUSTOMER_MESSAGES: Partial<Record<OrderStatus, string>> = {
  PREPARING: 'جاري تجهيز طلبك',
  OUT_FOR_DELIVERY: 'طلبك خرج للتوصيل',
  DELIVERED: 'تم توصيل طلبك',
  CANCELLED: 'تم إلغاء طلبك',
};

@Injectable()
export class OrdersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: OrderQuery) {
    const where: Prisma.OrderWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.search && {
        OR: [{ number: { contains: q.search } }, { customer: { name: { contains: q.search } } }, { customer: { phone: { contains: q.search } } }],
      }),
    };
    const [items, total, byStatus] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
        include: {
          customer: { select: { id: true, name: true, phone: true } },
          address: { select: { city: true, area: true } },
          _count: { select: { items: true } },
        },
      }),
      this.prisma.order.count({ where }),
      this.prisma.order.groupBy({ by: ['status'], _count: { _all: true }, orderBy: { status: 'asc' } }),
    ]);
    return {
      ...toPage(items, total, q),
      byStatus: Object.fromEntries(byStatus.map((s) => [s.status, (s._count as { _all: number })._all])),
    };
  }

  get(id: number) {
    return this.prisma.order.findUniqueOrThrow({
      where: { id },
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        address: true,
        items: { include: { product: { select: { sku: true, type: true } } } },
        statusHistory: { orderBy: { id: 'asc' }, include: { changedBy: { select: { name: true } } } },
        invoice: { select: { id: true, number: true, total: true } },
      },
    });
  }

  /**
   * Moves an order through fulfilment:
   *  - OUT_FOR_DELIVERY: products leave the main warehouse (SALE movements).
   *  - DELIVERED: cash collected on delivery → invoice + confirmed payment; each device sold becomes a customer
   *    device and an installation request is opened for the office to schedule.
   *  - CANCELLED after dispatch: products return to the warehouse.
   */
  async setStatus(id: number, dto: OrderStatusDto, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
      const o = await tx.order.findUniqueOrThrow({ where: { id }, include: { items: { include: { product: true } } } });
      if (!NEXT[o.status].includes(dto.status)) {
        throw new ConflictException(`لا يمكن نقل الطلب من ${o.status} إلى ${dto.status}`);
      }

      const dispatchNote = `طلب ${o.number}`;
      if (dto.status === 'OUT_FOR_DELIVERY') {
        const wh = dto.warehouseId
          ? await tx.warehouse.findFirst({ where: { id: dto.warehouseId, type: 'MAIN', isActive: true } })
          : await tx.warehouse.findFirst({ where: { type: 'MAIN', isActive: true }, orderBy: { id: 'asc' } });
        if (!wh) throw new BadRequestException('اختر مخزناً رئيسياً للشحن');
        for (const item of [...o.items].sort((a, b) => a.productId - b.productId)) {
          await recordMovement(tx, {
            type: 'SALE', productId: item.productId, quantity: item.quantity, fromWarehouseId: wh.id,
            note: dispatchNote, createdById: actorId,
          });
        }
      }

      if (dto.status === 'CANCELLED' && o.status === 'OUT_FOR_DELIVERY') {
        const out = await tx.stockMovement.findMany({ where: { type: 'SALE', note: dispatchNote } });
        for (const m of out) {
          await recordMovement(tx, {
            type: 'ADJUSTMENT_IN', productId: m.productId, quantity: m.quantity, toWarehouseId: m.fromWarehouseId!,
            note: `مرتجع — إلغاء ${o.number}`, createdById: actorId, approvedById: actorId,
          });
        }
      }

      if (dto.status === 'DELIVERED') {
        const invoice = await tx.invoice.create({
          data: {
            number: await nextDocumentNumber(tx, 'INV'),
            customerId: o.customerId,
            orderId: o.id,
            subtotal: o.subtotal.plus(o.deliveryFee),
            discount: o.discount.plus(o.pointsDiscount),
            total: o.total,
            idempotencyKey: `order-${o.id}-${randomUUID()}`,
            issuedById: actorId,
            items: {
              create: [
                ...o.items.map((i) => ({
                  productId: i.productId, description: i.nameAr, unitPrice: i.unitPrice, quantity: i.quantity, lineTotal: i.lineTotal,
                })),
                ...(o.deliveryFee.gt(0) ? [{ description: 'رسوم التوصيل', unitPrice: o.deliveryFee, quantity: 1, lineTotal: o.deliveryFee }] : []),
              ],
            },
          },
        });
        await tx.payment.create({
          data: { invoiceId: invoice.id, method: o.paymentMethod, amount: o.total, status: o.paymentMethod === 'CASH' ? 'CONFIRMED' : 'PENDING_VERIFICATION', verifiedById: actorId, verifiedAt: new Date() },
        });

        for (const item of o.items.filter((i) => i.product.type === 'DEVICE')) {
          for (let n = 0; n < item.quantity; n++) {
            const device = await tx.customerDevice.create({
              data: { customerId: o.customerId, productId: item.productId, addressId: o.addressId, modelName: item.nameAr },
            });
            await tx.serviceRequest.create({
              data: {
                number: await nextDocumentNumber(tx, 'SR'),
                customerId: o.customerId,
                addressId: o.addressId,
                deviceId: device.id,
                kind: 'INSTALLATION',
                serviceFee: await feeForNewRequest(tx, 'INSTALLATION', { fromStoreOrder: true }),
                source: 'CUSTOMER_APP',
                status: 'PENDING',
                description: `تركيب جهاز من ${o.number}`,
                createdById: actorId,
                statusHistory: { create: { toStatus: 'PENDING', changedById: actorId, note: `تلقائي من ${o.number}` } },
              },
            });
          }
        }
      }

      await tx.order.update({ where: { id }, data: { status: dto.status } });
      await tx.orderStatusHistory.create({
        data: { orderId: id, fromStatus: o.status, toStatus: dto.status, changedById: actorId, note: dto.note },
      });
      const msg = CUSTOMER_MESSAGES[dto.status];
      if (msg) await notifyCustomer(tx, o.customerId, msg, o.number, { orderId: id });
      return { id, status: dto.status };
    });
  }
}

@ApiTags('orders')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(private readonly svc: OrdersService) {}

  @Get()
  @RequirePermissions('order.read')
  list(@Query() q: OrderQuery) {
    return this.svc.list(q);
  }

  @Get(':id')
  @RequirePermissions('order.read')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermissions('order.write')
  setStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: OrderStatusDto, @CurrentUser() user: AuthUser) {
    return this.svc.setStatus(id, dto, user.id);
  }
}

@Module({ controllers: [OrdersController], providers: [OrdersService] })
export class OrdersModule {}
