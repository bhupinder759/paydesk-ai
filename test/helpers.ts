import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';
import { LedgerService } from '../src/ledger/ledger.service';
import { PolicyService } from '../src/policies/policy.service';
import { ToolExecutor } from '../src/agent/tools';
import { SupportAgent } from '../src/agent/agent';
import { LlmProvider } from '../src/agent/providers/types';
import { MockProvider } from '../src/agent/providers/mock.provider';

export async function setup(provider: LlmProvider = new MockProvider()) {
  const db = new DbService(process.env.DATABASE_URL);
  await db.migrate();
  await seed(db);
  const ledger = new LedgerService(db);
  const policies = new PolicyService();
  const tools = new ToolExecutor(db, ledger, policies);
  const agent = new SupportAgent(provider, tools, db, policies);
  return { db, ledger, policies, tools, agent };
}

let n = 0;
/** Agent runs need a ticket row (refunds reference it). */
export async function ticket(db: DbService, email: string, subject: string, body: string) {
  const id = `tkt_test_${++n}_${Date.now()}`;
  await db.query(`INSERT INTO tickets (id, customer_email, subject, body, status) VALUES ($1,$2,$3,$4,'running')`, [id, email, subject, body]);
  return { id, customerEmail: email, subject, body };
}
