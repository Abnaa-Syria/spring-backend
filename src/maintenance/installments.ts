import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;
const ZERO = new Prisma.Decimal(0);

/** Where a device's installments stand: what is left, what is due today, and the next one. */
export function installmentSummary(plan: {
  installmentCount: number;
  installments: { seq: number; dueAt: Date; amount: Prisma.Decimal; paidAmount: Prisma.Decimal }[];
} | null, today = new Date()) {
  if (!plan) return null;
  const open = plan.installments.filter((i) => i.paidAmount.lt(i.amount));
  const left = (i: (typeof open)[number]) => i.amount.minus(i.paidAmount);
  return {
    count: plan.installments.length,
    paid: plan.installments.length - open.length,
    remaining: open.reduce((s, i) => s.plus(left(i)), ZERO),
    dueNow: open.filter((i) => i.dueAt <= today).reduce((s, i) => s.plus(left(i)), ZERO),
    next: open[0] ? { seq: open[0].seq, dueAt: open[0].dueAt, amount: left(open[0]) } : null,
  };
}

/**
 * Cash collected for a device's installments: pays the oldest open installments first. Collected by a technician
 * (on a visit or sent to collect) it goes into their cash custody; paid at the office it goes straight to the treasury.
 */
export async function collectInstallments(tx: Tx, args: {
  deviceId: number; amount: number; technicianId?: number | null; actorUserId: number; at: Date; reference: string; note?: string;
}) {
  const plan = await tx.installmentPlan.findUnique({
    where: { deviceId: args.deviceId },
    include: { installments: { orderBy: { seq: 'asc' } } },
  });
  if (!plan) throw new BadRequestException('الجهاز ده مالوش أقساط');
  const open = plan.installments.filter((i) => i.paidAmount.lt(i.amount));
  const remaining = open.reduce((s, i) => s.plus(i.amount.minus(i.paidAmount)), ZERO);
  const amount = new Prisma.Decimal(args.amount);
  if (amount.gt(remaining)) throw new BadRequestException(`المبلغ أكبر من المتبقي على العميل (${remaining} ج.م)`);

  let left = amount;
  const seqs: number[] = [];
  for (const i of open) {
    if (left.lte(0)) break;
    const take = Prisma.Decimal.min(left, i.amount.minus(i.paidAmount));
    const paidAmount = i.paidAmount.plus(take);
    await tx.installment.update({
      where: { id: i.id },
      data: { paidAmount, paidAt: paidAmount.gte(i.amount) ? args.at : i.paidAt, note: args.note ?? `تحصيل مع الزيارة ${args.reference}` },
    });
    left = left.minus(take);
    seqs.push(i.seq);
  }
  if (args.technicianId) await tx.cashLedgerEntry.create({
    data: {
      technicianId: args.technicianId, type: 'COLLECTION', amount,
      note: `أقساط ${args.reference}`, createdById: args.actorUserId,
    },
  });
  return { amount, seqs, remaining: remaining.minus(amount) };
}
