import { Prisma } from '@prisma/client';

type Db = Prisma.TransactionClient;

/**
 * Stores an in-app notification. Call it inside the same transaction as the change it reports,
 * so a rolled-back action never leaves a notification behind.
 * Committed notifications are sent as push notifications by PushService (FCM).
 */
export function notify(db: Db, userId: number, title: string, body: string, data?: Record<string, unknown>) {
  return db.notification.create({
    data: { userId, title, body, data: data as Prisma.InputJsonValue | undefined },
  });
}

/** Notifies every active dashboard user whose roles grant `permission` (shown in the dashboard bell). */
export async function notifyStaff(db: Db, permission: string, title: string, body: string, data?: Record<string, unknown>) {
  const users = await db.user.findMany({
    where: { type: 'STAFF', isActive: true, roles: { some: { role: { permissions: { some: { permission: { code: permission } } } } } } },
    select: { id: true },
  });
  if (!users.length) return;
  await db.notification.createMany({
    data: users.map((u) => ({ userId: u.id, title, body, data: data as Prisma.InputJsonValue | undefined })),
  });
}
