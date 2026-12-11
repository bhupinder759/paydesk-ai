---
name: add-agent-tool
description: Add a new tool to the PayDesk support agent (schema, executor, mock planner, tests, eval case). Use when asked to give the agent a new capability.
---

1. In `src/agent/tools.ts` add a `z.strictObject` input under `inputs` and a description under `descriptions`.
   The description says what it does, when to use it, and what it does NOT do.
2. Implement it in `ToolExecutor.run`. Scope every query to `ctx.customerId`. Throw `LedgerError` for expected failures
   so the model receives `{ error }` with `is_error: true`.
3. If it changes money or state, it must create a request a human approves, never act directly.
4. Teach `MockProvider` when to call it, so the offline demo and tests cover it.
5. Add a unit test in `test/agent.test.ts` and at least one case in `evals/golden.json`.
6. Run `npm run typecheck && npm test && npm run eval`.
