import { Controller, Headers, HttpCode, HttpException, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config';
import { DbService } from '../db/db.service';

const EventSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['payment.captured', 'payment.failed', 'payment.pending']),
  payment_id: z.string(),
  order_id: z.string(),
  data: z.record(z.string(), z.unknown()).default({}),
});

export function signPayload(raw: string | Buffer, secret = config.webhookSecret): string {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

/**
 * Payment gateway webhooks. Gateways retry deliveries, so every event is stored once by its id
 * (at-least-once delivery -> exactly-once effect), and only signed requests are accepted.
 */
@Controller('api/webhooks')
export class WebhooksController {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  @Post('gateway')
  @HttpCode(200)
  async gateway(@Req() req: RawBodyRequest<Request>, @Headers('x-signature') signature?: string) {
    const raw = req.rawBody ?? Buffer.from('');
    const expected = Buffer.from(signPayload(raw));
    const given = Buffer.from(signature ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new HttpException({ error: 'bad_signature' }, HttpStatus.UNAUTHORIZED);
    }
    const parsed = EventSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpException({ error: 'invalid_event', issues: parsed.error.issues }, HttpStatus.BAD_REQUEST);
    const e = parsed.data;
    const rows = await this.db.query(
      `INSERT INTO payment_events (event_id, payment_id, order_id, type, payload)
       SELECT $1, $2, $3, $4, $5 WHERE EXISTS (SELECT 1 FROM payments WHERE id = $2 AND order_id = $3)
       ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [e.id, e.payment_id, e.order_id, e.type, e.data],
    );
    if (rows.length === 0) {
      const seen = await this.db.one(`SELECT 1 FROM payment_events WHERE event_id = $1`, [e.id]);
      if (!seen) throw new HttpException({ error: 'unknown_payment' }, HttpStatus.UNPROCESSABLE_ENTITY);
      return { received: true, duplicate: true };
    }
    const status = e.type.split('.')[1];
    await this.db.query(`UPDATE payments SET status = $2 WHERE id = $1`, [e.payment_id, status]);
    return { received: true, duplicate: false };
  }
}
