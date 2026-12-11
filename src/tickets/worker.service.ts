import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { SupportAgent } from '../agent/agent';
import { redact } from '../agent/guardrails';
import { AGENT } from '../tokens';

/**
 * A job queue on Postgres, no Redis needed: workers claim tickets with FOR UPDATE SKIP LOCKED,
 * so several instances can run side by side without two of them taking the same ticket.
 * A ticket stuck in "running" (crashed worker) is picked up again after 2 minutes.
 */
@Injectable()
export class WorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Worker');
  private timer?: NodeJS.Timeout;
  private busy = false;
  private stopped = false;

  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(AGENT) private readonly agent: SupportAgent,
  ) {}

  onModuleInit() {
    if (process.env.DISABLE_WORKER === '1') return;
    this.timer = setInterval(() => void this.tick(), config.agent.workerPollMs);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  async claim() {
    return this.db.one(
      `UPDATE tickets SET status = 'running', locked_at = now(), attempts = attempts + 1, updated_at = now()
        WHERE id = (
          SELECT id FROM tickets
           WHERE status = 'queued' OR (status = 'running' AND locked_at < now() - interval '2 minutes')
           ORDER BY created_at
           FOR UPDATE SKIP LOCKED
           LIMIT 1)
        RETURNING *`,
    );
  }

  /** Claims and processes one ticket. Returns false when the queue is empty. */
  async tick(): Promise<boolean> {
    if (this.busy || this.stopped) return false;
    this.busy = true;
    try {
      const t = await this.claim();
      if (!t) return false;
      await this.process(t);
      return true;
    } catch (e) {
      this.log.error(`tick failed: ${(e as Error).message}`);
      return false;
    } finally {
      this.busy = false;
    }
  }

  private async process(t: any) {
    const record = async (kind: string, data: Record<string, unknown>) => {
      await this.db.query(`INSERT INTO agent_steps (ticket_id, kind, data) VALUES ($1,$2,$3)`, [t.id, kind, data]);
    };
    const started = Date.now();
    this.log.log(`processing ${t.id} for ${redact(t.customer_email)} (attempt ${t.attempts})`);
    try {
      const outcome = await withTimeout(
        this.agent.run({ id: t.id, customerEmail: t.customer_email, subject: t.subject, body: t.body }, record),
        config.agent.ticketTimeoutMs,
      );
      const flags = [...new Set([...(t.flags ?? []), ...outcome.flags])];
      await record('done', { status: outcome.status, turns: outcome.turns, ms: Date.now() - started });
      await this.db.query(
        `UPDATE tickets SET status = $2, resolution = $3, flags = $4, provider = $5, locked_at = NULL, updated_at = now() WHERE id = $1`,
        [t.id, outcome.status, outcome.resolution, JSON.stringify(flags), config.provider],
      );
    } catch (e) {
      const msg = (e as Error).message;
      const retry = t.attempts < 3;
      await record('error', { message: msg.slice(0, 300), retry });
      await this.db.query(`UPDATE tickets SET status = $2, locked_at = NULL, updated_at = now() WHERE id = $1`, [t.id, retry ? 'queued' : 'failed']);
      this.log.warn(`${t.id} failed: ${msg.slice(0, 200)}`);
    }
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}
