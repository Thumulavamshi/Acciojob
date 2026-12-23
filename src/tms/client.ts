import { randomUUID } from 'node:crypto';
import { backoffMs } from '../lib/backoff.js';
import { sleep } from '../lib/clock.js';
import { stableHash } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import { RateLimiter, type Priority } from '../lib/rateLimiter.js';
import type { WriteOp } from '../agent/types.js';

export interface TmsNdr {
  ndr_id: string; awb: string; brand: string; reason_code: string; courier_remark?: string | null; attempt_no?: number; attempted_at: string;
  payment_mode?: string; cod_amount?: number; customer: { name?: string; phone?: string; preferred_language?: string | null };
  address: { line1?: string; landmark?: string | null; city?: string; pincode?: string }; items?: { sku?: string; name?: string; qty?: number }[]; status?: string;
}
export interface TmsShipment {
  awb: string; status: string; payment_mode?: string; payment_link?: string | null; next_attempt: { date: string; slot: string } | null; opted_out: boolean;
  address?: { line1?: string; landmark?: string | null; city?: string; pincode?: string }; timeline?: { at: string; event: string; detail?: string }[];
}
export interface NdrPage { data: TmsNdr[]; page: number; per_page: number; total: number; next_page: number | null }

export class TmsError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly retryable: boolean) { super(message); this.name = 'TmsError'; }
}
export interface CallOpts { priority?: Priority; deadline?: number; signal?: AbortSignal }

/** One limiter per API key for the whole process: the TMS counts per key, not per client object. */
const limiters = new Map<string, RateLimiter>();
export const resetLimiters = () => limiters.clear();
export function limiterFor(key: string, perMin: number): RateLimiter {
  const id = stableHash(key);
  let l = limiters.get(id);
  if (!l) limiters.set(id, (l = new RateLimiter(perMin, 60_000, Math.max(4, Math.floor(perMin / 4)))));
  return l;
}

export interface TmsClientOpts { baseUrl: string; apiKey: string; perMin?: number; attemptTimeoutMs?: number; fetchImpl?: typeof fetch; limiter?: RateLimiter; baseBackoffMs?: number }

export class TmsClient {
  readonly limiter: RateLimiter;
  private f: typeof fetch;
  constructor(private o: TmsClientOpts) {
    this.limiter = o.limiter ?? limiterFor(o.apiKey, o.perMin ?? 28);
    this.f = o.fetchImpl ?? fetch;
  }

  /**
   * Retries network errors, timeouts, 5xx and 429 until the deadline. Safe for
   * writes only because every write carries an Idempotency-Key that stays the
   * same across attempts.
   */
  private async call<T>(method: 'GET' | 'POST', path: string, body: unknown, headers: Record<string, string>, opts: CallOpts): Promise<{ body: T; replayed: boolean }> {
    const deadline = opts.deadline ?? Date.now() + 60_000;
    const corr = randomUUID().slice(0, 8);
    let last: TmsError = new TmsError('Deadline passed before the first attempt', 0, 'DEADLINE', true);
    for (let attempt = 0; ; attempt++) {
      if (Date.now() >= deadline) throw last;
      if (!(await this.waitForTurn(opts.priority ?? 'high', deadline))) throw attempt ? last : new TmsError('Rate limit budget exhausted', 429, 'LOCAL_RATE_LIMIT', true);
      const started = Date.now();
      try {
        const res = await this.f(this.o.baseUrl + path, {
          method, headers: { authorization: `Bearer ${this.o.apiKey}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(Math.max(250, Math.min(this.o.attemptTimeoutMs ?? 8_000, deadline - Date.now()))),
        });
        const text = await res.text();
        let json: unknown;
        try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
        logger.debug({ corr, method, path: path.replace(/\?.*/, ''), status: res.status, ms: Date.now() - started, attempt }, 'tms call');
        if (res.ok) {
          // A 200 with an unreadable body is a lost response, not a success.
          if (json === undefined || json === null) throw new TmsError('Unreadable response body', res.status, 'BAD_BODY', true);
          return { body: json as T, replayed: res.headers.get('idempotent-replay') === 'true' };
        }
        const err = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
        last = new TmsError(err?.message ?? `HTTP ${res.status}`, res.status, err?.code ?? 'HTTP_ERROR', res.status >= 500 || res.status === 429 || res.status === 408);
        if (res.status === 429) { this.limiter.pause(Math.min(60, Math.max(1, Number(res.headers.get('retry-after')) || 5)) * 1000); continue; }
      } catch (e) {
        last = e instanceof TmsError ? e : new TmsError(e instanceof Error ? e.message : 'network error', 0, 'NETWORK', true);
      }
      if (!last.retryable) throw last;
      const wait = backoffMs(attempt, this.o.baseBackoffMs ?? 300);
      if (Date.now() + wait >= deadline) throw last;
      await sleep(wait);
    }
  }

  /** False if our own rate budget can't free up before the deadline. */
  private async waitForTurn(priority: Priority, deadline: number): Promise<boolean> {
    let expired = false;
    let timer: NodeJS.Timeout | undefined;
    const turn = this.limiter.acquire(priority, () => expired).then(() => true);
    const late = new Promise<false>((r) => { timer = setTimeout(() => { expired = true; r(false); }, Math.max(0, deadline - Date.now())); });
    const ok = await Promise.race([turn, late]);
    clearTimeout(timer);
    return ok;
  }

  async listNdr(page: number, opts: CallOpts & { status?: 'open' | 'closed'; perPage?: number } = {}): Promise<NdrPage> {
    return (await this.call<NdrPage>('GET', `/v1/ndr?status=${opts.status ?? 'open'}&page=${page}&per_page=${opts.perPage ?? 50}`, undefined, {}, opts)).body;
  }
  async findNdr(awb: string, opts: CallOpts = {}): Promise<TmsNdr | undefined> {
    return (await this.call<NdrPage>('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`, undefined, {}, opts)).body.data[0];
  }
  async shipment(awb: string, opts: CallOpts = {}): Promise<TmsShipment> {
    return (await this.call<TmsShipment>('GET', `/v1/shipments/${encodeURIComponent(awb)}`, undefined, {}, opts)).body;
  }
  async pincode(pin: string, opts: CallOpts = {}): Promise<{ valid: boolean; serviceable: boolean; city?: string }> {
    return (await this.call<{ valid: boolean; serviceable: boolean; city?: string }>('GET', `/v1/pincodes/${encodeURIComponent(pin)}`, undefined, {}, opts)).body;
  }
  async registerWebhook(url: string): Promise<void> { await this.call('POST', '/v1/webhooks', { url }, {}, { priority: 'low' }); }
  async createTestNdr(b: { reason_code: string; language: string; customer_name: string }): Promise<TmsNdr> {
    return (await this.call<TmsNdr>('POST', '/v1/sandbox/ndr', b, { 'idempotency-key': randomUUID() }, {})).body;
  }

  async write(awb: string, op: WriteOp, idempotencyKey: string, opts: CallOpts = {}): Promise<{ shipment: TmsShipment; replayed: boolean }> {
    const { path, body } = toRequest(op);
    const r = await this.call<TmsShipment>('POST', `/v1/shipments/${encodeURIComponent(awb)}/${path}`, body, { 'idempotency-key': idempotencyKey }, opts);
    // The TMS replays the first response for a key even if the body differs, so a 200
    // alone proves nothing. Check that the state it reports is the one we asked for.
    if (!reflects(r.body, op)) throw new TmsError(`TMS state does not match the requested ${op.type}`, 200, 'STATE_MISMATCH', false);
    return { shipment: r.body, replayed: r.replayed };
  }
}

export function toRequest(op: WriteOp): { path: string; body: unknown } {
  switch (op.type) {
    case 'reattempt': return { path: 'reattempt', body: { date: op.date, slot: op.slot, ...(op.note ? { note: op.note } : {}) } };
    case 'address': return { path: 'address', body: { line1: op.address.line1, landmark: op.address.landmark, city: op.address.city, pincode: op.address.pincode } };
    case 'prepaid': return { path: 'payment-mode', body: { mode: 'prepaid' } };
    case 'rto': return { path: 'rto', body: { reason: op.reason } };
    case 'opt_out': return { path: 'opt-out', body: {} };
  }
}

/** Does the shipment already show the effect of this op? */
export function reflects(s: TmsShipment, op: WriteOp): boolean {
  switch (op.type) {
    case 'reattempt': return s.status === 'REATTEMPT_SCHEDULED' && s.next_attempt?.date === op.date && s.next_attempt?.slot === op.slot;
    case 'address': return s.address?.line1 === op.address.line1 && s.address?.pincode === op.address.pincode && (s.address?.landmark ?? '') === op.address.landmark;
    case 'prepaid': return /^PREPAID/i.test(s.payment_mode ?? '');
    case 'rto': return /^RTO/i.test(s.status);
    case 'opt_out': return s.opted_out === true;
  }
}
