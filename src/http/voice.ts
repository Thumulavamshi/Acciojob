import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { mayHoldAddress } from '../agent/address.js';
import { openConversation, reminderText } from '../agent/engine.js';
import type { Config } from '../config.js';
import type { ConvRow, Conversations, NdrRow } from '../core/conversations.js';
import { Conflict } from '../core/conversations.js';
import { addTimeline } from '../core/timeline.js';
import type { Db } from '../db/client.js';
import { istDate, istHour, type Clock } from '../lib/clock.js';
import { safeEqual, type Secrets } from '../lib/crypto.js';
import { stableHash } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import { Bolna, BolnaError, modelName, type Spoken } from '../voice/bolna.js';
import { isFiller, LINES, needsAddress, safeToSay, speakable, spokenLang } from '../voice/speech.js';

/**
 * Outbound calls for customers who don't reply on chat. What they say goes
 * through the same agent as a chat message, so every rule (confirm first, STOP,
 * no promises, one booking) holds on a call too.
 *
 * The TMS sandbox is full of made-up customers whose numbers may belong to real
 * people. So calls go to VOICE_TEST_NUMBER unless VOICE_CALL_CUSTOMERS is on.
 */
export interface VoiceDeps { cfg: Config; convs: Conversations; db: Db; secrets: Secrets; clock: Clock }

export const voiceReady = (c: Config) => !!(c.BOLNA_API_KEY && c.PUBLIC_BASE_URL && (c.VOICE_TEST_NUMBER || (c.VOICE_CALL_CUSTOMERS && c.BOLNA_FROM)));
/** Which silent customers are called without anyone clicking. With a test number, only shipments made with "Test NDR". */
export const autoCalls = (c: Config, source: string) => voiceReady(c) && (c.VOICE_TEST_NUMBER ? source === 'test' : c.VOICE_CALL_CUSTOMERS);

const TOKEN_TTL_MS = 30 * 60_000;
const e164 = (s: string) => { const d = s.replace(/\D/g, ''); return `+${d.length === 10 ? `91${d}` : d}`; };
const mayCall = (c: ConvRow) => c.status === 'active' || (c.status === 'needs_ops' && (c.state.phase === 'open' || c.state.phase === 'confirming'));

export class Voice {
  private llmKey: string;
  private statusPath: string;
  private bolna: Bolna;
  constructor(private d: VoiceDeps) {
    this.llmKey = d.secrets.sign('voice-llm');
    this.statusPath = `/voice/status/${d.secrets.sign('voice-status').slice(0, 32)}`;
    this.bolna = new Bolna(d.cfg, d.db, this.llmKey, `${d.cfg.PUBLIC_BASE_URL}${this.statusPath}`);
  }

  /** Ties a call to one conversation, so holding the shared key is not enough to speak as a customer. */
  private token(convId: string): string { const v = `${convId}.${Date.now().toString(36)}`; return `${v}.${this.d.secrets.sign(`call:${v}`)}`; }
  private readToken(t: string): { convId: string; call: string } | null {
    const [convId, at, sig] = t.split('.');
    if (!convId || !at || !sig || !safeEqual(sig, this.d.secrets.sign(`call:${convId}.${at}`))) return null;
    return Date.now() - parseInt(at, 36) < TOKEN_TTL_MS ? { convId, call: at } : null;
  }

  private async opening(conv: ConvRow, ndr: NdrRow, l: Spoken): Promise<string> {
    const c = await this.d.convs.caseFor(ndr), now = this.d.clock.now(), state = { ...conv.state, lang: l };
    if (needsAddress(state)) return `${LINES.intro[l]} ${speakable(openConversation({ ...c, reason: 'CUSTOMER_NOT_REACHABLE' }, l).replies[0]!.split('\n')[0]!, l).split(/(?<=[.।])\s/)[0]} ${LINES.address[l]}`;
    // A first call opens like a first message. After that, pick up from the open question.
    const text = conv.last_customer_at ? reminderText(c, state, istDate(now), istHour(now)) : openConversation(c, l).replies[0]!;
    return safeToSay(`${LINES.intro[l]} ${speakable(text, l)}`, l, ndr);
  }

  async place(conv: ConvRow, actor: 'ops' | 'agent'): Promise<void> {
    const { cfg, db, convs } = this.d;
    if (!voiceReady(cfg)) throw new Conflict('Calls need BOLNA_API_KEY and VOICE_TEST_NUMBER');
    if (conv.status === 'opted_out') throw new Conflict('This customer opted out and must not be contacted');
    if (conv.status === 'human') throw new Conflict('Give the chat back to the agent first: the call is handled by the agent');
    if (!mayCall(conv)) throw new Conflict('There is nothing left to ask this customer');
    const recent = (await db.query<{ day: number; here: number }>(`SELECT count(*) AS day, count(*) FILTER (WHERE conversation_id=$1 AND at > now() - interval '1 minute') AS here FROM timeline WHERE type='voice_call_placed' AND at > now() - interval '1 day'`, [conv.id]))[0]!;
    if (Number(recent.here)) throw new Conflict('A call was placed less than a minute ago');
    if (Number(recent.day) >= cfg.VOICE_MAX_PER_DAY) throw new Conflict(`Daily limit of ${cfg.VOICE_MAX_PER_DAY} calls reached (VOICE_MAX_PER_DAY)`);
    const { ndr } = await convs.load(conv.id), l = spokenLang(conv.lang), test = cfg.VOICE_TEST_NUMBER;
    let execution: string | null;
    try { execution = await this.bolna.call(l, e164(test ?? ndr.phone.replace(/\D/g, '').slice(-10)), { opening: await this.opening(conv, ndr, l), call_token: this.token(conv.id) }); }
    catch (e) { throw e instanceof BolnaError ? new Conflict(e.message) : e; }
    await addTimeline(db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'voice_call_placed', actor, detail: { ...(test ? { to: 'test number' } : {}), lang: l, ...(execution ? { execution } : {}) } });
  }

  /** One turn of a call: the customer's words in, our exact reply out. */
  private async turn(convId: string, call: string, said: string, n: number): Promise<{ text: string; over: boolean }> {
    const { convs } = this.d, before = await convs.load(convId);
    if (isFiller(said)) return { text: LINES.listening[spokenLang(before.conv.lang)], over: false };
    // Bolna re-sends a turn when the caller talks over it. Same turn, same words: same answer, nothing done twice.
    const r = await convs.receive(convId, said.trim().slice(0, 2000) || '...', { clientId: `call:${call}:${n}:${stableHash(said).slice(0, 12)}`, budgetMs: 8_000, nativeScript: true });
    const { conv } = await convs.load(convId), l = spokenLang(conv.lang);
    if (r.status === 'human' || (!r.replies.length && r.status === 'needs_ops')) return { text: LINES.team[l], over: true };
    if (!r.replies.length) return { text: LINES.bye[l], over: true };
    if (r.status === 'active' && (needsAddress(conv.state) || (mayHoldAddress(said) && conv.state.phase !== 'confirming'))) return { text: LINES.address[l], over: true };
    const text = r.replies.map((x) => speakable(x.text, l)).join(' ');
    return { text: safeToSay(r.status === 'active' ? text : `${text} ${LINES.bye[l]}`, l, before.ndr), over: r.status !== 'active' };
  }

  /** The browser's simulated call: the same words and rules as a real one, without a phone line. */
  async simulateStart(convId: string): Promise<{ call: string; text: string; lang: Spoken; over: boolean }> {
    const { conv, ndr } = await this.d.convs.load(convId), l = spokenLang(conv.lang), call = Date.now().toString(36);
    if (!mayCall(conv)) return { call, text: conv.status === 'human' || conv.status === 'needs_ops' ? LINES.team[l] : LINES.bye[l], lang: l, over: true };
    return { call, text: await this.opening(conv, ndr, l), lang: l, over: needsAddress(conv.state) };
  }
  async simulateTurn(convId: string, call: string, said: string, n: number): Promise<{ text: string; lang: Spoken; over: boolean }> {
    const r = await this.turn(convId, `sim-${call}`, said, n);
    return { ...r, lang: spokenLang((await this.d.convs.load(convId)).conv.lang) };
  }

  routes(http: FastifyInstance): void {
    const { cfg, db, convs } = this.d;
    if (!cfg.BOLNA_API_KEY || !cfg.PUBLIC_BASE_URL) return;
    const Body = z.object({ model: z.string().max(200).default(''), stream: z.boolean().default(false), messages: z.array(z.object({ role: z.string(), content: z.unknown() })).max(400) });
    const authed = (h: string | undefined) => safeEqual(h ?? '', `Bearer ${this.llmKey}`);

    http.get('/voice/llm/models', async (req, reply) => (authed(req.headers.authorization) ? { object: 'list', data: [{ id: modelName(cfg, this.llmKey), object: 'model', created: 0, owned_by: 'ndr-rescue' }] } : reply.code(401).send({ error: { message: 'Unauthorized' } })));
    http.post('/voice/llm/chat/completions', { bodyLimit: 512 * 1024 }, async (req, reply) => {
      if (!authed(req.headers.authorization)) return reply.code(401).send({ error: { message: 'Unauthorized' } });
      const b = Body.parse(req.body), out = completion(reply, b.stream, b.model);
      // Only the system prompt we wrote is trusted to name the call, never something the caller said.
      const t = /call_token=([\w.-]+)/.exec(b.messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n'))?.[1];
      const who = t ? this.readToken(t) : null, said = b.messages.filter((m) => m.role === 'user');
      // Bolna tests the address when it is registered, with no call behind it.
      if (!who || !said.length) return out.end(t ? LINES.trouble.en : 'OK');
      const l = spokenLang((await convs.load(who.convId)).conv.lang);
      // A TMS write can take seconds. Silence on a phone line sounds like a dropped call.
      const wait = setTimeout(() => out.say(LINES.wait[l]), 1_500);
      try { return out.end((await this.turn(who.convId, who.call, textOf(said.at(-1)!.content), said.length)).text); }
      catch (e) { logger.error({ err: e }, 'call turn failed'); return out.end(LINES.trouble[l]); }
      finally { clearTimeout(wait); }
    });

    // Bolna doesn't sign webhooks, so the address itself is the secret, and all it can do is add a line to a known call.
    http.post(this.statusPath, { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
      const b = z.object({ id: z.string().max(100).optional(), execution_id: z.string().max(100).optional(), status: z.string().max(40), termination_reason: z.string().max(60).nullish(), conversation_duration: z.coerce.number().catch(0) }).parse(req.body);
      const id = b.id ?? b.execution_id;
      if (!id || !/^(completed|no-answer|busy|failed|canceled|stopped|error|balance-low)$/.test(b.status)) return { ok: true };
      const placed = (await db.query<{ tenant_id: string; awb: string; conversation_id: string }>(`SELECT tenant_id, awb, conversation_id FROM timeline WHERE type='voice_call_placed' AND detail->>'execution'=$1`, [id]))[0];
      const known = await db.query(`SELECT 1 FROM timeline WHERE type='voice_call_ended' AND detail->>'execution'=$1`, [id]);
      if (placed && !known.length) await addTimeline(db, { tenantId: placed.tenant_id, awb: placed.awb, conversationId: placed.conversation_id, type: 'voice_call_ended', actor: 'system', detail: { result: b.termination_reason ?? b.status /* a declined call can still say "completed" */, seconds: Math.round(b.conversation_duration), execution: id } });
      return { ok: true };
    });
  }
}

const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p as { text?: string } | null)?.text ?? '').join(' ') : '');

/** Answers in the OpenAI chat format Bolna expects from a custom LLM, streamed or whole. */
function completion(reply: FastifyReply, stream: boolean, model: string) {
  const base = { id: `chatcmpl-${Date.now().toString(36)}`, created: Math.floor(Date.now() / 1000), model }, said: string[] = [];
  let open = false;
  const send = (choices: unknown[], extra: object = {}) => {
    if (!open) { open = true; reply.hijack(); reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' }); }
    if (!reply.raw.destroyed) reply.raw.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra })}\n\n`);
  };
  const say = (t: string) => { said.push(t); if (stream) send([{ index: 0, delta: { role: 'assistant', content: `${t} ` }, finish_reason: null }]); };
  return {
    say,
    end(t: string) {
      say(t);
      const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
      if (!stream) return reply.send({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: said.join(' ') }, finish_reason: 'stop' }], usage });
      send([{ index: 0, delta: {}, finish_reason: 'stop' }]); send([], { usage });
      reply.raw.end('data: [DONE]\n\n');
      return reply;
    },
  };
}
