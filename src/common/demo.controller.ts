import { Controller, Get, HttpException, HttpStatus, Inject, Post } from '@nestjs/common';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { seed } from '../db/seed';
import { PolicyService } from '../policies/policy.service';
import { PROMPT_VERSION } from '../agent/agent';
import { providerStatus } from '../agent/providers/fallback.provider';

let lastReset = 0;

@Controller('api')
export class DemoController {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(PolicyService) private readonly policies: PolicyService,
  ) {}

  @Get('health')
  async health() {
    await this.db.query('SELECT 1');
    const live = config.provider === 'gemini' ? !!config.geminiApiKey : config.provider === 'claude' ? !!process.env.ANTHROPIC_API_KEY : true;
    return {
      ok: true,
      provider: live ? config.provider : 'mock',
      model: config.provider === 'gemini' ? config.geminiModel : config.provider === 'claude' ? config.claudeModel : 'offline',
      prompt: PROMPT_VERSION,
      fallback: { last_error: providerStatus.lastError, last_error_at: providerStatus.at, last_ok_at: providerStatus.lastOk, recent: providerStatus.recent },
    };
  }

  @Get('policies')
  allPolicies() {
    return this.policies.all();
  }

  /** Puts the demo data back (refunds used up by visitors). At most once a minute. */
  @Post('demo/reset')
  async reset() {
    if (Date.now() - lastReset < 60_000) throw new HttpException({ error: 'rate_limited' }, HttpStatus.TOO_MANY_REQUESTS);
    lastReset = Date.now();
    await seed(this.db);
    return { ok: true };
  }
}
