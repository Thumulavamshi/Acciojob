import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, findAwb, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import type { Clock } from '../src/lib/clock.js';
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

describe('booking from the desk', () => {
  const desk = async () => { const n = tms.add(); await app.worker.poll(true); await app.worker.outreach(); const c = (await db.query<{ id: string; chat_token: string }>('SELECT id, chat_token FROM conversations WHERE awb=$1', [n.awb]))[0]!; await app.convs.takeover(c.id, 'Fatima'); return { n, ...c, book: (date: string, slot: string) => post(`/api/ops/conversations/${c.id}/actions`, { type: 'reattempt', date, slot }) }; };
  const day = (add: number) => new Date(noon() + offset + 19800_000 + add * 86400_000).toISOString().slice(0, 10);
  /** Starts on a Monday, so Sundays never get in the way. */
  const toMonday = () => { while (new Date(noon() + offset + 19800_000).getUTCDay() !== 1) offset += 24 * H; };
  it('refuses a slot that has passed, a past day and a Sunday, and books nothing', async () => {
    toMonday(); const d = await desk(); // noon on a Monday
    for (const [date, slot, why] of [[day(0), 'morning', /already passed today/], [day(-1), 'evening', /already passed/], [day(6), 'evening', /Sunday|too far/]] as const) { const r = await d.book(date, slot); expect(r.status).toBe(409); expect(r.body.error.message).toMatch(why); }
    expect(tms.events(d.n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(0); expect((await d.book(day(0), 'evening')).body.status).toBe('ok');
  });
  it('tells the customer, as the team, once it is in the TMS', async () => {
    toMonday(); const d = await desk(); await d.book(day(1), 'evening'); const m = (await get(`/api/chat/${d.chat_token}`)).body.messages.at(-1);
    expect(m).toMatchObject({ sender: 'ops' }); expect(m.text).toMatch(/Delivery is booked for Tuesday .*evening/); expect(tms.events(d.n.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
  });
});

describe('guests', () => {
  const enter = async (env: Record<string, string> = {}) => { await app.http.close(); await make({ OPS_PASSWORD: 'secret-pass', GUEST_ACCESS: 'true', PUBLIC_BASE_URL: 'https://x.example', BOLNA_API_KEY: 'k', VOICE_TEST_NUMBER: '+919000000001', ...env }); const r = await app.http.inject({ method: 'POST', url: '/api/ops/guest', payload: {} }); return { status: r.statusCode, cookie: String(r.headers['set-cookie'] ?? '').split(';')[0]! }; };
  it('is off unless switched on, and never without a password set', async () => { expect((await enter({ GUEST_ACCESS: 'false' })).status).toBe(404); expect((await get('/api/ops/guest')).body.enabled).toBe(false); expect((await get('/api/ops/metrics')).status).toBe(401); });
  it('can look around and work a chat, but not ring a phone or change settings', async () => {
    const { cookie } = await enter(), h = { cookie }; expect((await get('/api/ops/me', h)).body).toMatchObject({ name: 'Guest', guest: true, voice: null }); for (const u of ['metrics', 'conversations', 'brands', 'system']) expect((await get(`/api/ops/${u}`, h)).status).toBe(200);
    const c = (await post('/api/ops/test-ndr', { reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'Asha' }, h)).body; expect((await post(`/api/ops/conversations/${c.id}/takeover`, {}, h)).status).toBe(200); expect((await post(`/api/ops/conversations/${c.id}/messages`, { text: 'Hello' }, h)).status).toBe(200); expect((await post(`/api/ops/conversations/${c.id}/release`, {}, h)).status).toBe(200);
    expect((await post(`/api/ops/conversations/${c.id}/call`, {}, h)).status).toBe(403);
    for (const url of ['/api/ops/outreach', '/api/ops/brands/Plum']) expect((await app.http.inject({ method: 'PUT', url, payload: { mode: 'manual' }, headers: h })).statusCode).toBe(403);
  });
  it('a guest’s ignored test never rings the owner’s phone, and tests are limited', async () => {
    const { cookie } = await enter(), h = { cookie }, b = { reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'asha' }, first = (await post('/api/ops/test-ndr', b, h)).body;
    for (const x of [3, 8, 14]) { offset = x * H; await app.convs.nudgeDue(); } offset = 0; expect(await db.query(`SELECT 1 FROM timeline WHERE type='voice_call_placed'`)).toHaveLength(0); expect((await get(`/api/chat/${first.chat_token}`)).body.messages[0].text).toMatch(/^Hi Asha,/);
    for (let i = 0; i < 9; i++) expect((await post('/api/ops/test-ndr', b, h)).status).toBe(200); expect((await post('/api/ops/test-ndr', b, h)).status).toBe(409);
  });
  it('a forged guest or staff cookie is refused', async () => { await enter(); expect((await get('/api/ops/me', { cookie: `ndr_ops=${encodeURIComponent(`guest:ab|${Date.now() + 9e6}|x`)}` })).status).toBe(401); });
});
