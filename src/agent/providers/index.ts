import { config, ProviderName } from '../../config';
import { ClaudeProvider } from './claude.provider';
import { GeminiProvider } from './gemini.provider';
import { MockProvider } from './mock.provider';
import { LlmProvider } from './types';

/** Model selection lives in config, so switching free <-> paid is one env var. */
export function createProvider(name: ProviderName = config.provider): LlmProvider {
  switch (name) {
    case 'claude':
      return new ClaudeProvider(config.claudeModel);
    case 'gemini':
      return new GeminiProvider(config.geminiApiKey, config.geminiModel);
    case 'mock':
    default:
      return new MockProvider();
  }
}
