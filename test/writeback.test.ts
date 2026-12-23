import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.js';
import { freshDb } from './support/db.js';
import { RateLimiter } from '../src/lib/rateLimiter.js';
import { addDays, istDate, weekday } from '../src/lib/clock.js';
import { TmsClient } from '../src/tms/client.js';
import { WriteBack, type Settled } from '../src/tms/writeback.js';
import type { WriteOp } from '../src/agent/types.js';
import { FakeTms } from './support/fakeTms.js';

const today = istDate(new Date());
const days = [1, 2, 3].map((n) => addDays(today, n)).filter((d) => weekday(d) !== 0);
const slot = (date = days[0]!, s: 'morning' | 'evening' = 'evening'): WriteOp => ({ type: 'reattempt', date, slot: s });
let tms: FakeTms, db: Db, wb: WriteBack, client: TmsClient, settled: Settled[];
const setup = async (o: { perMin?: number } = {}) => {
  client = new TmsClient({ baseUrl: tms.url, apiKey: `k${Math.random()}`, attemptTimeoutMs: 300, baseBackoffMs: 5, limiter: new RateLimiter(o.perMin ?? 1000) });
  settled = []; wb = new WriteBack(db, async () => client, async (s) => { settled.push(s); });
};
const target = async () => {
  const n = tms.add();
  await db.query(`INSERT INTO tenants VALUES ('t','t','pilot','x') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO ndrs(tenant_id, ndr_id, awb, brand, reason_code, attempted_at) VALUES ('t',$1,$2,'Plum','CUSTOMER_NOT_REACHABLE', now())`, [n.ndr_id, n.awb]);
  return { tenantId: 't', ndrId: n.ndr_id, awb: n.awb };
};
beforeEach(async () => { tms = await new FakeTms().start(); db = await freshDb(); await setup(); });
afterEach(async () => { await tms.stop(); });

describe('write-back under failure', () => {
  it.each(['500_before', '500_after', 'reset_after', 'hang_after', 'garbage_after'] as const)('books exactly once through %s', async (c) => {
    const t = await target(); tms.writeChaos = [c, c];
    expect(await wb.submit(t, slot(), 5000)).toMatchObject({ status: 'ok' });
    expect(tms.events(t.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
    expect(new Set(tms.calls.filter((x) => x.method === 'POST').map((x) => x.key)).size).toBe(1);
  });
  it('resubmitting is a no-op', async () => {
    const t = await target(); for (let i = 0; i < 3; i++) expect((await wb.submit(t, slot(), 5000)).status).toBe('ok');
    expect(tms.calls.filter((x) => x.method === 'POST')).toHaveLength(1);
  });
  it('concurrent submits send one booking', async () => {
    const t = await target(); await Promise.all([1, 2, 3, 4].map(() => wb.submit(t, slot(), 5000)));
    expect(tms.events(t.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
  });
  it('refuses a second, different slot', async () => {
    const t = await target(); await wb.submit(t, slot(), 5000);
    expect(await wb.submit(t, slot(days[1]), 5000)).toMatchObject({ status: 'rejected', httpStatus: 409 });
    expect(tms.events(t.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
  });
  it('refuses to book over the desk', async () => {
    const t = await target(); const s = tms.ships.get(t.awb)!; s.status = 'REATTEMPT_SCHEDULED'; s.next = { date: days[1]!, slot: 'morning' };
    expect((await wb.submit(t, slot(), 5000)).status).toBe('rejected'); expect(tms.calls.some((c) => c.method === 'POST')).toBe(false);
  });
  it('outage: stays pending, survives a restart, settles once', async () => {
    const t = await target(); tms.writeChaos = Array(60).fill('500_after');
    expect((await wb.submit(t, slot(), 150)).status).toBe('pending');
    tms.writeChaos = []; await setup(); // a new process with the same database
    await db.query('UPDATE write_ops SET next_try_at = now()');
    expect(await wb.drain()).toBe(1); expect(await wb.drain()).toBe(0);
    expect(settled).toMatchObject([{ ok: true, row: { announce: true } }]);
    expect(tms.events(t.awb, 'REATTEMPT_SCHEDULED')).toHaveLength(1);
    expect((await db.query<{ type: string }>('SELECT type FROM timeline ORDER BY id')).map((x) => x.type)).toEqual(['tms_write_requested', 'tms_write_delayed', 'reattempt_scheduled']);
  });
  it('still checks for a desk booking when the first try died before the check', async () => {
    const t = await target(); tms.readChaos = Array(60).fill('500_before'); expect((await wb.submit(t, slot(), 150)).status).toBe('pending');
    tms.readChaos = []; const s = tms.ships.get(t.awb)!; s.status = 'REATTEMPT_SCHEDULED'; s.next = { date: days[1]!, slot: 'morning' };
    await db.query('UPDATE write_ops SET next_try_at = now()'); await wb.drain();
    expect(settled).toMatchObject([{ ok: false }]); expect(tms.calls.some((c) => c.method === 'POST')).toBe(false);
  });
  it('a lost pre-check read does not block later attempts', async () => {
    const t = await target(); tms.readChaos = ['500_before', 'reset_after']; expect((await wb.submit(t, slot(), 5000)).status).toBe('ok');
  });
  it('does not retry a 4xx, and allows a corrected retry', async () => {
    const t = await target(); const bad: WriteOp = { type: 'address', address: { line1: 'F 1', landmark: '', city: 'X', pincode: '999999' } };
    expect(await wb.submit(t, bad, 5000)).toMatchObject({ status: 'rejected', httpStatus: 422, message: expect.stringContaining('pincode') });
    expect(tms.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect((await wb.submit(t, { ...bad, address: { ...bad.address, pincode: '560034' } }, 5000)).status).toBe('ok');
  });
  it('catches a reused key replaying a different booking', async () => {
    const t = await target(); await client.write(t.awb, slot(), 'dup');
    await expect(client.write(t.awb, slot(days[1]), 'dup')).rejects.toMatchObject({ code: 'STATE_MISMATCH' });
  });
  it('stays under the rate limit and gives up cleanly at the deadline', async () => {
    tms.limit = 10; await setup({ perMin: 10 }); const rs = await Promise.allSettled(Array.from({ length: 15 }, () => client.pincode('560034', { deadline: Date.now() + 700 })));
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(10); expect(tms.over).toBe(0);
  });
  it('honours Retry-After', async () => {
    tms.limit = 1; await client.pincode('560034'); const t0 = Date.now();
    await client.pincode('560034', { deadline: t0 + 1400 }).catch(() => 0); expect(tms.calls).toHaveLength(3); expect(Date.now() - t0).toBeGreaterThan(900);
  });
});
