/**
 * A small, provider-neutral message format. The agent loop only speaks this; each provider
 * translates it to its own API (Claude Messages API, Gemini generateContent, or the offline mock).
 * That is what lets the same agent, tools, guardrails and evals run on a paid model or a free one.
 */
export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; name: string; output: string; isError?: boolean };

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: Block[];
  /**
   * The provider's own assistant content, kept so it can be sent back unchanged
   * (Claude needs its thinking blocks returned exactly as they came).
   */
  raw?: { provider: string; content: unknown; model?: string };
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the input (object, additionalProperties: false). */
  inputSchema: Record<string, unknown>;
}

export type StopReason = 'tool_use' | 'end_turn' | 'max_tokens' | 'refusal' | 'other';

export interface CompletionRequest {
  system: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
}

export interface CompletionResult {
  content: Block[];
  stopReason: StopReason;
  usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number };
  model: string;
  raw?: { provider: string; content: unknown; model?: string };
}

export interface LlmProvider {
  readonly name: string;
  complete(req: CompletionRequest): Promise<CompletionResult>;
}
