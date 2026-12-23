import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { ConvRow, Conversations } from '../core/conversations.js';
import { Conflict } from '../core/conversations.js';
import { addTimeline } from '../core/timeline.js';
import type { Db } from '../db/client.js';
import { safeEqual, type Secrets } from '../lib/crypto.js';
import { logger } from '../lib/logger.js';

/**
 * Outbound voice for customers who don't reply on chat. Speech becomes text and
 * goes through the same agent, so every rule (confirm first, STOP, no promises)
 * holds on a call too. Needs a Twilio account; without one the routes stay off.
 */
interface Deps { cfg: Config; convs: Conversations; secrets: Secrets; db: Db }
const LOCALE: Record<string, string> = { en: 'en-IN', hi: 'hi-IN', hinglish: 'hi-IN', ta: 'ta-IN', tanglish: 'ta-IN' };
const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
/** Links, footers and bullets make no sense read aloud. */
export const speakable = (t: string) => t.replace(/\([^)]*STOP[^)]*\)/g, '').replace(/https?:\/\/\S+/g, '').replace(/[•\n]+/g, '. ').replace(/₹(\d+)/g, '$1 rupees').replace(/\s+/g, ' ').trim();

export function twiml(text: string, lang: string, action: string | null): string {
  const l = LOCALE[lang] ?? 'en-IN', say = `<Say language="${l}">${xml(speakable(text))}</Say>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${action ? `<Gather input="speech" language="${l}" speechTimeout="auto" method="POST" action="${xml(action)}">${say}</Gather>` : say}<Hangup/></Response>`;
}
export function validTwilioSignature(token: string, url: string, params: Record<string, string>, sig: string): boolean {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return safeEqual(createHmac('sha1', token).update(data).digest('base64'), sig);
}

export const voiceReady = (c: Config) => !!(c.TWILIO_ACCOUNT_SID && c.TWILIO_AUTH_TOKEN && c.TWILIO_FROM && c.PUBLIC_BASE_URL);
export async function placeCall(d: Omit<Deps, 'secrets'>, conv: ConvRow, actor: 'ops' | 'agent'): Promise<void> {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: tok, TWILIO_FROM: from, PUBLIC_BASE_URL: base } = d.cfg;
  if (!sid || !tok || !from || !base) throw new Conflict('Voice calls need the TWILIO_* settings and PUBLIC_BASE_URL');
  if (conv.status === 'opted_out') throw new Conflict('This customer opted out and must not be contacted');
  const digits = (await d.convs.load(conv.id)).ndr.phone.replace(/\D/g, '').slice(-10);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${sid}:${tok}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: `+91${digits}`, From: from, Url: `${base}/voice/${conv.id}/start`, Method: 'POST' }), signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) { logger.warn({ status: res.status }, 'twilio refused the call'); throw new Conflict(`Twilio refused the call (${res.status}). Trial accounts can only call verified numbers.`); }
  await addTimeline(d.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'voice_call_placed', actor });
}

export const voiceRoutes = {
  ops(ops: FastifyInstance, d: Deps & { mine: (id: string) => Promise<ConvRow> }) {
    ops.post<{ Params: { id: string } }>('/conversations/:id/call', async (req) => { await placeCall(d, await d.mine(req.params.id), 'ops'); return { ok: true }; });
  },
  public(http: FastifyInstance, d: Deps) {
    const { TWILIO_AUTH_TOKEN: tok, PUBLIC_BASE_URL: base } = d.cfg;
    if (!tok || !base) return;
    const guard = (url: string, body: unknown, sig: unknown) => validTwilioSignature(tok, base + url, (body ?? {}) as Record<string, string>, String(sig ?? ''));
    http.post<{ Params: { id: string } }>('/voice/:id/start', async (req, reply) => {
      if (!guard(req.url, req.body, req.headers['x-twilio-signature'])) return reply.code(403).send();
      const last = (await d.db.query<{ text: string; lang: string }>(`SELECT m.text, c.lang FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.id=$1 AND m.sender='agent' ORDER BY m.id DESC LIMIT 1`, [req.params.id]))[0];
      return reply.type('text/xml').send(twiml(last?.text ?? '', last?.lang ?? 'en', last ? `${base}/voice/${req.params.id}/reply` : null));
    });
    http.post<{ Params: { id: string } }>('/voice/:id/reply', async (req, reply) => {
      if (!guard(req.url, req.body, req.headers['x-twilio-signature'])) return reply.code(403).send();
      const b = z.object({ SpeechResult: z.string().max(2000).default(''), CallSid: z.string().default('') }).parse(req.body);
      // Twilio waits 15 seconds for a response, so writes get a shorter budget here.
      const r = await d.convs.receive(req.params.id, b.SpeechResult || '...', { budgetMs: 9_000 });
      const { conv } = await d.convs.load(req.params.id);
      return reply.type('text/xml').send(twiml(r.replies.map((x) => x.text).join(' '), conv.lang, r.status === 'active' ? `${base}/voice/${conv.id}/reply` : null));
    });
  },
};
