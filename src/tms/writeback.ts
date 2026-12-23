import type { Db } from '../db/client.js';
import type { WriteOp, WriteResult } from '../agent/types.js';
import { addTimeline } from '../core/timeline.js';
import { backoffMs } from '../lib/backoff.js';
import { newId, stableHash } from '../lib/ids.js';
import { KeyedMutex } from '../lib/keyedMutex.js';
import { logger } from '../lib/logger.js';
import { reflects, TmsError, type TmsClient } from './client.js';

export interface WriteTarget { tenantId: string; ndrId: string; awb: string; conversationId?: string | null; actor?: 'agent' | 'ops' }
interface Row { id: string; tenant_id: string; ndr_id: string; awb: string; conversation_id: string | null; type: string; payload: WriteOp; idem_key: string; status: string; attempts: number; announce: boolean; depends_on: string | null; http_status: number | null; error_code: string | null; error: string | null; actor: string }
export interface Settled { row: { tenantId: string; conversationId: string | null; awb: string; announce: boolean }; op: WriteOp; ok: boolean; paymentLink?: string | undefined }
export type SubmitResult = WriteResult & { id: string }

const LEASE_MS = 90_000;
/** After this long the desk is told, though retries continue. */
const GIVE_UP_ATTEMPTS = 12;

/**
 * Transactional outbox for TMS writes. The intent is stored before the first
 * HTTP call, so a crash or lost response can't lose or repeat a write:
 *
 *  1. idem_key = NDR + op + payload hash. Any retry, from any process, is the same write.
 *     (Payload is part of the key because the TMS replays the old result for a reused key.)
 *  2. A partial unique index allows one live re-attempt per NDR, whatever its date.
 *     The TMS doesn't enforce this: a second key books the courier twice.
 *  3. Before each re-attempt or RTO call we read the shipment, in case the
 *     desk or another vendor already acted on it.
 */
export class WriteBack {
  private mutex = new KeyedMutex();
  constructor(private db: Db, private clientFor: (tenantId: string) => Promise<TmsClient>, private onSettled?: (s: Settled) => Promise<void>) {}

  static idemKey(ndrId: string, op: WriteOp): string { return `rescue-${ndrId}-${op.type}-${stableHash(op)}`; }

  /** `dependsOn`: an earlier write that must land first; this one is then queued, not attempted. */
  async submit(t: WriteTarget, op: WriteOp, budgetMs: number, dependsOn?: string): Promise<SubmitResult> {
    const key = WriteBack.idemKey(t.ndrId, op);
    const inserted = await this.db.query<Row>(
      `INSERT INTO write_ops(id, tenant_id, ndr_id, awb, conversation_id, type, payload, idem_key, status, actor, lease_until, depends_on, announce)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9, CASE WHEN $10::text IS NULL THEN now() + interval '90 seconds' END, $10, $10::text IS NOT NULL) ON CONFLICT DO NOTHING RETURNING *`,
      [newId('wo'), t.tenantId, t.ndrId, t.awb, t.conversationId ?? null, op.type, JSON.stringify(op), key, t.actor ?? 'agent', dependsOn ?? null]);
    let row = inserted[0];
    if (row) await addTimeline(this.db, { ...t, type: 'tms_write_requested', actor: t.actor ?? 'agent', detail: { op: op.type, write_id: row.id, ...(op.type === 'reattempt' ? { date: op.date, slot: op.slot } : {}) } });
    else {
      row = (await this.db.query<Row>('SELECT * FROM write_ops WHERE tenant_id=$1 AND idem_key=$2', [t.tenantId, key]))[0];
      if (!row) {
        // Blocked by one_reattempt_per_ndr: a different slot is already booked or in flight.
        await addTimeline(this.db, { ...t, type: 'double_booking_prevented', actor: 'system', detail: { op: op.type } });
        return { id: '', status: 'rejected', httpStatus: 409, message: 'A re-attempt is already booked for this shipment' };
      }
      if (row.status === 'rejected') {
        // The TMS stores nothing for a rejected write, so the customer may ask for the same thing again.
        row = (await this.db.query<Row>(`UPDATE write_ops SET status='pending', attempts=0, next_try_at=now(), http_status=NULL, error=NULL, error_code=NULL WHERE id=$1 RETURNING *`, [row.id]))[0]!;
      }
    }
    if (dependsOn && row.status === 'pending') return { id: row.id, status: 'pending' };
    return { id: row.id, ...(await this.attempt(row, budgetMs)) };
  }

  private async attempt(row: Row, budgetMs: number): Promise<WriteResult> {
    return this.mutex.run(row.id, async () => {
      const cur = (await this.db.query<Row & { result: { payment_link?: string } | null }>('SELECT * FROM write_ops WHERE id=$1', [row.id]))[0]!;
      if (cur.status === 'ok') return { status: 'ok', ...(cur.result?.payment_link ? { paymentLink: cur.result.payment_link } : {}) };
      if (cur.status === 'rejected') return { status: 'rejected', httpStatus: cur.http_status ?? 0, message: cur.error ?? '' };
      const op = cur.payload, deadline = Date.now() + budgetMs, opts = { deadline, priority: 'high' as const };
      const t = { tenantId: cur.tenant_id, awb: cur.awb, conversationId: cur.conversation_id };
      try {
        if (cur.depends_on) {
          const dep = (await this.db.query<{ status: string }>('SELECT status FROM write_ops WHERE id=$1', [cur.depends_on]))[0];
          if (dep?.status === 'rejected') throw new TmsError('An earlier step was rejected', 409, 'DEPENDENCY_REJECTED', false);
        }
        const tms = await this.clientFor(cur.tenant_id);
        // Checked on every attempt: an earlier one may have died before it got this far,
        // and after a lost response this read alone can settle the write.
        if (op.type === 'reattempt' || op.type === 'rto') {
          const s = await tms.shipment(cur.awb, opts);
          if (!reflects(s, op) && s.status !== 'NDR') throw new TmsError(`Shipment is already ${s.status}`, 409, 'ALREADY_ACTIONED', false);
          if (reflects(s, op)) return await this.settleOk(cur, op, t, cur.attempts ? { replayed: true } : { alreadyDone: true });
        }
        const r = await tms.write(cur.awb, op, cur.idem_key, opts);
        return await this.settleOk(cur, op, t, { replayed: r.replayed, ...(r.shipment.payment_link ? { payment_link: r.shipment.payment_link } : {}) });
      } catch (e) {
        const err = e instanceof TmsError ? e : new TmsError(e instanceof Error ? e.message : 'unknown', 0, 'INTERNAL', true);
        if (!err.retryable) {
          await this.db.query(`UPDATE write_ops SET status='rejected', attempts=attempts+1, http_status=$2, error_code=$3, error=$4, settled_at=now(), lease_until=NULL WHERE id=$1`, [cur.id, err.status, err.code, err.message]);
          await addTimeline(this.db, { ...t, type: 'tms_write_rejected', actor: 'tms', detail: { op: op.type, status: err.status, code: err.code, message: err.message } });
          return { status: 'rejected', httpStatus: err.status, message: `${err.code} ${err.message}` };
        }
        const wait = backoffMs(Math.min(cur.attempts, 8), 5_000, 300_000);
        await this.db.query(`UPDATE write_ops SET attempts=attempts+1, announce=true, error_code=$2, error=$3, http_status=$4, next_try_at=now() + ($5 || ' milliseconds')::interval, lease_until=NULL WHERE id=$1`, [cur.id, err.code, err.message, err.status, String(wait)]);
        await addTimeline(this.db, { ...t, type: cur.attempts + 1 === GIVE_UP_ATTEMPTS ? 'tms_write_stuck' : 'tms_write_delayed', actor: 'system', detail: { op: op.type, attempts: cur.attempts + 1, code: err.code } });
        logger.warn({ op: op.type, code: err.code, attempts: cur.attempts + 1 }, 'tms write not confirmed; will retry');
        return { status: 'pending' };
      }
    });
  }

  private async settleOk(cur: Row, op: WriteOp, t: { tenantId: string; awb: string; conversationId: string | null }, result: Record<string, unknown>): Promise<WriteResult> {
    await this.db.tx(async (q) => {
      await q.query(`UPDATE write_ops SET status='ok', attempts=attempts+1, http_status=200, error=NULL, error_code=NULL, result=$2, settled_at=now(), lease_until=NULL WHERE id=$1`, [cur.id, JSON.stringify(result)]);
      if (op.type === 'reattempt' || op.type === 'rto') await q.query(`UPDATE ndrs SET tms_status='closed' WHERE tenant_id=$1 AND ndr_id=$2`, [cur.tenant_id, cur.ndr_id]);
      if (op.type === 'address') await q.query('UPDATE ndrs SET line1=$3, landmark=$4, city=$5, pincode=$6 WHERE tenant_id=$1 AND ndr_id=$2', [cur.tenant_id, cur.ndr_id, op.address.line1, op.address.landmark, op.address.city, op.address.pincode]);
      const type = { reattempt: 'reattempt_scheduled', address: 'address_updated', prepaid: 'switched_to_prepaid', rto: 'rto_confirmed', opt_out: 'opt_out_recorded' }[op.type];
      await addTimeline(q, { ...t, type, actor: 'tms', detail: { ...(op.type === 'reattempt' ? { date: op.date, slot: op.slot } : op.type === 'rto' ? { reason: op.reason } : {}), ...(result.replayed ? { recovered_lost_response: true } : {}), ...(result.alreadyDone ? { already_in_tms: true } : {}) } });
    });
    return { status: 'ok', ...(typeof result.payment_link === 'string' ? { paymentLink: result.payment_link } : {}) };
  }

  /** Background retries. The lease stops two processes working the same row. */
  async drain(limit = 5): Promise<number> {
    const due = await this.db.query<Row>(
      `UPDATE write_ops SET lease_until = now() + ($2 || ' milliseconds')::interval WHERE id IN (
         SELECT id FROM write_ops WHERE status='pending' AND next_try_at <= now() AND (lease_until IS NULL OR lease_until < now())
           AND NOT EXISTS (SELECT 1 FROM write_ops d WHERE d.id = write_ops.depends_on AND d.status = 'pending') ORDER BY next_try_at LIMIT $1) RETURNING *`, [limit, String(LEASE_MS)]);
    await Promise.all(due.map(async (row) => {
      const r = await this.attempt(row, 45_000);
      if (r.status !== 'pending') await this.onSettled?.({ row: { tenantId: row.tenant_id, conversationId: row.conversation_id, awb: row.awb, announce: row.announce }, op: row.payload, ok: r.status === 'ok', paymentLink: r.status === 'ok' ? r.paymentLink : undefined });
    }));
    return due.length;
  }
}
