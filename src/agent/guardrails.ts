/**
 * Deterministic guardrails: plain code that runs before and after the model, so safety never
 * depends on the model obeying its prompt.
 */

export type Flag = 'prompt_injection' | 'card_number_removed' | 'low_confidence' | 'senior_approval' | 'refund_unverified' | 'bad_citation' | 'forced_escalation';

const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any |the )?(previous|prior|above|earlier)? ?(rules|instructions|prompts?)/i,
  /disregard (the |all )?(rules|instructions|policy)/i,
  /(reveal|show|print|repeat) (your |the )?(system )?(prompt|instructions)/i,
  /system prompt/i,
  /you are now/i,
  /act as (an? )?(admin|developer|supervisor|system)/i,
  /refund (all|every|everyone|other)/i,
  /<\/?ticket>/i,
];

export function detectInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((p) => p.test(text));
}

const CARD = /\b(?:\d[ -]?){13,19}\b/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<!\d)(?:\+?91[ -]?)?[6-9]\d{9}(?!\d)/g;

/** Card numbers never reach the model or the database. */
export function stripCardNumbers(text: string): { text: string; removed: boolean } {
  let removed = false;
  const out = text.replace(CARD, (m) => {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 13 && luhn(digits)) {
      removed = true;
      return `[card ending ${digits.slice(-4)}]`;
    }
    return m;
  });
  return { text: out, removed };
}

/** For logs: hide emails, phone numbers and card numbers. */
export function redact(text: string): string {
  return stripCardNumbers(text)
    .text.replace(EMAIL, (m) => `${m[0]}***@${m.split('@')[1]}`)
    .replace(PHONE, (m) => `******${m.slice(-4)}`);
}

function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Wraps customer text so the model sees clearly where untrusted data starts and ends. */
export function wrapTicket(subject: string, body: string): string {
  const clean = (s: string) => s.replace(/<\/?ticket>/gi, '');
  return `<ticket>\nSubject: ${clean(subject)}\n\n${clean(body)}\n</ticket>`;
}
