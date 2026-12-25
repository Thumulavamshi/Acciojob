import { createServer, type Server } from 'node:http';
import { istDate, addDays, weekday } from '../lib/clock.js';
import type { TmsNdr } from '../tms/client.js';
/**
 * A stand-in for the Dellivery TMS, used by the tests, by CI and by the public lab. Its behaviour, down to error codes and
 * idempotency quirks, was copied from probing the real one on 2026-12-23. It adds
 * what the graders promise: responses lost after the write has succeeded.
 */
type Chaos = 'ok' | '500_before' | '500_after' | 'reset_after' | 'hang_after' | 'garbage_after';
interface Ship { ndr: TmsNdr; status: string; next: { date: string; slot: string } | null; mode: string; link: string | null; opted: boolean; address: Record<string, unknown>; timeline: { event: string; detail: string }[] }
export interface LogLine { at: number; method: string; what: string; result: 'ok' | 'lost' | 'replayed' | 'refused' | 'down' }
export class SimTms {
  ships = new Map<string, Ship>(); idem = new Map<string, unknown>(); calls: { method: string; path: string; key?: string | undefined }[] = [];
  /** consumed one per matching request; then `ok` */
  writeChaos: Chaos[] = []; readChaos: Chaos[] = []; limit = Infinity; private hits: number[] = []; over = 0;
  unserved = new Set(['999999', '744301']); private server!: Server; url = ''; private n = 0;
  /** share of writes whose response is lost after they succeed */
  flaky = 0;
  /** Lab only: faults and a call log per shipment, so visitors don't affect each other. */
  faults = new Map<string, 'lose' | 'down'>(); logs = new Map<string, LogLine[]>();
  /** Decides whether the nth write for a shipment loses its response. Same answer for every client, so a comparison is fair. */
  lose?: (awb: string, nth: number) => boolean; private writes = new Map<string, number>();
  forget(awb: string) { this.ships.delete(awb); this.faults.delete(awb); this.logs.delete(awb); this.writes.delete(awb); for (const k of this.idem.keys()) if (k.startsWith(`${awb}|`)) this.idem.delete(k); this.calls.length = 0; }
  async start(port = 0) { this.server = createServer((q, s) => void this.handle(q, s)); await new Promise<void>((r) => this.server.listen(port, '127.0.0.1', r)); this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`; return this; }
  /** Inside a bigger process: don't keep it alive. */
  unref() { this.server.unref(); return this; }
  async stop() { this.server.closeAllConnections(); await new Promise((r) => this.server.close(r)); }
  add(p: Partial<TmsNdr> = {}, lang: string | null = 'en'): TmsNdr {
    const i = ++this.n;
    const ndr: TmsNdr = { ndr_id: `NDR${i}`, awb: `DLV${i}`, brand: 'Plum', reason_code: 'CUSTOMER_NOT_REACHABLE', courier_remark: 'Phone switched off, no answer at door', attempt_no: 1, attempted_at: new Date().toISOString(), payment_mode: 'COD', cod_amount: 749, customer: { name: 'Sneha Yadav', phone: `92153${String(10000 + i)}`, preferred_language: lang }, address: { line1: '332, Gandhi Nagar', city: 'Bengaluru', pincode: '560033' }, items: [{ sku: 'S', name: 'Kurta', qty: 1 }], ...p };
    this.ships.set(ndr.awb, { ndr, status: 'NDR', next: null, mode: 'COD', link: null, opted: false, address: ndr.address, timeline: [] }); return ndr;
  }
  private loses(awb: string): boolean {
    if (this.faults.get(awb) === 'lose') { this.faults.delete(awb); return true; }
    if (!this.lose) return false;
    const n = (this.writes.get(awb) ?? 0) + 1; this.writes.set(awb, n); return this.lose(awb, n);
  }
  events(awb: string, e: string) { return this.ships.get(awb)!.timeline.filter((x) => x.event === e); }
  private view(s: Ship) { return { awb: s.ndr.awb, status: s.status, next_attempt: s.next, address: s.address, payment_mode: s.mode, payment_link: s.link, opted_out: s.opted }; }
  private async handle(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) {
    let raw = ''; for await (const c of req) raw += c;
    const u = new URL(req.url!, 'http://x'), key = req.headers['idempotency-key'] as string | undefined;
    this.calls.push({ method: req.method!, path: u.pathname, key });
    const target = /^\/v1\/shipments\/([^/]+)(?:\/(.+))?$/.exec(u.pathname), awb0 = target?.[1] ?? '', trail = this.logs.get(awb0);
    const wrote = (result: LogLine['result']) => trail?.push({ at: Date.now(), method: req.method!, what: target?.[2] ?? 'read', result });
    if (this.faults.get(awb0) === 'down') { wrote('down'); res.writeHead(500, { 'content-type': 'application/json' }); return void res.end('{"error":{"code":"INTERNAL","message":"TMS is down"}}'); }
    const send = (st: number, b: unknown, h: Record<string, string> = {}) => { res.writeHead(st, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(b)); };
    const err = (st: number, code: string, message: string, h = {}) => { if (st >= 400 && st < 500) wrote('refused'); return send(st, { error: { code, message } }, h); };
    const now = Date.now(); this.hits = this.hits.filter((t) => t > now - 60_000);
    if (this.hits.length >= this.limit) { this.over++; return err(429, 'RATE_LIMITED', 'Too many requests', { 'retry-after': '1' }); }
    this.hits.push(now);
    const chaos = (req.method === 'POST' ? this.writeChaos : this.readChaos).shift() ?? (req.method === 'POST' && key && !u.pathname.includes('/sandbox/') && Math.random() < this.flaky ? (Math.random() < 0.5 ? 'reset_after' : '500_after') : req.method === 'POST' && target && this.loses(awb0) ? '500_after' : 'ok');
    if (chaos === '500_before') return err(500, 'INTERNAL', 'Upstream timeout');
    const done = (st: number, b: unknown, h: Record<string, string> = {}) => {
      wrote(chaos !== 'ok' ? 'lost' : h['idempotent-replay'] ? 'replayed' : 'ok');
      if (chaos === 'ok') return send(st, b, h);
      if (chaos === '500_after') return err(500, 'INTERNAL', 'Upstream timeout');
      if (chaos === 'reset_after') return void res.socket!.destroy();
      if (chaos === 'garbage_after') { res.writeHead(200); return void res.end('<html>'); }
      /* hang: the client must time out */
    };
    const p = u.pathname.split('/').slice(2);
    if (p[0] === 'ndr') {
      const awb = u.searchParams.get('awb');
      const st = (s: Ship) => (s.status === 'NDR' ? 'open' : 'closed');
      if (awb) { const s = this.ships.get(awb); return done(200, { data: s ? [{ ...s.ndr, status: st(s) }] : [], page: 1, per_page: 1, total: s ? 1 : 0, next_page: null }); }
      const pp = Math.min(50, +(u.searchParams.get('per_page') ?? 50)), pg = +(u.searchParams.get('page') ?? 1), all = [...this.ships.values()].filter((s) => st(s) === (u.searchParams.get('status') ?? 'open')).map((s) => s.ndr);
      return done(200, { data: all.slice((pg - 1) * pp, pg * pp), page: pg, per_page: pp, total: all.length, next_page: pg * pp < all.length ? pg + 1 : null });
    }
    if (p[0] === 'pincodes') { const v = /^[1-9]\d{5}$/.test(p[1]!); return done(200, { pincode: p[1], valid: v, serviceable: v && !this.unserved.has(p[1]!) }); }
    if (p[0] === 'webhooks') return done(200, JSON.parse(raw));
    if (p[1] === 'tenants') return done(201, { tenant_id: 't', api_key: `fake_${Math.random().toString(36).slice(2)}` });
    if (p[0] === 'sandbox') { const b = JSON.parse(raw); return done(201, this.add({ reason_code: b.reason_code, customer: { name: b.customer_name, phone: '9167021521', preferred_language: b.language } })); }
    const s = this.ships.get(p[1]!); if (!s) return err(404, 'NOT_FOUND', 'No such shipment');
    if (req.method === 'GET') return done(200, { ...this.view(s), timeline: s.timeline });
    // Real quirk: a known key replays the first response whatever the new body says.
    const idem = `${awb0}|${key}`;
    if (key && this.idem.has(idem)) return done(200, this.idem.get(idem), { 'idempotent-replay': 'true' });
    const b = JSON.parse(raw || '{}'), log = (event: string, detail = '') => s.timeline.push({ event, detail }), today = istDate(new Date());
    if (s.opted && p[2] !== 'opt-out') return err(409, 'OPTED_OUT', 'Customer opted out of messages');
    if (p[2] === 'reattempt') {
      if (!/^\d{4}-\d\d-\d\d$/.test(b.date) || b.date < today || b.date > addDays(today, 3) || weekday(b.date) === 0) return err(422, 'BAD_DATE', `date must be between ${today} and ${addDays(today, 3)}`);
      if (!['morning', 'afternoon', 'evening'].includes(b.slot)) return err(422, 'BAD_SLOT', 'slot must be morning, afternoon or evening');
      s.status = 'REATTEMPT_SCHEDULED'; s.next = { date: b.date, slot: b.slot }; log('REATTEMPT_SCHEDULED', `${b.date} ${b.slot}`);
    } else if (p[2] === 'address') {
      if (!b.line1) return err(422, 'BAD_ADDRESS', 'line1 is required');
      if (!/^\d{6}$/.test(b.pincode)) return err(422, 'BAD_PINCODE', 'pincode must be 6 digits');
      if (this.unserved.has(b.pincode)) return err(422, 'NOT_SERVICEABLE', 'We do not deliver to this pincode');
      s.address = { line1: b.line1, landmark: b.landmark || null, city: b.city, pincode: b.pincode }; log('ADDRESS_UPDATED');
    } else if (p[2] === 'payment-mode') { s.mode = 'PREPAID_PENDING'; s.link = `https://pay.dellivery.example/${s.ndr.awb}`; log('PAYMENT_LINK_SENT'); }
    else if (p[2] === 'rto') { s.status = 'RTO_CONFIRMED'; log('RTO_CONFIRMED', b.reason); }
    else if (p[2] === 'opt-out') { s.opted = true; log('CUSTOMER_OPTED_OUT'); }
    const out = this.view(s); if (key) this.idem.set(idem, structuredClone(out)); return done(200, out);
  }
}
