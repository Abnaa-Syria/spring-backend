import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

const DAY = 86_400_000;

/** Defaults until the client confirms the rules. Override in the settings table (key → JSON number). */
export const MAINTENANCE_DEFAULTS = {
  /** Days between periodic maintenance visits. */
  'maintenance.intervalDays': 90,
  /** Days before a due date that the customer gets a reminder. */
  'maintenance.reminderDays': 7,
  /** Main-warehouse quantity at or below which a product counts as low stock. */
  'inventory.lowStockThreshold': 5,
  /** Salt reading (TDS, ppm) of the water OUT of the filter at or above which the membrane needs changing. 0 = off. */
  'maintenance.membraneTdsAlert': 100,
  /** Call-center list: a device with no call, visit or collection for this many months counts as dormant. */
  'followUp.dormantMonths': 18,
  /** Call-center list: days before calling again after "no answer". */
  'followUp.noAnswerDays': 2,
} as const;

export async function setting(tx: Tx, key: keyof typeof MAINTENANCE_DEFAULTS): Promise<number> {
  const row = await tx.setting.findUnique({ where: { key } });
  const v = row?.value;
  return typeof v === 'number' && v >= 0 ? v : MAINTENANCE_DEFAULTS[key];
}

/**
 * After a visit is closed on a device:
 *  - every cartridge sold on the visit invoice, and every stage the technician marked as changed, replaces the
 *    cartridge already in that stage (or is added as a new stage) with its next change date = today + its interval;
 *  - the device's next maintenance = earliest of (today + maintenance interval, earliest cartridge due).
 * A cartridge product with a `stage` goes into that stage; one without replaces the same product.
 * Returns the new next-maintenance date.
 */
export async function scheduleAfterVisit(
  tx: Tx,
  args: { deviceId: number; serviceRequestId: number; maintenanceRecordId: number; performedAt: Date; stagesChanged?: number[] },
) {
  const { deviceId, maintenanceRecordId, performedAt } = args;
  const invoice = await tx.invoice.findUnique({
    where: { serviceRequestId: args.serviceRequestId },
    include: { items: { include: { product: true } } },
  });
  const cartridges = (invoice?.status === 'ISSUED' ? invoice.items : [])
    .filter((i) => i.product?.type === 'CARTRIDGE')
    .map((i) => i.product!);
  // Stages marked without a matching cartridge on the invoice use the stage's catalog product.
  const invoiced = new Set(cartridges.map((p) => p.stage).filter((s) => s != null));
  const marked = [...new Set(args.stagesChanged ?? [])].filter((s) => !invoiced.has(s));
  if (marked.length) {
    const stageProducts = await tx.product.findMany({
      where: { type: 'CARTRIDGE', stage: { in: marked } },
      orderBy: [{ isActive: 'desc' }, { id: 'asc' }],
    });
    for (const s of marked) {
      const p = stageProducts.find((x) => x.stage === s);
      if (p) cartridges.push(p);
    }
  }

  const active = await tx.deviceCartridge.findMany({ where: { deviceId, removedAt: null }, orderBy: { stage: 'asc' } });
  let nextStage = active.reduce((m, c) => Math.max(m, c.stage), 0) + 1;

  for (const product of cartridges) {
    const current = active.find((c) => (product.stage != null ? c.stage === product.stage : c.productId === product.id));
    if (current) await tx.deviceCartridge.update({ where: { id: current.id }, data: { removedAt: performedAt } });
    await tx.deviceCartridge.create({
      data: {
        deviceId,
        productId: product.id,
        stage: product.stage ?? current?.stage ?? nextStage++,
        installedAt: performedAt,
        nextDueAt: product.replacementIntervalDays ? new Date(performedAt.getTime() + product.replacementIntervalDays * DAY) : null,
        maintenanceRecordId,
      },
    });
  }

  const interval = await setting(tx, 'maintenance.intervalDays');
  const dues = (await tx.deviceCartridge.findMany({ where: { deviceId, removedAt: null, nextDueAt: { not: null } }, select: { nextDueAt: true } }))
    .map((c) => c.nextDueAt!.getTime());
  const next = new Date(Math.min(performedAt.getTime() + interval * DAY, ...dues));

  const device = await tx.customerDevice.findUniqueOrThrow({ where: { id: deviceId } });
  await tx.customerDevice.update({
    where: { id: deviceId },
    data: { nextMaintenanceAt: next, ...(device.installedAt ? {} : { installedAt: performedAt }) },
  });
  return next;
}
