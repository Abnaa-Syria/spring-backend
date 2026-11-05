import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * Cash a technician currently holds: collections + adjustments in − approved handovers − adjustments out.
 * Pass `lock: true` inside a transaction before any write that depends on the balance.
 */
export async function cashBalance(tx: Tx, technicianId: number, opts: { lock?: boolean } = {}) {
  if (opts.lock) await tx.$queryRaw`SELECT id FROM technicians WHERE id = ${technicianId} FOR UPDATE`;
  const rows = await tx.cashLedgerEntry.groupBy({
    by: ['type'],
    where: { technicianId },
    _sum: { amount: true },
  });
  const sum = (t: string) => rows.find((r) => r.type === t)?._sum.amount ?? new Prisma.Decimal(0);
  return sum('COLLECTION').plus(sum('ADJUSTMENT_IN')).minus(sum('HANDOVER')).minus(sum('ADJUSTMENT_OUT'));
}

/** Cash already claimed by handovers that are still waiting for review. */
export async function pendingHandovers(tx: Tx, technicianId: number) {
  const r = await tx.cashHandover.aggregate({
    where: { technicianId, status: 'SUBMITTED' },
    _sum: { amount: true },
  });
  return r._sum.amount ?? new Prisma.Decimal(0);
}
