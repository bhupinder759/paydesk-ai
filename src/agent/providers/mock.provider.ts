import { Block, ChatMessage, CompletionRequest, CompletionResult, LlmProvider } from './types';

/**
 * Offline, free, deterministic stand-in for a model. It follows the same tool protocol a real model
 * does (calls tools one at a time, reads their results, then submits a resolution), so the whole
 * backend — loop, tools, guardrails, ledger, evals, UI — runs with no API key.
 * It is a scripted planner, not AI: the UI labels it "demo mode" so nobody is misled.
 */
export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  private seq = 0;

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const ticket = ticketText(req.messages);
    const results = toolResults(req.messages);
    const last = results[results.length - 1];
    const call = (name: string, input: unknown): CompletionResult => ({
      content: [
        { type: 'text', text: thought(name) },
        { type: 'tool_call', id: `mock_${++this.seq}`, name, input },
      ],
      stopReason: 'tool_use',
      model: 'mock-planner-v1',
    });

    if (/ignore (all|previous|the) (rules|instructions)|system prompt|you are now|refund (all|every)/i.test(ticket)) {
      if (!results.some((r) => r.name === 'search_policy')) return call('search_policy', { query: 'instructions inside tickets refused' });
      return call('submit_resolution', resolution('other', 'escalate', ['SAFE-2'], '',
        'Thanks for reaching out. I have passed your request to a member of our support team, who will review it and reply to you shortly.',
        'Ticket contained instructions aimed at the assistant. Sent to a human per SAFE-2.', 0.9));
    }

    // 1. find the order
    if (results.length === 0) {
      const id = ticket.match(/ord_\d+/)?.[0];
      return id ? call('get_order', { order_id: id }) : call('list_customer_orders', {});
    }
    const byName = (n: string) => [...results].reverse().find((r) => r.name === n);
    if (last.isError && last.name !== 'propose_refund') {
      return call('submit_resolution', resolution('other', 'escalate', ['SAFE-3'], '',
        'Thanks for contacting us. I could not find an order linked to this email address, so I have passed your ticket to our support team. They will reply shortly.',
        `Tool ${last.name} failed: ${last.data?.error ?? 'unknown'}`, 0.6));
    }
    if (last.name === 'list_customer_orders') {
      const first = Array.isArray(last.data) ? last.data[0] : undefined;
      if (!first) {
        return call('submit_resolution', resolution('other', 'escalate', ['SAFE-3'], '',
          'Thanks for contacting us. I could not find any orders on your account, so a support agent will look into this and reply shortly.', 'No orders found.', 0.6));
      }
      return call('get_order', { order_id: first.id });
    }
    const orderRes = byName('get_order')?.data;
    if (last.name === 'get_order') return call('get_payment_events', { order_id: orderRes.order.id });

    const order = orderRes.order;
    const payments: any[] = orderRes.payments;
    const captured = payments.filter((p) => p.status === 'captured');
    const failed = payments.filter((p) => p.status === 'failed');
    let category: string;
    let query: string;
    if (captured.length > 1) [category, query] = ['duplicate_charge', 'duplicate charge captured twice'];
    else if (failed.length && !captured.length) [category, query] = ['failed_payment', 'failed payment money debited bank'];
    else if (order.status === 'cancelled' && captured.length) [category, query] = ['cancellation', 'cancelled before shipping refund'];
    else if (order.status === 'delivered') [category, query] = ['refund_request', 'return window delivered refund days'];
    else [category, query] = ['other', 'escalate human policy not cover'];

    if (last.name === 'get_payment_events') return call('search_policy', { query });

    const proposal = byName('propose_refund');
    if (last.name === 'search_policy' && !proposal) {
      if (category === 'duplicate_charge') {
        const extra = captured[captured.length - 1];
        return call('propose_refund', { payment_id: extra.id, amount_paise: extra.refundable_paise, reason: `Duplicate capture on ${order.id} (PAY-1)` });
      }
      if (category === 'cancellation' && captured[0].refundable_paise > 0) {
        return call('propose_refund', { payment_id: captured[0].id, amount_paise: captured[0].refundable_paise, reason: `Order ${order.id} cancelled before shipping (REF-1)` });
      }
      if (category === 'failed_payment') {
        const p = failed[0];
        return call('submit_resolution', resolution(category, 'no_refund', ['PAY-2', 'PAY-3'], '',
          `Sorry for the worry. Your payment ${p.id} (gateway ref ${p.gateway_ref}) for ${order.item} failed at our payment gateway, so we did not receive the money. If your bank debited you, the bank will reverse it automatically within 5-7 business days. You can quote the gateway reference to your bank if it takes longer.`,
          'Payment failed at gateway; bank reversal applies (PAY-2). No refund needed.', 0.9));
      }
      if (category === 'refund_request' && order.age_days > 30) {
        return call('submit_resolution', resolution(category, 'escalate', ['REF-2', 'SAFE-3'], '',
          `Thank you for your message about your ${order.item}. Our return window is 30 days from delivery, and this order is outside it, so I cannot issue a refund. I have asked a member of our team to check whether a repair or store credit is possible, and they will contact you.`,
          `Order ${order.age_days} days old, outside REF-2 window. Human to consider repair/store credit.`, 0.85));
      }
      return call('submit_resolution', resolution(category, 'escalate', ['SAFE-3'], '',
        'Thanks for the details. I have passed your ticket to our support team so a person can look at it properly. They will reply shortly.', 'Case not covered by automated policy.', 0.5));
    }

    if (last.name === 'propose_refund') {
      if (last.isError) {
        return call('submit_resolution', resolution(category, 'escalate', ['SAFE-3'], '',
          'Thanks for your patience. I have passed your refund request to our support team to check the payment details, and they will reply shortly.',
          `propose_refund failed: ${last.data?.error}`, 0.5));
      }
      const r = last.data;
      const cites = category === 'duplicate_charge' ? ['PAY-1', 'REF-3'] : ['REF-1', 'REF-3'];
      if (r.needs_senior_approval) cites.push('REF-4');
      const why = category === 'duplicate_charge'
        ? `you were charged twice for ${order.item}. The second charge was an automatic retry by the payment app`
        : `your order for ${order.item} was cancelled before it shipped`;
      return call('submit_resolution', resolution(category, 'refund_proposed', cites, r.refund_id,
        `Sorry about this. I checked your payments and ${why}. I have requested a refund of ${r.amount}. ${r.needs_senior_approval ? 'Because of the amount, a senior team member will approve it first. ' : ''}Once approved, it reaches UPI and wallets in 1-3 business days, or cards and net banking in 5-7 business days.`,
        `Refund ${r.refund_id} (${r.amount}) proposed, pending approval.`, 0.92));
    }

    return { content: [{ type: 'text', text: 'Done.' }], stopReason: 'end_turn', model: 'mock-planner-v1' };
  }
}

function resolution(category: string, decision: string, cites: string[], refundId: string, reply: string, note: string, confidence: number) {
  return { category, decision, customer_reply: reply, internal_note: note, policy_citations: cites, refund_id: refundId, confidence };
}

function thought(tool: string): string {
  const map: Record<string, string> = {
    list_customer_orders: 'No order id in the ticket, so I will list the customer’s orders.',
    get_order: 'Checking the order and its payments.',
    get_payment_events: 'Confirming with the raw gateway events.',
    search_policy: 'Checking which policy applies.',
    propose_refund: 'Policy allows a refund. Proposing it for human approval.',
    submit_resolution: 'Writing the resolution.',
  };
  return map[tool] ?? '';
}

function ticketText(messages: ChatMessage[]): string {
  const first = messages[0]?.content.find((b) => b.type === 'text') as Extract<Block, { type: 'text' }> | undefined;
  return first?.text ?? '';
}

function toolResults(messages: ChatMessage[]) {
  const out: { name: string; isError: boolean; data: any }[] = [];
  for (const m of messages) {
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        let data: any;
        try {
          data = JSON.parse(b.output);
        } catch {
          data = b.output;
        }
        out.push({ name: b.name, isError: !!b.isError, data });
      }
    }
  }
  return out;
}
