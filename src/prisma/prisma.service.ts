import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/** connection_limit from DATABASE_URL (Prisma's pool size), 4 when not set. */
function poolSize() {
  try {
    const n = Number(new URL(process.env.DATABASE_URL ?? '').searchParams.get('connection_limit'));
    return Number.isInteger(n) && n > 0 ? n : 4;
  } catch {
    return 4;
  }
}

/**
 * The production MySQL is shared with other apps and often sits at max_connections. Prisma opens
 * pool connections lazily, so after a restart any request could be refused ("Too many connections").
 * We therefore fill the pool at startup (retrying until MySQL lets us in) and keep every connection
 * busy once a minute so none is dropped as idle and handed to another app.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Prisma');
  private keepAlive?: NodeJS.Timeout;

  async onModuleInit() {
    await this.$connect();
    await this.fillPool(15);
    this.keepAlive = setInterval(() => void this.fillPool(1), 60_000);
    this.keepAlive.unref();
  }

  async onModuleDestroy() {
    if (this.keepAlive) clearInterval(this.keepAlive);
    await this.$disconnect();
  }

  /** Runs one short overlapping query per pool slot so the pool opens (or keeps) all its connections. */
  private async fillPool(attempts: number) {
    const size = poolSize();
    for (let i = 1; i <= attempts; i++) {
      try {
        await Promise.all(Array.from({ length: size }, () => this.$queryRaw`SELECT SLEEP(0.2)`));
        if (attempts > 1) this.log.log(`Connection pool ready (${size} connections)`);
        return;
      } catch (e) {
        if (i === attempts) {
          this.log.warn(`Could not fill the connection pool: ${(e as Error).message.split('\n').pop()}`);
          return;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }
}
