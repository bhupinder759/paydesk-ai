import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';
import { WorkerService } from '../src/tickets/worker.service';
import { signPayload } from '../src/webhooks/webhooks.controller';

let app: INestApplication;
let base: string;

beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ rawBody: true });
  await app.listen(0);
  base = await app.getUrl();
  const db = app.get(DbService);
  await db.migrate();
  await seed(db);
});
afterAll(async () => app?.close());

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

describe('HTTP API', () => {
  it('full flow: ticket -> worker -> pending refund -> idempotent approval', async () => {
    const res = await post('/api/tickets', { customer_email: 'vikram@example.com', subject: 'Order cancelled', body: 'I cancelled my desk lamp before it shipped. Refund please.' });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as any;

    const worker = app.get(WorkerService);
    expect(await worker.tick()).toBe(true);

    const detail: any = await (await fetch(`${base}/api/tickets/${id}`)).json();
    expect(detail.ticket.status).toBe('resolved');
    expect(detail.refunds).toHaveLength(1);
    const refundId = detail.refunds[0].id;

    const unauth = await post(`/api/refunds/${refundId}/approve`, {}, { 'idempotency-key': 'k1' });
    expect(unauth.status).toBe(401);

    const h = { authorization: 'Bearer test-admin', 'idempotency-key': 'approve-1' };
    const first: any = await (await post(`/api/refunds/${refundId}/approve`, {}, h)).json();
    const again: any = await (await post(`/api/refunds/${refundId}/approve`, {}, h)).json();
    expect(first.refund.status).toBe('approved');
    expect(again.replayed).toBe(true);
  });

  it('validates ticket input', async () => {
    const res = await post('/api/tickets', { customer_email: 'not-an-email', subject: 'x', body: 'short' });
    expect(res.status).toBe(400);
  });

  it('webhooks: rejects bad signatures and stores each event once', async () => {
    const event = JSON.stringify({ id: 'evt_test_1', type: 'payment.captured', payment_id: 'pay_2005', order_id: 'ord_1004', data: {} });
    expect((await post('/api/webhooks/gateway', event, { 'x-signature': 'nope' })).status).toBe(401);
    const sig = { 'x-signature': signPayload(event, 'test-secret') };
    expect(await (await post('/api/webhooks/gateway', event, sig)).json()).toEqual({ received: true, duplicate: false });
    expect(await (await post('/api/webhooks/gateway', event, sig)).json()).toEqual({ received: true, duplicate: true });
  });
});
