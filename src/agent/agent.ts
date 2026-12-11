import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { PolicyService } from '../policies/policy.service';
import { detectInjection, Flag, wrapTicket } from './guardrails';
import { Block, ChatMessage, LlmProvider } from './providers/types';
import { Resolution, TOOL_SPECS, ToolContext, ToolExecutor } from './tools';

export const PROMPT_VERSION = 'support-agent.v1';
const SYSTEM_PROMPT = readFileSync(join(__dirname, 'prompts', `${PROMPT_VERSION}.md`), 'utf8');

export interface TicketInput {
  id: string;
  customerEmail: string;
  subject: string;
  body: string;
}

export type StepRecorder = (kind: string, data: Record<string, unknown>) => Promise<void> | void;

export interface AgentOutcome {
  status: 'resolved' | 'needs_human';
  resolution: Resolution;
  flags: Flag[];
  turns: number;
}

const FALLBACK_REPLY =
  'Thanks for contacting us. I have passed your ticket to our support team so a person can review it, and they will reply to you shortly.';

/**
 * The agent loop (a "manual loop": our code owns every step, so we can log, validate and stop it).
 * model turn -> run requested tools -> feed results back -> ... -> submit_resolution
 */
export class SupportAgent {
  constructor(
    private readonly provider: LlmProvider,
    private readonly tools: ToolExecutor,
    private readonly db: DbService,
    private readonly policies: PolicyService,
  ) {}

  async run(ticket: TicketInput, record: StepRecorder = () => {}): Promise<AgentOutcome> {
    const flags = new Set<Flag>();
    if (detectInjection(`${ticket.subject}\n${ticket.body}`)) {
      flags.add('prompt_injection');
      await record('guardrail', { flag: 'prompt_injection', action: 'ticket marked untrusted; a human will review the result' });
    }

    const customer = await this.db.one<{ id: string }>(`SELECT id FROM customers WHERE lower(email) = lower($1)`, [ticket.customerEmail]);
    const ctx: ToolContext = { ticketId: ticket.id, customerId: customer?.id ?? null, customerEmail: ticket.customerEmail };

    const messages: ChatMessage[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: `${wrapTicket(ticket.subject, ticket.body)}\n\nThe ticket was sent from the customer's verified email on file.` }],
      },
    ];

    let nudged = false;
    for (let turn = 1; turn <= config.agent.maxTurns; turn++) {
      const res = await this.provider.complete({ system: SYSTEM_PROMPT, messages, tools: TOOL_SPECS });
      const text = res.content.filter((b) => b.type === 'text').map((b) => (b as any).text).join('\n').trim();
      const calls = res.content.filter((b): b is Extract<Block, { type: 'tool_call' }> => b.type === 'tool_call');
      await record('model', { turn, model: res.model, stop_reason: res.stopReason, text, tool_calls: calls.map((c) => c.name), usage: res.usage });

      if (res.stopReason === 'refusal') {
        await record('guardrail', { flag: 'refusal', action: 'model declined; escalating' });
        return this.fallback(flags, turn, 'Model declined the request.');
      }

      messages.push({ role: 'assistant', content: res.content, raw: res.raw });

      if (calls.length === 0) {
        // Tool choice is "auto", so a model can stop without finishing. Ask once, then fail safe.
        if (nudged) return this.fallback(flags, turn, 'Model stopped without submitting a resolution.');
        nudged = true;
        messages.push({ role: 'user', content: [{ type: 'text', text: 'Finish now by calling submit_resolution.' }] });
        continue;
      }

      const results: Block[] = [];
      let resolution: Resolution | undefined;
      // Run tools in order; parallel calls are allowed, results go back in one user message.
      for (const call of calls) {
        const out = await this.tools.run(call.name, call.input, ctx);
        await record('tool', { name: call.name, input: call.input, is_error: out.isError, output: safeJson(out.output) });
        results.push({ type: 'tool_result', id: call.id, name: call.name, output: out.output, isError: out.isError });
        if (out.resolution) resolution = out.resolution;
      }

      if (resolution) {
        return this.finalize(resolution, ticket, flags, turn, record);
      }
      messages.push({ role: 'user', content: results });
    }
    return this.fallback(flags, config.agent.maxTurns, `Stopped after ${config.agent.maxTurns} turns.`);
  }

  /** Checks the model's answer against the database and policies before anyone sees it. */
  private async finalize(r: Resolution, ticket: TicketInput, flags: Set<Flag>, turns: number, record: StepRecorder): Promise<AgentOutcome> {
    const res: Resolution = { ...r, policy_citations: [...new Set(r.policy_citations)] };

    const unknown = res.policy_citations.filter((id) => !this.policies.get(id));
    if (unknown.length) {
      flags.add('bad_citation');
      res.policy_citations = res.policy_citations.filter((id) => this.policies.get(id));
      await record('guardrail', { flag: 'bad_citation', removed: unknown });
    }

    if (res.decision === 'refund_proposed') {
      const refund = res.refund_id
        ? await this.db.one(`SELECT id, amount_paise, status FROM refunds WHERE id = $1 AND ticket_id = $2`, [res.refund_id, ticket.id])
        : null;
      if (!refund) {
        flags.add('refund_unverified');
        res.decision = 'escalate';
        res.refund_id = '';
        await record('guardrail', { flag: 'refund_unverified', action: 'no matching refund request; escalated' });
      } else if (refund.amount_paise > config.agent.seniorApprovalAbovePaise) {
        flags.add('senior_approval');
      }
    }

    if (res.confidence < 0.6) flags.add('low_confidence');

    const needsHuman =
      res.decision === 'escalate' || flags.has('prompt_injection') || flags.has('low_confidence') || flags.has('senior_approval') || flags.has('refund_unverified');
    if (flags.has('prompt_injection') && res.decision !== 'escalate') {
      flags.add('forced_escalation');
      await record('guardrail', { flag: 'forced_escalation', action: 'injection detected; reply held for a human' });
    }
    // Refunds always wait for a human; "resolved" means the agent finished its part.
    return { status: needsHuman ? 'needs_human' : 'resolved', resolution: res, flags: [...flags], turns };
  }

  private fallback(flags: Set<Flag>, turns: number, note: string): AgentOutcome {
    return {
      status: 'needs_human',
      flags: [...flags],
      turns,
      resolution: {
        category: 'other',
        decision: 'escalate',
        customer_reply: FALLBACK_REPLY,
        internal_note: note,
        policy_citations: ['SAFE-3'],
        refund_id: '',
        confidence: 0,
      },
    };
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
