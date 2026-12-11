# LEARN.md — yeh project interview mein kaise samjhana hai

> Yeh file sirf tumhare liye hai. Har section padho, code file kholo, aur khud bolkar samjhao.
> Agar koi line samajh na aaye, use samjho ya hata do — interview mein har line tumhari honi chahiye.

## 30 second pitch (English mein bolna)

> "PayDesk is an AI agent for payment support. At BlueEra I worked on payments and wallets, and the most common
> support tickets were duplicate charges and failed payments. PayDesk takes a ticket, investigates it with tools —
> orders, payments, gateway events, policy search — and writes the reply with policy citations. The key design point
> is that the AI can never move money: it only proposes a refund, a human approves it, and the approval is
> idempotent and row-locked so a retry can never refund twice. I also built evals and guardrails, and it runs on
> Claude, Gemini's free tier, or an offline model."

## Flow — ek ticket ki poori yatra

1. `POST /api/tickets` → `tickets.service.ts`: zod validation, IP rate limit, card number hata do, `queued` save karo.
2. `worker.service.ts`: har 500ms `UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED)` — ek ticket claim.
   **SKIP LOCKED kyun?** 2 worker ek saath chalein to dono alag ticket uthate hain, koi wait nahi, koi double nahi.
3. `agent.ts`: loop — model ko ticket + tools bhejo → model `tool_call` maangta hai → hum tool chalate hain →
   result wapas → … → `submit_resolution`. Max 8 turns.
4. `finalize()`: model ka jawab code se check — refund id sach mein DB mein hai? citation asli policy hai?
   injection tha? ₹5,000 se upar? → `needs_human`.
5. Steps `agent_steps` table mein → SSE (`/events`) se page par live.
6. Human "Approve" dabata hai → `ledger.decide()` with `Idempotency-Key`.

## Interview mein pakka poochhe jaane wale sawal

**Q: Agent ne galti se 2 baar refund kar diya to?**
Nahi kar sakta. (1) Agent sirf `pending_approval` banata hai. (2) `proposeRefund` payment row ko `FOR UPDATE` lock
karke balance check karta hai — test `two concurrent proposals` dekho. (3) Approval mein `Idempotency-Key`: same key
dobara aaye to pehla response wapas, DB mein koi change nahi. Race mein do request same key se aayein to doosri
primary key par fail hoti hai aur pehle wale ka answer leti hai (`23505` handle).

**Q: Prompt injection kaise rokte ho?**
Teen layer: (1) ticket `<ticket>` tags mein, prompt kehta hai yeh data hai; (2) `detectInjection` regex flag lagata hai
aur result human ke paas jata hai; (3) sabse important — tools khud customer ke data tak simit hain, aur paisa sirf
human approve karta hai. Model hijack bhi ho jaye to nuksaan nahi. Test: `cannot read or refund another customer's order`.

**Q: Hallucination?**
Model jo bhi bole, `finalize()` DB se verify karta hai. Fake refund id → `refund_unverified` → escalate. Fake policy id
→ hata di jaati hai. Amounts tools se aate hain, model se nahi.

**Q: Free model / paid model kaise switch?**
`providers/` mein ek common interface `LlmProvider.complete()`. Agent sirf apna neutral format jaanta hai; Claude,
Gemini, mock — teeno us format ko apni API mein badalte hain. `.env` mein `LLM_PROVIDER` badlo.

**Q: Claude-specific kya use kiya?** (`claude.provider.ts`)
- `cache_control` → system prompt + tools ka prefix cache hota hai, har turn sasta aur tez.
- `strict: true` tools → input schema se bahar nahi jaata.
- `output_config.effort` explicit; refusal par `fallbacks`.
- Assistant ka content (thinking blocks samet) bina badle wapas bhejte hain — badlo to API error deti hai.
- `tool_choice` force nahi kiya (naye models mein 400 aata hai) — prompt se steer kiya + nudge.

**Q: Evals kya hain?**
`evals/golden.json` mein 12 tickets aur expected result. Runner har case ke liye fresh data seed karta hai, agent chalata
hai, code se check karta hai: decision, exact refund row, citations, status, reply mein "refund sent" jaisa jhooth nahi.
Prompt badla → eval chalao → pichhle report se compare.
**Imaandari:** mock model 12/12 isliye pass karta hai kyunki woh scripted hai. Asli number Gemini/Claude se aata hai.

**Q: Redis/BullMQ kyun nahi?**
Postgres pehle se hai; `SKIP LOCKED` queue chhote/medium load ke liye kaafi hai, jobs restart ke baad bhi bache rehte hain.
Load badhe to BullMQ par shift karna seedha hai — worker ka interface wahi rahega.

**Q: Webhook security?**
HMAC-SHA256 raw body par, `timingSafeEqual` se compare (timing attack nahi). Gateway retry karta hai, isliye `event_id`
primary key + `ON CONFLICT DO NOTHING` → at-least-once delivery, exactly-once effect.

## Kya sach hai, kya nahi (resume par yahi likhna)

- ✅ Backend, ledger, queue, webhooks, guardrails, evals, MCP, tests — sab chalta hai aur test hai.
- ✅ Gemini free tier aur Claude adapters likhe hain; Claude wala bina paid key ke live test nahi hua — interview mein
  yahi bolna: "Claude adapter follows the official SDK docs; I ran the live demo on Gemini's free tier / offline model."
- ❌ Yeh production mein kisi company ne use nahi kiya. "Users" ya "customers" mat likhna.

## Resume bullet (copy kar sakte ho)

**PayDesk AI — AI agent for payment support** · NestJS, TypeScript, PostgreSQL, Claude API, MCP · [live] · [GitHub]
- Built an AI agent that resolves duplicate-charge, failed-payment and refund tickets using tool calling over orders,
  gateway events and policy search, with policy-cited replies.
- Kept money safe with human-approved refunds, an idempotent, row-locked approval API and deterministic guardrails
  (customer scoping, prompt-injection detection, output verification).
- Added a Postgres job queue (`SKIP LOCKED`), signed idempotent webhooks, a 12-case eval suite with an LLM judge, an MCP
  server and 31 tests running in CI.

## Agle kadam (jab time ho)

1. Gemini free key lagao → `npm run eval -- --provider gemini` → asli score README mein likho.
2. Deploy (Render + Neon) → live link README aur resume mein.
3. 60-second demo video → LinkedIn post.

## Live demo (deploy ki kahani — interview mein poochhte hain)

- Link: https://paydesk-ai.onrender.com — Render free + Neon free Postgres + Gemini free API.
- Deploy mein 4 asli problems aayi, aur har ek ka fix code mein hai:
  1. Render par IPv6 route nahi tha → `setDefaultResultOrder('ipv4first')` + DB retry at startup.
  2. Gemini ne `exclusiveMinimum` wala JSON Schema reject kiya (400) → sirf allowed keys bhejte hain.
  3. Gemini 3 ke "thought signatures" → model ke apne parts bina badle wapas bhejte hain.
  4. Free model "high demand" (503) → retry, phir lighter model, phir offline model; ticket usi model par rehta hai jisne shuru kiya.
- Yeh sab dikhane ke liye `/api/health` par last errors aur UI mein har step par model ka naam hai.
