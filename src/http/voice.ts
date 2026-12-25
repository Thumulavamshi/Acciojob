import { createHmac } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { openConversation } from '../agent/engine.js';
import type { ConvState } from '../agent/types.js';
import type { Config } from '../config.js';
import type { ConvRow, Conversations } from '../core/conversations.js';
import { Conflict } from '../core/conversations.js';
import { addTimeline } from '../core/timeline.js';
import type { Db } from '../db/client.js';
import { safeEqual } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';

/**
 * Outbound calls through Plivo for customers who don't reply on chat. Speech or
 * a key press becomes text and goes through the same agent, so every rule
 * (confirm first, STOP, no promises) holds on a call too.
 *
 * The TMS sandbox is full of made-up customers whose numbers may belong to real
 * people. So calls go to VOICE_TEST_NUMBER unless VOICE_CALL_CUSTOMERS is on.
 */
interface Deps { cfg: Config; convs: Conversations; db: Db }
type Spoken = 'en' | 'hi';

/** Plivo's Speak has no Tamil voice, so Tamil customers go straight to the desk. */
export const spokenLang = (lang: string): Spoken | null => (lang === 'en' ? 'en' : lang === 'hi' || lang === 'hinglish' ? 'hi' : null);
const LOCALE: Record<Spoken, string> = { en: 'en-IN', hi: 'hi-IN' };
const LINES = {
  intro: { en: 'This is an automated call about your delivery.', hi: 'यह आपकी डिलीवरी के बारे में एक ऑटोमेटेड कॉल है।' },
  confirm: { en: 'Press 1 for yes, or 2 for no. You can also say it.', hi: 'हाँ के लिए 1 दबाएँ, नहीं के लिए 2। आप बोल भी सकते हैं।' },
  when: { en: 'Press 1 for tomorrow morning, 2 for tomorrow evening, or say the day you want.', hi: 'कल सुबह के लिए 1, कल शाम के लिए 2 दबाएँ, या अपना दिन बोलें।' },
  want: { en: 'Press 1 to get it again, or 2 to send it back.', hi: 'दोबारा मँगाने के लिए 1, वापस करने के लिए 2 दबाएँ।' },
  pay: { en: 'Press 1 to pay online, or 2 to pay cash on another day.', hi: 'ऑनलाइन पेमेंट के लिए 1, किसी और दिन कैश के लिए 2 दबाएँ।' },
  team: { en: 'Press 9 for our team, or 0 to stop these calls.', hi: 'हमारी टीम के लिए 9, कॉल बंद करने के लिए 0 दबाएँ।' },
  silence: { en: 'I did not hear anything. We will send you a message instead. Goodbye.', hi: 'मुझे कुछ सुनाई नहीं दिया। हम आपको मैसेज भेजेंगे। नमस्ते।' },
} as const;
const KEYS: Record<string, Record<Spoken, Record<string, string>>> = {
  confirm: { en: { 1: 'yes', 2: 'no' }, hi: { 1: 'हाँ', 2: 'नहीं' } },
  when: { en: { 1: 'tomorrow morning', 2: 'tomorrow evening' }, hi: { 1: 'कल सुबह', 2: 'कल शाम' } },
  want: { en: { 1: 'send it again', 2: 'return it' }, hi: { 1: 'दोबारा भेज दो', 2: 'वापस कर दो' } },
  pay: { en: { 1: 'I will pay online', 2: 'I will pay cash' }, hi: { 1: 'ऑनलाइन पेमेंट करूँगा', 2: 'कैश दूँगा' } },
};
const menuFor = (s: ConvState): 'confirm' | 'when' | 'want' | 'pay' | null => (s.phase === 'confirming' ? 'confirm' : s.asked === 'when' || s.asked === 'slot' ? 'when' : s.asked === 'want' ? 'want' : s.asked === 'pay' ? 'pay' : null);
/** A key press, as the words a customer would have typed. */
export const keyToText = (digit: string, s: ConvState, l: Spoken): string => {
  if (digit === '9') return 'I want to talk to a person';
  if (digit === '0') return 'STOP';
  const m = menuFor(s);
  return (m && KEYS[m]![l][digit]) || '...';
};

const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
/** Links, footers and bullets make no sense read aloud. */
export const speakable = (t: string) => t.replace(/\([^)]*STOP[^)]*\)/g, '').replace(/https?:\/\/\S+/g, '').replace(/[•\n]+/g, '. ').replace(/₹([\d,]+)/g, '$1 rupees').replace(/\s+/g, ' ').trim();

export function plivoXml(text: string, l: Spoken, next: { action: string; state: ConvState } | null): string {
  const say = (t: string) => `<Speak voice="Polly.Aditi" language="${LOCALE[l]}">${xml(speakable(t))}</Speak>`;
  const head = '<?xml version="1.0" encoding="UTF-8"?><Response>';
  if (!next) return `${head}${say(text)}<Hangup/></Response>`;
  const m = menuFor(next.state), prompt = [text, m && LINES[m][l], LINES.team[l]].filter(Boolean).join(' ');
  return `${head}<GetInput inputType="dtmf speech" numDigits="1" executionTimeout="20" speechEndTimeout="2" language="${LOCALE[l]}" action="${xml(next.action)}" method="POST" redirect="true">${say(prompt)}</GetInput>${say(LINES.silence[l])}<Hangup/></Response>`;
}

/** Plivo V3, POST form: HMAC-SHA256 over url + "?" + sorted params + "." + nonce. Several auth tokens give a comma-separated list. */
export function validPlivoSignature(token: string, url: string, params: Record<string, string>, nonce: string, header: string): boolean {
  const base = Object.keys(params).length ? `${url}?${Object.keys(params).sort().map((k) => k + params[k]).join('')}` : url;
  const want = createHmac('sha256', token).update(`${base}.${nonce}`).digest('base64');
  return header.split(',').some((h) => safeEqual(h.trim(), want));
}

export const voiceReady = (c: Config) => !!(c.PLIVO_AUTH_ID && c.PLIVO_AUTH_TOKEN && c.PLIVO_FROM && c.PUBLIC_BASE_URL && (c.VOICE_TEST_NUMBER || c.VOICE_CALL_CUSTOMERS));
/** Calling silent customers by itself is only allowed once real customer calls are switched on. */
export const autoCallReady = (c: Config) => voiceReady(c) && c.VOICE_CALL_CUSTOMERS && !c.VOICE_TEST_NUMBER;
const digitsOnly = (s: string) => s.replace(/\D/g, '');

export async function placeCall(d: Deps, conv: ConvRow, actor: 'ops' | 'agent'): Promise<void> {
  const { PLIVO_AUTH_ID: id, PLIVO_AUTH_TOKEN: tok, PLIVO_FROM: from, PUBLIC_BASE_URL: base } = d.cfg;
  if (!id || !tok || !from || !base || !voiceReady(d.cfg)) throw new Conflict('Calls need the PLIVO_* settings and VOICE_TEST_NUMBER');
  if (conv.status === 'opted_out') throw new Conflict('This customer opted out and must not be contacted');
  if (conv.status === 'human') throw new Conflict('Give the chat back to the agent first: the call is handled by the agent');
  if (!spokenLang(conv.lang)) throw new Conflict('Calls speak Hindi and English only. Please call this customer yourself');
  const test = d.cfg.VOICE_TEST_NUMBER, to = test ? digitsOnly(test) : `91${digitsOnly((await d.convs.load(conv.id)).ndr.phone).slice(-10)}`;
  const res = await fetch(`${d.cfg.PLIVO_BASE_URL}/v1/Account/${encodeURIComponent(id)}/Call/`, {
    method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${id}:${tok}`).toString('base64')}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ from: digitsOnly(from), to, answer_url: `${base}/voice/${conv.id}/start`, answer_method: 'POST', hangup_url: `${base}/voice/${conv.id}/end`, hangup_method: 'POST', ring_timeout: 40, time_limit: 300 }),
  });
  if (!res.ok) {
    // Plivo's error text names the setting at fault; phone numbers in it are masked by the logger.
    const why = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
    logger.warn({ status: res.status, why }, 'plivo refused the call');
    throw new Conflict(`Plivo refused the call (${res.status})${typeof why === 'string' ? `: ${why.replace(/\d{8,}/g, '[number]').slice(0, 160)}` : ''}`);
  }
  await addTimeline(d.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'voice_call_placed', actor, detail: test ? { to: 'test number' } : {} });
}

export const voiceRoutes = {
  ops(ops: FastifyInstance, d: Deps & { mine: (id: string) => Promise<ConvRow> }) {
    ops.post<{ Params: { id: string } }>('/conversations/:id/call', async (req) => { await placeCall(d, await d.mine(req.params.id), 'ops'); return { ok: true }; });
  },
  public(http: FastifyInstance, d: Deps) {
    const { PLIVO_AUTH_TOKEN: tok, PUBLIC_BASE_URL: base } = d.cfg;
    if (!tok || !base) return;
    const signed = (req: FastifyRequest) => validPlivoSignature(tok, base + req.url, (req.body ?? {}) as Record<string, string>, String(req.headers['x-plivo-signature-v3-nonce'] ?? ''), String(req.headers['x-plivo-signature-v3'] ?? ''));
    type Id = { Params: { id: string } };
    const next = (id: string, state: ConvState) => ({ action: `${base}/voice/${id}/reply`, state });
    http.post<Id>('/voice/:id/start', async (req, reply) => {
      if (!signed(req)) return reply.code(403).send();
      const { conv, ndr } = await d.convs.load(req.params.id), l = spokenLang(conv.lang) ?? 'en';
      if (conv.status !== 'active') return reply.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
      // A first call opens like a first message. After that, pick up from the last thing said.
      const last = (await d.db.query<{ text: string }>(`SELECT text FROM messages WHERE conversation_id=$1 AND sender='agent' ORDER BY id DESC LIMIT 1`, [conv.id]))[0]?.text;
      const text = conv.last_customer_at && last ? last : openConversation(await d.convs.caseFor(ndr), l).replies[0]!;
      return reply.type('text/xml').send(plivoXml(`${LINES.intro[l]} ${text}`, l, next(conv.id, conv.state)));
    });
    http.post<Id>('/voice/:id/reply', async (req, reply) => {
      if (!signed(req)) return reply.code(403).send();
      const b = z.object({ Speech: z.string().max(2000).default(''), Digits: z.string().max(20).default(''), CallUUID: z.string().max(80).default('') }).parse(req.body);
      const before = (await d.convs.load(req.params.id)).conv, l = spokenLang(before.lang) ?? 'en';
      // Plivo drops a call that waits too long for instructions, so writes get a shorter budget here.
      const r = await d.convs.receive(before.id, b.Digits ? keyToText(b.Digits, before.state, l) : b.Speech.trim() || '...', { budgetMs: 8_000 });
      const { conv } = await d.convs.load(before.id);
      return reply.type('text/xml').send(plivoXml(r.replies.map((x) => x.text).join(' '), spokenLang(conv.lang) ?? l, r.status === 'active' ? next(conv.id, conv.state) : null));
    });
    http.post<Id>('/voice/:id/end', async (req, reply) => {
      if (!signed(req)) return reply.code(403).send();
      const b = z.object({ CallStatus: z.string().max(40).default('unknown'), Duration: z.coerce.number().catch(0) }).parse(req.body);
      const { conv } = await d.convs.load(req.params.id);
      await addTimeline(d.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'voice_call_ended', actor: 'system', detail: { result: b.CallStatus, seconds: b.Duration } });
      return reply.send({ ok: true });
    });
  },
};
