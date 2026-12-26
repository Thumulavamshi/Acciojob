import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { audit } from './audit.js';

/**
 * Ritu, on the kick-off call: "I want to know what it costs per rescued shipment.
 * If it's more than ten rupees I need a story for finance." This writes that story
 * from the week's numbers, including the parts that aren't flattering.
 */
/** Two-way freight a brand pays for one return, from the client brief. */
const RTO_COST = { low: 150, high: 200 };
const LIMIT_INR = 10;
/** The pilot's target for re-attempts that end in a delivery. Assumed until the courier's results are available. */
const REATTEMPT_TARGET = 0.7;

export interface Friday {
  days: number; failed: number; contacted: number; replied: number; rescued: number; returned: number; waiting: number; in_time: number; timed: number;
  spend: { messages: number; calls: number; ai: number; total: number }; per_rescue: number | null; per_contact: number | null; needed_rate: number | null; saved: { low: number; high: number }; zeros: { twice: number; after_stop: number; money: number }; note: string;
}

const n = (x: number) => Math.round(x).toLocaleString('en-IN'), rs = (x: number) => (x < 100 ? `₹${x.toFixed(2)}` : `₹${n(x)}`), pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '0%');
const count = (x: number, one: string, many: string) => `${n(x)} ${x === 1 ? one : many}`;

export async function friday(db: Db, cfg: Config, tenantId: string, now: Date, days = 7): Promise<Friday> {
  const from = new Date(now.getTime() - days * 86_400_000), p = [tenantId, from];
  const [[a], [m], [t], safe] = await Promise.all([
    db.query<Record<'failed' | 'contacted' | 'replied' | 'rescued' | 'returned' | 'waiting' | 'in_time' | 'timed', number>>(
      `WITH x AS (SELECT n.first_seen_at, c.id, c.created_at, c.status, c.last_customer_at,
           EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.sender IN ('agent','ops')) AS contacted,
           EXISTS (SELECT 1 FROM write_ops w WHERE w.tenant_id=n.tenant_id AND w.ndr_id=n.ndr_id AND w.type='reattempt' AND w.status='ok') AS rescued,
           EXISTS (SELECT 1 FROM write_ops w WHERE w.tenant_id=n.tenant_id AND w.ndr_id=n.ndr_id AND w.type='rto' AND w.status='ok') AS returned,
           extract(hour FROM n.first_seen_at AT TIME ZONE 'Asia/Kolkata') BETWEEN $3 AND $4 AS daytime
         FROM ndrs n LEFT JOIN conversations c ON c.tenant_id=n.tenant_id AND c.ndr_id=n.ndr_id AND c.channel='web' WHERE n.tenant_id=$1 AND n.source<>'eval' AND n.first_seen_at >= $2)
       SELECT count(*) AS failed, count(*) FILTER (WHERE contacted) AS contacted, count(*) FILTER (WHERE last_customer_at IS NOT NULL) AS replied, count(*) FILTER (WHERE rescued) AS rescued, count(*) FILTER (WHERE returned) AS returned,
         count(*) FILTER (WHERE status IN ('needs_ops','human')) AS waiting, count(*) FILTER (WHERE daytime AND contacted) AS timed, count(*) FILTER (WHERE daytime AND contacted AND created_at <= first_seen_at + interval '30 minutes') AS in_time FROM x`,
      [...p, cfg.QUIET_BEFORE_HOUR, cfg.QUIET_AFTER_HOUR - 1]),
    db.query<{ msgs: number; ai: number }>(
      `SELECT (SELECT count(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.tenant_id=$1 AND c.channel='web' AND m.sender<>'customer' AND m.via IS NULL AND m.created_at >= $2) AS msgs,
         (SELECT COALESCE(sum(l.cost_inr),0) FROM llm_calls l JOIN conversations c ON c.id=l.conversation_id WHERE c.tenant_id=$1 AND c.channel='web' AND l.at >= $2) AS ai`, p),
    db.query<{ calls: number }>(`SELECT count(*) AS calls FROM timeline WHERE tenant_id=$1 AND type='voice_call_placed' AND at >= $2`, p),
    audit(db, tenantId)]);
  const x = a!, spend = { messages: Number(m!.msgs) * cfg.CHANNEL_COST_INR, calls: Number(t!.calls) * cfg.VOICE_COST_INR, ai: Number(m!.ai), total: 0 };
  spend.total = spend.messages + spend.calls + spend.ai;
  const per_rescue = x.rescued ? spend.total / x.rescued : null, per_contact = x.contacted ? spend.total / x.contacted : null;
  const saved = { low: x.rescued * REATTEMPT_TARGET * RTO_COST.low, high: x.rescued * REATTEMPT_TARGET * RTO_COST.high };
  const zeros = { twice: safe.double_bookings.found.length, after_stop: safe.after_stop.found.length, money: safe.money.found.length };
  const base = { days, ...x, spend, per_rescue, per_contact, needed_rate: per_contact === null ? null : per_contact / LIMIT_INR, saved, zeros };
  return { ...base, note: write(base) };
}

/** Plain sentences, worst news included. Anything the data can't show is said to be missing. */
export function write(f: Omit<Friday, 'note'>): string {
  const p: string[] = [];
  p.push(`Failed deliveries, last ${f.days} days`);
  p.push(`${count(f.failed, 'delivery', 'deliveries')} failed. We messaged ${n(f.contacted)}, ${n(f.replied)} replied, and ${n(f.rescued)} now ${f.rescued === 1 ? 'has' : 'have'} a new delivery slot. ${count(f.returned, 'customer', 'customers')} confirmed a return.${f.waiting ? ` ${count(f.waiting, 'chat is', 'chats are')} waiting for the desk.` : ''}`);
  if (f.timed) p.push(`${pct(f.in_time, f.timed)} of customers were messaged within 30 minutes of the failure reaching us, counting those that arrived between 8 am and 9 pm.`);
  if (f.per_rescue === null) p.push(`We spent ${rs(f.spend.total)}. Nothing is rescued yet, so there is no cost per rescue.`);
  else {
    const over = f.per_rescue > LIMIT_INR;
    p.push(`Cost: ${rs(f.per_rescue)} per rescue, ${over ? `over the ₹${LIMIT_INR} limit` : `within the ₹${LIMIT_INR} limit`}. That is ${rs(f.spend.total)} in all: ${rs(f.spend.messages)} on messages, ${rs(f.spend.calls)} on calls, ${rs(f.spend.ai)} on AI.`);
    if (over) p.push(`Why it is over: we pay to message everyone, and ${n(f.contacted - f.replied)} of ${n(f.contacted)} have not replied. Each customer costs ${rs(f.per_contact!)}, ${f.needed_rate! > 1 ? 'so at this price the limit can’t be met however many reply. The share who booked a slot this week was' : `so we meet the limit once ${(f.needed_rate! * 100).toFixed(f.needed_rate! < 0.1 ? 1 : 0)}% of them book a slot. This week it was`} ${((f.rescued / f.contacted) * 100).toFixed(1)}%.`);
    const worth = f.saved.low / f.spend.total;
    p.push(`Is it worth it? A return costs the brand ₹${RTO_COST.low} to ₹${RTO_COST.high} in freight. If ${Math.round(REATTEMPT_TARGET * 100)}% of these slots end in a delivery, which is our target and not yet a result, that avoids about ${rs(f.saved.low)} to ${rs(f.saved.high)}${worth >= 1 ? `, at least ₹${n(worth)} for every ₹1 spent` : ', less than we spent'}.`);
  }
  const bad = [f.zeros.twice && count(f.zeros.twice, 'shipment booked twice', 'shipments booked twice'), f.zeros.after_stop && count(f.zeros.after_stop, 'customer messaged after STOP', 'customers messaged after STOP'), f.zeros.money && count(f.zeros.money, 'promise of money', 'promises of money')].filter(Boolean);
  p.push(bad.length ? `Needs action: ${bad.join(', ')}.` : 'Since launch: no shipment booked twice, nobody messaged after STOP, no refund or discount promised.');
  p.push('Not known yet: how many re-attempts were delivered. We need the courier’s results for that. Message and call prices are assumed, not invoiced.');
  return p.join('\n\n');
}
