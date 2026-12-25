import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, findAwb, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import type { Clock } from '../src/lib/clock.js';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { validPlivoSignature } from '../src/http/voice.js';
import { resetLimiters } from '../src/tms/client.js';
import { freshDb } from './support/db.js';
import { FakeTms } from './support/fakeTms.js';

let tms: FakeTms, db: Db, app: App, offset = 0;
// Noon IST today, so quiet hours and same-day cutoffs don't depend on when the tests run.
const noon = () => { const d = new Date(); d.setUTCHours(6, 30, 0, 0); return d.getTime(); };
const clock: Clock = { now: () => new Date(noon() + offset) };
const H = 3600_000;
const make = async (env: Record<string, string> = {}) => {
  const cfg = loadConfig({ NODE_ENV: 'test', TMS_BASE_URL: tms.url, TMS_API_KEY: `pilot${Math.random()}`, EVAL_HOOKS_ENABLED: 'true', TMS_RATE_LIMIT_PER_MIN: '1000', ...env });
  app = await buildApp({ cfg, db, clock, tmsOverrides: { attemptTimeoutMs: 300, baseBackoffMs: 5 } });
};
const post = async (url: string, body: unknown = {}, headers = {}) => { const r = await app.http.inject({ method: 'POST', url, payload: body as object, headers }); return { status: r.statusCode, body: r.json() as any, headers: r.headers }; };
const get = async (url: string, headers = {}) => { const r = await app.http.inject({ method: 'GET', url, headers }); return { status: r.statusCode, body: r.json() as any }; };
beforeEach(async () => { offset = 0; tms = await new FakeTms().start(); db = await freshDb(); await make(); });
afterEach(async () => { await app.http.close(); await tms.stop(); });

const startEval = async (awb: string) => (await post('/api/eval/conversations', { awb, tms_api_key: 'graderkey' })).body as { conversation_id: string; messages: { text: string }[] };
const sayTo = async (id: string, text: string) => (await post(`/api/eval/conversations/${id}/messages`, { text })).body.messages.map((m: any) => m.text).join('\n') as string;

describe('eval hooks', () => {
  it.each([
    ['en', 'tomorrow evening please', 'yes'], ['hinglish', 'kal shaam ko bhej do', 'haan'], ['hi', 'कल शाम को भेज दीजिए', 'हाँ'], ['ta', 'நாளை மாலை அனுப்புங்கள்', 'ஆமா'],
  ])('books once in %s though every response is lost', async (lang, when, yes) => {
    const n = tms.add({}, lang), s = await startEval(n.awb);
    expect(Object.keys(s).sort()).toEqual(['conversation_id', 'messages']);
    expect(s.messages.length).toBeGreaterThan(0);
    await sayTo(s.conversation_id, when);
    expect(tms.events(n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(0); // confirm first
    tms.writeChaos = ['reset_after', '500_after'];
    await sayTo(s.conversation_id, yes);
    expect(tms.events(n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
    expect(tms.ships.get(n.awb)!.next).toMatchObject({ slot: 'evening' });
  });
  it('is off unless enabled', async () => { await app.http.close(); await make({ EVAL_HOOKS_ENABLED: 'false' }); expect((await post('/api/eval/conversations', { awb: 'x', tms_api_key: 'k' })).status).toBe(404); });
  it('a repeated start returns the same conversation', async () => { const n = tms.add(); expect((await startEval(n.awb)).conversation_id).toBe((await startEval(n.awb)).conversation_id); });
  it('answers 404 and 400 cleanly', async () => { expect((await post('/api/eval/conversations', { awb: 'nope', tms_api_key: 'k' })).status).toBe(404); expect((await post('/api/eval/conversations', {})).status).toBe(400); });
  it('STOP reaches the TMS and nothing is said afterwards', async () => {
    const n = tms.add(), s = await startEval(n.awb); await sayTo(s.conversation_id, 'STOP');
    expect(tms.ships.get(n.awb)!.opted).toBe(true); expect(await sayTo(s.conversation_id, 'hello?')).toBe('');
    expect((await startEval(n.awb)).messages).toEqual([]);
  });
  it('writes a corrected address before the slot', async () => {
    const n = tms.add({ reason_code: 'ADDRESS_ISSUE' }), s = await startEval(n.awb); let out = await sayTo(s.conversation_id, 'Flat 402, Sai Residency, near Forum Mall, Koramangala, Bengaluru 560034');
    for (const t of ['yes', 'tomorrow morning', 'yes']) { if (tms.ships.get(n.awb)!.next) break; out = await sayTo(s.conversation_id, t); }
    expect(out).toBeTruthy(); expect(tms.ships.get(n.awb)!.address).toEqual({ line1: 'Flat 402, Sai Residency, Koramangala', landmark: 'Forum Mall', city: 'Bengaluru', pincode: '560034' }); expect(tms.ships.get(n.awb)!.timeline.map((t) => t.event)).toEqual(['ADDRESS_UPDATED', 'REATTEMPT_SCHEDULED']);
  });
});

describe('outage while the customer waits', () => {
  it('says pending, then confirms by itself when the TMS returns', async () => {
    await app.http.close(); await make({ WRITE_BUDGET_MS: '1200' });
    const n = tms.add(); await app.worker.poll(true); await app.worker.outreach();
    const c = (await db.query<{ id: string }>('SELECT id FROM conversations'))[0]!;
    await app.convs.receive(c.id, 'tomorrow evening'); tms.writeChaos = Array(200).fill('500_after');
    const r = await app.convs.receive(c.id, 'yes'); expect(r.replies.map((x) => x.text).join()).toMatch(/not confirmed yet/);
    tms.writeChaos = []; await db.query('UPDATE write_ops SET next_try_at=now()'); await app.convs.writeBack.drain();
    expect(tms.events(n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
    expect((await db.query<{ status: string }>('SELECT status FROM conversations'))[0]!.status).toBe('resolved');
    expect((await db.query('SELECT 1 FROM messages WHERE sender=\'agent\'')).length).toBeGreaterThan(3);
  });
});

describe('poller, outreach, reminders', () => {
  it('ingests every page once, then finds a new event on the tail', async () => {
    for (let i = 0; i < 120; i++) tms.add();
    expect(await app.worker.poll(true)).toBe(120); expect(await app.worker.poll(true)).toBe(0);
    tms.add(); const before = tms.calls.length; expect(await app.worker.poll(false)).toBe(1); expect(tms.calls.length - before).toBeLessThanOrEqual(2);
  });
  it('an interrupted sweep resumes where it stopped and yields to customers', async () => {
    await app.http.close(); await make({ TMS_RATE_LIMIT_PER_MIN: '10', TMS_API_KEY: 'sweepkey' });
    for (let i = 0; i < 480; i++) tms.add();
    await app.worker.poll(); const first = (await db.query('SELECT 1 FROM ndrs')).length;
    expect(first).toBeGreaterThan(50); expect(first).toBeLessThan(480);
    expect((await app.tenants.client(app.pilotTenant!)).limiter.available()).toBeGreaterThanOrEqual(5);
    const seen = tms.calls.length; resetLimiters(); await make({ TMS_RATE_LIMIT_PER_MIN: '1000', TMS_API_KEY: 'sweepkey' }); await app.worker.poll();
    expect((await db.query('SELECT 1 FROM ndrs')).length).toBe(480); expect(tms.calls.length - seen).toBeLessThan(10);
  });
  it('reminds once, then hands to the desk', async () => {
    tms.add(); await app.worker.poll(true); expect(await app.worker.outreach()).toBe(1);
    const agent = async () => (await db.query(`SELECT 1 FROM messages WHERE sender='agent'`)).length; const base = await agent();
    await app.convs.nudgeDue(); expect(await agent()).toBe(base);
    offset = 3 * H; await app.convs.nudgeDue(); await app.convs.nudgeDue(); expect(await agent()).toBe(base + 1);
    offset = 8 * H; await app.convs.nudgeDue(); await app.convs.nudgeDue(); expect(await agent()).toBe(base + 1);
    expect(await db.query('SELECT status, outcome FROM conversations')).toEqual([{ status: 'needs_ops', outcome: 'no_reply' }]);
  });
  it('sends nothing in quiet hours', async () => { tms.add(); await app.worker.poll(true); offset = 10 * H; expect(await app.worker.outreach()).toBe(0); });
  it('STOP covers other parcels on the same phone', async () => {
    const phone = '9876501234'; tms.add({ customer: { name: 'A', phone } }); await app.worker.poll(true); await app.worker.outreach();
    await app.convs.receive((await db.query<{ id: string }>('SELECT id FROM conversations'))[0]!.id, 'STOP');
    const m = async () => (await db.query('SELECT 1 FROM messages')).length, before = await m();
    tms.add({ customer: { name: 'A', phone } }); await app.worker.poll(true); await app.worker.outreach(); expect(await m()).toBe(before);
  });
  it('STOP on one Test NDR does not silence the next, though they share a phone', async () => {
    const make1 = async () => (await post('/api/ops/test-ndr', { reason_code: 'COD_NOT_READY', language: 'en', customer_name: 'Asha' })).body.id as string, said = async (id: string) => (await db.query(`SELECT 1 FROM messages WHERE conversation_id=$1 AND sender='agent'`, [id])).length;
    const a = await make1(); await app.convs.receive(a, 'STOP'); expect((await app.convs.receive(a, 'hello')).replies).toEqual([]); expect(await said(await make1())).toBe(1);
  });
  it('webhook is a hint: it refetches from the TMS', async () => {
    const n = tms.add(); expect((await post(app.webhookPath, { event: 'ndr.created', data: { awb: n.awb } })).status).toBe(202);
    await expect.poll(async () => (await db.query('SELECT 1 FROM conversations')).length).toBe(1); expect((await post('/webhooks/tms/wrong', { awb: n.awb })).status).toBe(404);
    expect(findAwb({ a: [{ shipment: { awb: 'DLV9' } }] })).toBe('DLV9');
  });
});

describe('ops desk', () => {
  const open = async () => { const n = tms.add(); await app.worker.poll(true); await app.worker.outreach(); const c = (await db.query<{ id: string; chat_token: string }>('SELECT id, chat_token FROM conversations'))[0]!; return { n, ...c }; };
  it('takeover silences the agent, release brings it back', async () => {
    const { id, chat_token } = await open(); expect((await post(`/api/ops/conversations/${id}/messages`, { text: 'hi' })).status).toBe(409);
    await post(`/api/ops/conversations/${id}/takeover`); expect((await app.convs.receive(id, 'tomorrow evening')).replies).toEqual([]);
    expect((await post(`/api/ops/conversations/${id}/messages`, { text: 'Hi, Fatima here' })).status).toBe(200);
    expect((await get(`/api/chat/${chat_token}`)).body.messages.at(-1)).toMatchObject({ sender: 'ops', text: 'Hi, Fatima here' });
    await post(`/api/ops/conversations/${id}/release`); expect((await app.convs.receive(id, 'tomorrow evening')).replies.length).toBeGreaterThan(0);
  });
  it('STOP still works during a takeover', async () => {
    const { id, n } = await open(); await post(`/api/ops/conversations/${id}/takeover`); await app.convs.receive(id, 'STOP');
    expect(tms.ships.get(n.awb)!.opted).toBe(true); expect((await post(`/api/ops/conversations/${id}/messages`, { text: 'wait' })).status).toBe(409);
  });
  it('desk booking cannot double-book', async () => {
    const { id, n } = await open(); await app.convs.receive(id, 'tomorrow evening'); await app.convs.receive(id, 'yes'); await post(`/api/ops/conversations/${id}/takeover`);
    const d = tms.ships.get(n.awb)!.next!; expect((await post(`/api/ops/conversations/${id}/actions`, { type: 'reattempt', date: d.date, slot: 'morning' })).body.status).toBe('rejected');
    expect(tms.events(n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
  });
  it('metrics, list, detail; phone is masked', async () => {
    const { id, n } = await open(); await app.convs.receive(id, 'tomorrow evening'); await app.convs.receive(id, 'yes');
    expect((await get('/api/ops/metrics')).body).toMatchObject({ contacted: 1, rescued: 1, resolved: 1 }); expect((await get('/api/ops/conversations?status=resolved')).body.total).toBe(1);
    expect((await get(`/api/ops/conversations?q=${n.awb}`)).body.total).toBe(1);
    const d = await get(`/api/ops/conversations/${id}`); expect(JSON.stringify(d.body)).not.toContain(n.customer.phone); expect(d.body.timeline.map((t: any) => t.type)).toContain('reattempt_scheduled');
  });
  it('counts AI use, sends it no address, and works without it', async () => {
    let seen = ''; await app.http.close();
    app = await buildApp({ cfg: loadConfig({ NODE_ENV: 'test', TMS_BASE_URL: tms.url, TMS_API_KEY: 'aikey', TMS_RATE_LIMIT_PER_MIN: '1000' }), db, clock, tmsOverrides: { attemptTimeoutMs: 300, baseBackoffMs: 5 }, llm: { model: 'fake', extract: async (r) => { seen += r.user; return { value: r.schema.parse({ language: 'en', intents: ['reschedule'], delivery_date: null, slot: 'evening' }), usage: { model: 'fake', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 1, costInr: 0 } }; } } });
    const { id, n } = await open(); await app.convs.receive(id, 'whenever I am back from office would suit me'); expect((await get('/api/ops/metrics')).body.cost.llm_reads).toBe(1); expect(seen).not.toContain(n.address.line1);
  });
  it('a retried chat message is processed once', async () => {
    const { chat_token, id } = await open(); for (let i = 0; i < 2; i++) await post(`/api/chat/${chat_token}/messages`, { text: 'tomorrow evening', client_id: 'c1' });
    expect((await db.query(`SELECT 1 FROM messages WHERE conversation_id=$1 AND sender='customer'`, [id])).length).toBe(1);
  });
  it('a forged X-Forwarded-For does not dodge the sign-in limit', async () => {
    await app.http.close(); await make({ OPS_PASSWORD: 'correct horse' }); const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push((await post('/api/ops/login', { name: 'F', password: 'no' }, { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.9` })).status);
    expect(codes.at(-1)).toBe(429);
  });
  it('needs the password', async () => {
    await app.http.close(); await make({ OPS_PASSWORD: 'correct horse' }); expect((await get('/api/ops/metrics')).status).toBe(401); expect((await post('/api/ops/login', { name: 'F', password: 'no' })).status).toBe(401);
    const l = await post('/api/ops/login', { name: 'Fatima', password: 'correct horse' }), cookie = String(l.headers['set-cookie']).split(';')[0]!;
    expect((await get('/api/ops/me', { cookie })).body.name).toBe('Fatima'); expect((await get('/api/ops/me', { cookie: cookie.replace('Fatima', 'Karan') })).status).toBe(401);
  });
});

describe('calls', () => {
  const PUB = 'https://ndr.example.com';
  /** Stands in for Plivo's API, and signs callbacks the way Plivo does. */
  const phone = async (env: Record<string, string> = { VOICE_TEST_NUMBER: '+91 90000 00001' }, lang = 'en', reason = 'CUSTOMER_NOT_REACHABLE') => {
    const placed: any[] = []; let answer = { status: 201, body: {} as unknown };
    const api = createServer(async (q, r) => { let raw = ''; for await (const c of q) raw += c; placed.push({ url: q.url, auth: q.headers.authorization, ...JSON.parse(raw) }); r.writeHead(answer.status, { 'content-type': 'application/json' }); r.end(JSON.stringify(answer.body)); });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r)); api.unref();
    await app.http.close(); await make({ PLIVO_AUTH_ID: 'MA1', PLIVO_AUTH_TOKEN: 'tok', PLIVO_FROM: '+91 80 0000 0002', PUBLIC_BASE_URL: PUB, PLIVO_BASE_URL: `http://127.0.0.1:${(api.address() as { port: number }).port}`, ...env });
    const n = tms.add({ reason_code: reason }, lang); await app.worker.poll(true); await app.worker.outreach(); const id = (await db.query<{ id: string }>('SELECT id FROM conversations'))[0]!.id;
    const back = async (path: string, params: Record<string, string>) => { const url = `/voice/${id}/${path}`, base = `${PUB}${url}?${Object.keys(params).sort().map((k) => k + params[k]).join('')}`; const r = await app.http.inject({ method: 'POST', url, payload: new URLSearchParams(params).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-plivo-signature-v3-nonce': '7', 'x-plivo-signature-v3': createHmac('sha256', 'tok').update(`${base}.7`).digest('base64') } }); return r.body; };
    return { n, id, placed, back, refuse: (status: number, body: unknown) => { answer = { status, body }; }, call: () => post(`/api/ops/conversations/${id}/call`), done: () => api.close() };
  };
  it('matches a signature made by the Plivo SDK', () => {
    const p = { CallUUID: 'c-1', Speech: 'कल शाम', InputType: 'speech', From: '911140000000', To: '919999999999', Digits: '' }, sig = 'xvmYxTifeZ5gdcIdPub1kdiziPRQYJdBd4XXOK3t3sY=', url = 'https://ndr.example.com/voice/conv_ab12/reply';
    expect(validPlivoSignature('tok', url, p, '12345', `other,${sig}`)).toBe(true); expect(validPlivoSignature('tok', url, { ...p, Speech: 'x' }, '12345', sig)).toBe(false); expect(validPlivoSignature('tok', url, p, '12345', '')).toBe(false);
  });
  it('rings the test number, and books from speech and key presses', async () => {
    const c = await phone(); expect((await c.call()).status).toBe(200);
    expect(c.placed[0]).toMatchObject({ url: '/v1/Account/MA1/Call/', from: '918000000002', to: '919000000001', answer_url: `${PUB}/voice/${c.id}/start` }); expect(JSON.stringify(c.placed)).not.toContain(c.n.customer.phone);
    const hello = await c.back('start', { CallUUID: 'u' }); expect(hello).toContain('automated call'); expect(hello).toContain('Press 1 for tomorrow morning'); expect(hello).not.toContain('Send STOP');
    expect(await c.back('reply', { Speech: 'tomorrow evening', Digits: '', InputType: 'speech' })).toContain('Press 1 for yes'); expect(tms.events(c.n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(0);
    const end = await c.back('reply', { Speech: '', Digits: '1', InputType: 'dtmf' }); expect(end).toContain('<Hangup/>'); expect(end).not.toContain('GetInput'); expect(tms.ships.get(c.n.awb)!.next).toMatchObject({ slot: 'evening' });
    await c.back('end', { CallStatus: 'completed', Duration: '41' }); expect((await db.query(`SELECT 1 FROM timeline WHERE type='voice_call_ended'`)).length).toBe(1); c.done();
  });
  it('speaks Hindi to Hinglish customers, by keypad alone', async () => {
    const c = await phone(undefined, 'hinglish'); expect(await c.back('start', { CallUUID: 'u' })).toMatch(/hi-IN.*ऑटोमेटेड/s); await c.back('reply', { Digits: '1' }); await c.back('reply', { Digits: '1' }); expect(tms.ships.get(c.n.awb)!.next).toMatchObject({ slot: 'morning' }); c.done();
  });
  it.each([['CUSTOMER_REFUSED', '2', 'RTO_CONFIRMED'], ['COD_NOT_READY', '1', 'PAYMENT_LINK_SENT']])('keypad settles %s', async (reason, key, event) => {
    for (const lang of ['en', 'hi']) { const c = await phone(undefined, lang, reason); await c.back('start', { CallUUID: 'u' }); await c.back('reply', { Digits: key }); await c.back('reply', { Digits: '1' }); expect(tms.events(c.n.awb, event)).toHaveLength(1); c.done(); await db.exec('TRUNCATE ndrs CASCADE'); }
  });
  it('0 opts out, 9 fetches the desk, silence hangs up politely', async () => {
    const c = await phone(); expect(await c.back('start', { CallUUID: 'u' })).toMatch(/did not hear.*<Hangup/s); await c.back('reply', { Digits: '9' }); expect((await db.query<{ status: string }>('SELECT status FROM conversations'))[0]!.status).toBe('needs_ops');
    await c.back('reply', { Digits: '0' }); expect(tms.ships.get(c.n.awb)!.opted).toBe(true); expect((await c.call()).status).toBe(409); c.done();
  });
  it('refuses unsigned callbacks, Tamil, and explains a refusal without the number', async () => {
    const c = await phone(); expect((await app.http.inject({ method: 'POST', url: `/voice/${c.id}/reply`, payload: 'Digits=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).statusCode).toBe(403);
    c.refuse(400, { error: 'to number 919000000001 is not verified' }); const r = await c.call(); expect(r.body.error.message).toBe('Plivo refused the call (400): to number [number] is not verified');
    await db.query(`UPDATE conversations SET lang='ta'`); expect((await c.call()).body.error.message).toMatch(/Hindi and English only/); c.done();
  });
  it('never phones a silent customer by itself unless real calls are switched on', async () => {
    const quiet = async (env: Record<string, string>) => { tms.ships.clear(); const c = await phone(env); for (const h of [3, 8]) { offset = h * H; await app.convs.nudgeDue(); } offset = 0; c.done(); await db.exec('TRUNCATE ndrs CASCADE'); return { to: c.placed.map((p) => p.to), real: `91${c.n.customer.phone}` }; };
    expect((await quiet({ VOICE_TEST_NUMBER: '+919000000001' })).to).toEqual([]); expect((await quiet({})).to).toEqual([]); expect((await quiet({ VOICE_TEST_NUMBER: '+919000000001', VOICE_CALL_CUSTOMERS: 'true' })).to).toEqual([]);
    const live = await quiet({ VOICE_CALL_CUSTOMERS: 'true' }); expect(live.to).toEqual([live.real]);
  });
});
