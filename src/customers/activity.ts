import { Prisma } from '@prisma/client';

type Db = Prisma.TransactionClient;

/**
 * Writes a line in the customer's history and moves the "last contact" of the device forward
 * (of all the customer's devices when the line is not about one device). The call-center list uses it
 * to tell active customers from the ones who stopped dealing with the company.
 */
export async function logActivity(db: Db, data: Prisma.CustomerActivityUncheckedCreateInput) {
  const activity = await db.customerActivity.create({ data });
  const at = activity.occurredAt;
  if (activity.deviceId) {
    await db.$executeRaw`UPDATE customer_devices SET lastActivityAt = GREATEST(COALESCE(lastActivityAt, ${at}), ${at}) WHERE id = ${activity.deviceId}`;
  } else {
    await db.$executeRaw`UPDATE customer_devices SET lastActivityAt = GREATEST(COALESCE(lastActivityAt, ${at}), ${at}) WHERE customerId = ${activity.customerId}`;
  }
  return activity;
}
