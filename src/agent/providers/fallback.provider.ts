import { CompletionRequest, CompletionResult, LlmProvider } from './types';

/**
 * Wraps a real model with a backup. Free tiers rate-limit (HTTP 429); instead of failing the
 * ticket, the turn is answered by the backup and the step is labelled so nobody is misled.
 * The backup reads the same neutral conversation, so it can take over mid-ticket.
 */
/** Last primary-model failure, shown on /api/health so problems are visible without server logs. */
export const providerStatus: { lastError: string | null; at: string | null; lastOk: string | null; recent: string[] } = { lastError: null, at: null, lastOk: null, recent: [] };

export class FallbackProvider implements LlmProvider {
  readonly name: string;

  constructor(
    private readonly primary: LlmProvider,
    private readonly backup: LlmProvider,
    private readonly log: (msg: string) => void = (m) => console.warn(m),
  ) {
    this.name = `${primary.name}+fallback`;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    // Once the backup has answered a turn, the primary can't continue that conversation
    // (Gemini/Claude need their own signed parts back), so the backup finishes the ticket.
    if (req.messages.some((m) => m.role === 'assistant' && !m.raw)) return this.viaBackup(req);
    try {
      const res = await this.primary.complete(req);
      providerStatus.lastOk = new Date().toISOString();
      return res;
    } catch (err) {
      providerStatus.lastError = (err as Error).message.slice(0, 300);
      providerStatus.at = new Date().toISOString();
      providerStatus.recent = [`${providerStatus.at} ${providerStatus.lastError.slice(0, 160)}`, ...providerStatus.recent].slice(0, 5);
      this.log(`[provider] ${this.primary.name} failed (${(err as Error).message.slice(0, 120)}); using ${this.backup.name}`);
      return this.viaBackup(req);
    }
  }

  private async viaBackup(req: CompletionRequest): Promise<CompletionResult> {
    const res = await this.backup.complete(req);
    return { ...res, raw: undefined, model: `${res.model} (fallback: ${this.primary.name} unavailable)` };
  }
}
