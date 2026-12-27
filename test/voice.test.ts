import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import type { Clock } from '../src/lib/clock.js';
import { detectIntents } from '../src/nlu/rules.js';
import { parseWhen } from '../src/nlu/datetime.js';
import { freshDb } from './support/db.js';
import { FakeTms } from './support/fakeTms.js';

const PUB = 'https://ndr.example.com', PHONE = '+919000000001', H = 3600_000, M = 60_000;
type Sent = { url: string; auth?: string | undefined; body: any };
let tms: FakeTms, db: Db, app: App, offset = 0, bolna: Server, sent: Sent[], refuse: Record<string, { status: number; body: unknown }>;
const clock: Clock = { now: () => { const d = new Date(); d.setUTCHours(6, 30, 0, 0); return new Date(d.getTime() + offset); } };
const env = () => ({ NODE_ENV: 'test', TMS_BASE_URL: tms.url, TMS_API_KEY: 'pilot', TMS_RATE_LIMIT_PER_MIN: '1000', PUBLIC_BASE_URL: PUB, BOLNA_API_KEY: 'bk', BOLNA_BASE_URL: `http://127.0.0.1:${(bolna.address() as { port: number }).port}`, VOICE_TEST_NUMBER: PHONE });
const boot = async (extra: Record<string, string> = {}) => { app = await buildApp({ cfg: loadConfig({ ...env(), ...extra }), db, clock, tmsOverrides: { attemptTimeoutMs: 300, baseBackoffMs: 5 } }); };
const reboot = async (extra: Record<string, string>) => { await app.http.close(); await boot(extra); };

beforeEach(async () => {
  offset = 0; sent = []; refuse = {}; tms = await new FakeTms().start(); db = await freshDb();
  // Stands in for api.bolna.ai, with the response shapes in its API reference.
  bolna = createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const url = q.url!, b = JSON.parse(raw);
    if (url === '/user/model/custom') {
      // As documented: refused if the endpoint rejects the key, lists models without this one, or the name is taken.
      const list = await app.http.inject({ url: `${new URL(b.custom_model_url).pathname}/models`, headers: { authorization: `Bearer ${b.custom_model_key}` } });
      if (list.statusCode !== 200 || !list.json().data.some((m: { id: string }) => m.id === b.custom_model_name)) refuse[url] = { status: 400, body: { error: 400, message: 'The endpoint does not serve this model' } };
      else if (sent.some((s) => s.url === url && s.body.custom_model_name === b.custom_model_name)) refuse[url] = { status: 409, body: { error: 409, message: 'A custom model with this name already exists in this scope' } };
    }
    const no = refuse[url]; delete refuse[url]; sent.push({ url, auth: q.headers.authorization, body: b });
    const ok = { '/user/model/custom': { message: 'model added successfully', status: 'added' }, '/v2/agent': { agent_id: `agent-${sent.length}`, state: 'created' }, '/call': { message: 'done', status: 'queued', execution_id: `exec-${sent.length}` } }[url];
    r.writeHead(no?.status ?? 200, { 'content-type': 'application/json' }); r.end(JSON.stringify(no?.body ?? ok));
  });
  await new Promise<void>((r) => bolna.listen(0, '127.0.0.1', r));
  await boot();
});
afterEach(async () => { await app.http.close(); await tms.stop(); await new Promise((r) => bolna.close(r)); });

const conv = async (id: string) => (await db.query<any>('SELECT * FROM conversations WHERE id=$1', [id]))[0]!;
const open = async (lang = 'en', reason = 'CUSTOMER_NOT_REACHABLE') => { const n = tms.add({ reason_code: reason }, lang); await app.worker.poll(true); await app.worker.outreach(); return { n, id: (await db.query<{ id: string }>('SELECT id FROM conversations WHERE awb=$1', [n.awb]))[0]!.id }; };
const ring = async (id: string) => { const r = await app.http.inject({ method: 'POST', url: `/api/ops/conversations/${id}/call` }); return { status: r.statusCode, body: r.json() as any }; };
const last = (url: string) => sent.filter((s) => s.url === url).at(-1)!;
/** Plays Bolna for the latest call: same key, same system prompt, whole history each time. */
const onCall = () => {
  const { user_data } = last('/call').body, key = last('/user/model/custom').body.custom_model_key, model = last('/v2/agent').body.agent_config.tasks[0].tools_config.llm_agent.llm_config.model;
  const messages: { role: string; content: string }[] = [{ role: 'system', content: last('/v2/agent').body.agent_prompts.task_1.system_prompt.replace('{{call_token}}', user_data.call_token) }, { role: 'assistant', content: user_data.opening }];
  const raw = (body: object, auth = `Bearer ${key}`) => app.http.inject({ method: 'POST', url: '/voice/llm/chat/completions', headers: { authorization: auth }, payload: body });
  const read = (s: string) => s.split('\n\n').filter((x) => x.startsWith('data: {')).map((x) => JSON.parse(x.slice(6)).choices[0]?.delta.content ?? '').join('').trim();
  const say = async (text: string) => { messages.push({ role: 'user', content: text }); const r = await raw({ model, stream: true, stream_options: { include_usage: true }, messages }); expect(r.body.trimEnd().endsWith('data: [DONE]')).toBe(true); const out = read(r.body); messages.push({ role: 'assistant', content: out }); return out; };
  return { opening: user_data.opening as string, say, raw, messages, model, read };
};

describe('placing a call', () => {
  it('sets Bolna up once, rings the test number, and never sends the customer’s own number', async () => {
    const { n, id } = await open(); expect((await ring(id)).status).toBe(200);
    expect(sent.map((s) => s.url)).toEqual(['/user/model/custom', '/v2/agent', '/call']); expect(new Set(sent.map((s) => s.auth))).toEqual(new Set(['Bearer bk']));
    expect(last('/call').body.recipient_phone_number).toBe(PHONE); expect(last('/call').body).not.toHaveProperty('from_phone_number');
    expect(last('/user/model/custom').body.custom_model_url).toBe(`${PUB}/voice/llm`);
    const text = JSON.stringify(sent); for (const x of [n.customer.phone, n.address.line1, n.awb]) expect(text).not.toContain(x);
    await db.query(`UPDATE timeline SET at = at - interval '2 minutes'`); await reboot({}); expect((await ring(id)).status).toBe(200); expect(sent.map((s) => s.url).slice(3)).toEqual(['/call']);
  });
  it.each([['en', 'en'], ['hi', 'hi'], ['hinglish', 'hi'], ['ta', 'ta']])('%s customers get a %s voice in its own script', async (lang, voice) => {
    const { id } = await open(lang); await ring(id); const t = last('/v2/agent').body.agent_config.tasks[0].tools_config;
    expect([t.transcriber.language, t.synthesizer.provider_config.language]).toEqual([voice, voice]);
    const { opening } = onCall(); expect(opening).toMatch(voice === 'hi' ? /ऑटोमेटेड कॉल/ : voice === 'ta' ? /தானியங்கி அழைப்பு/ : /automated call/); expect(opening).not.toMatch(/STOP|₹|https?:/);
  });
  it('explains a refusal without the number, and recreates an agent deleted on Bolna', async () => {
    const { id } = await open(); refuse['/call'] = { status: 400, body: { error: 400, message: 'Trial accounts can only make calls to verified phone numbers. +919000000001 is not verified' } };
    const r = await ring(id); expect(r.status).toBe(409); expect(r.body.error.message).toBe('Bolna refused (400): Trial accounts can only make calls to verified phone numbers. [number] is not verified');
    refuse['/call'] = { status: 404, body: { message: 'agent not found' } }; expect((await ring(id)).status).toBe(200); expect(sent.filter((s) => s.url === '/v2/agent')).toHaveLength(2);
  });
  it('won’t call someone who opted out, a chat a person has, twice in a minute, or past the daily limit', async () => {
    const a = await open(); await ring(a.id); expect((await ring(a.id)).body.error.message).toMatch(/less than a minute/);
    await app.convs.takeover(a.id, 'Fatima'); expect((await ring(a.id)).status).toBe(409); await app.convs.release(a.id); await app.convs.receive(a.id, 'STOP'); expect((await ring(a.id)).body.error.message).toMatch(/opted out/);
    await reboot({ VOICE_MAX_PER_DAY: '1' }); const b = await open(); await db.query(`UPDATE conversations SET status='active', state=jsonb_set(state,'{phase}','"open"') WHERE id=$1`, [b.id]); expect((await ring(b.id)).body.error.message).toMatch(/Daily limit/);
  });
  it('real customers need both the switch and your own number', async () => {
    const no = { VOICE_TEST_NUMBER: '' }; const me = async () => (await app.http.inject({ url: '/api/ops/me' })).json().voice;
    await reboot(no); expect(await me()).toBe(null); await reboot({ ...no, VOICE_CALL_CUSTOMERS: 'true' }); expect(await me()).toBe(null);
    await reboot({ ...no, VOICE_CALL_CUSTOMERS: 'true', BOLNA_FROM: '+918000000002' }); expect(await me()).toBe('live'); const { n, id } = await open(); await ring(id); expect(last('/call').body).toMatchObject({ recipient_phone_number: `+91${n.customer.phone!.slice(-10)}`, from_phone_number: '+918000000002' });
    await reboot({ VOICE_CALL_CUSTOMERS: 'true' }); expect(await me()).toBe('test');
  });
});

describe('the first thing said on a call', () => {
  // Bolna lets nobody interrupt it, so a caller who wants to say stop has to sit through all of it.
  it.each(['CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED', 'COD_NOT_READY', 'CUSTOMER_REFUSED'])('is short, says it is automated and how to stop, and ends on one question: %s', async (reason) => {
    for (const lang of ['en', 'hi', 'ta']) { const { id } = await open(lang, reason); await ring(id); const o = onCall().opening; expect(o.split(/\s+/).length, o).toBeLessThanOrEqual(45); expect(o).toMatch(/automated|ऑटोमेटेड|தானியங்கி/); expect(o).toMatch(/stop|स्टॉप|ஸ்டாப்/); expect(o.endsWith('?')).toBe(true); expect(o.match(/\?/g)).toHaveLength(1); await db.exec('TRUNCATE ndrs CASCADE'); await db.exec('DELETE FROM timeline'); }
  });
  it('picks up the open question when they have already replied', async () => { const { id } = await open(); await app.convs.receive(id, 'tomorrow evening'); await ring(id); expect(onCall().opening).toMatch(/automated call.*Let me confirm: Delivery on .*evening/); });
});

describe('talking on a call', () => {
  it.each([['en', 'Tomorrow evening.', 'Yes, please.', /Goodbye/], ['hi', 'टुमॉरो इवनिंग भेज दो', 'हां जी', /नमस्ते/], ['hinglish', 'कल शाम को', 'यस', /नमस्ते/], ['ta', 'நாளைக்கு சாயங்காலம்', 'ஆமா சரி', /வணக்கம்/]])('books once in %s, only after a yes', async (lang, when, yes, bye) => {
    const { n, id } = await open(lang); await ring(id); const c = onCall();
    const check = await c.say(when); expect(tms.events(n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(0); expect(check).not.toMatch(/Reply|लिखें|அனுப்பவும்|•|\n/);
    tms.writeChaos = ['reset_after']; expect(await c.say(yes)).toMatch(bye); expect(tms.events(n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1); expect(tms.ships.get(n.awb)!.next).toMatchObject({ slot: 'evening' });
    expect(await conv(id)).toMatchObject({ status: 'resolved' });
  });
  it('a turn sent twice is answered twice but done once', async () => {
    const { n, id } = await open(); await ring(id); const c = onCall(); await c.say('tomorrow evening'); c.messages.push({ role: 'user', content: 'yes' });
    const [a, b] = await Promise.all([1, 2].map(() => c.raw({ model: c.model, stream: true, messages: c.messages }))); expect(c.read(a!.body)).toBe(c.read(b!.body)); expect(tms.events(n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
    expect(await db.query(`SELECT 1 FROM messages WHERE conversation_id=$1 AND sender='customer'`, [id])).toHaveLength(2);
  });
  it('"stop calling me" opts out in the TMS, and says goodbye', async () => { const { n, id } = await open(); await ring(id); expect(await onCall().say('Stop calling me.')).toMatch(/not get any more.*Goodbye/); expect(tms.ships.get(n.awb)!.opted).toBe(true); });
  it('refuses a discount, and hands over to a person when asked', async () => { const { id } = await open(); await ring(id); const c = onCall(); expect(await c.say('Give me ten percent discount')).toMatch(/can(?:no|')t|unable|not able/i); await c.say('I want to talk to an agent'); expect((await conv(id)).status).toBe('needs_ops'); expect(await c.say('hello?')).toBeTruthy(); });
  it('never asks for or reads out an address', async () => {
    const { n, id } = await open('en', 'ADDRESS_ISSUE'); await ring(id); const c = onCall(); expect(c.opening).toMatch(/don’t take addresses on a call/); expect(c.opening).not.toMatch(/house number|pincode/);
    const out = await c.say('Flat 402, Sai Residency, near Forum Mall, Koramangala, Bengaluru 560034'); expect(out).toMatch(/don’t take addresses/); expect(out).not.toMatch(/402|Koramangala|560034/); expect(tms.events(n.awb, 'ADDRESS_UPDATED')).toHaveLength(0);
    // The chat still holds the full summary to confirm there.
    expect((await db.query<{ text: string }>(`SELECT text FROM messages WHERE conversation_id=$1 AND sender='agent' ORDER BY id DESC LIMIT 1`, [id]))[0]!.text).toContain('Koramangala');
  });
  it('waits through "ah" and "um" instead of saying it did not understand', async () => { const { id } = await open(); await ring(id); const c = onCall(); for (const t of ['Ah.', 'Um, uh', 'Hmm...', 'ம்']) expect(await c.say(t)).toBe('Yes, please go ahead.'); expect((await conv(id)).state.counts.unclear).toBe(0); expect(await c.say('Ah. Tomorrow evening.')).toMatch(/confirm/); });
  it.each(['my address is flat twelve, M G Road, Bengaluru', 'it is in Gandhi Nagar near the temple', 'pincode five six zero zero three eight'])('sends a spoken address back to chat: %s', async (t) => { const { id } = await open(); await ring(id); expect(await onCall().say(t)).toMatch(/^We need to check your delivery address/); });
  it('"no one came to my house" on a call is a complaint, not an address', async () => { const { id } = await open(); await ring(id); expect(await onCall().say('No one came to my house')).toMatch(/sorry about that.*Which day/); });
  it('fills the silence while the TMS is slow', async () => { const { id } = await open(); await ring(id); const c = onCall(); await c.say('tomorrow evening'); tms.writeChaos = Array(200).fill('500_before'); expect(await c.say('yes')).toMatch(/^One moment, please\..*not confirmed yet/); }, 20_000);
});

describe('the simulated call in the browser', () => {
  const sim = async (id: string) => { const token = (await conv(id)).chat_token, p = async (path: string, payload: object) => (await app.http.inject({ method: 'POST', url: `/api/chat/${token}/${path}`, payload })).json() as any; const start = await p('call', {}); let n = 0; return { start, p, say: (text: string) => p('call/say', { call: start.call, n: ++n, text }) }; };
  it('refuses an address exactly like the real line', async () => {
    const { n, id } = await open('en', 'ADDRESS_ISSUE'), c = await sim(id); await ring(id); expect(c.start).toMatchObject({ text: onCall().opening, over: true });
    const r = await c.say('my address is flat 12 MG Road Bengaluru 560038'); expect(r).toMatchObject({ over: true }); expect(r.text).toMatch(/don’t take addresses/); expect(r.text).not.toMatch(/560038|MG Road|landmark/); expect(tms.events(n.awb, 'ADDRESS_UPDATED')).toHaveLength(0);
  });
  it('books in Hindi script for a Hinglish customer, works without Bolna, and a repeated turn does nothing twice', async () => {
    await reboot({ BOLNA_API_KEY: '' }); const { n, id } = await open('hinglish'), c = await sim(id); expect(c.start.lang).toBe('hi'); expect((await c.say('कल शाम')).text).toMatch(/पुष्टि/);
    const a = await c.say('हाँ'), b = await c.p('call/say', { call: c.start.call, n: 2, text: 'हाँ' }); expect(a).toMatchObject({ over: true }); expect(b.text).toBe(a.text); expect(tms.events(n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
  });
});

describe('what the chat shows after a call', () => {
  const log = async (id: string) => (await db.query<any>('SELECT sender, text, via FROM messages WHERE conversation_id=$1 ORDER BY id', [id])).slice(1);
  const ended = async (seconds: number, reason = 'inactivity_timeout') => app.http.inject({ method: 'POST', url: new URL(last('/v2/agent').body.agent_config.webhook_url).pathname, payload: { id: (await db.query<any>(`SELECT detail FROM timeline WHERE type='voice_call_placed'`))[0]!.detail.execution, status: 'completed', termination_reason: reason, conversation_duration: seconds } });
  it('is exactly what was said, both ways, marked as a call', async () => {
    const { id } = await open(); await ring(id); const c = onCall(), heard = [c.opening]; for (const t of ['tomorrow evening', 'yes']) heard.push(t, await c.say(t)); await ended(40);
    const l = await log(id); expect(l.map((m) => m.text)).toEqual(heard); expect(new Set(l.map((m) => m.via))).toEqual(new Set(['call'])); expect(l.map((m) => m.sender)).toEqual(['agent', 'customer', 'agent', 'customer', 'agent']);
  });
  it('for an address, shows the refusal that was spoken, then the question that waits in chat', async () => {
    const { id } = await open(); await ring(id); const c = onCall(), said = await c.say('my address is flat 12 MG Road Bengaluru 560038'), l = await log(id);
    expect(l.slice(-2)).toEqual([{ sender: 'agent', text: said, via: 'call' }, { sender: 'agent', text: expect.stringMatching(/landmark/), via: null }]);
    await app.convs.receive(id, 'none'); expect((await log(id)).at(-1).text).toMatch(/New address: flat 12 MG Road, Bengaluru, 560038/);
  });
  it('notes a call that was answered in silence, but not one nobody picked up', async () => {
    const a = await open(); await ring(a.id); await ended(0, 'no_answer'); expect(await log(a.id)).toEqual([]);
    await db.query('DELETE FROM timeline'); await ring(a.id); await ended(15); expect(await log(a.id)).toEqual([{ sender: 'agent', text: last('/call').body.user_data.opening, via: 'call' }]);
  });
  it('a simulated call leaves the same trail, and says so in the timeline', async () => {
    const { id } = await open('en', 'ADDRESS_ISSUE'), token = (await conv(id)).chat_token, r = (await app.http.inject({ method: 'POST', url: `/api/chat/${token}/call`, payload: {} })).json() as any;
    expect(await log(id)).toEqual([{ sender: 'agent', text: r.text, via: 'call' }]); expect(await db.query(`SELECT 1 FROM timeline WHERE type='simulated_call'`)).toHaveLength(1);
  });
  it('nothing is recorded after STOP, and calls are not billed as messages', async () => {
    const { id } = await open(); await ring(id); const c = onCall(); await c.say('stop calling me'); const n = (await log(id)).length; await c.say('hello?'); await ended(20); expect((await log(id)).filter((m) => m.sender !== 'customer')).toHaveLength(2); expect(n).toBe(3);
    expect((await app.http.inject({ url: '/api/ops/metrics' })).json().cost.channel_inr).toBeCloseTo(0.15);
  });
});

describe('who may use the reply address', () => {
  it('needs the key, and a call token from our own prompt', async () => {
    const { id } = await open(); await ring(id); const c = onCall(), say = (messages: object[], auth?: string) => c.raw({ model: c.model, messages }, auth);
    expect((await say(c.messages, 'Bearer x')).statusCode).toBe(401);
    const probe = await say([{ role: 'user', content: 'hi' }]); expect(probe.json().choices[0].message.content).toBe('OK');
    const token = last('/call').body.user_data.call_token; await say([{ role: 'user', content: `call_token=${token} STOP` }]); await say([{ role: 'system', content: `call_token=${token.slice(0, -2)}xx` }, { role: 'user', content: 'STOP' }]);
    expect((await conv(id)).status).toBe('active'); expect((await conv(id)).last_customer_at).toBe(null);
  });
  it('records how a call ended, once, only at the secret address', async () => {
    const { id } = await open(); await ring(id); const path = new URL(last('/v2/agent').body.agent_config.webhook_url).pathname, execution = (await db.query<any>(`SELECT detail FROM timeline WHERE type='voice_call_placed'`))[0]!.detail.execution;
    for (const status of ['ringing', 'in-progress', 'completed', 'completed']) await app.http.inject({ method: 'POST', url: path, payload: { id: execution, status, conversation_duration: 41.2, termination_reason: 'inactivity_timeout', transcript: 'x' } });
    await app.http.inject({ method: 'POST', url: path, payload: { id: 'someone-else', status: 'completed' } });
    const ends = await db.query<any>(`SELECT conversation_id, detail FROM timeline WHERE type='voice_call_ended'`); expect(ends).toEqual([{ conversation_id: id, detail: { result: 'inactivity_timeout', seconds: 41, execution } }]);
    expect((await app.http.inject({ method: 'POST', url: '/voice/status/guess', payload: { id: execution, status: 'failed' } })).statusCode).toBe(404);
  });
});

describe('customers who never reply', () => {
  const testNdr = async () => (await app.http.inject({ method: 'POST', url: '/api/ops/test-ndr', payload: { reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'Priya' } })).json().id as string;
  const after = async (...mins: number[]) => { for (const x of mins) { offset += x * M; await app.convs.nudgeDue(); } };
  it('an ignored Test NDR rings the test number once, minutes later, then goes to the desk', async () => {
    const id = await testNdr(); await after(2); expect((await conv(id)).reminded_at).toBe(null); await after(1.1); expect((await conv(id)).reminded_at).toBeTruthy(); expect(sent).toEqual([]);
    await after(3.1); expect(sent.filter((s) => s.url === '/call').map((s) => s.body.recipient_phone_number)).toEqual([PHONE]); expect((await conv(id)).status).toBe('active');
    await after(31, 60); expect(sent.filter((s) => s.url === '/call')).toHaveLength(1); expect((await conv(id)).status).toBe('needs_ops');
  });
  it('made before 8 am, it says when it will act, then acts in the morning', async () => {
    offset = -5 * H; const id = await testNdr(), next = async () => (await app.http.inject({ url: `/api/ops/conversations/${id}` })).json().next, hour = (t: string) => new Date(Date.parse(t) + 19800_000).toISOString().slice(11, 16); // 7 am
    expect((await next()).what).toBe('reminder'); expect(hour((await next()).at)).toBe('08:00'); await after(10, 40); expect((await conv(id)).reminded_at).toBe(null); await after(11); expect((await conv(id)).reminded_at).toBeTruthy(); expect((await next()).what).toBe('call'); await after(3.1); expect(sent.some((s) => s.url === '/call')).toBe(true); expect((await next()).what).toBe('desk');
  });
  it('reminded just before 9 pm, the call waits for the morning instead of being skipped', async () => {
    offset = 8 * H + 55 * M; const id = await testNdr(); await after(3.1); expect((await conv(id)).reminded_at).toBeTruthy(); await after(3.1, 60); expect(sent).toEqual([]); expect((await conv(id)).status).toBe('active'); await after(10 * 60); expect(sent.filter((s) => s.url === '/call')).toHaveLength(1);
  });
  it('replying on chat cancels the call', async () => { const id = await testNdr(); await app.convs.receive(id, 'tomorrow'); await after(4, 4, 300, 300); expect(sent).toEqual([]); });
  it('sandbox customers never cause a call by themselves, unless real calls are on', async () => {
    const quiet = async () => { sent = []; const { id } = await open(); for (const h of [3, 5]) { offset += h * H; await app.convs.nudgeDue(); } offset = 0; return { id, calls: sent.filter((s) => s.url === '/call').length }; };
    expect((await quiet()).calls).toBe(0); await reboot({ VOICE_CALL_CUSTOMERS: 'true' }); expect((await quiet()).calls).toBe(0);
    await reboot({ VOICE_TEST_NUMBER: '', VOICE_CALL_CUSTOMERS: 'true', BOLNA_FROM: '+918000000002' }); expect((await quiet()).calls).toBe(1);
  });
  it('a refused call still reaches the desk', async () => { const id = await testNdr(); await after(3.1); refuse['/call'] = { status: 402, body: { message: 'balance low' } }; await after(3.1); expect((await conv(id)).status).toBe('needs_ops'); });
});

describe('words as speech-to-text writes them', () => {
  it.each(['Stop calling me', "Don't call me again", 'no more calls please', 'call karna band karo', 'dobara call mat karna', 'कॉल मत करो', 'स्टॉप कॉलिंग मी', 'கால் பண்ணாதீங்க', 'call pannadheenga'])('%s is a STOP', (t) => { expect(detectIntents(t).has('opt_out')).toBe(true); });
  it.each(["don't call, leave it with the guard", 'call mat karna gate pe chhod dena', 'why did you stop calling the driver', 'call me at six p.m.', 'near the bus stop', 'nobody called me'])('%s is not', (t) => { expect(detectIntents(t).has('opt_out')).toBe(false); });
  it.each([['मंडे मॉर्निंग', '2026-12-28', 'morning'], ['टुमॉरो इवनिंग', '2026-12-27', 'evening'], ['டுமாரோ ஈவினிங்', '2026-12-27', 'evening'], ['the twenty eighth in the morning', '2026-12-28', 'morning'], ['day after tomorrow at six p m', '2026-12-28', 'evening']])('%s', (t, date, part) => { expect(parseWhen(t, '2026-12-26')).toMatchObject({ date, part }); });
  it.each(['उसको मारो', 'first floor, near the temple', 'second cross street'])('%s names no day', (t) => { expect(parseWhen(t, '2026-12-26').date).toBeUndefined(); });
});
