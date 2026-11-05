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
} as const;

export async function setting(tx: Tx, key: keyof typeof MAINTENANCE_DEFAULTS): Promise<number> {
  const row = await tx.setting.findUnique({ where: { key } });
  const v = row?.value;
  return typeof v === 'number' && v >= 0 ? v : MAINTENANCE_DEFAULTS[key];
}

/**
 * After a visit is closed on a device:
 *  - every cartridge sold on the visit invoice replaces the same cartridge already in the device
 *    (or is added as a new stage) with its next change date = today + the product's change interval;
 *  - the device's next maintenance = earliest of (today + maintenance interval, earliest cartridge due).
 * Returns the new next-maintenance date.
 */
export async function scheduleAfterVisit(
  tx: Tx,
  args: { deviceId: number; serviceRequestId: number; maintenanceRecordId: number; performedAt: Date },
) {
  const { deviceId, maintenanceRecordId, performedAt } = args;
  const invoice = await tx.invoice.findUnique({
    where: { serviceRequestId: args.serviceRequestId },
    include: { items: { include: { product: true } } },
  });
  const cartridges = (invoice?.status === 'ISSUED' ? invoice.items : [])
    .filter((i) => i.product?.type === 'CARTRIDGE')
    .map((i) => i.product!);

  const active = await tx.deviceCartridge.findMany({ where: { deviceId, removedAt: null }, orderBy: { stage: 'asc' } });
  let nextStage = active.reduce((m, c) => Math.max(m, c.stage), 0) + 1;

  for (const product of cartridges) {
    const current = active.find((c) => c.productId === product.id);
    if (current) await tx.deviceCartridge.update({ where: { id: current.id }, data: { removedAt: performedAt } });
    await tx.deviceCartridge.create({
      data: {
        deviceId,
        productId: product.id,
        stage: current?.stage ?? nextStage++,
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
