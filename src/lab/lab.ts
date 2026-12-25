import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Slot } from '../agent/types.js';
import { modelView } from '../agent/understand.js';
import type { Config } from '../config.js';
import { Bus } from '../core/bus.js';
import { Conflict, Conversations, NotFound } from '../core/conversations.js';
import { Tenants } from '../core/tenants.js';
import { migrate, openDb, type Db } from '../db/client.js';
import { MIGRATIONS } from '../db/schema.js';
import { addDays, istDate, sleep, weekday, type Clock } from '../lib/clock.js';
import { Secrets } from '../lib/crypto.js';
import { stableHash } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import { WriteBack } from '../tms/writeback.js';
import { SimTms, type LogLine } from './simTms.js';

/**
 * A public, see-through copy of the product. The agent, outbox and TMS client are
 * the real ones; only the TMS is simulated, so a visitor can break it on purpose.
 * It has its own tables and no outside AI, so it can't touch the pilot's data,
 * its TMS rate limit or its AI quota.
 */
const REASONS = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY'] as const;
const MAX_SESSIONS = 150, MAX_MESSAGES = 40, TTL = 30 * 60_000;
const NAMES = { en: ['Asha Menon', 'Bengaluru', '560038'], hinglish: ['Rohit Sharma', 'New Delhi', '110092'], hi: ['Sunita Devi', 'Lucknow', '226010'], ta: ['Karthik Raja', 'Chennai', '600042'] } as const;

interface Session { conv: string; awb: string; at: number; sent: number; seen: { text: string; view: ReturnType<typeof modelView> }[] }
interface Rig { db: Db; tms: SimTms; convs: Conversations; tenants: Tenants; tenant: string }
export interface RaceSide { asked: number; doubled: number; missing: number; requests: number }

export class Lab {
  private sessions = new Map<string, Session>();
  private rig?: Promise<Rig> | undefined;
  private timer?: ReturnType<typeof setInterval>;
  private racing = false;
  constructor(private cfg: Config, private clock: Clock) {}

  /** Built on the first visit, so an unused lab costs nothing. */
  private ready(): Promise<Rig> {
    this.rig ??= this.build().catch((e) => { this.rig = undefined; throw e; });
    return this.rig;
  }
  private async build(): Promise<Rig> {
    const db = await openDb(this.cfg.DATABASE_URL ? { url: this.cfg.DATABASE_URL, schema: 'ndr_lab' } : {});
    await migrate(db, MIGRATIONS);
    // Sessions live in memory, so whatever an earlier process left behind is unreachable.
    await wipe(db, (await db.query<{ awb: string }>(`SELECT awb FROM ndrs WHERE first_seen_at < now() - interval '1 hour'`)).map((r) => r.awb));
    const tms = (await new SimTms().start()).unref();
    const cfg: Config = { ...this.cfg, TMS_BASE_URL: tms.url, TMS_RATE_LIMIT_PER_MIN: 100_000 };
    const tenants = new Tenants(db, cfg, new Secrets(cfg.APP_SECRET ?? 'lab-only-secret-value'), { baseBackoffMs: 250, attemptTimeoutMs: 4_000 });
    const tenant = await tenants.ensure(`lab-${randomBytes(9).toString('hex')}`, 'eval', 'eval');
    const convs = new Conversations(db, cfg, tenants, new Bus(), undefined, this.clock);
    this.timer = setInterval(() => { void this.tick(db, tms, convs).catch((e) => logger.warn({ err: e }, 'lab tick failed')); }, 1_500);
    this.timer.unref();
    return { db, tms, convs, tenants, tenant };
  }
  private async tick(db: Db, tms: SimTms, convs: Conversations): Promise<void> {
    if (!this.sessions.size) return;
    // Visitors shouldn't wait out a five-minute backoff to see the recovery.
    await db.query(`UPDATE write_ops SET next_try_at = LEAST(next_try_at, now() + interval '3 seconds') WHERE status='pending'`);
    await convs.writeBack.drain(5);
    for (const [id, s] of this.sessions) if (s.at < Date.now() - TTL) await this.drop(db, tms, id, s);
  }
  private async drop(db: Db, tms: SimTms, id: string, s: Session): Promise<void> {
    this.sessions.delete(id); tms.forget(s.awb); await wipe(db, [s.awb]);
  }
  async close(): Promise<void> { clearInterval(this.timer); const r = await this.rig?.catch(() => undefined); if (r) { await r.tms.stop(); await r.db.close(); } }

  private get(id: string): Session { const s = this.sessions.get(id); if (!s) throw new NotFound('This demo chat has expired. Start a new one'); return s; }

  async start(reason: (typeof REASONS)[number], lang: keyof typeof NAMES): Promise<{ id: string }> {
    const { db, tms, convs, tenant } = await this.ready();
    if (this.sessions.size >= MAX_SESSIONS) { const [id, s] = [...this.sessions].sort((a, b) => a[1].at - b[1].at)[0]!; await this.drop(db, tms, id, s); }
    const [name, city, pincode] = NAMES[lang], n = randomBytes(5).toString('hex').toUpperCase();
    const ndr = tms.add({ awb: `LAB${n}`, ndr_id: `LAB-${n}`, reason_code: reason, brand: 'Plum', customer: { name, phone: '9000000000', preferred_language: lang }, address: { line1: '14, Lake View Road', city, pincode } }, lang);
    tms.logs.set(ndr.awb, []);
    await convs.upsertNdr(tenant, ndr, 'test');
    const { conv } = await convs.start(tenant, ndr.ndr_id, 'eval');
    const id = randomBytes(12).toString('base64url');
    this.sessions.set(id, { conv: conv.id, awb: ndr.awb, at: Date.now(), sent: 0, seen: [] });
    return { id };
  }

  async say(id: string, text: string): Promise<void> {
    const s = this.get(id), { convs } = await this.ready();
    if (++s.sent > MAX_MESSAGES) throw new Conflict('That is a long chat for a demo. Start a new one');
    s.at = Date.now();
    const { conv, ndr } = await convs.load(s.conv);
    if (conv.status !== 'opted_out') s.seen.push({ text, view: modelView({ text, state: conv.state, today: istDate(this.clock.now()), pii: { name: ndr.customer_name, address: ndr.line1 } }) });
    await convs.receive(s.conv, text, { budgetMs: 6_000 });
  }
  async fault(id: string, kind: 'lose' | 'down' | 'none'): Promise<void> {
    const s = this.get(id), { tms } = await this.ready();
    if (kind === 'none') tms.faults.delete(s.awb); else tms.faults.set(s.awb, kind);
  }

  async view(id: string) {
    const s = this.get(id), { db, tms, convs } = await this.ready();
    const { conv } = await convs.load(s.conv), ship = tms.ships.get(s.awb)!;
    const [messages, timeline, writes] = await Promise.all([
      db.query<{ id: number; sender: string; text: string; created_at: string }>('SELECT id, sender, text, created_at FROM messages WHERE conversation_id=$1 ORDER BY id', [s.conv]),
      db.query<{ type: string; actor: string; detail: Record<string, unknown> }>(`SELECT type, actor, detail FROM timeline WHERE awb=$1 ORDER BY id`, [s.awb]),
      db.query<{ type: string; status: string; attempts: number; payload: unknown; idem_key: string }>('SELECT type, status, attempts, payload, idem_key FROM write_ops WHERE awb=$1 ORDER BY created_at', [s.awb])]);
    return {
      status: conv.status, messages, writes, seen: s.seen, understood: timeline.filter((t) => t.type === 'understood').map((t) => t.detail), timeline,
      fault: tms.faults.get(s.awb) ?? 'none', log: (tms.logs.get(s.awb) ?? []).slice(-14) as LogLine[],
      tms: { status: ship.status, next: ship.next, address: ship.address, payment: ship.mode, optedOut: ship.opted, bookings: tms.events(s.awb, 'REATTEMPT_SCHEDULED').length },
    };
  }

  /**
   * Books the same shipments twice over: once with a client that simply retries,
   * once with ours. The same responses are lost for both.
   */
  async race(n: number): Promise<{ lost_percent: number; simple: RaceSide; ours: RaceSide }> {
    if (this.racing) throw new Conflict('Someone else is running this right now. Try again in a few seconds');
    this.racing = true;
    const { db, tms, tenants, tenant } = await this.ready(), run = randomBytes(4).toString('hex');
    const awbs = (side: string) => Array.from({ length: n }, (_, i) => `RACE${run}${side}${i}`), a = awbs('a'), b = awbs('b');
    // Keyed by position, not AWB, so shipment 7 loses the same responses on both sides.
    const seed = run, share = 0.3;
    try {
      tms.lose = (awb, nth) => { const m = /^RACE\w{8}[ab](\d+)$/.exec(awb); return !!m && nth <= 3 && parseInt(stableHash(`${seed}:${m[1]}:${nth}`).slice(0, 6), 16) / 0xffffff < share; };
      for (const awb of [...a, ...b]) { tms.add({ awb, ndr_id: awb }); tms.logs.set(awb, []); }
      let day = addDays(istDate(this.clock.now()), 1); if (weekday(day) === 0) day = addDays(day, 1);
      const slot: Slot = 'evening';
      await inGroups(a, 10, async (awb) => {
        for (let i = 0; i < 5; i++) {
          const r = await fetch(`${tms.url}/v1/shipments/${awb}/reattempt`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer x' }, body: JSON.stringify({ date: day, slot }) }).catch(() => null);
          await r?.arrayBuffer().catch(() => null);
          if (r?.ok) return;
          await sleep(20);
        }
      });
      const ours = new WriteBack(db, (t) => tenants.client(t));
      await inGroups(b, 10, async (awb) => { await ours.submit({ tenantId: tenant, ndrId: awb, awb }, { type: 'reattempt', date: day, slot }, 15_000); });
      const count = (xs: string[]): RaceSide => { const k = xs.map((x) => tms.events(x, 'REATTEMPT_SCHEDULED').length); return { asked: xs.length, doubled: k.filter((x) => x > 1).length, missing: k.filter((x) => x === 0).length, requests: xs.reduce((t, x) => t + tms.logs.get(x)!.length, 0) }; };
      return { lost_percent: share * 100, simple: count(a), ours: count(b) };
    } finally {
      delete tms.lose; for (const x of [...a, ...b]) tms.forget(x);
      await wipe(db, b).catch(() => undefined); this.racing = false;
    }
  }
}

async function wipe(db: Db, awbs: string[]): Promise<void> {
  await db.query('DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE awb = ANY($1))', [awbs]);
  for (const t of ['conversations', 'write_ops', 'timeline', 'opt_outs', 'ndrs']) await db.query(`DELETE FROM ${t} WHERE awb = ANY($1)`, [awbs]);
}
async function inGroups<T>(xs: T[], size: number, f: (x: T) => Promise<unknown>): Promise<void> { for (let i = 0; i < xs.length; i += size) await Promise.all(xs.slice(i, i + size).map(f)); }

export function labRoutes(http: FastifyInstance, lab: Lab): void {
  type Id = { Params: { id: string } };
  const hits = new Map<string, number[]>();
  const limit = (ip: string, kind: string, max: number) => {
    if (hits.size > 5_000) hits.clear();
    const k = `${kind}:${ip}`, now = Date.now(), recent = (hits.get(k) ?? []).filter((t) => t > now - 600_000);
    if (recent.length >= max) throw new Conflict('That is a lot of demos in ten minutes. Please wait a little');
    hits.set(k, [...recent, now]);
  };
  http.post('/api/lab/sessions', async (req) => { const b = z.object({ reason: z.enum(REASONS), lang: z.enum(['en', 'hinglish', 'hi', 'ta']) }).parse(req.body); limit(req.ip, 'start', 40); return lab.start(b.reason, b.lang); });
  http.get<Id>('/api/lab/sessions/:id', async (req) => lab.view(req.params.id));
  http.post<Id>('/api/lab/sessions/:id/messages', async (req) => { await lab.say(req.params.id, z.object({ text: z.string().trim().min(1).max(500) }).parse(req.body).text); return lab.view(req.params.id); });
  http.post<Id>('/api/lab/sessions/:id/fault', async (req) => { await lab.fault(req.params.id, z.object({ kind: z.enum(['lose', 'down', 'none']) }).parse(req.body).kind); return lab.view(req.params.id); });
  http.post('/api/lab/race', async (req) => { limit(req.ip, 'race', 20); return lab.race(100); });
}
