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
    /** Tried in order when the main model is overloaded (503) or rate limited (429). */
    private readonly backupModels: string[] = [],
    private readonly retryDelayMs = 1500,
  ) {
    if (!apiKey) throw new Error('GEMINI_API_KEY is not set');
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    // A conversation stays on the model that started it: thought signatures are model-specific.
    const started = [...req.messages].reverse().find((m) => m.role === 'assistant' && m.raw?.provider === 'gemini');
    const startedModel = (started?.raw as { model?: string } | undefined)?.model;
    const models = startedModel ? [startedModel] : [this.model, ...this.backupModels];
    let lastErr: unknown;
    for (const model of models) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await this.call(model, req);
        } catch (e) {
          lastErr = e;
          const status = (e as { status?: number }).status;
          if (status !== 503 && status !== 429 && status !== 500) throw e;
          if (attempt === 0 && status !== 429) await new Promise((r) => setTimeout(r, this.retryDelayMs));
          else break;
        }
      }
    }
    throw lastErr;
  }

  private async call(model: string, req: CompletionRequest): Promise<CompletionResult> {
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
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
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
      model,
      // Gemini 3+ thinking models attach a thoughtSignature to function calls; it must come back unchanged.
      raw: { provider: 'gemini', content: parts, model },
    };
  }
}

function toGemini(m: ChatMessage) {
  if (m.role === 'assistant' && m.raw?.provider === 'gemini') {
    return { role: 'model', parts: m.raw.content as unknown[] };
  }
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

/** Keys Gemini's Schema object accepts (an OpenAPI subset). Everything else is dropped. */
const GEMINI_SCHEMA_KEYS = new Set([
  'type', 'format', 'description', 'nullable', 'enum', 'properties', 'required', 'items',
  'minItems', 'maxItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'anyOf', 'title', 'default',
]);

/**
 * Converts a JSON Schema (from zod) to what Gemini accepts: unknown keys such as
 * additionalProperties or exclusiveMinimum (from z.positive()) make the whole request fail with 400.
 */
export function stripUnsupported(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(stripUnsupported);
  if (!schema || typeof schema !== 'object') return schema;
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, stripUnsupported(sub)]));
    } else if (k === 'exclusiveMinimum' && typeof v === 'number' && src.minimum === undefined) {
      out.minimum = src.type === 'integer' ? v + 1 : v;
    } else if (k === 'exclusiveMaximum' && typeof v === 'number' && src.maximum === undefined) {
      out.maximum = src.type === 'integer' ? v - 1 : v;
    } else if (GEMINI_SCHEMA_KEYS.has(k)) {
      out[k] = k === 'items' || k === 'anyOf' ? stripUnsupported(v) : v;
    }
  }
  return out;
}
