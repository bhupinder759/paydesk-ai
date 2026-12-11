import { config, ProviderName } from '../../config';
import { ClaudeProvider } from './claude.provider';
import { FallbackProvider } from './fallback.provider';
import { GeminiProvider } from './gemini.provider';
import { MockProvider } from './mock.provider';
import { LlmProvider } from './types';

/**
 * Model selection lives in config, so switching free <-> paid is one env var.
 * Real models are wrapped with the offline model as a backup unless FALLBACK_TO_MOCK=0
 * (evals set it to 0 so a rate limit shows up as a failure, not a silent pass).
 */
export function createProvider(name: ProviderName = config.provider, fallback = process.env.FALLBACK_TO_MOCK !== '0'): LlmProvider {
  let primary: LlmProvider;
  if (name === 'claude') {
    if (!process.env.ANTHROPIC_API_KEY) return warn('ANTHROPIC_API_KEY');
    primary = new ClaudeProvider(config.claudeModel);
  } else if (name === 'gemini') {
    if (!config.geminiApiKey) return warn('GEMINI_API_KEY');
    primary = new GeminiProvider(config.geminiApiKey, config.geminiModel, fetch, config.geminiBackupModels);
  } else {
    return new MockProvider();
  }
  return fallback ? new FallbackProvider(primary, new MockProvider()) : primary;
}

function warn(key: string): LlmProvider {
  console.warn(`[provider] ${key} is not set; using the offline model`);
  return new MockProvider();
}
