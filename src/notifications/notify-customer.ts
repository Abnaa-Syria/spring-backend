import { Prisma } from '@prisma/client';
import { notify } from './notifications.js';

/** Notifies the customer's app account, if they have one (office-only customers are skipped). */
export async function notifyCustomer(
  tx: Prisma.TransactionClient,
  customerId: number,
  title: string,
  body: string,
  data?: Record<string, unknown>,
) {
  const c = await tx.customer.findUnique({ where: { id: customerId }, select: { userId: true } });
  if (c?.userId) await notify(tx, c.userId, title, body, data);
}
