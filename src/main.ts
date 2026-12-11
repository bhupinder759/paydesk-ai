import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { config } from './config';
import { DbService } from './db/db.service';
import { seed } from './db/seed';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.set('trust proxy', 1); // real client IP behind Render's proxy, for rate limits
  app.useStaticAssets(join(__dirname, '..', '..', 'public'));
  app.enableShutdownHooks();

  const db = app.get(DbService);
  await db.migrate();
  const empty = await db.one(`SELECT count(*)::int AS n FROM customers`);
  if (!empty?.n) await seed(db);

  await app.listen(config.port);
  console.log(`PayDesk AI on http://localhost:${config.port} (model: ${config.provider})`);
}
bootstrap();
