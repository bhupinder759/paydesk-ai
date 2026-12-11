-- PayDesk AI schema. Money is always stored as integer paise (1 INR = 100 paise), never floats.

CREATE TABLE IF NOT EXISTS customers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  email       TEXT NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  id            TEXT PRIMARY KEY,
  customer_id   TEXT NOT NULL REFERENCES customers(id),
  item          TEXT NOT NULL,
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  status        TEXT NOT NULL CHECK (status IN ('placed','paid','payment_failed','shipped','delivered','cancelled')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per capture at the payment gateway. A duplicate charge = two captured rows for one order.
CREATE TABLE IF NOT EXISTS payments (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL REFERENCES orders(id),
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  method        TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('captured','failed','pending')),
  gateway_ref   TEXT NOT NULL UNIQUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Raw gateway webhook events, stored once per event_id (dedupe).
CREATE TABLE IF NOT EXISTS payment_events (
  event_id     TEXT PRIMARY KEY,
  payment_id   TEXT REFERENCES payments(id),
  order_id     TEXT REFERENCES orders(id),
  type         TEXT NOT NULL,
  payload      JSONB NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A refund starts as pending_approval (proposed by the agent) and only a human can move it on.
CREATE TABLE IF NOT EXISTS refunds (
  id            TEXT PRIMARY KEY,
  payment_id    TEXT NOT NULL REFERENCES payments(id),
  ticket_id     TEXT,
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  reason        TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending_approval','approved','rejected')),
  decided_by    TEXT,
  decided_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds(payment_id);

-- Stored responses for Idempotency-Key headers: a retried request gets the first answer back.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key          TEXT PRIMARY KEY,
  route        TEXT NOT NULL,
  response     JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tickets (
  id              TEXT PRIMARY KEY,
  customer_email  TEXT NOT NULL,
  subject         TEXT NOT NULL,
  body            TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('queued','running','resolved','needs_human','failed')),
  provider        TEXT,
  flags           JSONB NOT NULL DEFAULT '[]',
  resolution      JSONB,
  attempts        INTEGER NOT NULL DEFAULT 0,
  locked_at       TIMESTAMPTZ,
  created_ip      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tickets_queue_idx ON tickets(status, created_at);

-- Every agent step (model turn, tool call, guardrail decision) for the live view and audits.
CREATE TABLE IF NOT EXISTS agent_steps (
  id          BIGSERIAL PRIMARY KEY,
  ticket_id   TEXT NOT NULL REFERENCES tickets(id),
  kind        TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_steps_ticket_idx ON agent_steps(ticket_id, id);
