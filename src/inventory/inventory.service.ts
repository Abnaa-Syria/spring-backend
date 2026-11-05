import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toPage } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AdjustmentDto, BalanceQuery, MovementQuery, ReceiptDto, StockCountDto, TransferDto,
} from './inventory.dto.js';
import { normalizeLines, recordMovement } from './stock-ledger.js';

const productBrief = { select: { id: true, sku: true, nameAr: true, type: true } } as const;
const warehouseBrief = { select: { id: true, name: true, type: true } } as const;

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async warehouses() {
    const [warehouses, totals] = await Promise.all([
      this.prisma.warehouse.findMany({
        orderBy: [{ type: 'asc' }, { id: 'asc' }],
        include: { technician: { select: { id: true, code: true, user: { select: { name: true, isActive: true } } } } },
      }),
      this.prisma.stockBalance.groupBy({
        by: ['warehouseId'],
        where: { quantity: { gt: 0 } },
        _sum: { quantity: true },
        _count: { productId: true },
      }),
    ]);
    const byId = new Map(totals.map((t) => [t.warehouseId, t]));
    return warehouses.map((w) => ({
      ...w,
      totalUnits: byId.get(w.id)?._sum.quantity ?? 0,
      productCount: byId.get(w.id)?._count.productId ?? 0,
    }));
  }

  createWarehouse(name: string) {
    return this.prisma.warehouse.create({ data: { name, type: 'MAIN' } });
  }

  async balances(q: BalanceQuery) {
    const where: Prisma.StockBalanceWhereInput = {
      ...(q.warehouseId && { warehouseId: q.warehouseId }),
      ...(q.productId && { productId: q.productId }),
      ...(!q.includeZero && { quantity: { gt: 0 } }),
      ...(q.search && {
        product: { OR: [{ nameAr: { contains: q.search } }, { sku: { contains: q.search } }] },
      }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.stockBalance.findMany({
        where,
        include: { product: productBrief, warehouse: warehouseBrief },
        orderBy: [{ warehouseId: 'asc' }, { productId: 'asc' }],
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.stockBalance.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async movements(q: MovementQuery) {
    const where: Prisma.StockMovementWhereInput = {
      ...(q.warehouseId && { OR: [{ fromWarehouseId: q.warehouseId }, { toWarehouseId: q.warehouseId }] }),
      ...(q.productId && { productId: q.productId }),
      ...(q.type && { type: q.type }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.stockMovement.findMany({
        where,
        include: {
          product: productBrief,
          fromWarehouse: warehouseBrief,
          toWarehouse: warehouseBrief,
          createdBy: { select: { id: true, name: true } },
          approvedBy: { select: { id: true, name: true } },
          invoiceItem: { select: { invoice: { select: { id: true, number: true } } } },
        },
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.stockMovement.count({ where }),
    ]);
    // When viewing one warehouse, give each row a signed quantity from that warehouse's point of view.
    const items = rows.map((m) => ({
      ...m,
      signedQuantity: q.warehouseId ? (m.toWarehouseId === q.warehouseId ? m.quantity : -m.quantity) : undefined,
    }));
    return toPage(items, total, q);
  }

  /** Goods arriving from a supplier into a main warehouse. */
  async receive(dto: ReceiptDto, actorId: number) {
    const wh = await this.prisma.warehouse.findUniqueOrThrow({ where: { id: dto.warehouseId } });
    if (wh.type !== 'MAIN') throw new BadRequestException('الاستلام من المورد يكون للمخزن الرئيسي فقط');
    return this.prisma.$transaction(async (tx) => {
      for (const line of normalizeLines(dto.items)) {
        await recordMovement(tx, {
          type: 'RECEIPT', ...line, toWarehouseId: wh.id, note: dto.note, createdById: actorId,
        });
      }
      return { ok: true, lines: dto.items.length };
    });
  }

  /** Issue custody to a technician, return it to the warehouse, or move it between technicians / warehouses. */
  async transfer(dto: TransferDto, actorId: number) {
    const [from, to] = await Promise.all([
      this.prisma.warehouse.findUniqueOrThrow({ where: { id: dto.fromWarehouseId } }),
      this.prisma.warehouse.findUniqueOrThrow({ where: { id: dto.toWarehouseId } }),
    ]);
    if (!from.isActive || !to.isActive) throw new BadRequestException('أحد المخزنين غير مفعل');
    return this.prisma.$transaction(async (tx) => {
      for (const line of normalizeLines(dto.items)) {
        await recordMovement(tx, {
          type: 'TRANSFER', ...line, fromWarehouseId: from.id, toWarehouseId: to.id, note: dto.note,
          createdById: actorId, approvedById: actorId,
        });
      }
      return { ok: true, lines: dto.items.length };
    });
  }

  /** Damage, loss or found stock. Recorded as a new movement; history is never edited. */
  adjust(dto: AdjustmentDto, actorId: number) {
    return this.prisma.$transaction((tx) =>
      recordMovement(tx, {
        type: dto.direction === 'IN' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
        productId: dto.productId,
        quantity: dto.quantity,
        ...(dto.direction === 'IN' ? { toWarehouseId: dto.warehouseId } : { fromWarehouseId: dto.warehouseId }),
        note: dto.reason,
        createdById: actorId,
        approvedById: actorId,
      }),
    );
  }

  /**
   * Stock count / custody settlement: compares counted quantities with the system balance and
   * posts one adjustment per difference. Returns the variance report.
   */
  async count(dto: StockCountDto, actorId: number) {
    await this.prisma.warehouse.findUniqueOrThrow({ where: { id: dto.warehouseId } });
    const note = `جرد${dto.note ? `: ${dto.note}` : ''}`;
    return this.prisma.$transaction(async (tx) => {
      const lines = [...new Map(dto.lines.map((l) => [l.productId, l])).values()].sort((a, b) => a.productId - b.productId);
      // Lock the counted rows so sales during the count can't slip between read and adjust.
      await tx.$queryRaw`SELECT productId FROM stock_balances WHERE warehouseId = ${dto.warehouseId} FOR UPDATE`;
      const balances = await tx.stockBalance.findMany({
        where: { warehouseId: dto.warehouseId, productId: { in: lines.map((l) => l.productId) } },
      });
      const current = new Map(balances.map((b) => [b.productId, b.quantity]));
      const report = [];
      for (const l of lines) {
        const expected = current.get(l.productId) ?? 0;
        const diff = l.countedQuantity - expected;
        if (diff !== 0) {
          await recordMovement(tx, {
            type: diff > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
            productId: l.productId,
            quantity: Math.abs(diff),
            ...(diff > 0 ? { toWarehouseId: dto.warehouseId } : { fromWarehouseId: dto.warehouseId }),
            note,
            createdById: actorId,
            approvedById: actorId,
          });
        }
        report.push({ productId: l.productId, expected, counted: l.countedQuantity, difference: diff });
      }
      return { warehouseId: dto.warehouseId, lines: report, differences: report.filter((r) => r.difference !== 0).length };
    });
  }
}
