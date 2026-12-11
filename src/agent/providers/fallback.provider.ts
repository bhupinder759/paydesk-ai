import { CompletionRequest, CompletionResult, LlmProvider } from './types';

/**
 * Wraps a real model with a backup. Free tiers rate-limit (HTTP 429); instead of failing the
 * ticket, the turn is answered by the backup and the step is labelled so nobody is misled.
 * The backup reads the same neutral conversation, so it can take over mid-ticket.
 */
/** Last primary-model failure, shown on /api/health so problems are visible without server logs. */
export const providerStatus: { lastError: string | null; at: string | null; lastOk: string | null } = { lastError: null, at: null, lastOk: null };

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
    try {
      const res = await this.primary.complete(req);
      providerStatus.lastOk = new Date().toISOString();
      return res;
    } catch (err) {
      providerStatus.lastError = (err as Error).message.slice(0, 300);
      providerStatus.at = new Date().toISOString();
      this.log(`[provider] ${this.primary.name} failed (${(err as Error).message.slice(0, 120)}); using ${this.backup.name}`);
      const res = await this.backup.complete(req);
      return { ...res, model: `${res.model} (fallback: ${this.primary.name} unavailable)` };
    }
  }
}
