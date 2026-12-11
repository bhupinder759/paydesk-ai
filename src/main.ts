import 'reflect-metadata';
import { setDefaultResultOrder } from 'node:dns';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { config } from './config';
import { DbService } from './db/db.service';
import { seed } from './db/seed';

// Many hosts (Render included) have no IPv6 route; try IPv4 addresses first.
setDefaultResultOrder('ipv4first');

/** Hosted databases can be cold or briefly unreachable at boot: retry instead of crashing. */
async function prepareDatabase(db: DbService) {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.migrate();
      const row = await db.one(`SELECT count(*)::int AS n FROM customers`);
      if (!row?.n) await seed(db);
      return;
    } catch (e) {
      const err = e as Error & { code?: string };
      const detail = err.code ?? err.message.split('\n')[0];
      if (attempt >= 10) throw e;
      console.error(`[db] not ready (${detail}); retry ${attempt}/10 in ${attempt * 2}s`);
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.set('trust proxy', 1); // real client IP behind Render's proxy, for rate limits
  app.useStaticAssets(join(__dirname, '..', '..', 'public'));
  app.enableShutdownHooks();

  await prepareDatabase(app.get(DbService));

  await app.listen(config.port);
  console.log(`PayDesk AI on http://localhost:${config.port} (model: ${config.provider})`);
}
bootstrap();
