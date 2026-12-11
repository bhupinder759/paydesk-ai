# PayDesk AI

AI support agent for payment and refund tickets. NestJS + TypeScript + Postgres.

## Commands
- `npm run dev` — API + demo page on http://localhost:3000 (needs local Postgres, `createdb paydesk`)
- `npm test` — vitest against `paydesk_test` (run `createdb paydesk_test` once)
- `npm run eval` — golden-set eval; `-- --provider gemini|claude` for a real model
- `npm run typecheck`

## Map
- `src/agent/agent.ts` — the agent loop (manual tool loop, turn limit, post-checks)
- `src/agent/tools.ts` — tool schemas (zod -> JSON Schema) and the executor
- `src/agent/guardrails.ts` — injection detection, card stripping, redaction
- `src/agent/providers/` — claude (Anthropic SDK), gemini (REST, free tier), mock (offline)
- `src/ledger/ledger.service.ts` — all money rules; idempotent approvals
- `src/agent/prompts/` — versioned system prompts; bump the version for any change and re-run evals

## Rules
- Money rules live in `LedgerService`, never only in a prompt.
- The agent never executes a refund; `propose_refund` creates a `pending_approval` row.
- Every tool input is validated with zod; tools scope data to the ticket's customer.
- Amounts are integer paise. No floats for money.
- Changing a prompt or tool description = run `npm run eval` and compare with the last report.
