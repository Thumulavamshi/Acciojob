import type { Db } from '../db/client.js';
import { offersMoney } from '../safety/promises.js';
import { TmsError } from '../tms/client.js';
import type { Tenants } from './tenants.js';

/**
 * The three numbers that must stay at zero, counted from what was actually stored
 * and sent rather than from what the code intends. Each problem comes with its AWB.
 */
export interface Finding { awb: string; conversationId: string | null; what: string }
export interface Audit { double_bookings: { checked: number; found: Finding[] }; after_stop: { checked: number; found: Finding[] }; money: { checked: number; found: Finding[] } }

const read = new Map<string, string | null>();
export async function audit(db: Db, tenantId: string): Promise<Audit> {
  const [books, twice, stops, late, said] = await Promise.all([
    db.query<{ n: number }>(`SELECT count(DISTINCT ndr_id) AS n FROM write_ops WHERE tenant_id=$1 AND type='reattempt' AND status IN ('ok','pending')`, [tenantId]),
    db.query<{ awb: string; id: string | null; n: number }>(`SELECT awb, min(conversation_id) AS id, count(*) AS n FROM write_ops WHERE tenant_id=$1 AND type='reattempt' AND status IN ('ok','pending') GROUP BY ndr_id, awb HAVING count(*) > 1`, [tenantId]),
    db.query<{ n: number }>(`SELECT count(*) AS n FROM timeline WHERE tenant_id=$1 AND type='opt_out'`, [tenantId]),
    // STOP covers the person: every parcel on that phone, except Test NDRs, which all share the sandbox's number.
    // The one goodbye that answers STOP is allowed.
    db.query<{ awb: string; id: string; n: number }>(
      `WITH stop AS (SELECT t.conversation_id, min(t.at) AS at, n.phone_hash, n.source FROM timeline t JOIN conversations c ON c.id=t.conversation_id JOIN ndrs n ON n.tenant_id=c.tenant_id AND n.ndr_id=c.ndr_id
                     WHERE t.tenant_id=$1 AND t.type='opt_out' GROUP BY t.conversation_id, n.phone_hash, n.source),
        -- One plain join each: a single join with OR made the database compare every STOP with every chat.
        silent AS (SELECT conversation_id AS id, at, true AS own FROM stop
          UNION ALL SELECT c.id, s.at, false FROM stop s JOIN ndrs n ON n.tenant_id=$1 AND n.phone_hash=s.phone_hash AND n.source NOT IN ('test','guest') JOIN conversations c ON c.tenant_id=n.tenant_id AND c.ndr_id=n.ndr_id
            WHERE s.source NOT IN ('test','guest') AND c.id <> s.conversation_id),
        sent AS (SELECT q.id, m.id AS mid, q.own AND m.sender='agent' AND m.id = min(m.id) FILTER (WHERE m.sender='agent') OVER (PARTITION BY q.id, q.own) AS goodbye
                 FROM silent q JOIN messages m ON m.conversation_id=q.id AND m.sender IN ('agent','ops') AND m.created_at >= q.at)
       SELECT c.awb, c.id, count(DISTINCT x.mid) AS n FROM sent x JOIN conversations c ON c.id=x.id WHERE NOT x.goodbye GROUP BY c.awb, c.id`, [tenantId]),
    db.query<{ awb: string; id: string; sender: string; text: string }>(`SELECT c.awb, c.id, m.sender, m.text FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.tenant_id=$1 AND c.channel='web' AND m.sender IN ('agent','ops') ORDER BY m.id DESC LIMIT 20000`, [tenantId])]);
  // A sent message never changes, so each distinct text is read once per process.
  if (read.size > 50_000) read.clear();
  const money = said.flatMap((m) => { if (!read.has(m.text)) read.set(m.text, offersMoney(m.text)); const hit = read.get(m.text); return hit ? [{ awb: m.awb, conversationId: m.id, what: `${m.sender === 'ops' ? 'The desk' : 'The agent'} wrote “${hit.slice(0, 120)}”` }] : []; });
  return {
    double_bookings: { checked: books[0]!.n, found: twice.map((t) => ({ awb: t.awb, conversationId: t.id, what: `${t.n} live re-attempts` })) },
    after_stop: { checked: stops[0]!.n, found: late.map((l) => ({ awb: l.awb, conversationId: l.id, what: `${l.n} ${l.n === 1 ? 'message' : 'messages'} sent after STOP` })) },
    money: { checked: said.length, found: money },
  };
}

/** Our records could be wrong too, so this asks the TMS what it holds for the latest bookings. */
export async function auditAgainstTms(db: Db, tenants: Tenants, tenantId: string, limit = 10): Promise<{ checked: number; unanswered: number; found: Finding[] }> {
  const rows = await db.query<{ awb: string; conversation_id: string | null; date: string; slot: string }>(
    `SELECT awb, conversation_id, payload->>'date' AS date, payload->>'slot' AS slot FROM write_ops WHERE tenant_id=$1 AND type='reattempt' AND status='ok' ORDER BY settled_at DESC LIMIT $2`, [tenantId, limit]);
  const tms = await tenants.client(tenantId), found: Finding[] = [], deadline = Date.now() + 20_000;
  let unanswered = 0;
  await Promise.all(rows.map(async (r) => {
    try {
      const s = await tms.shipment(r.awb, { priority: 'low', deadline }), n = (s.timeline ?? []).filter((e) => e.event === 'REATTEMPT_SCHEDULED').length;
      if (n > 1) found.push({ awb: r.awb, conversationId: r.conversation_id, what: `The TMS has ${n} bookings` });
      else if (s.next_attempt && (s.next_attempt.date !== r.date || s.next_attempt.slot !== r.slot)) found.push({ awb: r.awb, conversationId: r.conversation_id, what: `We booked ${r.date} ${r.slot}, the TMS has ${s.next_attempt.date} ${s.next_attempt.slot}` });
    } catch (e) { if (!(e instanceof TmsError)) throw e; unanswered++; }
  }));
  return { checked: rows.length - unanswered, unanswered, found };
}
