import { readFileSync } from 'node:fs';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getMessaging, type Messaging } from 'firebase-admin/messaging';
import { PrismaService } from '../prisma/prisma.service.js';

/** FCM errors that mean the token is dead (app uninstalled, token rotated) and should be dropped. */
const DEAD_TOKEN = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);
/** Only very recent notifications are pushed; anything older is marked handled without sending. */
const MAX_AGE_MS = 15 * 60_000;

/**
 * Sends in-app notifications as push notifications through Firebase Cloud Messaging.
 *
 * `notify()` writes notifications inside the business transaction. This dispatcher picks them up
 * only after they are committed (a rolled-back action never pushes anything), claims them by
 * setting `pushedAt`, and sends one multicast per notification to the user's registered devices.
 * Disabled (no-op) when FIREBASE_SERVICE_ACCOUNT is not configured.
 */
@Injectable()
export class PushService implements OnModuleInit {
  private readonly log = new Logger(PushService.name);
  private messaging: Messaging | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    const path = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT');
    if (!path) {
      this.log.warn('FIREBASE_SERVICE_ACCOUNT not set: push notifications are disabled');
      return;
    }
    try {
      const app: App = getApps()[0] ?? initializeApp({ credential: cert(JSON.parse(readFileSync(path, 'utf8'))) });
      this.messaging = getMessaging(app);
      this.log.log('Push notifications enabled (Firebase Cloud Messaging)');
    } catch (e) {
      this.log.error(`Firebase init failed, push disabled: ${(e as Error).message}`);
    }
  }

  get enabled() {
    return this.messaging != null;
  }

  @Interval(4000)
  async dispatch() {
    if (!this.messaging || this.running) return;
    this.running = true;
    try {
      const since = new Date(Date.now() - MAX_AGE_MS);
      // Old backlog (e.g. while push was down) is marked handled, never sent late.
      await this.prisma.notification.updateMany({ where: { pushedAt: null, createdAt: { lt: since } }, data: { pushedAt: new Date() } });

      const pending = await this.prisma.notification.findMany({
        where: { pushedAt: null },
        orderBy: { id: 'asc' },
        take: 100,
        select: { id: true, userId: true, title: true, body: true, data: true },
      });
      if (!pending.length) return;
      // Claim first so a slow send can never be picked up twice.
      await this.prisma.notification.updateMany({ where: { id: { in: pending.map((n) => n.id) }, pushedAt: null }, data: { pushedAt: new Date() } });

      const tokens = await this.prisma.pushToken.findMany({
        where: { userId: { in: [...new Set(pending.map((n) => n.userId))] } },
        select: { token: true, userId: true },
      });
      for (const n of pending) {
        const userTokens = tokens.filter((t) => t.userId === n.userId).map((t) => t.token);
        if (userTokens.length) await this.send(n, userTokens);
      }
    } catch (e) {
      this.log.error(`Push dispatch failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async send(n: { id: number; title: string; body: string; data: unknown }, tokens: string[]) {
    // FCM data values must be strings.
    const data: Record<string, string> = { notificationId: String(n.id) };
    if (n.data && typeof n.data === 'object') {
      for (const [k, v] of Object.entries(n.data as Record<string, unknown>)) if (v != null) data[k] = String(v);
    }
    const res = await this.messaging!.sendEachForMulticast({
      tokens,
      notification: { title: n.title, body: n.body },
      data,
      android: {
        priority: 'high',
        // Monochrome status-bar icon bundled in both apps (res/drawable-*/ic_stat_notification.png) + brand blue.
        notification: { channelId: 'spring_default', sound: 'default', icon: 'ic_stat_notification', color: '#2E508F' },
      },
      apns: { payload: { aps: { sound: 'default' } } },
    });
    const dead = res.responses.flatMap((r, i) => (!r.success && DEAD_TOKEN.has(r.error?.code ?? '') ? [tokens[i]] : []));
    if (dead.length) await this.prisma.pushToken.deleteMany({ where: { token: { in: dead } } });
    if (res.failureCount > dead.length) {
      this.log.warn(`Notification ${n.id}: ${res.failureCount - dead.length} push(es) failed`);
    }
  }
}
