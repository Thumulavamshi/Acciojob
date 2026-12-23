import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { istHour, systemClock, type Clock } from '../lib/clock.js';
import { newId } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import type { TmsNdr } from '../tms/client.js';
import type { Conversations } from './conversations.js';
import type { Tenants } from './tenants.js';

const SWEEP_EVERY_MS = 30 * 60_000;

/**
 * Background work for the pilot tenant: polling, outreach, reminders, retries.
 * Only the process holding the lease runs it, so a rolling deploy with two live
 * instances can't send a reminder twice.
 */
export class Worker {
  private timers: NodeJS.Timeout[] = [];
  private busy = new Set<string>();
  private me = newId('w');
  private leader = false;
  private stopped = false;
  readonly status = { lastPollAt: null as string | null, lastFullSweepAt: null as string | null, openInTms: null as number | null, lastError: null as string | null };

  constructor(private db: Db, private cfg: Config, private tenants: Tenants, private convs: Conversations, readonly tenantId: string | undefined, private clock: Clock = systemClock) {}

  start(): void {
    const every = (name: string, sec: number, fn: () => Promise<unknown>, leaderOnly = true) => {
      const run = async () => {
        if (this.stopped || this.busy.has(name) || (leaderOnly && !this.leader)) return;
        this.busy.add(name);
        try { await fn(); if (this.status.lastError?.startsWith(name)) this.status.lastError = null; } catch (e) { this.status.lastError = `${name}: ${e instanceof Error ? e.message : 'failed'}`; logger.error({ job: name, err: e }, 'job failed'); }
        finally { this.busy.delete(name); }
      };
      this.timers.push(setInterval(() => void run(), sec * 1000));
      return run;
    };
    const lead = every('lease', 10, () => this.renewLease(), false);
    const jobs = [every('outbox', 3, () => this.convs.writeBack.drain())];
    jobs.push(every('nudges', 20, () => this.convs.nudgeDue()));
    if (this.tenantId) {
      jobs.push(every('poll', this.cfg.POLL_SECONDS, () => this.poll()));
      jobs.push(every('outreach', 15, () => this.outreach()));
    }
    void lead().then(() => Promise.all(jobs.map((j) => j())));
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    for (let i = 0; i < 100 && this.busy.size; i++) await new Promise((r) => setTimeout(r, 100));
    await this.db.query(`DELETE FROM kv WHERE key='worker_lease' AND value->>'owner'=$1`, [this.me]).catch(() => undefined);
  }
  private async renewLease(): Promise<void> {
    const r = await this.db.query(
      `INSERT INTO kv(key, value) VALUES ('worker_lease', jsonb_build_object('owner', $1::text)) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()
       WHERE kv.value->>'owner' = $1 OR kv.updated_at < now() - interval '30 seconds' RETURNING key`, [this.me]);
    this.leader = r.length > 0;
  }

  /**
   * New NDRs are appended to the end of the open list, so every tick reads the
   * last page first. A full sweep then walks from the last page to the first:
   * rows only shift towards page 1 when others close, so walking backwards can
   * repeat a row but never miss one. The sweep saves its place after each page
   * and stops when the rate budget gets low, so it never starves customers and
   * an interruption or restart costs nothing.
   */
  async poll(full = false): Promise<number> {
    const t = this.tenantId!, tms = await this.tenants.client(t), low = { priority: 'low' as const }, key = `poll:${t}`;
    const st = (await this.db.query<{ value: { tail: number; cursor: number; sweptAt: string | null } }>('SELECT value FROM kv WHERE key=$1', [key]))[0]?.value ?? { tail: 1, cursor: 0, sweptAt: null };
    const save = () => this.db.query('INSERT INTO kv(key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [key, JSON.stringify(st)]);
    let fresh = 0;
    const take = async (rows: TmsNdr[]) => { for (const n of rows) if (await this.convs.upsertNdr(t, { ...n, status: 'open' }, 'poll')) fresh++; };

    let p = await tms.listNdr(st.tail, low);
    const last = Math.max(1, Math.ceil(p.total / p.per_page));
    if (st.tail !== last) p = await tms.listNdr(last, low);
    await take(p.data);
    // The tail page may have just rolled over; read the one before it too.
    if (last > 1 && p.data.length < 5) await take((await tms.listNdr(last - 1, low)).data);
    st.tail = last;
    this.status.openInTms = p.total;
    this.status.lastPollAt = new Date().toISOString();

    const stale = !st.sweptAt || Date.now() - Date.parse(st.sweptAt) > SWEEP_EVERY_MS;
    if (st.cursor < 1 && (full || stale)) st.cursor = last;
    await save();
    while (st.cursor >= 1 && !this.stopped && (full || tms.limiter.available() > tms.limiter.limit / 2)) {
      await take((await tms.listNdr(st.cursor, low)).data);
      st.cursor--;
      if (st.cursor < 1) { st.sweptAt = new Date().toISOString(); this.status.lastFullSweepAt = st.sweptAt; }
      await save();
    }
    if (fresh) logger.info({ fresh }, 'ndr events ingested');
    return fresh;
  }

  /** The webhook only says "look at this AWB"; the data always comes from the TMS itself. */
  async onWebhook(awb: string): Promise<void> {
    const n = await (await this.tenants.client(this.tenantId!)).findNdr(awb, { deadline: Date.now() + 60_000 });
    if (n && n.status !== 'closed') { await this.convs.upsertNdr(this.tenantId!, n, 'webhook'); await this.outreach(5); }
  }

  async outreachMode(): Promise<'auto' | 'manual'> {
    return (await this.db.query<{ value: { mode: 'auto' | 'manual' } }>(`SELECT value FROM kv WHERE key='outreach'`))[0]?.value.mode ?? this.cfg.OUTREACH_MODE;
  }
  /** Freshest failures first: the promise is contact within 30 minutes. */
  async outreach(max = Math.max(1, Math.round(this.cfg.OUTREACH_PER_MIN / 4))): Promise<number> {
    if ((await this.outreachMode()) !== 'auto') return 0;
    const now = this.clock.now(), h = istHour(now);
    if (h < this.cfg.QUIET_BEFORE_HOUR || h >= this.cfg.QUIET_AFTER_HOUR) return 0;
    const due = await this.db.query<{ ndr_id: string }>(
      `SELECT n.ndr_id FROM ndrs n WHERE n.tenant_id=$1 AND n.tms_status='open' AND n.attempted_at > $2 AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant_id=n.tenant_id AND c.ndr_id=n.ndr_id AND c.channel='web')
       ORDER BY n.attempted_at DESC LIMIT $3`, [this.tenantId, new Date(now.getTime() - this.cfg.OUTREACH_MAX_AGE_HOURS * 3600_000), max]);
    for (const d of due) await this.convs.start(this.tenantId!, d.ndr_id, 'web');
    return due.length;
  }
}
