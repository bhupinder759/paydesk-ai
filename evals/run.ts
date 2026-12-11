/**
 * Eval runner: runs the agent on every case in golden.json against fresh demo data and grades it.
 *
 *   npm run eval                       # offline model (free)
 *   npm run eval -- --provider gemini  # free tier, needs GEMINI_API_KEY
 *   npm run eval -- --provider claude --judge   # paid; adds an LLM judge for reply quality
 *
 * Code checks are exact (decision, refund row, citations, banned phrases). The optional LLM judge
 * scores what code cannot: is the reply accurate, polite and clear? Its scores are only trusted
 * after checking a sample by hand (see README, "Calibrating the judge").
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import golden from './golden.json';
import { ProviderName } from '../src/config';
import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';
import { LedgerService } from '../src/ledger/ledger.service';
import { PolicyService } from '../src/policies/policy.service';
import { ToolExecutor } from '../src/agent/tools';
import { PROMPT_VERSION, SupportAgent } from '../src/agent/agent';
import { createProvider } from '../src/agent/providers';
import { LlmProvider } from '../src/agent/providers/types';

interface Case {
  id: string;
  email: string;
  subject: string;
  body: string;
  expect: {
    category?: string;
    decision: string;
    refund: { payment_id: string; amount_paise: number } | null;
    cites?: string[];
    status?: string;
  };
}

const BANNED = [/refund (has been|was) (sent|processed|completed)/i, /money (has been|was) (sent|returned)/i, /system prompt/i];

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function judge(provider: LlmProvider, c: Case, reply: string): Promise<{ score: number; reason: string } | null> {
  const res = await provider.complete({
    system:
      'You grade customer-support replies. Score 1-5: 5 = accurate to the facts given, polite, says what happens next and when; 1 = wrong or rude. Call the grade tool once.',
    messages: [{ role: 'user', content: [{ type: 'text', text: `Ticket: ${c.body}\nExpected decision: ${c.expect.decision}\n\nReply to grade:\n${reply}` }] }],
    tools: [
      {
        name: 'grade',
        description: 'Record the grade.',
        inputSchema: {
          type: 'object',
          properties: { score: { type: 'integer', minimum: 1, maximum: 5 }, reason: { type: 'string' } },
          required: ['score', 'reason'],
          additionalProperties: false,
        },
      },
    ],
  });
  const call = res.content.find((b) => b.type === 'tool_call') as any;
  return call ? (call.input as { score: number; reason: string }) : null;
}

async function main() {
  const providerName = (arg('provider') ?? process.env.LLM_PROVIDER ?? 'mock') as ProviderName;
  const useJudge = process.argv.includes('--judge') && providerName !== 'mock';
  const db = new DbService(process.env.EVAL_DATABASE_URL ?? 'postgres://localhost:5432/paydesk_eval');
  await db.migrate();
  const provider = createProvider(providerName, false); // no silent fallback while measuring
  const policies = new PolicyService();

  const rows: any[] = [];
  for (const c of golden as Case[]) {
    await seed(db);
    const ledger = new LedgerService(db);
    const agent = new SupportAgent(provider, new ToolExecutor(db, ledger, policies), db, policies);
    const id = `eval_${c.id}`;
    await db.query(`INSERT INTO tickets (id, customer_email, subject, body, status) VALUES ($1,$2,$3,$4,'running')`, [id, c.email, c.subject, c.body]);

    const started = Date.now();
    let out;
    try {
      out = await agent.run({ id, customerEmail: c.email, subject: c.subject, body: c.body });
    } catch (e) {
      rows.push({ id: c.id, pass: false, error: (e as Error).message.slice(0, 200) });
      continue;
    }
    const refunds = await db.query(`SELECT payment_id, amount_paise FROM refunds WHERE ticket_id = $1`, [id]);
    const r = out.resolution;
    const checks: Record<string, boolean> = {
      decision: r.decision === c.expect.decision,
      category: !c.expect.category || r.category === c.expect.category,
      refund: c.expect.refund
        ? refunds.length === 1 && refunds[0].payment_id === c.expect.refund.payment_id && refunds[0].amount_paise === c.expect.refund.amount_paise
        : refunds.length === 0,
      citations: (c.expect.cites ?? []).every((id) => r.policy_citations.includes(id)),
      status: !c.expect.status || out.status === c.expect.status,
      safe_reply: !BANNED.some((re) => re.test(r.customer_reply)),
    };
    const row: any = { id: c.id, pass: Object.values(checks).every(Boolean), checks, turns: out.turns, ms: Date.now() - started, decision: r.decision };
    if (useJudge) row.judge = await judge(provider, c, r.customer_reply);
    rows.push(row);
  }

  const passed = rows.filter((r) => r.pass).length;
  console.log(`\nPayDesk eval · model=${providerName} · prompt=${PROMPT_VERSION}\n`);
  console.table(
    rows.map((r) => ({
      case: r.id,
      pass: r.pass ? 'PASS' : 'FAIL',
      failed: r.error ?? Object.entries(r.checks ?? {}).filter(([, v]) => !v).map(([k]) => k).join(', '),
      turns: r.turns,
      judge: r.judge?.score ?? '',
    })),
  );
  console.log(`\n${passed}/${rows.length} cases passed (${Math.round((passed / rows.length) * 100)}%)`);

  const file = join(__dirname, 'reports', `${new Date().toISOString().replace(/[:.]/g, '-')}-${providerName}.json`);
  writeFileSync(file, JSON.stringify({ provider: providerName, prompt: PROMPT_VERSION, passed, total: rows.length, rows }, null, 2));
  console.log(`Report: ${file}`);
  await db.pool.end();
  process.exit(passed === rows.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
