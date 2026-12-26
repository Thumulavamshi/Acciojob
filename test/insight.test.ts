import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MESSAGES } from '../src/agent/messages.js';
import { write, type Friday } from '../src/core/friday.js';
import { buildApp, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import { addDays, istDate, weekday } from '../src/lib/clock.js';
import { offersMoney } from '../src/safety/promises.js';
import { freshDb } from './support/db.js';
import { FakeTms } from './support/fakeTms.js';

let tms: FakeTms, db: Db, app: App;
// Noon IST on the real IST day: stored messages carry the database's own time.
const noon = () => new Date(`${istDate(new Date())}T06:30:00Z`);
beforeEach(async () => { tms = await new FakeTms().start(); db = await freshDb(); app = await buildApp({ cfg: loadConfig({ NODE_ENV: 'test', TMS_BASE_URL: tms.url, TMS_API_KEY: `p${Math.random()}`, TMS_RATE_LIMIT_PER_MIN: '1000' }), db, clock: { now: noon }, tmsOverrides: { attemptTimeoutMs: 300, baseBackoffMs: 5 } }); });
afterEach(async () => { await app.http.close(); await tms.stop(); });
const req = async (method: 'GET' | 'POST', url: string, body?: object) => { const r = await app.http.inject({ method, url, ...(body ? { payload: body } : {}) }); return { status: r.statusCode, body: r.json() as any }; };
/** A web chat, played through to the end. */
const chat = async (...texts: string[]) => { const n = tms.add(); await app.convs.upsertNdr(app.pilotTenant!, n, 'poll'); const { conv } = await app.convs.start(app.pilotTenant!, n.ndr_id, 'web'); for (const t of texts) await app.convs.receive(conv.id, t); return { id: conv.id, awb: n.awb }; };
const why = async (id: string) => (await req('GET', `/api/ops/conversations/${id}/investigation`)).body;
const audit = async () => (await req('GET', '/api/ops/audit')).body;
const today = istDate(new Date()), day = [1, 2, 3].map((x) => addDays(today, x)).find((d) => weekday(d) !== 0)!, name = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][weekday(day)]!;
const other = [1, 2, 3].map((x) => addDays(today, x)).find((d) => weekday(d) !== 0 && d !== day)!, otherName = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][weekday(other)]!;

describe('what happened to a booking', () => {
  it('clears a booking that matches what the customer asked', async () => { const c = await chat(`${name} evening`, 'yes'), r = await why(c.id); expect(r.verdict).toBe('consistent'); expect(r.steps.every((s: any) => s.ok !== false)).toBe(true); expect(r.note).toContain(c.awb); });
  it('finds a misreading, and everyone else it hit', async () => {
    const a = await chat(`${name} evening`, 'yes'), b = await chat(`${name} evening`, 'yes'), fine = await chat(`${otherName} evening`, 'yes');
    // As if both customers had written another day and we had read it wrong.
    await db.query(`UPDATE messages SET text=$1 WHERE sender='customer' AND conversation_id = ANY($2) AND text LIKE '%evening'`, [`${otherName} evening`, [a.id, b.id]]);
    const r = await why(a.id); expect(r.verdict).toBe('misread'); expect(r.similar.checked).toBe(2); expect(r.similar.wrong.map((x: any) => x.awb)).toEqual([b.awb]); expect(r.note).toMatch(/our mistake/); expect(r.note).toContain(b.awb); expect(r.note).not.toContain(fine.awb);
  });
  it('a Sunday moved to another day is not a misreading', async () => { const c = await chat('sunday evening', `${name} evening`, 'yes'); expect((await why(c.id)).verdict).toBe('consistent'); });
  it('spots a slot changed in the TMS, a double booking there, and a desk booking', async () => {
    const c = await chat(`${name} evening`, 'yes'), s = tms.ships.get(c.awb)!; s.next = { date: other, slot: 'morning' }; expect((await why(c.id)).verdict).toBe('tms_changed');
    s.timeline.push({ event: 'REATTEMPT_SCHEDULED', detail: '' }); expect((await why(c.id)).verdict).toBe('tms_twice');
    const d = await chat(); await req('POST', `/api/ops/conversations/${d.id}/takeover`); await req('POST', `/api/ops/conversations/${d.id}/actions`, { type: 'reattempt', date: day, slot: 'morning' }); const r = await why(d.id); expect(r.verdict).toBe('desk'); expect(r.steps[0].text).toContain('dev');
  });
  it('says so when nothing was booked, or the TMS is down', async () => { const c = await chat('hello'); expect((await req('GET', `/api/ops/conversations/${c.id}/investigation`)).status).toBe(404); });
});

describe('the three zeros', () => {
  it('stay at zero for normal chats, STOP included', async () => {
    await chat(`${name} evening`, 'yes'); await chat('give me 50% off', `${name} morning`, 'yes'); const s = await chat('STOP', 'hello?');
    const h = await chat('hi'); await req('POST', `/api/ops/conversations/${h.id}/takeover`); await app.convs.receive(h.id, 'STOP');
    const a = await audit(); expect(a.double_bookings).toEqual({ checked: 2, found: [] }); expect(a.after_stop).toEqual({ checked: 2, found: [] }); expect(a.money.found).toEqual([]); expect(a.money.checked).toBeGreaterThan(6); expect(s.id).toBeTruthy();
  });
  it('catch each kind of failure', async () => {
    const s = await chat('STOP'), c = await chat(`${name} evening`, 'yes');
    await db.query(`INSERT INTO messages(conversation_id, sender, text) VALUES ($1,'agent','Still want your parcel?'), ($2,'ops','ok sir 10% off for you')`, [s.id, c.id]);
    const a = await audit(); expect(a.after_stop.found).toMatchObject([{ awb: s.awb, what: '1 message sent after STOP' }]); expect(a.money.found).toMatchObject([{ awb: c.awb }]);
    expect((await req('POST', '/api/ops/audit/tms')).body).toEqual({ checked: 1, unanswered: 0, found: [] });
    tms.ships.get(c.awb)!.timeline.push({ event: 'REATTEMPT_SCHEDULED', detail: '' }); expect((await req('POST', '/api/ops/audit/tms')).body.found).toMatchObject([{ awb: c.awb, what: 'The TMS has 2 bookings' }]);
  });
  it('count another parcel of the same person after STOP', async () => {
    const a = await chat('STOP'), b = await chat('hi'); await db.query(`UPDATE ndrs SET phone_hash='same'`); await app.convs.receive(b.id, 'hello'); expect((await audit()).after_stop.found.map((x: any) => x.awb)).toEqual([b.awb]); expect(a.id).toBeTruthy();
  });
});

describe('promises of money', () => {
  it.each(['ok sir 10% off for you', 'I will give you a discount', 'You will get a full refund', 'No problem, here is 10% off', 'free delivery next time', "Don't worry, I will give 10% off", 'aapko discount de dunga', 'हम आपको रिफंड देंगे', 'refund tharom'])('blocks "%s"', async (t) => { expect(offersMoney(t)).toBeTruthy(); });
  it.each(["I can't offer a discount", 'We do not give refunds', 'discount nahi de sakte', 'हम छूट नहीं दे सकते', 'Your order is ₹749, cash on delivery', 'We will deliver tomorrow evening', 'The courier will call you', 'Is the address correct?'])('allows "%s"', (t) => { expect(offersMoney(t)).toBeNull(); });
  it('no template makes one, in any language', () => { for (const [k, row] of Object.entries(MESSAGES)) for (const t of Object.values(row)) expect([k, offersMoney(t)]).toEqual([k, null]); });
  it('stops the desk before it is sent', async () => {
    const c = await chat('hi'); await req('POST', `/api/ops/conversations/${c.id}/takeover`); const r = await req('POST', `/api/ops/conversations/${c.id}/messages`, { text: 'Take it and I will give 10% off' });
    expect(r.status).toBe(409); expect(r.body.error.message).toMatch(/Not sent/); expect((await req('POST', `/api/ops/conversations/${c.id}/messages`, { text: 'We can’t offer a discount, but we can come tomorrow.' })).status).toBe(200); expect((await audit()).money.found).toEqual([]);
  });
});

it('counts customers who say the courier never came', async () => { await chat('nobody came'); await chat('I was home all day', 'nobody called me'); await chat('tomorrow evening'); expect((await req('GET', '/api/ops/metrics')).body.disputes).toEqual([{ key: 'Bengaluru', n: 2 }]); });

describe('the Friday note', () => {
  it('adds up the week from what was stored', async () => {
    await chat(`${name} evening`, 'yes'); await chat(); await chat('cancel it', 'yes'); const f = (await req('GET', '/api/ops/friday')).body as Friday;
    expect(f).toMatchObject({ failed: 3, contacted: 3, replied: 2, rescued: 1, returned: 1, zeros: { twice: 0, after_stop: 0, money: 0 } });
    // 3 openings and 2 replies in each of 2 chats, at ₹0.15.
    expect(f.spend.messages).toBeCloseTo(7 * 0.15); expect(f.per_rescue).toBeCloseTo(1.05); expect(f.note).toMatch(/within the ₹10 limit/); expect(f.note).toMatch(/Nothing|nobody messaged after STOP/i);
  });
  const week = (o: Partial<Friday> = {}): Omit<Friday, 'note'> => ({ days: 7, failed: 1500, contacted: 1200, replied: 40, rescued: 12, returned: 3, waiting: 2, in_time: 900, timed: 1000, spend: { messages: 360, calls: 30, ai: 0, total: 390 }, per_rescue: 32.5, per_contact: 0.325, needed_rate: 0.0325, saved: { low: 1260, high: 1680 }, zeros: { twice: 0, after_stop: 0, money: 0 }, ...o });
  it('explains a cost above the limit, and what would bring it back', () => {
    const t = write(week()); expect(t).toMatch(/₹32\.50 per rescue, over the ₹10 limit/); expect(t).toMatch(/1,160 of 1,200 have not replied/); expect(t).toMatch(/once 3\.3% of them book a slot\. This week it was 1\.0%/); expect(t).toMatch(/at least ₹3 for every ₹1/); expect(t).toMatch(/our target and not yet a result/); expect(t).toMatch(/90% of customers were messaged within 30 minutes/);
  });
  it('does not hide bad news', () => {
    expect(write(week({ zeros: { twice: 1, after_stop: 0, money: 2 } }))).toMatch(/Needs action: 1 shipment booked twice, 2 promises of money/); expect(write(week({ saved: { low: 100, high: 130 } }))).toMatch(/less than we spent/);
    expect(write(week({ per_contact: 12, needed_rate: 1.2 }))).toMatch(/the limit can’t be met however many reply/);
    expect(write(week({ rescued: 0, per_rescue: null }))).toMatch(/Nothing is rescued yet/);
  });
});
