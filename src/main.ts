import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { FilesService } from './files/files.service.js';

/**
 * CORS_ORIGINS is a comma-separated list. An entry may contain `*` as a wildcard for one
 * host label part, e.g. `https://spring-frontend-dashboard-*.vercel.app` for Vercel previews.
 * Unset = allow all (local development only).
 */
function corsOrigins(raw?: string): (string | RegExp)[] | boolean {
  if (!raw?.trim()) return true;
  return raw.split(',').map((o) => o.trim()).filter(Boolean).map((o) =>
    o.includes('*')
      ? new RegExp('^' + o.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+') + '$')
      : o,
  );
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  app.setGlobalPrefix('api/v1');
  app.enableCors({ origin: corsOrigins(process.env.CORS_ORIGINS) });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );

  // Public uploads (product images). Private files are only reachable through signed URLs.
  app.useStaticAssets(app.get(FilesService).publicDir, {
    prefix: '/uploads/',
    index: false,
    dotfiles: 'deny',
    maxAge: '7d',
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Public product images: readable from any origin (web builds load images via XHR).
      res.setHeader('Access-Control-Allow-Origin', '*');
    },
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Spring API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api/docs', app, () =>
    SwaggerModule.createDocument(app, swaggerConfig),
  );

  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
