import type { Db } from '../db/client.js';
import { fmtDate, fmtSlot } from '../agent/messages.js';
import type { Slot } from '../agent/types.js';
import { addDays, istDate, weekday } from '../lib/clock.js';
import { LANGS } from '../nlu/language.js';
import { parseWhen } from '../nlu/datetime.js';
import { splitDispute } from '../nlu/rules.js';
import { TmsError, type TmsShipment } from '../tms/client.js';
import type { Tenants } from './tenants.js';

/**
 * "Why did the courier go on the wrong day?" Rebuilds one booking from stored
 * evidence, says where it went wrong, and finds other bookings with the same problem.
 */
export type Verdict = 'desk' | 'readback' | 'misread' | 'tms_changed' | 'tms_twice' | 'pending' | 'consistent';
interface When { date?: string | undefined; slot?: string | undefined }
interface Msg { id: number; sender: string; text: string; created_at: Date }
interface Ev { at: Date; type: string; actor: string; detail: Record<string, unknown> }
export interface Investigation {
  verdict: Verdict; booked: { date: string; slot: string }; by: 'agent' | 'ops';
  steps: { label: string; text: string; ok: boolean | null }[];
  similar: { words: string[]; checked: number; wrong: { awb: string; conversationId: string; booked: string; words: string }[] };
  note: string;
}

/** Words that people read differently, or that a rule could get wrong everywhere at once. */
const TRICKY = ['parso', 'parson', 'kal', 'aaj', 'narsu', 'tomorrow', 'day after', 'tonight', 'weekend', 'परसों', 'कल', 'आज', 'நாளை மறுநாள்', 'நாளை', 'naalai marunaal', 'nalaiku', 'naalai', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'somvar', 'mangalwar', 'budhwar', 'guruwar', 'shukrawar', 'shanivar', 'morning', 'afternoon', 'evening', 'noon', 'night', 'subah', 'dopahar', 'shaam', 'sham', 'raat', 'सुबह', 'दोपहर', 'शाम', 'रात', 'காலை', 'மதியம்', 'மாலை', 'kaalai', 'madhiyam', 'maalai'];
const wordRe = new Map(TRICKY.map((x) => [x, new RegExp(`(?<![\\p{L}\\p{M}])${x}(?![\\p{L}\\p{M}])`, 'iu')]));
const wordsIn = (t: string) => TRICKY.filter((x) => wordRe.get(x)!.test(t));
const DAYISH = new Set(TRICKY.slice(0, TRICKY.indexOf('morning')));

/** A second reading with the current rules, against the calendar on the day it was written. */
function reread(texts: { text: string; at: Date }[]): When {
  const out: When = {};
  for (const m of texts) { const day = istDate(m.at), w = parseWhen(splitDispute(m.text).rest, day); if (w.date) out.date = bookable(w.date, day); if (w.part) out.slot = w.part; }
  return out;
}
/** Asking for a Sunday and accepting Monday is not a misreading, so a day we can't offer counts as no day. */
const bookable = (d: string, today: string) => (weekday(d) === 0 || d < today || d > addDays(today, 3) ? undefined : d);
const differs = (a: When, b: { date: string; slot: string }) => !!((a.date && a.date !== b.date) || (a.slot && a.slot !== b.slot));
const nice = (w: When) => [w.date && fmtDate(w.date, 'en'), w.slot].filter(Boolean).join(', ') || 'no day or time';

async function evidence(db: Db, convId: string): Promise<{ msgs: Msg[]; events: Ev[] }> {
  const [msgs, events] = await Promise.all([
    db.query<Msg>('SELECT id, sender, text, created_at FROM messages WHERE conversation_id=$1 ORDER BY id', [convId]),
    db.query<Ev>('SELECT at, type, actor, detail FROM timeline WHERE conversation_id=$1 ORDER BY id', [convId])]);
  return { msgs, events };
}
/** What the customer asked for, up to the read-back they agreed to. */
function trace({ msgs, events }: { msgs: Msg[]; events: Ev[] }, write: Date) {
  const before = <T,>(xs: T[], at: (x: T) => Date, t: Date) => xs.filter((x) => at(x) <= t);
  const proposed = before(events, (e) => e.at, write).findLast((e) => e.type === 'proposed' && (e.detail.ops as string[]).includes('reattempt'));
  const upTo = proposed?.at ?? write;
  const asked = before(msgs, (m) => m.created_at, upTo).filter((m) => m.sender === 'customer');
  const understood: When = {};
  for (const e of before(events, (x) => x.at, upTo)) if (e.type === 'understood') { if (e.detail.date) understood.date = bookable(e.detail.date as string, istDate(e.at)); if (e.detail.slot) understood.slot = e.detail.slot as string; }
  const readback = proposed && msgs.find((m) => m.sender === 'agent' && m.created_at >= proposed.at);
  const yes = before(msgs, (m) => m.created_at, write).findLast((m) => m.sender === 'customer' && (!readback || m.id > readback.id));
  // Only the messages that named a day or time; "hi" explains nothing.
  const timed = asked.filter((m) => { const w = parseWhen(splitDispute(m.text).rest, istDate(m.created_at)); return w.date || w.part || w.alternatives || w.anytime || w.hours; });
  return { asked: timed, understood, second: reread(timed.map((m) => ({ text: m.text, at: m.created_at }))), readback, yes };
}

export async function investigate(db: Db, tenants: Tenants, tenantId: string, convId: string): Promise<Investigation | null> {
  const w = (await db.query<{ awb: string; payload: { date: string; slot: string }; status: string; actor: string; created_at: Date }>(
    `SELECT awb, payload, status, actor, created_at FROM write_ops WHERE tenant_id=$1 AND conversation_id=$2 AND type='reattempt' AND status IN ('ok','pending') ORDER BY created_at DESC LIMIT 1`, [tenantId, convId]))[0];
  if (!w) return null;
  const booked = { date: w.payload.date, slot: w.payload.slot }, by = w.actor === 'ops' ? 'ops' as const : 'agent' as const;
  const ev = await evidence(db, convId), t = trace(ev, w.created_at);
  let live: TmsShipment | null = null;
  try { live = await (await tenants.client(tenantId)).shipment(w.awb, { deadline: Date.now() + 10_000 }); } catch (e) { if (!(e instanceof TmsError)) throw e; }

  const said = t.asked.map((m) => `“${m.text.slice(0, 160)}”`).join(', then ');
  const readOk = t.readback ? LANGS.some((l) => t.readback!.text.includes(fmtDate(booked.date, l)) && t.readback!.text.includes(fmtSlot(booked.slot as Slot, l))) : null;
  const moved = !!live?.next_attempt && (live.next_attempt.date !== booked.date || live.next_attempt.slot !== booked.slot);
  const count = (live?.timeline ?? []).filter((e) => e.event === 'REATTEMPT_SCHEDULED').length;
  const deskName = ev.events.findLast((e) => e.type === 'ops_requested_write')?.detail.by;
  const steps: Investigation['steps'] = by === 'ops'
    ? [{ label: 'Booked by', text: `${deskName ?? 'The desk'}, by hand`, ok: null }]
    : [
      { label: 'Customer wrote', text: said || 'No message with a day or time', ok: null },
      { label: 'We understood', text: nice(t.understood), ok: !differs(t.understood, booked) },
      { label: 'Read again now', text: nice(t.second), ok: t.second.date || t.second.slot ? !differs(t.second, booked) : null },
      { label: 'We read back', text: t.readback ? t.readback.text.replace(/\n/g, ' ') : 'Nothing found', ok: readOk },
      { label: 'Customer agreed', text: t.yes ? `“${t.yes.text.slice(0, 160)}”` : 'No answer found', ok: !!t.yes }];
  steps.push({ label: 'We booked', text: `${nice(booked)}${w.status === 'pending' ? ' (not confirmed by the TMS yet)' : ''}`, ok: w.status === 'ok' });
  steps.push({ label: 'TMS says now', text: live ? `${live.next_attempt ? nice(live.next_attempt) : 'No re-attempt'}${count > 1 ? `, booked ${count} times` : ''}` : 'Couldn’t reach the TMS. Try again in a minute', ok: live ? !moved && count <= 1 && (!!live.next_attempt || w.status === 'pending') : null });

  const verdict: Verdict = count > 1 ? 'tms_twice' : moved ? 'tms_changed' : by === 'ops' ? 'desk' : readOk === false || !t.readback || !t.yes ? 'readback' : differs(t.second, booked) || differs(t.understood, booked) ? 'misread' : w.status === 'pending' ? 'pending' : 'consistent';

  // Who else? Bookings from the last 7 days whose customers used the same words.
  const all = wordsIn(t.asked.map((m) => m.text).join(' ')), days = all.filter((x) => DAYISH.has(x)), words = days.length ? days : all;
  const similar: Investigation['similar'] = { words, checked: 0, wrong: [] };
  if (words.length && by === 'agent') {
    const others = await db.query<{ awb: string; conversation_id: string; payload: { date: string; slot: string }; created_at: Date }>(
      `SELECT w.awb, w.conversation_id, w.payload, w.created_at FROM write_ops w WHERE w.tenant_id=$1 AND w.type='reattempt' AND w.status IN ('ok','pending') AND w.actor='agent' AND w.conversation_id <> $2 AND w.created_at > now() - interval '7 days'
         AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=w.conversation_id AND m.sender='customer' AND m.text ILIKE ANY($3)) ORDER BY w.created_at DESC LIMIT 300`, [tenantId, convId, words.map((x) => `%${x}%`)]);
    for (const o of others) {
      const x = trace(await evidence(db, o.conversation_id), o.created_at), text = x.asked.map((m) => m.text).join(' ');
      if (!words.some((k) => wordRe.get(k)!.test(text))) continue;
      similar.checked++;
      if (differs(x.second, o.payload)) similar.wrong.push({ awb: o.awb, conversationId: o.conversation_id, booked: nice(o.payload), words: x.asked.map((m) => m.text).join(' / ').slice(0, 160) });
    }
  }
  return { verdict, booked, by, steps, similar, note: noteFor(verdict, w.awb, booked, t.second, live, count, similar, said) };
}

/** A first draft for the ops head. It states what the records show and leaves the human parts to fill in. */
function noteFor(v: Verdict, awb: string, booked: When, second: When, live: TmsShipment | null, count: number, sim: Investigation['similar'], said: string): string {
  const others = !sim.words.length ? '' : `I checked ${sim.checked} other ${sim.checked === 1 ? 'booking' : 'bookings'} from the last 7 days that used “${sim.words.join('” or “')}”: ${sim.wrong.length ? `${sim.wrong.length} ${sim.wrong.length === 1 ? 'looks' : 'look'} wrong (${sim.wrong.slice(0, 5).map((x) => x.awb).join(', ')})` : 'none look wrong'}.`;
  const cause = {
    misread: `Shipment ${awb}: we booked ${nice(booked)}. The customer wrote ${said}, which reads as ${nice(second)}. That is our mistake. They said yes to our summary, but we should have read it right first.`,
    readback: `Shipment ${awb}: we booked ${nice(booked)} without a clear record of the customer agreeing to that slot. That is our fault, and I’m tracing how it happened.`,
    desk: `Shipment ${awb}: ${nice(booked)} was booked by hand from the desk, not by the agent. I’m checking with the person who booked it.`,
    tms_changed: `Shipment ${awb}: the customer agreed to ${nice(booked)} and we booked that. The TMS now shows ${live?.next_attempt ? nice(live.next_attempt) : 'something else'}, so it was changed after us. I’m asking Karan’s team who changed it.`,
    tms_twice: `Shipment ${awb} is booked ${count} times in the TMS. The courier must be told to go once. Our system keeps one booking per shipment, so I’m checking where the other came from.`,
    pending: `Shipment ${awb}: ${nice(booked)} is what the customer asked for, but the TMS hasn’t confirmed it yet. It is saved and still retrying.`,
    consistent: `Shipment ${awb}: the customer asked for ${nice(booked)}, agreed to it, and the TMS has the same slot. Our records don’t show a booking mistake, so the next thing to check is when the courier actually went.`,
  }[v];
  return [cause, others, 'What I’ve done for this customer: [fill in].', 'What changes from today: [fill in].'].filter(Boolean).join('\n\n');
}
