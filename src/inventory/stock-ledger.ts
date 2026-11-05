import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma, StockMovementType } from '@prisma/client';

export interface MovementInput {
  type: StockMovementType;
  productId: number;
  quantity: number;
  fromWarehouseId?: number;
  toWarehouseId?: number;
  invoiceItemId?: number;
  note?: string;
  createdById: number;
  approvedById?: number;
}

/**
 * The only way stock changes. Appends a ledger row and updates the cached balance in the same transaction.
 * A decrement that would go below zero fails instead of producing a negative balance.
 * Callers must pass a transaction client.
 */
export async function recordMovement(tx: Prisma.TransactionClient, m: MovementInput) {
  if (!Number.isInteger(m.quantity) || m.quantity <= 0) throw new BadRequestException('الكمية يجب أن تكون رقماً موجباً');
  if (!m.fromWarehouseId && !m.toWarehouseId) throw new BadRequestException('Movement needs a source or a destination');
  if (m.fromWarehouseId && m.fromWarehouseId === m.toWarehouseId) throw new BadRequestException('لا يمكن التحويل لنفس المخزن');

  if (m.fromWarehouseId) {
    const changed = await tx.$executeRaw`
      UPDATE stock_balances SET quantity = quantity - ${m.quantity}, updatedAt = NOW(3)
      WHERE warehouseId = ${m.fromWarehouseId} AND productId = ${m.productId} AND quantity >= ${m.quantity}`;
    if (changed !== 1) {
      const [product, balance] = await Promise.all([
        tx.product.findUnique({ where: { id: m.productId }, select: { nameAr: true } }),
        tx.stockBalance.findUnique({
          where: { warehouseId_productId: { warehouseId: m.fromWarehouseId, productId: m.productId } },
          select: { quantity: true },
        }),
      ]);
      throw new ConflictException(
        `الرصيد غير كافٍ من "${product?.nameAr ?? m.productId}": المتاح ${balance?.quantity ?? 0} والمطلوب ${m.quantity}`,
      );
    }
  }
  if (m.toWarehouseId) {
    await tx.$executeRaw`
      INSERT INTO stock_balances (warehouseId, productId, quantity, updatedAt)
      VALUES (${m.toWarehouseId}, ${m.productId}, ${m.quantity}, NOW(3))
      ON DUPLICATE KEY UPDATE quantity = quantity + ${m.quantity}, updatedAt = NOW(3)`;
  }
  return tx.stockMovement.create({ data: m });
}

/** Sorts and merges duplicate product lines so multi-line movements lock rows in a stable order (no deadlocks). */
export function normalizeLines<T extends { productId: number; quantity: number }>(lines: T[]) {
  const merged = new Map<number, number>();
  for (const l of lines) merged.set(l.productId, (merged.get(l.productId) ?? 0) + l.quantity);
  return [...merged.entries()].sort(([a], [b]) => a - b).map(([productId, quantity]) => ({ productId, quantity }));
}
