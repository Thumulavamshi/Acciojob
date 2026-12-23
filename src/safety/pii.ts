/**
 * PII masking for LLM prompts and logs.
 *
 * A Masker replaces personal data with numbered placeholders and remembers the
 * originals, so model output mentioning [PHONE_1] can be restored locally. The
 * model never sees the value; the vault never leaves the process.
 */
export interface KnownPii { name?: string | null; phone?: string | null; address?: string | null; email?: string | null }

const INDIC_DIGITS: Record<string, string> = {};
for (const base of [0x0966, 0x0be6]) for (let i = 0; i < 10; i++) INDIC_DIGITS[String.fromCharCode(base + i)] = String(i);
/** Devanagari and Tamil digits to ASCII, so "६००००१" is still recognised. */
export const asciiDigits = (s: string) => s.replace(/[\u0966-\u096f\u0be6-\u0bef]/g, (c) => INDIC_DIGITS[c]!);

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
const UPI = /\b[\w.-]{2,}@[a-z]{2,}\b/gi;
const CARD = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const PHONE = /(?<!\d)(?:\+?91[\s-]?|0)?[6-9](?:[\s-]?\d){9}(?!\d)/g;
const PIN = /(?<!\d)[1-9]\d{2}\s?\d{3}(?!\d)/g;
/** Shipment numbers: with one, anyone can look up the address. */
const AWB = /\bDLV[A-Z0-9]{5,}\b/gi;
/** House/flat/door numbers: the part of an address that identifies a home. */
const HOUSE = /(?:\b(?:flat|house|h\.?\s?no|door|plot|shop|room|villa|apt|apartment|block|tower|wing|floor|gali|street|cross|main|makan|ghar)\b|फ्लैट|मकान|घर|प्लॉट|गली|வீடு|கதவு|பிளாட்)\s*(?:no\.?|number|num|नंबर|எண்)?\s*[:#-]?\s*([a-z]?-?\d+[\w/-]*)/giu;
const HOUSE_BARE = /(?<![\w/])\d{1,4}\s?\/\s?\d{1,4}[a-z]?(?![\w/])/gi;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class Masker {
  private vault = new Map<string, string>();
  private reverse = new Map<string, string>();
  private counts = new Map<string, number>();
  constructor(private known: KnownPii = {}) {}

  private token(kind: string, value: string): string {
    const key = `${kind}:${value}`;
    const hit = this.reverse.get(key);
    if (hit) return hit;
    const n = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, n);
    const tok = `[${kind}_${n}]`;
    this.vault.set(tok, value);
    this.reverse.set(key, tok);
    return tok;
  }

  mask(input: string): string {
    let s = asciiDigits(input);
    const k = this.known;
    if (k.address && k.address.length > 5) s = s.replace(new RegExp(escapeRe(k.address), 'giu'), (m) => this.token('ADDRESS', m));
    s = s.replace(EMAIL, (m) => this.token('EMAIL', m)).replace(UPI, (m) => this.token('UPI', m));
    s = s.replace(AWB, (m) => this.token('AWB', m));
    s = s.replace(PHONE, (m) => this.token('PHONE', m)).replace(CARD, (m) => this.token('CARD', m));
    s = s.replace(PIN, (m) => this.token('PIN', m));
    for (const part of [k.name, ...(k.name?.split(/\s+/) ?? [])]) {
      if (part && part.length >= 3) s = s.replace(new RegExp(`(?<![\\p{L}\\p{M}])${escapeRe(part)}(?![\\p{L}\\p{M}])`, 'giu'), (m) => this.token('NAME', m));
    }
    s = s.replace(HOUSE, (m, num: string) => m.slice(0, m.length - num.length) + this.token('UNIT', num));
    s = s.replace(HOUSE_BARE, (m) => this.token('UNIT', m));
    return s;
  }

  unmask(s: string): string {
    return s.replace(/\[[A-Z]+_\d+\]/g, (t) => this.vault.get(t) ?? t);
  }
}

/** One-way masking for logs: same patterns, nothing recoverable. */
export function redact(s: string, known: KnownPii = {}): string {
  return new Masker(known).mask(s).replace(/\[([A-Z]+)_\d+\]/g, '[$1]');
}

export const maskPhone = (p: string) => { const d = p.replace(/\D/g, ''); return d.length < 4 ? '****' : `******${d.slice(-4)}`; };
export const maskName = (n: string) => n.split(/\s+/).map((w) => (w ? `${[...w][0]}***` : w)).join(' ');

const SECRET_KEYS = /^(phone|mobile|customer_phone|name|customer_name|address|address_line.*|line1|line2|email|authorization|x-api-key|api_key|tms_api_key|password|token)$/i;
/** Deep-redacts an object before it is logged. */
export function redactDeep(v: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth]';
  if (typeof v === 'string') return redact(v);
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redactDeep(x, depth + 1));
  if (v instanceof Error) return { type: v.name, message: redact(v.message), stack: v.stack && redact(v.stack) };
  if (v && typeof v === 'object' && !(v instanceof Date))
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEYS.test(k) && x != null ? '[redacted]' : redactDeep(x, depth + 1)]));
  return v;
}
