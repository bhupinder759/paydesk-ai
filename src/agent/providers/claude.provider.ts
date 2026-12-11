import Anthropic from '@anthropic-ai/sdk';
import { Block, ChatMessage, CompletionRequest, CompletionResult, LlmProvider, StopReason } from './types';

/**
 * Claude via the official Anthropic SDK (paid API key needed).
 *  - prompt caching: the system prompt + tool list are a stable prefix, cached automatically
 *  - strict tools: tool inputs are guaranteed to match the JSON Schema
 *  - effort set explicitly (Opus 5.5 defaults to medium)
 *  - server-side fallbacks: a refusal is retried on another model by the API
 *  - assistant turns are sent back unchanged so thinking blocks stay valid
 */
export class ClaudeProvider implements LlmProvider {
  readonly name = 'claude';
  private client: Anthropic;

  constructor(private readonly model: string, client?: Anthropic) {
    this.client = client ?? new Anthropic();
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const tools: Anthropic.Tool[] = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
      strict: true,
    }));

    const params = {
      model: this.model,
      max_tokens: 16000,
      system: req.system,
      tools,
      messages: req.messages.map(toClaudeMessage),
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    };
    // Cast: the beta request type is checked by the API; fields above follow the current docs.
    const res = (await this.client.beta.messages.create(params as any)) as unknown as Anthropic.Message;

    return {
      content: fromClaudeContent(res.content),
      stopReason: mapStop(res.stop_reason),
      usage: {
        inputTokens: res.usage?.input_tokens,
        outputTokens: res.usage?.output_tokens,
        cacheReadTokens: res.usage?.cache_read_input_tokens ?? undefined,
      },
      model: res.model,
      raw: { provider: 'claude', content: res.content }, // sent back unchanged next turn
    };
  }
}

function mapStop(s: string | null | undefined): StopReason {
  switch (s) {
    case 'tool_use':
      return 'tool_use';
    case 'end_turn':
      return 'end_turn';
    case 'max_tokens':
      return 'max_tokens';
    case 'refusal':
      return 'refusal';
    default:
      return 'other';
  }
}

function fromClaudeContent(content: Anthropic.ContentBlock[]): Block[] {
  const out: Block[] = [];
  for (const b of content) {
    if (b.type === 'text') out.push({ type: 'text', text: b.text });
    else if (b.type === 'tool_use') out.push({ type: 'tool_call', id: b.id, name: b.name, input: b.input });
  }
  return out;
}

function toClaudeMessage(m: ChatMessage): Anthropic.MessageParam {
  if (m.role === 'assistant' && m.raw?.provider === 'claude') {
    return { role: 'assistant', content: m.raw.content as Anthropic.ContentBlockParam[] };
  }
  const content: Anthropic.ContentBlockParam[] = m.content.map((b) => {
    switch (b.type) {
      case 'text':
        return { type: 'text', text: b.text };
      case 'tool_call':
        return { type: 'tool_use', id: b.id, name: b.name, input: b.input as Record<string, unknown> };
      case 'tool_result':
        return { type: 'tool_result', tool_use_id: b.id, content: b.output, is_error: b.isError };
    }
  });
  return { role: m.role, content };
}
