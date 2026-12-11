import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { stripCardNumbers } from '../agent/guardrails';

export const CreateTicketSchema = z.strictObject({
  customer_email: z.email().max(200),
  subject: z.string().trim().min(3).max(150),
  body: z.string().trim().min(10).max(4000),
});

@Injectable()
export class TicketsService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async create(input: unknown, ip: string) {
    const parsed = CreateTicketSchema.safeParse(input);
    if (!parsed.success) {
      throw new HttpException({ error: 'invalid_ticket', issues: parsed.error.issues }, HttpStatus.BAD_REQUEST);
    }
    const recent = await this.db.one<{ n: string }>(
      `SELECT count(*) AS n FROM tickets WHERE created_ip = $1 AND created_at > now() - interval '1 hour'`,
      [ip],
    );
    if (Number(recent?.n ?? 0) >= config.demoTicketsPerIpPerHour) {
      throw new HttpException({ error: 'rate_limited', message: 'Too many tickets from this address. Try again later.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    // Card numbers are removed before the text is stored or shown to any model.
    const subject = stripCardNumbers(parsed.data.subject);
    const body = stripCardNumbers(parsed.data.body);
    const flags = subject.removed || body.removed ? ['card_number_removed'] : [];
    const id = `tkt_${randomUUID().slice(0, 8)}`;
    await this.db.query(
      `INSERT INTO tickets (id, customer_email, subject, body, status, flags, created_ip) VALUES ($1,$2,$3,$4,'queued',$5,$6)`,
      [id, parsed.data.customer_email, subject.text, body.text, JSON.stringify(flags), ip],
    );
    return { id, status: 'queued' };
  }

  async get(id: string) {
    const ticket = await this.db.one(
      `SELECT id, customer_email, subject, body, status, provider, flags, resolution, attempts, created_at, updated_at FROM tickets WHERE id = $1`,
      [id],
    );
    if (!ticket) throw new HttpException({ error: 'not_found' }, HttpStatus.NOT_FOUND);
    const steps = await this.steps(id, 0);
    const refunds = await this.db.query(`SELECT id, payment_id, amount_paise, reason, status, decided_by FROM refunds WHERE ticket_id = $1`, [id]);
    return { ticket, steps, refunds };
  }

  steps(ticketId: string, afterId: number) {
    return this.db.query(`SELECT id, kind, data, created_at FROM agent_steps WHERE ticket_id = $1 AND id > $2 ORDER BY id`, [ticketId, afterId]);
  }

  async status(ticketId: string) {
    return this.db.one(`SELECT status, resolution, flags FROM tickets WHERE id = $1`, [ticketId]);
  }

  recent(limit = 20) {
    return this.db.query(
      `SELECT id, subject, status, resolution->>'decision' AS decision, created_at FROM tickets ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
  }
}
