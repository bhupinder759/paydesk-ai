import 'dotenv/config';

export type ProviderName = 'mock' | 'gemini' | 'claude';

function int(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const config = {
  port: int('PORT', 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://localhost:5432/paydesk',
  provider: (process.env.LLM_PROVIDER ?? 'mock') as ProviderName,
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-3.8-flash',
  geminiBackupModels: (process.env.GEMINI_BACKUP_MODELS ?? 'gemini-3.5-flash-lite').split(',').map((m) => m.trim()).filter(Boolean),
  claudeModel: process.env.CLAUDE_MODEL ?? 'claude-opus-5-5',
  webhookSecret: process.env.WEBHOOK_SECRET ?? 'change-me',
  adminToken: process.env.ADMIN_TOKEN ?? 'demo-admin',
  demoTicketsPerIpPerHour: int('DEMO_MAX_TICKETS_PER_IP_PER_HOUR', 20),
  agent: {
    maxTurns: 8,
    // A refund above this needs a senior: the agent may still propose it, but it is flagged.
    seniorApprovalAbovePaise: 500_000, // ₹5,000
    workerPollMs: 500,
    ticketTimeoutMs: 60_000,
  },
};
