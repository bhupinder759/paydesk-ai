import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Tests share one Postgres database, so files run one after another.
    fileParallelism: false,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/paydesk_test',
      LLM_PROVIDER: 'mock',
      DISABLE_WORKER: '1',
      WEBHOOK_SECRET: 'test-secret',
      ADMIN_TOKEN: 'test-admin',
    },
  },
});
