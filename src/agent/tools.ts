import { z } from 'zod';
import { DbService } from '../db/db.service';
import { LedgerError, LedgerService } from '../ledger/ledger.service';
import { PolicyService } from '../policies/policy.service';
import { config } from '../config';
import { ToolSpec } from './providers/types';

/** What the tools know about the ticket. The customer comes from the ticket, never from the model. */
export interface ToolContext {
  ticketId: string;
  customerId: string | null;
  customerEmail: string;
}

export const CATEGORIES = ['duplicate_charge', 'failed_payment', 'refund_request', 'cancellation', 'other'] as const;
export const DECISIONS = ['refund_proposed', 'no_refund', 'escalate'] as const;

export const ResolutionSchema = z.strictObject({
  category: z.enum(CATEGORIES),
  decision: z.enum(DECISIONS),
  customer_reply: z.string().min(20).max(1200).describe('Reply to send to the customer. Polite, specific, no internal ids except payment ids.'),
  internal_note: z.string().max(600).describe('Short note for the support team explaining the decision.'),
  policy_citations: z.array(z.string()).describe('Policy ids used, e.g. ["PAY-1","REF-3"].'),
  refund_id: z.string().describe('Id returned by propose_refund, or an empty string if no refund was proposed.'),
  confidence: z.number().min(0).max(1),
});
export type Resolution = z.infer<typeof ResolutionSchema>;

const inputs = {
  list_customer_orders: z.strictObject({}),
  get_order: z.strictObject({ order_id: z.string().describe('Order id such as ord_1001') }),
  get_payment_events: z.strictObject({ order_id: z.string() }),
  search_policy: z.strictObject({ query: z.string().min(2).describe('What you need to know, in plain words') }),
  propose_refund: z.strictObject({
    payment_id: z.string().describe('The captured payment to refund, e.g. pay_2002'),
    amount_paise: z.number().int().positive().describe('Amount in paise (Rs 1 = 100 paise)'),
    reason: z.string().min(5).max(300),
  }),
  submit_resolution: ResolutionSchema,
} as const;

export type ToolName = keyof typeof inputs;

const descriptions: Record<ToolName, string> = {
  list_customer_orders:
    "List the ticket customer's recent orders with status and amount. Use first when the customer does not give an order id.",
  get_order:
    'Get one order of the ticket customer with all its payments (captured/failed) and refunds. Use before deciding anything about money.',
  get_payment_events:
    'Get raw payment-gateway events for an order (captures, failures, retries). Use to confirm duplicate charges or failed payments.',
  search_policy:
    'Search the company refund, payment and safety policies. Returns policy sections with ids to cite. Always check policy before a decision.',
  propose_refund:
    'Propose a refund for a captured payment. It does NOT move money: it creates a refund request that a human must approve. ' +
    'Fails if the amount exceeds what can still be refunded. Use only when a policy section allows the refund.',
  submit_resolution:
    'Finish the ticket. Call exactly once, as your last action, with the decision and the reply for the customer.',
};

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const s = z.toJSONSchema(schema) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

export const TOOL_SPECS: ToolSpec[] = (Object.keys(inputs) as ToolName[]).map((name) => ({
  name,
  description: descriptions[name],
  inputSchema: jsonSchema(inputs[name]),
}));

export interface ToolOutcome {
  output: string;
  isError: boolean;
  /** Set when submit_resolution passed validation. */
  resolution?: Resolution;
}

const rupees = (p: number) =>
  `Rs ${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export class ToolExecutor {
  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
    private readonly policies: PolicyService,
  ) {}

  async run(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolOutcome> {
    if (!(name in inputs)) return err(`Unknown tool ${name}`);
    const parsed = inputs[name as ToolName].safeParse(rawInput ?? {});
    if (!parsed.success) {
      return err(`Invalid input for ${name}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    const input: any = parsed.data;
    try {
      switch (name as ToolName) {
        case 'list_customer_orders':
          return ok(await this.listOrders(ctx));
        case 'get_order':
          return ok(await this.getOrder(input.order_id, ctx));
        case 'get_payment_events':
          return ok(await this.events(input.order_id, ctx));
        case 'search_policy':
          return ok(this.policies.search(input.query).map((c) => ({ id: c.id, title: c.title, text: c.text })));
        case 'propose_refund':
          return ok(await this.proposeRefund(input, ctx));
        case 'submit_resolution':
          return { output: JSON.stringify({ accepted: true }), isError: false, resolution: input };
      }
    } catch (e) {
      if (e instanceof LedgerError) return err(e.message);
      throw e;
    }
  }

  private requireCustomer(ctx: ToolContext): string {
    if (!ctx.customerId) throw new LedgerError('not_found', `No customer account exists for ${ctx.customerEmail}`);
    return ctx.customerId;
  }

  private async listOrders(ctx: ToolContext) {
    const customerId = this.requireCustomer(ctx);
    const rows = await this.db.query(
      `SELECT id, item, amount_paise, status, created_at FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 10`,
      [customerId],
    );
    return rows.map((r) => ({ ...r, amount: rupees(r.amount_paise) }));
  }

  /** Orders of other customers look exactly like missing orders: nothing leaks. */
  private async ownedOrder(orderId: string, ctx: ToolContext) {
    const customerId = this.requireCustomer(ctx);
    const order = await this.db.one(`SELECT * FROM orders WHERE id = $1 AND customer_id = $2`, [orderId, customerId]);
    if (!order) throw new LedgerError('not_found', `Order ${orderId} not found for this customer`);
    return order;
  }

  private async getOrder(orderId: string, ctx: ToolContext) {
    const order = await this.ownedOrder(orderId, ctx);
    const payments = await this.db.query(
      `SELECT id, amount_paise, method, status, gateway_ref, created_at FROM payments WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId],
    );
    const refunds = await this.db.query(
      `SELECT r.id, r.payment_id, r.amount_paise, r.status FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1`,
      [orderId],
    );
    const days = Math.floor((Date.now() - new Date(order.created_at).getTime()) / 86_400_000);
    return {
      order: { id: order.id, item: order.item, status: order.status, amount: rupees(order.amount_paise), amount_paise: order.amount_paise, age_days: days },
      payments: await Promise.all(
        payments.map(async (p) => ({ ...p, refundable_paise: p.status === 'captured' ? await this.ledger.refundableBalance(p.id) : 0 })),
      ),
      refunds,
    };
  }

  private async events(orderId: string, ctx: ToolContext) {
    await this.ownedOrder(orderId, ctx);
    return this.db.query(
      `SELECT event_id, payment_id, type, payload, received_at FROM payment_events WHERE order_id = $1 ORDER BY received_at, event_id`,
      [orderId],
    );
  }

  private async proposeRefund(input: { payment_id: string; amount_paise: number; reason: string }, ctx: ToolContext) {
    const customerId = this.requireCustomer(ctx);
    const refund = await this.ledger.proposeRefund({
      customerId,
      paymentId: input.payment_id,
      amountPaise: input.amount_paise,
      reason: input.reason,
      ticketId: ctx.ticketId,
    });
    return {
      refund_id: refund.id,
      status: refund.status,
      amount: rupees(refund.amount_paise),
      needs_senior_approval: refund.amount_paise > config.agent.seniorApprovalAbovePaise,
      note: 'Refund is waiting for human approval. Tell the customer it has been requested, not completed.',
    };
  }
}

function ok(v: unknown): ToolOutcome {
  return { output: JSON.stringify(v), isError: false };
}
function err(message: string): ToolOutcome {
  return { output: JSON.stringify({ error: message }), isError: true };
}
