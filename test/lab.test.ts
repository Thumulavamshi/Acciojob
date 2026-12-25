import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import { freshDb } from './support/db.js';

let app: App, db: Db;
beforeAll(async () => { db = await freshDb(); app = await buildApp({ cfg: loadConfig({ NODE_ENV: 'test', ...(process.env.TEST_DATABASE_URL ? { DATABASE_URL: process.env.TEST_DATABASE_URL } : {}) }), db }); });
afterAll(async () => { await app.http.close(); });
const req = async (method: 'GET' | 'POST', url: string, body?: object) => { const r = await app.http.inject({ method, url, ...(body ? { payload: body } : {}) }); return { status: r.statusCode, body: r.json() as any }; };
const open = async (reason = 'CUSTOMER_NOT_REACHABLE', lang = 'en') => `/api/lab/sessions/${(await req('POST', '/api/lab/sessions', { reason, lang })).body.id}`;
const say = async (s: string, text: string) => (await req('POST', `${s}/messages`, { text })).body;

describe('lab', () => {
  it('books once when the TMS loses the response, and shows how', async () => {
    const s = await open(); await say(s, 'tomorrow evening'); expect((await req('GET', s)).body.tms.bookings).toBe(0);
    await req('POST', `${s}/fault`, { kind: 'lose' }); const v = await say(s, 'yes');
    expect(v.tms).toMatchObject({ status: 'REATTEMPT_SCHEDULED', bookings: 1, next: { slot: 'evening' } });
    expect(v.log.map((l: any) => `${l.what} ${l.result}`)).toEqual(['read ok', 'reattempt lost', 'reattempt replayed']);
  });
  it('keeps a booking through an outage and finishes it by itself', async () => {
    const s = await open(); await say(s, 'tomorrow evening'); await req('POST', `${s}/fault`, { kind: 'down' });
    const v = await say(s, 'yes'); expect(v.tms.bookings).toBe(0); expect(v.writes[0].status).toBe('pending');
    await req('POST', `${s}/fault`, { kind: 'none' });
    await expect.poll(async () => (await req('GET', s)).body.tms.bookings, { timeout: 15_000, interval: 300 }).toBe(1);
    await expect.poll(async () => (await req('GET', s)).body.messages.length, { timeout: 5_000 }).toBe(6);
  }, 30_000);
  it('shows what an outside AI would see, and what never leaves', async () => {
    const s = await open('ADDRESS_ISSUE'); await say(s, 'Flat 402, Sai Residency, near Forum Mall, Bengaluru 560034'); await say(s, 'hmm this is Asha, ring 9876543210 whenever I am back from office');
    const { seen } = (await req('GET', s)).body; expect(seen[0].view).toEqual({ kept: 'address' }); expect(seen[1].view.masked).toBe('hmm this is [NAME_1], ring [PHONE_1] whenever I am back from office');
  });
  it('a plain retry double-books; ours never does', async () => {
    const r = (await req('POST', '/api/lab/race')).body;
    expect(r.simple.asked).toBe(100); expect(r.simple.doubled).toBeGreaterThan(10); expect(r.ours).toMatchObject({ asked: 100, doubled: 0, missing: 0 });
  }, 60_000);
  it('leaves the pilot’s tables alone', async () => { for (const t of ['tenants', 'ndrs', 'conversations', 'messages', 'write_ops', 'timeline']) expect(await db.query(`SELECT * FROM ${t}`)).toEqual([]); });
  it('rejects nonsense', async () => { expect((await req('GET', '/api/lab/sessions/nope')).status).toBe(404); expect((await req('POST', '/api/lab/sessions', { reason: 'X', lang: 'en' })).status).toBe(400); expect((await req('POST', `${await open()}/messages`, { text: ' ' })).status).toBe(400); });
  it('can be switched off', async () => { const a = await buildApp({ cfg: loadConfig({ NODE_ENV: 'test', LAB_ENABLED: 'false' }), db }); expect((await a.http.inject({ method: 'POST', url: '/api/lab/race' })).statusCode).toBe(404); await a.http.close(); });
});
