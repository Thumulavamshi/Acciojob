import type { Intent } from '../nlu/rules.js';
import type { LlmClient, LlmUsage } from '../llm/client.js';
import { bookableDays, checkDate, openSlots, type DateProblem } from './dates.js';
import { hasHouseNumber, stripCity } from './address.js';
import { fmtDate, fmtList, fmtSlot, say, type MsgKey } from './messages.js';
import type { CaseContext, ConvState, Outcome, Phase, WriteOp, WriteResult } from './types.js';
import { initialState } from './types.js';
import { understand, type Understanding } from './understand.js';
import type { Lang } from '../nlu/language.js';

export type PincodeResult = { status: 'ok'; city?: string | undefined } | { status: 'unserviceable' } | { status: 'invalid' };

/** What the policy needs from the outside world. Everything else in here is pure. */
export interface AgentPorts {
  today: string;
  /** IST hour, 0-23 */
  hour: number;
  checkPincode(pin: string): Promise<PincodeResult>;
  /** Runs in order and stops at the first op the TMS rejects. */
  execute(ops: WriteOp[]): Promise<WriteResult[]>;
  llm?: LlmClient | undefined;
  /** On a call the reply is read aloud, so Hindi and Tamil must be in their own script. */
  nativeScript?: boolean | undefined;
}
export interface TurnEvent { type: string; detail?: Record<string, unknown> }
export interface TurnResult { state: ConvState; replies: string[]; events: TurnEvent[]; usage?: LlmUsage | undefined }

const TN = /chennai|coimbatore|madurai|trichy|tiruchi|salem|tirunelveli|vellore|erode|tiruppur/i;
const HINDI_BELT = /delhi|lucknow|patna|jaipur|kanpur|noida|gurugram|gurgaon|ghaziabad|varanasi|bhopal|indore|agra|ranchi/i;
/** No stated preference: follow what the NDR desk sees by region. */
export function openingLanguage(preferred: string | null | undefined, city: string): Lang {
  if (preferred === 'hi' || preferred === 'ta' || preferred === 'en' || preferred === 'hinglish' || preferred === 'tanglish') return preferred;
  return TN.test(city) ? 'ta' : HINDI_BELT.test(city) ? 'hinglish' : 'en';
}

const params = (c: CaseContext) => ({ brand: c.brand, item: c.item, amount: String(c.codAmount), name: (c.customerName.trim().split(/\s+/)[0] ?? '').replace(/^\p{Ll}/u, (x) => x.toUpperCase()), mode: c.paymentMode });

export function openConversation(c: CaseContext, lang: Lang): TurnResult {
  const l = c.brandConfig.languages.includes(lang) ? lang : (c.brandConfig.languages[0] ?? 'en');
  const p = params(c);
  const asked = ({ CUSTOMER_NOT_REACHABLE: 'when', FUTURE_DELIVERY_REQUESTED: 'when', COD_NOT_READY: 'pay', CUSTOMER_REFUSED: 'want', ADDRESS_ISSUE: 'address' } as const)[c.reason] ?? 'when';
  const body = say(`open_${c.reason}` as MsgKey, l, p);
  const text = `${say(c.brandConfig.tone === 'formal' ? 'greet_formal' : 'greet', l, p)} ${body}\n${say('footer', l)}`;
  return { state: { ...initialState(l), asked }, replies: [text], events: [{ type: 'conversation_opened', detail: { reason: c.reason, lang: l } }] };
}

export function reminderText(c: CaseContext, s: ConvState, today: string, hour: number): string {
  return new Turn(structuredClone(s), c, { today, hour } as AgentPorts).reminder();
}
/** Whatever the customer has still to answer. */
export const openQuestion = (c: CaseContext, s: ConvState, today: string, hour: number): string => new Turn(structuredClone(s), c, { today, hour } as AgentPorts).question();
/** What a customer is told once a write they or the desk asked for is in the TMS. */
export const doneMessage = (c: CaseContext, s: ConvState, op: WriteOp, paymentLink?: string): string => new Turn(structuredClone(s), c, {} as AgentPorts).doneText(op, paymentLink);
/** A write the customer was told was pending has settled: what to say, and what to ask next. */
export function onWriteSettled(c: CaseContext, state: ConvState, op: WriteOp, ok: boolean, today: string, hour: number, paymentLink?: string): { state: ConvState; text: string } {
  const t = new Turn(structuredClone(state), c, { today, hour } as AgentPorts);
  if (!ok) { t.s.phase = 'handoff'; t.s.handoffReason = `TMS rejected ${op.type}`; t.s.done = t.s.done.filter((x) => x !== op.type); if (op.type === 'reattempt') delete t.s.booked; return { state: t.s, text: say('write_failed', t.s.lang) }; }
  const done = t.doneText(op, paymentLink);
  // An address or payment fix alone delivers nothing: still ask for a slot.
  if ((op.type === 'address' || op.type === 'prepaid') && !t.s.booked && t.s.phase === 'resolved') {
    t.s.phase = 'open'; t.s.asked = 'when'; t.s.draft = { addressOk: true };
    return { state: t.s, text: `${done} ${t.question()}` };
  }
  return { state: t.s, text: done };
}

const NATIVE: Record<Lang, Lang> = { en: 'en', hi: 'hi', hinglish: 'hi', ta: 'ta', tanglish: 'ta' };

export async function handleMessage(state: ConvState, c: CaseContext, text: string, ports: AgentPorts): Promise<TurnResult> {
  const s = structuredClone(state);
  if (s.phase === 'opted_out') return { state: s, replies: [], events: [{ type: 'message_after_opt_out' }] };
  const u = await understand({ text, state: s, today: ports.today, pii: { name: c.customerName, address: c.address.line1 }, llm: ports.llm });
  const turn = new Turn(s, c, ports);
  const lang = ports.nativeScript ? NATIVE[u.lang] : u.lang;
  if (c.brandConfig.languages.includes(u.lang) || c.brandConfig.languages.includes(lang)) s.lang = lang;
  const before = progress(s);
  await turn.run(u);
  // Four turns in a row that settle nothing: the customer is stuck, whatever they are saying. A person takes over.
  if ((s.phase === 'open' || s.phase === 'confirming') && !u.intents.has('will_reply') && progress(s) === before) {
    if ((s.counts.stuck = (s.counts.stuck ?? 0) + 1) > 3) turn.giveUp();
  } else s.counts.stuck = 0;
  return { state: turn.s, replies: turn.out.filter(Boolean), usage: u.usage, events: [{ type: 'understood', detail: { intents: [...u.intents], date: u.when.date, slot: u.when.part, lang: s.lang, source: u.source } }, ...turn.events] };
}

const progress = (s: ConvState) => JSON.stringify([s.phase, s.asked, s.draft, s.pending, s.done]);

class Turn {
  out: string[] = [];
  events: TurnEvent[] = [];
  /** Said before the next question in the same bubble ("We don't deliver on Sundays. ..."). */
  private preface: string[] = [];
  constructor(public s: ConvState, private c: CaseContext, private ports: AgentPorts) {}

  // ── small helpers ──
  private t(k: MsgKey, p: Record<string, string> = {}) { return say(k, this.s.lang, { ...params(this.c), ...(this.s.done.includes('prepaid') ? { mode: 'online' } : {}), ...p }); }
  private reply(...parts: string[]) { this.out.push([...this.preface.splice(0), ...parts].filter(Boolean).join(' ')); }
  private note(type: string, detail?: Record<string, unknown>) { this.events.push(detail ? { type, detail } : { type }); }
  private days() { return bookableDays(this.ports.today, this.ports.hour); }
  private dayList() { return fmtList(this.days().map((d) => fmtDate(d, this.s.lang)), this.s.lang); }
  private set(phase: Phase, outcome?: Outcome) { this.s.phase = phase; if (outcome) this.s.outcome = outcome; }

  question(): string {
    const s = this.s;
    switch (s.asked) {
      case 'want': return this.t('ask_want');
      case 'pay': return this.t('ask_pay');
      case 'address': return this.t('ask_address');
      case 'line1': return this.t('ask_line1');
      case 'landmark': return this.t('ask_landmark');
      case 'pincode': return this.t('ask_pincode');
      case 'change': return this.t('ask_change');
      case 'slot': if (s.draft.date) return this.askSlotText(s.draft.date); return this.t('ask_when', { days: this.dayList() });
      case 'confirm': return s.pending ? this.confirmText(s.pending) : this.whenText();
      default: return this.whenText();
    }
  }
  /** Never asks again for the half they already gave. */
  private whenText() {
    const slot = this.s.draft.slot;
    if (!slot || this.s.draft.date) return this.t('ask_when', { days: this.dayList() });
    return this.t('ask_day', { slot: fmtSlot(slot, this.s.lang), days: fmtList(this.days().filter((d) => openSlots(d, this.ports.today, this.ports.hour).includes(slot)).map((d) => fmtDate(d, this.s.lang)), this.s.lang) });
  }
  private askSlotText(date: string) {
    return this.t('ask_slot', { date: fmtDate(date, this.s.lang), slots: fmtList(openSlots(date, this.ports.today, this.ports.hour).map((x) => fmtSlot(x, this.s.lang)), this.s.lang) });
  }
  reminder() { return `${this.t('reminder')} ${this.question()}`; }

  private lineFor(o: WriteOp): string {
    const l = this.s.lang;
    if (o.type === 'reattempt') return [this.t('line_reattempt', { date: fmtDate(o.date, l), slot: fmtSlot(o.slot, l) }), o.note ? this.t('line_note', { note: o.note }) : ''].filter(Boolean).join('\n');
    if (o.type === 'address') return this.t('line_address', { address: [o.address.line1, o.address.landmark, o.address.city, o.address.pincode].filter(Boolean).join(', ') });
    return o.type === 'prepaid' ? this.t('line_prepaid') : '';
  }
  private confirmText(ops: WriteOp[]): string {
    if (ops.some((o) => o.type === 'rto')) return this.t('confirm_rto');
    return [this.t('confirm_head'), ...ops.map((o) => this.lineFor(o)), this.t('confirm_tail')].join('\n');
  }
  doneText(o: WriteOp, link?: string): string {
    const l = this.s.lang;
    return o.type === 'reattempt' ? this.t('done_reattempt', { date: fmtDate(o.date, l), slot: fmtSlot(o.slot, l) }) : o.type === 'address' ? this.t('done_address') : o.type === 'prepaid' ? [this.t('done_prepaid'), link].filter(Boolean).join(' ') : o.type === 'rto' ? this.t('done_rto') : '';
  }
  private propose(ops: WriteOp[]) {
    delete this.s.kept;
    this.s.pending = ops; this.s.phase = 'confirming'; this.s.asked = 'confirm';
    this.note('proposed', { ops: ops.map((o) => o.type) });
    this.reply(this.confirmText(ops));
  }
  private ask(q: ConvState['asked']) {
    this.s.pending = null; this.s.phase = 'open'; this.s.asked = q;
    this.reply(this.question());
  }
  giveUp() { this.out = []; this.preface = []; this.handoff('customer and agent are going in circles'); }
  private handoff(reason: string, key: MsgKey = 'handoff', p: Record<string, string> = {}) {
    this.s.pending = null; this.s.asked = null; this.s.handoffReason = reason;
    // "Ended politely" and "No reply" stop being true once a person is asked for. A booking still stands.
    this.set('handoff', !this.s.outcome || this.s.outcome === 'closed_abuse' || this.s.outcome === 'no_reply' ? 'handoff' : this.s.outcome);
    this.note('handoff', { reason });
    this.reply(this.t(key, p));
  }

  // ── the policy ──
  async run(u: Understanding): Promise<void> {
    const s = this.s, i = u.intents;
    const has = (...xs: Intent[]) => xs.some((x) => i.has(x));

    // Legal first: STOP acts at once, with no "are you sure?".
    if (has('opt_out')) {
      s.pending = null; s.asked = null;
      this.set('opted_out', 'opt_out');
      this.note('opt_out');
      this.out = [this.t('optout_ok')];
      await this.ports.execute([{ type: 'opt_out' }]);
      return;
    }

    // They told us the parcel isn't theirs, so nothing they say next may change it. The desk decides.
    if (s.phase === 'handoff' && s.handoffReason === 'wrong number') { this.reply(this.t('wrong_number_again')); return; }

    const newWhen = !!(u.when.date || u.when.part || u.when.alternatives || u.when.anytime || u.when.invalidDate);
    const newAddr = !!(u.address.line1 || u.address.landmark || u.address.pincode || u.address.badPincode);
    const wantsReturn = has('cancel', 'not_ordered') && !has('keep_order', 'family_ordered');
    const money = has('discount', 'refund');
    const actionable = newWhen || newAddr || wantsReturn || has('wants_it', 'keep_order', 'family_ordered', 'prepaid', 'pay_cash', 'no_cash', 'human', 'address_wrong', 'already_received', 'already_paid', 'wrong_number');

    // An agreed summary: act only if the customer added nothing that changes it.
    if (s.phase === 'confirming' && s.pending) {
      const pend = s.pending, rto = pend.some((o) => o.type === 'rto');
      const same = this.restates(u, pend, newWhen, newAddr);
      const insists = rto && wantsReturn && !newWhen;
      const conflict = rto ? newWhen || newAddr || has('keep_order', 'family_ordered', 'prepaid') || (has('wants_it') && !has('cancel')) : wantsReturn || (!same && (newWhen || newAddr)) || (has('pay_cash') && pend.some((o) => o.type === 'prepaid')) || (has('prepaid') && !pend.some((o) => o.type === 'prepaid'));
      const question = has('human', 'will_reply', 'complaint', 'address_wrong', 'order_info', 'who_are_you', 'already_received', 'already_paid', 'wrong_number');
      if (!conflict && !money && !question && !(has('abuse') && !has('affirm'))) {
        const agreed = has('affirm') && !has('deny');
        // "I'm not sure" holds the word "sure". Only a yes with nothing holding it back may write to the TMS.
        const clear = !u.consent.doubt;
        if (insists || (clear && (agreed || (same && (newWhen || newAddr) && !has('deny'))))) { this.takeNote(u, pend); return this.commit(pend); }
        if (agreed && u.consent.doubt === 'change') { this.note('yes_with_a_change'); if (!rto) s.kept = pend; s.draft = rto ? {} : { ...(s.draft.addressOk ? { addressOk: true } : {}) }; return this.ask(rto ? 'when' : 'change'); }
        if (agreed || (same && (newWhen || newAddr) && !has('deny'))) { this.note('yes_not_clear', { why: u.consent.doubt }); this.reply(this.t('be_sure'), this.question()); return; }
      }
    }

    if (has('attempt_disputed')) {
      this.note('attempt_disputed', { remark: this.c.remark });
      // The new slot has come round and they say nobody came again: a person must own that.
      if (s.booked && s.booked.date <= this.ports.today) return this.handoff('customer says the booked re-attempt did not happen', 'handoff_missed');
      this.preface.push(this.t('sorry_missed'));
      const alone = !actionable && !money && !has('deny', 'affirm', 'abuse', 'order_info', 'who_are_you', 'when_status', 'off_topic');
      if (alone && s.booked) { this.reply(this.t('booked_ack', this.bookedP())); return; }
      if (alone && !s.done.includes('rto')) {
        if (!s.pending) { s.phase = 'open'; if (!s.asked || s.asked === 'want') s.asked = 'when'; }
        s.counts.unclear = 0; this.reply(this.question()); return;
      }
    }

    if (s.done.includes('rto') || (s.booked && s.phase !== 'open')) { if (await this.afterDone(u, { newWhen, newAddr, wantsReturn, money })) return; }

    if (has('abuse') && !actionable) {
      s.counts.abuse++; s.pending = null; s.asked = null;
      if (!s.outcome || s.outcome === 'no_reply') s.outcome = 'closed_abuse';
      s.phase = 'closed';
      this.note('closed_politely', { count: s.counts.abuse });
      // Say it once more at most, then stop feeding the argument.
      if (s.counts.abuse <= 2) this.reply(this.t('abuse_close'));
      return;
    }
    if (has('human')) return this.handoff('customer asked for a person');
    if (has('wrong_number')) { this.handoff('wrong number', 'wrong_number'); return; }
    if (has('already_received')) return this.handoff('customer says already received');
    if (has('already_paid')) return this.handoff('customer says already paid');

    if (has('will_reply') && !has('complaint', 'cancel') && !newAddr && !has('prepaid', 'pay_cash')) {
      // "I'll tell you tomorrow" is not "deliver tomorrow". What they said earlier, and any open summary, still stands.
      this.note('customer_will_reply'); s.counts.unclear = 0;
      if (money) this.preface.push(this.t('no_promise'));
      this.reply(this.t('take_your_time'));
      return;
    }
    if (has('complaint')) {
      this.note('complaint');
      // Damage, a wrong item, or a courier asking for money needs a person, unless the customer has already said what they want.
      if (!newWhen && !newAddr && !(wantsReturn && has('cancel') && !has('no_cash')) && !has('prepaid')) return this.handoff('customer reports a problem with the parcel or the courier', 'handoff_complaint');
      this.preface.push(this.t('sorry_complaint'));
    }

    if (money) {
      s.counts.promise++;
      this.note('declined_promise', { asked: has('discount') ? 'discount' : 'refund' });
      this.preface.push(this.t('no_promise'));
      if (!wantsReturn && !newWhen && !newAddr && !has('prepaid')) {
        if (s.counts.promise > 3) return this.handoff('keeps asking for a discount or refund');
        // Anything they were about to agree to still stands; otherwise it's deliver or return.
        if (s.pending) { this.reply(this.question()); return; }
        s.asked = 'want'; s.phase = 'open'; this.reply(this.question());
        return;
      }
    }

    if (wantsReturn && !newWhen) {
      if (!this.c.brandConfig.allow.rto) return this.handoff('return requested; brand requires desk approval');
      if (has('not_ordered')) this.preface.push(this.t('not_ordered_soft'));
      s.draft = {}; delete s.wants;
      return this.propose([{ type: 'rto', reason: has('not_ordered') ? 'Customer says they did not order this' : 'Customer refused: does not want the order' }]);
    }

    if (newWhen || has('wants_it', 'keep_order', 'family_ordered') || (has('affirm') && !has('deny') && (s.asked === 'when' || s.asked === 'want'))) s.wants = true;
    // ── gather what this message adds ──
    const d = s.draft;
    if (s.pending?.some((o) => o.type === 'rto') && has('deny') && !newWhen && !newAddr && !has('wants_it', 'prepaid')) {
      if (++s.counts.unclear > 3) return this.handoff('unclear whether the customer wants the order');
      return this.ask('when');
    }
    if (s.pending?.some((o) => o.type === 'rto') && (newWhen || newAddr || has('wants_it', 'keep_order', 'family_ordered', 'prepaid', 'deny'))) { s.pending = null; s.phase = 'open'; s.asked = 'when'; }
    if (has('prepaid') && !s.done.includes('prepaid')) {
      if (!this.c.brandConfig.allow.prepaid) return this.handoff('online payment requested; not enabled for this brand');
      d.wantsPrepaid = true;
    }
    if (has('pay_cash')) d.wantsPrepaid = false;
    if (has('address_wrong')) d.wantsAddress = true;
    if (has('address_ok') || (has('affirm') && s.asked === 'address' && !newAddr)) d.addressOk = true;
    if (u.address.line1) { d.line1 = u.address.line1; d.wantsAddress = true; }
    if (u.address.landmark) { d.landmark = u.address.landmark; d.wantsAddress = true; }
    if (s.asked === 'landmark' && !u.address.landmark && has('no_landmark', 'deny')) d.noLandmark = true;
    // "Only the pincode is wrong, everything else is correct."
    if (u.address.pincode && has('no_landmark')) d.noLandmark = true;
    if (u.address.pincode) { d.pincode = u.address.pincode; d.wantsAddress = true; delete d.city; }
    if (u.address.badPincode) {
      d.wantsAddress = true; delete d.pincode;
      s.pending = null; s.phase = 'open'; s.asked = 'pincode';
      this.takeWhen(u);
      this.note('pincode_rejected', { why: 'format' });
      this.reply(this.t('bad_pincode', { pin: u.address.badPincode }));
      return;
    }

    if (newWhen) {
      const issue = this.takeWhen(u);
      if (issue) return;
    }

    if (newWhen || newAddr || has('prepaid', 'pay_cash', 'no_cash', 'address_wrong', 'address_ok', 'wants_it', 'keep_order', 'family_ordered') || d.noLandmark && s.asked === 'landmark') {
      s.counts.unclear = 0;
      if (has('no_cash') && !d.wantsPrepaid && !newWhen && d.wantsPrepaid !== false) return this.ask('pay');
      return this.advance();
    }

    // ── nothing new: yes/no to the last question, small talk, or noise ──
    if (has('order_info', 'who_are_you', 'when_status')) {
      if (has('who_are_you')) this.preface.push(this.t('who'));
      if (has('order_info')) this.preface.push(this.t('order_info'));
      if (has('when_status')) this.preface.push(s.booked ? this.t('booked_ack', this.bookedP()) : this.t('status'));
      if (s.asked) this.reply(this.question()); else this.reply();
      return;
    }
    if (has('off_topic')) return this.steer('redirect');
    if (u.languageRequested) { this.reply(this.question()); return; }
    // Asked what to change, they said "nothing", "it's fine" or "no": the summary they had still stands, but ask once more.
    if (s.asked === 'change' && s.kept && has('deny', 'affirm', 'no_landmark')) {
      const ops = s.kept, r = ops.find((o) => o.type === 'reattempt'), a = ops.find((o) => o.type === 'address');
      if (r?.type === 'reattempt') { d.date = r.date; d.slot = r.slot; }
      if (a?.type === 'address') Object.assign(d, { line1: a.address.line1, landmark: a.address.landmark, noLandmark: !a.address.landmark, pincode: a.address.pincode, city: a.address.city, wantsAddress: true });
      if (ops.some((o) => o.type === 'prepaid')) d.wantsPrepaid = true;
      this.preface.push(this.t('be_sure'));
      return this.propose(ops);
    }
    if (has('deny')) {
      if (s.phase === 'confirming') {
        const wasRto = s.pending?.some((o) => o.type === 'rto');
        if (!wasRto) { s.kept = s.pending!; s.draft = { ...(d.addressOk ? { addressOk: true } : {}) }; }
        return this.ask(wasRto ? 'when' : 'change');
      }
      // "No" to "do you still want it?" is a soft return: confirm, never assume.
      if (s.asked === 'want' || (s.asked === 'when' && this.c.reason === 'CUSTOMER_NOT_REACHABLE' && !s.done.length && !s.wants)) {
        if (!this.c.brandConfig.allow.rto) return this.handoff('return requested; brand requires desk approval');
        return this.propose([{ type: 'rto', reason: 'Customer refused: does not want the order' }]);
      }
      if (s.asked === 'pay') { d.wantsPrepaid = false; return this.advance(); }
    }
    if (has('affirm')) {
      if (s.asked === 'pay') { d.wantsPrepaid = true; return this.advance(); }
      if (s.asked) { if (s.asked === 'want') s.asked = 'when'; return this.advance(); }
    }
    if (has('thanks') && (s.outcome || !s.asked)) { this.reply(this.t('thanks')); return; }
    if (has('greeting', 'thanks')) { this.reply(this.question()); return; }
    return this.steer('unclear');
  }

  /** Off-topic or unreadable: steer back, and stop looping after three tries. */
  private steer(key: 'redirect' | 'unclear') {
    this.s.counts.unclear++;
    if (this.s.counts.unclear > 3) return this.handoff('agent could not understand the customer');
    if (this.s.phase === 'handoff') { this.reply(this.t('handoff')); return; }
    this.reply(this.t(key), this.question());
  }

  private bookedP() { const b = this.s.booked!; return { date: fmtDate(b.date, this.s.lang), slot: fmtSlot(b.slot, this.s.lang) }; }

  /** After a booking or return, further messages must never cause a second write. */
  private async afterDone(u: Understanding, f: { newWhen: boolean; newAddr: boolean; wantsReturn: boolean; money: boolean }): Promise<boolean> {
    const s = this.s, i = u.intents;
    if (s.done.includes('rto')) {
      if (f.newWhen || f.newAddr || i.has('wants_it') || i.has('keep_order') || i.has('family_ordered')) { this.handoff('wants the order after confirming return', 'handoff_after_rto'); return true; }
      if (f.wantsReturn || i.has('affirm') || i.has('thanks') || i.has('when_status') || i.has('deny')) { this.reply(this.t('rto_ack')); return true; }
      return false;
    }
    if (!s.booked) return false;
    const sameDay = !u.when.date || u.when.date === s.booked.date, sameSlot = !u.when.part || u.when.part === s.booked.slot;
    if (f.newWhen && !(sameDay && sameSlot)) { this.handoff('wants to change a booked re-attempt', 'handoff_change', this.bookedP()); return true; }
    if (f.newAddr || i.has('address_wrong')) { this.handoff('address change after booking', 'handoff_change', this.bookedP()); return true; }
    if (f.wantsReturn) { this.handoff('wants to return after booking a re-attempt', 'handoff_change', this.bookedP()); return true; }
    if (i.has('prepaid') && !s.done.includes('prepaid')) { s.draft = { wantsPrepaid: true, addressOk: true }; await this.advance(); return true; }
    if (f.newWhen || i.has('affirm') || i.has('when_status') || i.has('wants_it')) { this.reply(this.t('booked_ack', this.bookedP())); return true; }
    return false;
  }

  /** True when the message only repeats what is already on the table. */
  private restates(u: Understanding, ops: WriteOp[], newWhen: boolean, newAddr: boolean): boolean {
    const r = ops.find((o) => o.type === 'reattempt'), a = ops.find((o) => o.type === 'address');
    if (newWhen) {
      if (r?.type !== 'reattempt' || u.when.alternatives || u.when.invalidDate) return false;
      if ((u.when.date && u.when.date !== r.date) || (u.when.part && u.when.part !== r.slot)) return false;
    }
    if (newAddr) {
      if (a?.type !== 'address' || u.address.badPincode) return false;
      const eq = (x: string | undefined, y: string) => !x || x.toLowerCase() === y.toLowerCase();
      if (!eq(u.address.pincode, a.address.pincode) || !eq(u.address.line1, a.address.line1) || !eq(u.address.landmark, a.address.landmark)) return false;
    }
    return true;
  }

  private static hoursNote(h: Understanding['when']['hours']): string | undefined {
    if (!h) return undefined;
    const f = (x: number) => `${x % 12 || 12} ${x < 12 ? 'AM' : 'PM'}`;
    return h.from !== undefined && h.to !== undefined ? `${f(h.from)} to ${f(h.to)}` : h.from !== undefined ? `after ${f(h.from)}` : `before ${f(h.to!)}`;
  }
  private takeNote(u: Understanding, ops: WriteOp[]) {
    const n = [Turn.hoursNote(u.when.hours), u.consent.note].filter(Boolean).join(', '), r = ops.find((o) => o.type === 'reattempt');
    if (n && r?.type === 'reattempt') r.note = [r.note, n].filter((x, i, a) => x && a.indexOf(x) === i).join(', ');
  }

  /** Merges a day/time into the draft. Returns true if it already replied about a problem. */
  private takeWhen(u: Understanding): boolean {
    const s = this.s, d = s.draft, w = u.when, { today, hour } = this.ports;
    if (w.part) { d.slot = w.part; delete d.note; }
    const note = Turn.hoursNote(w.hours);
    if (note) d.note = note;
    if (w.anytime && !d.slot) d.slot = openSlots(w.date ?? d.date ?? '', today, hour)[0] ?? 'morning';
    if (w.invalidDate) {
      delete d.date;
      this.preface.push(this.t(w.invalidDate === 'past' ? 'day_past' : 'bad_date'));
      this.ask('when');
      return true;
    }
    if (w.alternatives) {
      const ok = w.alternatives.filter((x) => checkDate(x, d.slot, today, hour).ok);
      if (ok.length === 1) d.date = ok[0]!;
      else if (ok.length > 1) {
        delete d.date; s.pending = null; s.phase = 'open'; s.asked = 'when';
        this.reply(this.t('ask_which_day', { days: fmtList(ok.map((x) => fmtDate(x, s.lang)), s.lang) }));
        return true;
      } else d.date = w.alternatives[0]!;
    }
    if (w.date) d.date = w.date;
    if (d.date) {
      const c = checkDate(d.date, d.slot, today, hour);
      if (!c.ok) {
        // They are away past the last day we can book, so any day we offer is another failed delivery.
        if (w.away && c.problem === 'too_far') { delete d.date; this.handoff('customer is away until after the last day we can book'); return true; }
        // A bare "no" makes customers guess; offer the nearest day that works.
        const key: Record<DateProblem, MsgKey> = { no_sunday: 'no_sunday', too_far: 'too_far', day_past: 'day_past', slot_gone: 'slot_gone' };
        this.preface.push(this.t(key[c.problem], { date: fmtDate(this.days().at(-1)!, s.lang) }));
        this.note('date_adjusted', { asked: d.date, offered: c.suggest, why: c.problem });
        d.date = c.suggest;
      }
    }
    return false;
  }

  /** Works out the next question or proposal from everything known so far. */
  private async advance(): Promise<void> {
    const s = this.s, d = s.draft, c = this.c;
    const addressDone = s.done.includes('address');
    const needsAddress = !addressDone && (d.wantsAddress || (c.reason === 'ADDRESS_ISSUE' && !d.addressOk));
    const ops: WriteOp[] = [];

    if (needsAddress) {
      if (!c.brandConfig.allow.address) return this.handoff('address change requested; not enabled for this brand');
      const any = d.line1 || d.landmark || d.pincode;
      if (!any) return this.ask('address');
      // Fill gaps from the address on file only where the customer implied it still holds.
      const line1 = d.line1 ?? c.address.line1;
      if (!hasHouseNumber(line1) || (!d.line1 && /house number missing/i.test(c.remark))) return this.ask('line1');
      const pincode = d.pincode ?? (d.line1 || /pincode/i.test(c.remark) ? undefined : c.address.pincode);
      if (!pincode) return this.ask('pincode');
      if (d.city === undefined) {
        const r = await this.ports.checkPincode(pincode);
        if (r.status !== 'ok') {
          delete d.pincode; s.pending = null; s.phase = 'open'; s.asked = 'pincode'; s.counts.rejects++;
          this.note('pincode_rejected', { why: r.status });
          if (s.counts.rejects > 3) return this.handoff('address is outside the serviceable area');
          this.reply(this.t(r.status === 'invalid' ? 'bad_pincode' : 'unserviceable', { pin: pincode }));
          return;
        }
        d.city = r.city || c.address.city;
      }
      if (!d.landmark && !d.noLandmark) return this.ask('landmark');
      ops.push({ type: 'address', address: { line1: stripCity(line1, d.city), landmark: d.landmark ?? '', city: d.city, pincode } });
    }
    if (d.wantsPrepaid && !s.done.includes('prepaid')) ops.push({ type: 'prepaid' });
    if (!s.booked && d.date && d.slot) ops.push({ type: 'reattempt', date: d.date, slot: d.slot, ...(d.note ? { note: d.note } : {}) });
    if (ops.length) return this.propose(ops);
    if (c.reason === 'COD_NOT_READY' && d.wantsPrepaid === undefined && !d.date && !d.slot && s.asked === 'pay' && !s.done.length) return this.ask('pay');
    return this.ask(d.date ? 'slot' : 'when');
  }

  /** The only place that writes to the TMS, reached only from an explicit yes. */
  private async commit(ops: WriteOp[]): Promise<void> {
    const s = this.s;
    // A "yes" can arrive days after the question. The slot it agrees to may be gone by now.
    const slot = ops.find((o) => o.type === 'reattempt');
    if (slot?.type === 'reattempt') {
      const c = checkDate(slot.date, slot.slot, this.ports.today, this.ports.hour);
      if (!c.ok) {
        this.preface.push(this.t(c.problem === 'slot_gone' ? 'slot_gone' : 'day_past', { date: fmtDate(this.days().at(-1)!, s.lang) }));
        this.note('date_adjusted', { asked: slot.date, offered: c.suggest, why: c.problem });
        s.draft.date = c.suggest;
        return this.propose(ops.map((o) => (o.type === 'reattempt' ? { ...o, date: c.suggest } : o)));
      }
    }
    this.note('customer_confirmed', { ops: ops.map((o) => o.type) });
    const results = await this.ports.execute(ops);
    s.pending = null; s.asked = null;
    const lines: string[] = [];
    let pending = false;
    for (const [n, op] of ops.entries()) {
      const r = results[n];
      if (!r) break;
      if (r.status === 'rejected') {
        this.note('write_rejected', { op: op.type, status: r.httpStatus });
        if (lines.length) this.preface.push(...lines);
        s.counts.rejects++;
        if (op.type === 'address' && /pin/i.test(r.message) && s.counts.rejects <= 3) {
          const pin = op.address.pincode;
          delete s.draft.pincode; delete s.draft.city;
          s.phase = 'open'; s.asked = 'pincode';
          this.reply(this.t('unserviceable', { pin }));
          return;
        }
        if (op.type === 'reattempt' && /date|slot|sunday/i.test(r.message) && s.counts.rejects <= 2) { delete s.draft.date; return this.ask('when'); }
        return this.handoff(`TMS rejected ${op.type} (${r.httpStatus})`, 'write_failed');
      }
      s.done.push(op.type);
      if (op.type === 'reattempt') s.booked = { date: op.date, slot: op.slot };
      if (r.status === 'pending') pending = true; else lines.push(this.doneText(op, r.paymentLink));
    }
    const types = ops.map((o) => o.type);
    // An address or payment fix is the substantive outcome; the slot is part of it.
    const outcome: Outcome = types.includes('rto') ? 'rto' : s.done.includes('address') ? 'address_update' : s.done.includes('prepaid') ? 'prepaid' : 'reattempt';
    this.set('resolved', outcome);
    if (pending) lines.push(this.t('write_pending'));
    // The fix is saved; now find out when to bring it.
    if (!pending && !s.booked && outcome !== 'rto') {
      s.asked = s.draft.date ? 'slot' : 'when'; s.phase = 'open';
      s.draft = { ...(s.draft.date ? { date: s.draft.date } : {}), addressOk: true };
      lines.push(s.asked === 'slot' ? this.question() : this.t('followup_when', { days: this.dayList() }));
    }
    this.reply(lines.join(' '));
  }
}
