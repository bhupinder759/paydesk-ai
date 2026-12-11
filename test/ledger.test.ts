import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { setup } from './helpers';
import { LedgerError } from '../src/ledger/ledger.service';

let ctx: Awaited<ReturnType<typeof setup>>;

beforeEach(async () => {
  if (ctx) await ctx.db.pool.end();
  ctx = await setup();
});
afterAll(async () => ctx?.db.pool.end());

describe('refund proposals', () => {
  it('creates a pending refund within the captured amount', async () => {
    const r = await ctx.ledger.proposeRefund({ customerId: 'cus_priya', paymentId: 'pay_2002', amountPaise: 249900, reason: 'dup' });
    expect(r.status).toBe('pending_approval');
    expect(await ctx.ledger.refundableBalance('pay_2002')).toBe(0);
  });

  it('never refunds more than was captured', async () => {
    await expect(
      ctx.ledger.proposeRefund({ customerId: 'cus_priya', paymentId: 'pay_2002', amountPaise: 249901, reason: 'too much' }),
    ).rejects.toThrow(/exceeds refundable balance/);
  });

  it("refuses another customer's payment", async () => {
    await expect(
      ctx.ledger.proposeRefund({ customerId: 'cus_rahul', paymentId: 'pay_2002', amountPaise: 100, reason: 'not mine' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses failed payments', async () => {
    await expect(
      ctx.ledger.proposeRefund({ customerId: 'cus_rahul', paymentId: 'pay_2003', amountPaise: 100, reason: 'failed' }),
    ).rejects.toBeInstanceOf(LedgerError);
  });

  it('two concurrent proposals cannot both take the full balance (row lock)', async () => {
    const attempt = () => ctx.ledger.proposeRefund({ customerId: 'cus_priya', paymentId: 'pay_2002', amountPaise: 200000, reason: 'race' });
    const results = await Promise.allSettled([attempt(), attempt(), attempt()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await ctx.ledger.refundableBalance('pay_2002')).toBe(49900);
  });
});

describe('approval decisions', () => {
  it('is idempotent: the same key returns the first answer', async () => {
    const r = await ctx.ledger.proposeRefund({ customerId: 'cus_priya', paymentId: 'pay_2002', amountPaise: 1000, reason: 'dup' });
    const a = await ctx.ledger.decide(r.id, 'approved', 'tester', 'key-1');
    const b = await ctx.ledger.decide(r.id, 'approved', 'tester', 'key-1');
    expect(a.refund.status).toBe('approved');
    expect(b.replayed).toBe(true);
    expect(b.refund.id).toBe(r.id);
  });

  it('a racing retry with the same key changes the refund once', async () => {
    const r = await ctx.ledger.proposeRefund({ customerId: 'cus_priya', paymentId: 'pay_2002', amountPaise: 1000, reason: 'dup' });
    const results = await Promise.all([1, 2, 3, 4].map(() => ctx.ledger.decide(r.id, 'approved', 'tester', 'race-key')));
    expect(results.filter((x: any) => !x.replayed)).toHaveLength(1);
    expect(results.every((x: any) => x.refund.status === 'approved')).toBe(true);
  });

  it('a decided refund cannot be decided again with a new key', async () => {
    const r = await ctx.ledger.proposeRefund({ customerId: 'cus_priya', paymentId: 'pay_2002', amountPaise: 1000, reason: 'dup' });
    await ctx.ledger.decide(r.id, 'approved', 'tester', 'k-a');
    await expect(ctx.ledger.decide(r.id, 'rejected', 'tester', 'k-b')).rejects.toMatchObject({ code: 'conflict' });
  });

  it('requires an idempotency key', async () => {
    await expect(ctx.ledger.decide('ref_x', 'approved', 'tester', '')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('a rejected refund frees the balance again', async () => {
    const r = await ctx.ledger.proposeRefund({ customerId: 'cus_priya', paymentId: 'pay_2002', amountPaise: 249900, reason: 'dup' });
    await ctx.ledger.decide(r.id, 'rejected', 'tester', 'k-rej');
    expect(await ctx.ledger.refundableBalance('pay_2002')).toBe(249900);
  });
});
