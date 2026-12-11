import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DbService } from '../db/db.service';

export class LedgerError extends Error {
  constructor(public code: 'not_found' | 'forbidden' | 'invalid' | 'conflict', message: string) {
    super(message);
  }
}

export interface ProposeRefundInput {
  customerId: string;
  paymentId: string;
  amountPaise: number;
  reason: string;
  ticketId?: string;
}

/**
 * All money rules live here, in code, never in the prompt:
 *  - a refund can only be proposed for a captured payment that belongs to the ticket's customer
 *  - total refunds (pending + approved) can never exceed what was captured
 *  - only a human moves a refund out of pending_approval, and each decision is idempotent
 */
@Injectable()
export class LedgerService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async refundableBalance(paymentId: string): Promise<number> {
    const row = await this.db.one<{ captured: number; refunded: string }>(
      `SELECT p.amount_paise AS captured,
              COALESCE((SELECT SUM(r.amount_paise) FROM refunds r
                        WHERE r.payment_id = p.id AND r.status IN ('pending_approval','approved')), 0) AS refunded
         FROM payments p WHERE p.id = $1 AND p.status = 'captured'`,
      [paymentId],
    );
    if (!row) return 0;
    return row.captured - Number(row.refunded);
  }

  async proposeRefund(input: ProposeRefundInput) {
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw new LedgerError('invalid', 'amount_paise must be a positive integer');
    }
    return this.db.tx(async (c) => {
      // Lock the payment row so two proposals for the same payment cannot both pass the balance check.
      const pay = (
        await c.query(
          `SELECT p.id, p.amount_paise, p.status, o.customer_id
             FROM payments p JOIN orders o ON o.id = p.order_id
            WHERE p.id = $1 FOR UPDATE OF p`,
          [input.paymentId],
        )
      ).rows[0];
      if (!pay) throw new LedgerError('not_found', `payment ${input.paymentId} not found`);
      if (pay.customer_id !== input.customerId) {
        throw new LedgerError('forbidden', 'payment does not belong to this customer');
      }
      if (pay.status !== 'captured') {
        throw new LedgerError('invalid', `payment is ${pay.status}; only captured payments can be refunded`);
      }
      const refunded = Number(
        (
          await c.query(
            `SELECT COALESCE(SUM(amount_paise),0) AS s FROM refunds
              WHERE payment_id = $1 AND status IN ('pending_approval','approved')`,
            [input.paymentId],
          )
        ).rows[0].s,
      );
      const balance = pay.amount_paise - refunded;
      if (input.amountPaise > balance) {
        throw new LedgerError('invalid', `amount exceeds refundable balance of ${balance} paise`);
      }
      const id = `ref_${randomUUID().slice(0, 8)}`;
      const row = (
        await c.query(
          `INSERT INTO refunds (id, payment_id, ticket_id, amount_paise, reason, status)
           VALUES ($1,$2,$3,$4,$5,'pending_approval') RETURNING *`,
          [id, input.paymentId, input.ticketId ?? null, input.amountPaise, input.reason],
        )
      ).rows[0];
      return row;
    });
  }

  /**
   * Approve or reject a pending refund. Safe to retry: the same Idempotency-Key always returns the
   * first response, even when two requests race.
   */
  async decide(refundId: string, decision: 'approved' | 'rejected', actor: string, idempotencyKey: string) {
    if (!idempotencyKey) throw new LedgerError('invalid', 'Idempotency-Key header is required');
    const route = `refund:${refundId}:decide`;

    const stored = await this.db.one(`SELECT route, response FROM idempotency_keys WHERE key = $1`, [idempotencyKey]);
    if (stored) {
      if (stored.route !== route) throw new LedgerError('conflict', 'Idempotency-Key was used for another request');
      return { ...stored.response, replayed: true };
    }

    try {
      return await this.db.tx(async (c) => {
        // Claim the key first; a concurrent request with the same key blocks here, then fails on the PK.
        await c.query(`INSERT INTO idempotency_keys (key, route, response) VALUES ($1,$2,'{}')`, [idempotencyKey, route]);
        const ref = (await c.query(`SELECT * FROM refunds WHERE id = $1 FOR UPDATE`, [refundId])).rows[0];
        if (!ref) throw new LedgerError('not_found', `refund ${refundId} not found`);
        if (ref.status !== 'pending_approval') {
          throw new LedgerError('conflict', `refund is already ${ref.status}`);
        }
        const updated = (
          await c.query(
            `UPDATE refunds SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1 RETURNING *`,
            [refundId, decision, actor],
          )
        ).rows[0];
        const response = { refund: updated };
        await c.query(`UPDATE idempotency_keys SET response = $2 WHERE key = $1`, [idempotencyKey, response]);
        return response;
      });
    } catch (err: any) {
      if (err?.code === '23505') {
        // Lost the race: the other request committed first. Return its answer.
        const winner = await this.db.one(`SELECT response FROM idempotency_keys WHERE key = $1`, [idempotencyKey]);
        if (winner) return { ...winner.response, replayed: true };
      }
      throw err;
    }
  }
}
