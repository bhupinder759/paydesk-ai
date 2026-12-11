# PayDesk AI

**An AI agent that resolves payment and refund support tickets: it investigates with tools, cites company policy, and proposes refunds that a human approves.**

Built with NestJS, TypeScript and PostgreSQL. Runs on Claude (Anthropic SDK), on Gemini's free tier, or on an offline model for demos and tests.

> **Live demo: https://paydesk-ai.onrender.com** (free tier: the first load after idle takes ~50 s) · Built by [Bhupinder Singh](https://github.com/bhupinder759)

## The problem

Payment support teams spend most of their day on a few repeat questions: *"I was charged twice"*, *"payment failed but money was debited"*, *"where is my refund?"*. Each one means opening the order, reading gateway logs, checking the refund policy and writing a careful reply. Mistakes cost money: a duplicate refund, or a refund promised that policy does not allow.

PayDesk automates the investigation and the reply, and keeps money decisions safe:

- The model **can only see the ticket customer's data**, through typed tools.
- It **cannot move money**. `propose_refund` creates a request; a person approves it.
- Approvals are **idempotent and row-locked**, so retries and races never refund twice.
- **Guardrails written in code** check the model's answer before anyone sees it.

## How it works

```mermaid
flowchart LR
  C[Customer ticket] -->|POST /api/tickets| API[NestJS API]
  API --> Q[(Postgres queue<br/>FOR UPDATE SKIP LOCKED)]
  Q --> W[Worker]
  W --> G1[Input guardrails<br/>injection, card numbers]
  G1 --> A[Agent loop]
  A <-->|tool calls| T[Tools<br/>orders · payments · gateway events<br/>policy search · propose_refund]
  A <--> M{{Model<br/>Claude · Gemini · offline}}
  T --> DB[(Postgres)]
  A --> G2[Output checks<br/>refund exists? citations real?<br/>confidence, senior approval]
  G2 --> R[Resolution + reply]
  R --> H[Human approves refund<br/>Idempotency-Key]
  H --> L[Ledger]
  GW[Payment gateway] -->|signed webhook, dedup by event id| DB
  MCP[MCP server] --> T
```

1. A ticket is stored and queued. Card numbers are removed before anything is saved.
2. A worker claims it (`FOR UPDATE SKIP LOCKED`, safe with many workers; stuck jobs are picked up again).
3. The agent loop sends the ticket and tool list to the model, runs each tool it asks for, and feeds back the results (max 8 turns).
4. The model ends with `submit_resolution`, a strict schema: category, decision, customer reply, policy citations, refund id, confidence.
5. Code checks the answer: the refund id must exist for this ticket, citations must be real policy ids, a prompt-injection ticket or a refund above ₹5,000 always goes to a human.
6. Steps stream live to the demo page over Server-Sent Events.

## What's inside

| Area | Where | Details |
|---|---|---|
| Agent loop | `src/agent/agent.ts` | Manual tool loop, turn limit, nudge-then-fail-safe when the model stops early, refusal handling |
| Tools | `src/agent/tools.ts` | zod schemas → JSON Schema, `strict` tools, per-customer scoping, structured errors (`is_error`) |
| Models | `src/agent/providers/` | **Claude**: prompt caching, strict tools, explicit effort, server-side fallbacks, thinking blocks passed back unchanged. **Gemini**: free tier over REST. **Offline**: scripted, deterministic |
| Retrieval | `src/policies/` | BM25 over policy docs; answers cite section ids (`PAY-1`, `REF-2`) |
| Money | `src/ledger/ledger.service.ts` | Integer paise, balance checks under row locks, idempotent approve/reject |
| Webhooks | `src/webhooks/` | HMAC-SHA256 signatures, timing-safe compare, exactly-once effect by event id |
| Guardrails | `src/agent/guardrails.ts` | Prompt-injection patterns, Luhn card detection, log redaction, untrusted-data tags |
| Evals | `evals/` | 12-case golden set, code-graded checks, optional LLM judge, JSON reports |
| MCP | `src/mcp/server.ts` | The same tools for Claude Desktop / Claude Code over stdio |
| Claude Code | `CLAUDE.md`, `.claude/` | Project memory, a skill for adding tools, a hook that keeps `.env` out of context |
| Prompts | `src/agent/prompts/` | Versioned (`support-agent.v1`); the version is stored with each eval report |

## Run it locally

Needs Node 20+ and PostgreSQL.

```bash
createdb paydesk && createdb paydesk_test && createdb paydesk_eval
cp .env.example .env
npm install
npm run dev            # http://localhost:3000 — demo data is seeded on first start
```

Use a real model for free: create a key at Google AI Studio, then set `LLM_PROVIDER=gemini` and `GEMINI_API_KEY` in `.env`. For Claude, set `LLM_PROVIDER=claude` and `ANTHROPIC_API_KEY`.

```bash
npm test               # 31 tests: ledger races, idempotency, guardrails, agent, HTTP, webhooks
npm run eval           # golden-set eval with the offline model
npm run eval -- --provider gemini
```

### Try the API

```bash
curl -X POST localhost:3000/api/tickets -H 'content-type: application/json' \
  -d '{"customer_email":"priya@example.com","subject":"Charged twice","body":"My UPI was debited two times for the earbuds."}'
curl -N localhost:3000/api/tickets/<id>/events                    # live steps (SSE)
curl -X POST localhost:3000/api/refunds/<refund_id>/approve \
  -H 'authorization: Bearer demo-admin' -H 'idempotency-key: 7f1c'   # same key again = same answer
```

### Use it from Claude Code (MCP)

```bash
claude mcp add paydesk -- npx tsx "$(pwd)/src/mcp/server.ts"
```

## Evals

`npm run eval` runs every ticket in `evals/golden.json` on fresh data and checks, in code: the decision, the exact refund row (payment and amount), the policy citations, the final status, and that the reply never claims money was already sent. With `--judge` and a real model, a second model call grades the reply's accuracy and tone from 1 to 5.

The offline model passes 12/12 by design: it shows the harness works. The useful numbers come from real models, and every report records the model and the prompt version, so a prompt change can be compared with the run before it.

**Calibrating the judge:** label 10 replies by hand, run the judge on the same replies, and only trust it if it agrees with you on most of them.

## Design decisions

- **Why a manual loop, not a framework?** Every step is logged, validated and can be stopped; the refund approval needs a human between steps.
- **Why Postgres as the queue?** One less service to run. `SKIP LOCKED` gives safe parallel workers, and jobs survive restarts.
- **Why rules in code and not in the prompt?** A prompt can be ignored or injected; a database constraint and a row lock cannot.
- **Why an offline model?** The demo and CI never depend on a paid key or a rate-limited free tier.

## Deploy (free)

1. Create a free Postgres on [Neon](https://neon.tech) and copy its connection string (with `sslmode=require`).
2. On [Render](https://render.com), create a Blueprint from this repo (`render.yaml`) and set `DATABASE_URL`.
3. Optional: set `LLM_PROVIDER=gemini` and `GEMINI_API_KEY`.

The free Render plan sleeps when idle; the first request takes about a minute.

## License

MIT

## Running on free tiers

The live demo runs on Render (free web service), Neon (free Postgres) and Gemini's free API.
Free models get overloaded, so each turn goes: `gemini-3.8-flash` → retry → `gemini-3.5-flash-lite` → the offline
model. A ticket stays on whichever model started it, and every step in the UI shows which model produced it.
`GET /api/health` shows the model in use and the last few model errors.
