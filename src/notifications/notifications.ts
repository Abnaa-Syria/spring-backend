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
