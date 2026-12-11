/**
 * MCP server (stdio): lets Claude Desktop / Claude Code use PayDesk as a support back office.
 * Read-only tools plus one write tool (propose_refund), which still only creates a request that
 * a human approves. Add to Claude Code with:
 *   claude mcp add paydesk -- npx tsx "/path/to/paydesk-ai/src/mcp/server.ts"
 */
import 'dotenv/config';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { DbService } from '../db/db.service';
import { LedgerService } from '../ledger/ledger.service';
import { PolicyService } from '../policies/policy.service';
import { ToolExecutor } from '../agent/tools';

async function main() {
  const db = new DbService();
  await db.migrate();
  const ledger = new LedgerService(db);
  const policies = new PolicyService();
  const tools = new ToolExecutor(db, ledger, policies);

  const server = new McpServer({ name: 'paydesk', version: '1.0.0' });

  /** Every MCP call acts for one customer, found by email, exactly like a ticket does. */
  const ctxFor = async (email: string) => {
    const c = await db.one<{ id: string }>(`SELECT id FROM customers WHERE lower(email) = lower($1)`, [email]);
    return { ticketId: 'mcp', customerId: c?.id ?? null, customerEmail: email };
  };
  const reply = (out: { output: string; isError: boolean }) => ({ content: [{ type: 'text' as const, text: out.output }], isError: out.isError });

  server.registerTool(
    'list_customer_orders',
    { description: "List a customer's recent orders by their email.", inputSchema: { customer_email: z.email() }, annotations: { readOnlyHint: true } },
    async ({ customer_email }) => reply(await tools.run('list_customer_orders', {}, await ctxFor(customer_email))),
  );

  server.registerTool(
    'get_order',
    { description: 'Get an order with its payments and refunds.', inputSchema: { customer_email: z.email(), order_id: z.string() }, annotations: { readOnlyHint: true } },
    async ({ customer_email, order_id }) => reply(await tools.run('get_order', { order_id }, await ctxFor(customer_email))),
  );

  server.registerTool(
    'search_policy',
    { description: 'Search refund and payment policies; returns sections with ids.', inputSchema: { query: z.string() }, annotations: { readOnlyHint: true } },
    async ({ query }) => reply(await tools.run('search_policy', { query }, { ticketId: 'mcp', customerId: null, customerEmail: '' })),
  );

  server.registerTool(
    'propose_refund',
    {
      description: 'Create a refund REQUEST for a captured payment. Does not move money; a human must approve it.',
      inputSchema: { customer_email: z.email(), payment_id: z.string(), amount_paise: z.number().int().positive(), reason: z.string() },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async ({ customer_email, ...input }) => reply(await tools.run('propose_refund', input, await ctxFor(customer_email))),
  );

  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
