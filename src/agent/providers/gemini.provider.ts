import { randomUUID } from 'node:crypto';
import { Block, ChatMessage, CompletionRequest, CompletionResult, LlmProvider, StopReason } from './types';

/**
 * Google Gemini through the REST generateContent API (Google AI Studio has a free tier, no card).
 * Free tiers are rate limited, so a 429 is surfaced as a clear error and the worker retries later.
 */
export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!apiKey) throw new Error('GEMINI_API_KEY is not set');
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const body = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: req.messages.map(toGemini),
      tools: [
        {
          functionDeclarations: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: stripUnsupported(t.inputSchema),
          })),
        },
      ],
      generationConfig: { temperature: 0 },
    };
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Gemini ${res.status}: ${text.slice(0, 300)}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    const json: any = await res.json();
    const cand = json.candidates?.[0];
    const parts: any[] = cand?.content?.parts ?? [];
    const content: Block[] = [];
    for (const p of parts) {
      if (typeof p.text === 'string' && p.text.trim()) content.push({ type: 'text', text: p.text });
      if (p.functionCall) {
        content.push({
          type: 'tool_call',
          id: `call_${randomUUID().slice(0, 8)}`,
          name: p.functionCall.name,
          input: p.functionCall.args ?? {},
        });
      }
    }
    let stop: StopReason = content.some((b) => b.type === 'tool_call') ? 'tool_use' : 'end_turn';
    if (cand?.finishReason === 'MAX_TOKENS') stop = 'max_tokens';
    if (cand?.finishReason === 'SAFETY') stop = 'refusal';
    return {
      content,
      stopReason: stop,
      usage: {
        inputTokens: json.usageMetadata?.promptTokenCount,
        outputTokens: json.usageMetadata?.candidatesTokenCount,
        cacheReadTokens: json.usageMetadata?.cachedContentTokenCount,
      },
      model: this.model,
    };
  }
}

function toGemini(m: ChatMessage) {
  const parts = m.content.map((b) => {
    switch (b.type) {
      case 'text':
        return { text: b.text };
      case 'tool_call':
        return { functionCall: { name: b.name, args: b.input } };
      case 'tool_result':
        return { functionResponse: { name: b.name, response: { result: b.output, isError: !!b.isError } } };
    }
  });
  return { role: m.role === 'assistant' ? 'model' : 'user', parts };
}

/** Gemini accepts an OpenAPI subset: drop keys it rejects (additionalProperties, $schema). */
function stripUnsupported(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(stripUnsupported);
  if (schema && typeof schema === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema)) {
      if (k === 'additionalProperties' || k === '$schema') continue;
      out[k] = stripUnsupported(v);
    }
    return out;
  }
  return schema;
}
