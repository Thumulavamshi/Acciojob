import { randomBytes } from 'node:crypto';
import type { Config } from '../config.js';
import type { Db, Queryable } from '../db/client.js';
import { doneMessage, handleMessage, openConversation, openingLanguage, onWriteSettled, reminderText, type AgentPorts, type PincodeResult } from '../agent/engine.js';
import type { CaseContext, ConvState, ReasonCode, WriteOp, WriteResult } from '../agent/types.js';
import { plainCity } from '../agent/address.js';
import { checkDate } from '../agent/dates.js';
import { checkPincode } from '../geo/pincode.js';
import { istDate, istHour, systemClock, type Clock } from '../lib/clock.js';
import { newId, stableHash } from '../lib/ids.js';
import { KeyedMutex } from '../lib/keyedMutex.js';
import { logger } from '../lib/logger.js';
import type { LlmClient } from '../llm/client.js';
import { WriteBack } from '../tms/writeback.js';
import { offersMoney } from '../safety/promises.js';
import { TmsError, type TmsNdr } from '../tms/client.js';
import { brandConfig } from './brands.js';
import type { Bus } from './bus.js';
import type { Tenants } from './tenants.js';
import { addTimeline } from './timeline.js';

export type ConvStatus = 'active' | 'resolved' | 'closed' | 'needs_ops' | 'human' | 'opted_out';
export interface ConvRow {
  id: string; tenant_id: string; ndr_id: string; awb: string; channel: 'web' | 'eval'; chat_token: string; status: ConvStatus; outcome: string | null; lang: string; state: ConvState;
  ops_reason: string | null; assignee: string | null; created_at: Date; updated_at: Date; last_customer_at: Date | null; last_agent_at: Date | null; reminded_at: Date | null; next_nudge_at: Date | null; resolved_at: Date | null; unread: number;
}
export interface NdrRow {
  tenant_id: string; ndr_id: string; awb: string; brand: string; reason_code: ReasonCode; remark: string; attempt_no: number; attempted_at: Date; payment_mode: string; cod_amount: number;
  customer_name: string; phone: string; phone_hash: string; preferred_language: string | null; line1: string; landmark: string | null; city: string; pincode: string; item: string; tms_status: string; source: string; first_seen_at: Date;
}
export interface Reply { id: number; text: string }
/** What a call says out loud for this turn. `sendInChat`: the chat reply is different and should be sent as well. */
export type Speak = (r: { state: ConvState; status: ConvStatus; replies: string[] }) => { text: string; sendInChat: boolean };
export class NotFound extends Error {}
export class Conflict extends Error {}

const REASONS: ReasonCode[] = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY'];

export class Conversations {
  readonly writeBack: WriteBack;
  /** Set when calls are configured: one call to a customer who never replied, before the desk gets it. */
  callSilent?: { allowed: (source: string) => boolean; place: (conv: ConvRow) => Promise<void> };
  /** A demo can't wait hours: an ignored Test NDR that will ring the test number moves in minutes. */
  private waitMin(source: string, usual: number): number { return source === 'test' && this.cfg.VOICE_TEST_NUMBER && this.callSilent?.allowed(source) ? Math.min(usual, this.cfg.VOICE_TEST_WAIT_MIN) : usual; }
  private mutex = new KeyedMutex();
  constructor(private db: Db, private cfg: Config, readonly tenants: Tenants, private bus: Bus, private llm: LlmClient | undefined, private clock: Clock = systemClock) {
    this.writeBack = new WriteBack(db, (t) => tenants.client(t), async (s) => {
      // A write the customer was told was pending has settled: tell them.
      if (!s.row.conversationId || !s.row.announce || s.op.type === 'opt_out') return;
      await this.mutex.run(s.row.conversationId, async () => {
        const v = await this.load(s.row.conversationId!);
        if (v.conv.status === 'opted_out') return;
        const now = this.clock.now();
        const r = onWriteSettled(await this.caseFor(v.ndr), v.conv.state, s.op, s.ok, istDate(now), istHour(now), s.paymentLink);
        await this.say(this.db, v.conv, r.text, 'agent');
        await this.save(v.conv, r.state, v.conv.status === 'human' ? 'human' : ({ open: 'active', confirming: 'active', resolved: 'resolved', closed: 'closed', handoff: 'needs_ops', opted_out: 'opted_out' } as const)[r.state.phase]);
      });
    });
  }

  // ── NDR intake ──
  /** Idempotent: polling and the webhook may both deliver the same event. Returns true the first time. */
  async upsertNdr(tenantId: string, n: TmsNdr, source: 'poll' | 'webhook' | 'eval' | 'test' | 'guest'): Promise<boolean> {
    const phone = n.customer?.phone ?? '';
    const reason = REASONS.includes(n.reason_code as ReasonCode) ? n.reason_code : 'CUSTOMER_NOT_REACHABLE';
    const r = await this.db.query<{ inserted: boolean }>(
      `INSERT INTO ndrs(tenant_id, ndr_id, awb, brand, reason_code, remark, attempt_no, attempted_at, payment_mode, cod_amount, customer_name, phone, phone_hash, preferred_language, line1, landmark, city, pincode, item, tms_status, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       ON CONFLICT (tenant_id, ndr_id) DO UPDATE SET last_seen_at = now(), source = CASE WHEN EXCLUDED.source IN ('test','guest') THEN EXCLUDED.source ELSE ndrs.source END, tms_status = CASE WHEN ndrs.tms_status = 'closed' THEN 'closed' ELSE EXCLUDED.tms_status END
       RETURNING (xmax = 0) AS inserted`,
      [tenantId, n.ndr_id, n.awb, n.brand ?? '', reason, n.courier_remark ?? '', n.attempt_no ?? 1, n.attempted_at, n.payment_mode ?? 'COD', n.cod_amount ?? 0, n.customer?.name ?? '', phone, stableHash(phone.replace(/\D/g, '').slice(-10)),
        n.customer?.preferred_language ?? null, n.address?.line1 ?? '', n.address?.landmark ?? null, n.address?.city ?? '', n.address?.pincode ?? '', (n.items ?? []).map((i) => ((i.qty ?? 1) > 1 ? `${i.name} x${i.qty}` : (i.name ?? ''))).filter(Boolean).join(', '), n.status ?? 'open', source]);
    if (!r[0]?.inserted) return false;
    await addTimeline(this.db, { tenantId, awb: n.awb, type: 'delivery_failed', actor: 'tms', at: n.attempted_at, detail: { reason, remark: n.courier_remark ?? '', attempt: n.attempt_no ?? 1 } });
    await addTimeline(this.db, { tenantId, awb: n.awb, type: 'ndr_received', actor: 'system', detail: { source } });
    this.bus.emit({ kind: 'ndr', awb: n.awb });
    return true;
  }

  async caseFor(n: NdrRow): Promise<CaseContext> {
    return {
      brand: n.brand, brandConfig: await brandConfig(this.db, n.tenant_id, n.brand), reason: n.reason_code, remark: n.remark, customerName: n.customer_name, codAmount: Number(n.cod_amount), paymentMode: n.payment_mode, item: n.item,
      address: { line1: n.line1, city: n.city, pincode: n.pincode, ...(n.landmark ? { landmark: n.landmark } : {}) },
    };
  }

  /**
   * STOP covers the person, not the parcel, so the pilot suppresses by phone.
   * Test shipments (test hooks, and "Test NDR" in the console) are suppressed one
   * by one: the sandbox gives them all the same phone number, so one STOP would
   * silence every later test.
   */
  private optOutKeys(n: NdrRow, channel: string): string[] {
    return channel === 'eval' || n.source === 'test' || n.source === 'guest' ? [`awb:${n.awb}`] : [`awb:${n.awb}`, `phone:${n.phone_hash}`];
  }
  private async suppressed(q: Queryable, n: NdrRow, channel: string): Promise<boolean> {
    const keys = this.optOutKeys(n, channel);
    return (await q.query('SELECT 1 FROM opt_outs WHERE tenant_id=$1 AND scope_key = ANY($2)', [n.tenant_id, keys])).length > 0;
  }

  // ── start ──
  async start(tenantId: string, ndrId: string, channel: 'web' | 'eval', actor: 'agent' | 'ops' = 'agent'): Promise<{ conv: ConvRow; replies: Reply[] }> {
    return this.mutex.run(`start:${tenantId}:${ndrId}`, async () => {
      const ndr = (await this.db.query<NdrRow>('SELECT * FROM ndrs WHERE tenant_id=$1 AND ndr_id=$2', [tenantId, ndrId]))[0];
      if (!ndr) throw new NotFound('NDR not found');
      const prev = (await this.db.query<ConvRow>('SELECT * FROM conversations WHERE tenant_id=$1 AND ndr_id=$2 AND channel=$3 ORDER BY created_at DESC LIMIT 1', [tenantId, ndrId, channel]))[0];
      // A repeated start with no customer reply yet is a retry, not a second conversation.
      if (prev && (channel !== 'eval' || !prev.last_customer_at)) {
        return { conv: prev, replies: await this.db.query<Reply>(`SELECT id, text FROM messages WHERE conversation_id=$1 AND sender='agent' ORDER BY id`, [prev.id]) };
      }
      const c = await this.caseFor(ndr);
      const opened = openConversation(c, openingLanguage(ndr.preferred_language, ndr.city));
      const blocked = await this.suppressed(this.db, ndr, channel);
      if (blocked) opened.state.phase = 'opted_out';
      const now = this.clock.now();
      const conv = await this.db.tx(async (q) => {
        const row = (await q.query<ConvRow>(
          `INSERT INTO conversations(id, tenant_id, ndr_id, awb, channel, chat_token, status, outcome, lang, state, created_at, next_nudge_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
          [newId('conv'), tenantId, ndrId, ndr.awb, channel, randomBytes(18).toString('base64url'), blocked ? 'opted_out' : 'active', blocked ? 'opt_out' : null, opened.state.lang, JSON.stringify(opened.state), now,
            channel === 'eval' || blocked ? null : new Date(now.getTime() + this.waitMin(ndr.source, this.cfg.REMINDER_AFTER_MIN) * 60_000)]))[0]!;
        await addTimeline(q, { tenantId, awb: ndr.awb, conversationId: row.id, type: blocked ? 'outreach_suppressed' : 'conversation_started', actor, detail: blocked ? { why: 'customer opted out earlier' } : { reason: c.reason, lang: opened.state.lang, channel } });
        return row;
      });
      const replies: Reply[] = [];
      if (!blocked) for (const t of opened.replies) replies.push(await this.say(this.db, conv, t, 'agent'));
      return { conv, replies };
    });
  }

  /**
   * The webhook can report a Test NDR before the request that made it has finished,
   * and starts its chat with the usual waits. Bring those forward.
   */
  async hurryTest(id: string): Promise<void> {
    const { conv, ndr } = await this.load(id), at = new Date(this.clock.now().getTime() + this.waitMin(ndr.source, this.cfg.REMINDER_AFTER_MIN) * 60_000);
    if (conv.status === 'active' && !conv.reminded_at && !conv.last_customer_at) await this.db.query('UPDATE conversations SET next_nudge_at=LEAST(next_nudge_at, $2) WHERE id=$1', [id, at]);
  }
  /** The same moment, or the next morning if it falls in the hours when nobody should be disturbed. */
  private awake(at: Date): Date {
    const h = istHour(at), late = h >= this.cfg.QUIET_AFTER_HOUR;
    if (h >= this.cfg.QUIET_BEFORE_HOUR && !late) return at;
    return new Date(Date.parse(`${istDate(new Date(at.getTime() + (late ? 86_400_000 : 0)))}T00:00:00+05:30`) + this.cfg.QUIET_BEFORE_HOUR * 3600_000);
  }
  /** What the agent will do by itself if the customer stays quiet, and when. */
  async nextStep(id: string): Promise<{ what: 'reminder' | 'call' | 'desk'; at: string } | null> {
    const { conv, ndr } = await this.load(id);
    if (conv.status !== 'active' || !conv.next_nudge_at) return null;
    const called = (await this.db.query(`SELECT 1 FROM timeline WHERE conversation_id=$1 AND type='voice_call_placed'`, [id])).length > 0;
    const what = !conv.reminded_at ? 'reminder' : this.callSilent?.allowed(ndr.source) && !conv.last_customer_at && !called ? 'call' : 'desk';
    let at = new Date(Math.max(conv.next_nudge_at.getTime(), this.clock.now().getTime()));
    // Nothing is sent at night, so it waits for the morning.
    if (what !== 'desk') at = this.awake(at);
    return { what, at: at.toISOString() };
  }

  // ── inbound customer message ──
  async receive(conversationId: string, text: string, o: { clientId?: string; budgetMs?: number; nativeScript?: boolean; speak?: Speak } = {}): Promise<{ replies: Reply[]; status: ConvStatus; duplicate?: boolean; spoken?: string | undefined }> {
    return this.mutex.run(conversationId, async () => {
      const { conv, ndr } = await this.load(conversationId);
      const ins = await this.db.query<{ id: number }>(`INSERT INTO messages(conversation_id, sender, text, client_id, via) VALUES ($1,'customer',$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`, [conv.id, text, o.clientId ?? null, o.speak ? 'call' : null]);
      if (!ins.length) {
        // The browser retried after losing our response: hand back what we already said.
        const replies = await this.db.query<Reply & { via: string | null }>(`SELECT id, text, via FROM messages WHERE conversation_id=$1 AND sender='agent' AND id > (SELECT id FROM messages WHERE conversation_id=$1 AND client_id=$2) ORDER BY id`, [conv.id, o.clientId]);
        return { replies, status: conv.status, duplicate: true, spoken: replies.find((r) => r.via === 'call')?.text };
      }
      await this.db.query('UPDATE conversations SET last_customer_at=now(), updated_at=now(), unread=unread+1 WHERE id=$1', [conv.id]);
      await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'customer_replied', actor: 'customer' });
      this.bus.emit({ kind: 'message', conversationId: conv.id, awb: conv.awb });

      const c = await this.caseFor(ndr);
      const now = this.clock.now();
      const ports: AgentPorts = {
        today: istDate(now), hour: istHour(now), llm: conv.status === 'human' ? undefined : this.llm, nativeScript: o.nativeScript,
        checkPincode: (p) => this.pincode(conv.tenant_id, p, o.budgetMs ?? this.cfg.WRITE_BUDGET_MS),
        execute: (ops) => this.execute(conv, ndr, ops, o.budgetMs ?? this.cfg.WRITE_BUDGET_MS),
      };
      if (conv.status === 'human') {
        // The agent stays quiet while a person has the chat, but STOP is still law.
        const probe = await handleMessage(structuredClone(conv.state), c, text, { ...ports, checkPincode: async () => ({ status: 'ok' }), execute: async (ops) => (ops[0]?.type === 'opt_out' ? ports.execute(ops) : ops.map(() => ({ status: 'pending' as const }))) });
        const stopped = probe.state.phase === 'opted_out', status: ConvStatus = stopped ? 'opted_out' : 'human';
        const line = o.speak?.({ state: probe.state, status, replies: stopped ? probe.replies : [] }).text;
        const replies = stopped || line ? [await this.say(this.db, conv, line ?? probe.replies[0]!, 'agent', !!line)] : [];
        if (stopped) await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'opt_out', actor: 'agent' });
        if (stopped) await this.save(conv, probe.state, 'opted_out');
        return { replies, status, spoken: line };
      }

      const r = await handleMessage(conv.state, c, text, ports);
      if (r.usage) {
        const u = r.usage;
        await this.db.query('INSERT INTO llm_calls(conversation_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, latency_ms, cost_inr) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [conv.id, u.model, u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens, u.latencyMs, u.costInr]);
      }
      for (const e of r.events) await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: e.type, actor: 'agent', detail: e.detail ?? {} });
      const replies: Reply[] = [];
      const status: ConvStatus = ({ open: 'active', confirming: 'active', resolved: 'resolved', closed: 'closed', handoff: 'needs_ops', opted_out: 'opted_out' } as const)[r.state.phase];
      // The record must show what was said on the call, not what chat would have said. After STOP, nothing is recorded or sent.
      const line = o.speak && r.replies.length ? o.speak({ state: r.state, status, replies: r.replies }) : undefined;
      if (line) replies.push(await this.say(this.db, conv, line.text, 'agent', true));
      if (!line || line.sendInChat) for (const t of r.replies) replies.push(await this.say(this.db, conv, t, 'agent'));
      if (r.state.handoffReason === 'wrong number') await this.db.query('INSERT INTO opt_outs(tenant_id, scope_key, awb) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [conv.tenant_id, `awb:${conv.awb}`, conv.awb]);
      await this.save(conv, r.state, status);
      return { replies, status, spoken: line?.text };
    });
  }

  /** The opening line of a call that was answered. Safe to repeat: one per call. */
  async recordOpening(conversationId: string, call: string, text: string): Promise<void> {
    await this.db.query(`INSERT INTO messages(conversation_id, sender, text, client_id, via) VALUES ($1,'agent',$2,$3,'call') ON CONFLICT DO NOTHING`, [conversationId, text, `call:${call}:opening`]);
    this.bus.emit({ kind: 'message', conversationId });
  }

  private async execute(conv: ConvRow, ndr: NdrRow, ops: WriteOp[], budgetMs: number): Promise<WriteResult[]> {
    const deadline = Date.now() + budgetMs, out: WriteResult[] = [];
    const target = { tenantId: conv.tenant_id, ndrId: ndr.ndr_id, awb: ndr.awb, conversationId: conv.id };
    let waitFor: string | undefined;
    for (const op of ops) {
      // Local suppression first: it must hold even if the TMS is down.
      if (op.type === 'opt_out') for (const k of this.optOutKeys(ndr, conv.channel))
        await this.db.query('INSERT INTO opt_outs(tenant_id, scope_key, awb) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [conv.tenant_id, k, ndr.awb]);
      const r = await this.writeBack.submit(target, op, Math.max(1_000, deadline - Date.now()), waitFor);
      out.push(r);
      // Don't book a courier to an address the TMS hasn't accepted yet.
      if (r.status === 'pending') waitFor = r.id;
      if (r.status === 'rejected') break;
    }
    return out;
  }

  private pinCache = new Map<string, { at: number; r: PincodeResult }>();
  /** The TMS decides serviceability. If it is down we go on format alone and let the write be the judge. */
  private async pincode(tenantId: string, pin: string, budgetMs: number): Promise<PincodeResult> {
    if (!/^[1-9]\d{5}$/.test(pin)) return { status: 'invalid' };
    const hit = this.pinCache.get(pin);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.r;
    const dir = checkPincode(pin);
    const district = dir.info?.districts[0]?.toLowerCase().replace(/(?<![a-z])[a-z]/g, (x) => x.toUpperCase());
    const city = district && plainCity(district, pin);
    try {
      const v = await (await this.tenants.client(tenantId)).pincode(pin, { deadline: Date.now() + Math.min(budgetMs, 25_000) });
      const r: PincodeResult = !v.valid ? { status: 'invalid' } : !v.serviceable ? { status: 'unserviceable' } : { status: 'ok', city: v.city ?? city };
      if (this.pinCache.size > 5_000) this.pinCache.clear();
      this.pinCache.set(pin, { at: Date.now(), r });
      return r;
    } catch (e) {
      logger.warn({ code: e instanceof TmsError ? e.code : 'unknown' }, 'pincode check unavailable');
      return { status: 'ok', city };
    }
  }

  // ── desk actions ──
  async takeover(id: string, who: string): Promise<void> {
    await this.mutex.run(id, async () => {
      const { conv } = await this.load(id);
      if (conv.status === 'opted_out') throw new Conflict('This customer opted out and must not be messaged');
      await this.db.query(`UPDATE conversations SET status='human', assignee=$2, unread=0, next_nudge_at=NULL, updated_at=now() WHERE id=$1`, [id, who]);
      await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: id, type: 'human_took_over', actor: 'ops', detail: { by: who } });
      this.bus.emit({ kind: 'conversation', conversationId: id, awb: conv.awb });
    });
  }
  async release(id: string): Promise<void> {
    await this.mutex.run(id, async () => {
      const { conv } = await this.load(id);
      if (conv.status !== 'human') throw new Conflict('Nobody has taken over this conversation');
      const s = conv.state;
      const status: ConvStatus = s.booked || s.done.includes('rto') ? 'resolved' : 'active';
      if (s.phase === 'handoff') { s.phase = status === 'resolved' ? 'resolved' : 'open'; s.asked = status === 'resolved' ? null : 'when'; }
      s.counts = { unclear: 0, abuse: 0, promise: 0, rejects: 0 };
      await this.db.query(`UPDATE conversations SET status=$2, assignee=NULL, ops_reason=NULL, state=$3, updated_at=now() WHERE id=$1`, [id, status, JSON.stringify(s)]);
      await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: id, type: 'returned_to_agent', actor: 'ops' });
      this.bus.emit({ kind: 'conversation', conversationId: id, awb: conv.awb });
    });
  }
  async opsSend(id: string, text: string, who: string): Promise<Reply> {
    return this.mutex.run(id, async () => {
      const { conv } = await this.load(id);
      if (conv.status === 'opted_out') throw new Conflict('This customer opted out and must not be messaged');
      if (conv.status !== 'human') throw new Conflict('Take over the conversation before replying');
      const offer = offersMoney(text);
      if (offer) {
        await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: id, type: 'money_promise_blocked', actor: 'system', detail: { by: who } });
        throw new Conflict(`Not sent. “${offer.slice(0, 80)}” reads as an offer of money off or a refund, and nobody can promise that. Please reword it`);
      }
      await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: id, type: 'ops_replied', actor: 'ops', detail: { by: who } });
      return this.say(this.db, conv, text, 'ops');
    });
  }
  /** Desk-entered outcome. Goes through the same outbox, so it can't double-book either. */
  async opsWrite(id: string, op: WriteOp, who: string): Promise<WriteResult> {
    return this.mutex.run(id, async () => {
      const { conv, ndr } = await this.load(id);
      if (conv.status !== 'human') throw new Conflict('Take over the conversation before changing the shipment');
      if (op.type === 'reattempt') {
        // The TMS takes a slot that has already passed, and a booking can't be changed afterwards.
        const now = this.clock.now(), ok = checkDate(op.date, op.slot, istDate(now), istHour(now));
        if (!ok.ok) throw new Conflict({ slot_gone: 'That time has already passed today. Pick a later one', day_past: 'That day has already passed', no_sunday: 'There are no deliveries on Sundays', too_far: 'That day is too far ahead' }[ok.problem]);
      }
      await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: id, type: 'ops_requested_write', actor: 'ops', detail: { op: op.type, by: who } });
      const r = await this.writeBack.submit({ tenantId: conv.tenant_id, ndrId: ndr.ndr_id, awb: ndr.awb, conversationId: id, actor: 'ops' }, op, this.cfg.WRITE_BUDGET_MS);
      if (r.status !== 'rejected') {
        const s = conv.state;
        s.done.push(op.type);
        if (op.type === 'reattempt') s.booked = { date: op.date, slot: op.slot };
        s.outcome = op.type === 'address' ? 'address_update' : op.type === 'opt_out' ? 'opt_out' : op.type;
        await this.save(conv, s, 'human');
        // The customer should hear it from us, not find out when the courier turns up. If it is pending, they hear once it settles.
        if (r.status === 'ok') await this.say(this.db, conv, doneMessage(await this.caseFor(ndr), s, op, r.paymentLink), 'ops');
      }
      return r;
    });
  }

  // ── timers ──
  /** One reminder, then the desk. Never a second nudge (client: "We don't spam"). */
  async nudgeDue(limit = 20): Promise<void> {
    const h = istHour(this.clock.now());
    const quiet = h < this.cfg.QUIET_BEFORE_HOUR || h >= this.cfg.QUIET_AFTER_HOUR;
    const due = await this.db.query<{ id: string }>(`SELECT id FROM conversations WHERE status='active' AND next_nudge_at <= $1 AND (reminded_at IS NOT NULL OR NOT $3) ORDER BY next_nudge_at LIMIT $2`, [this.clock.now(), limit, quiet]);
    for (const d of due) {
      await this.mutex.run(d.id, async () => {
        const { conv, ndr } = await this.load(d.id);
        if (conv.status !== 'active' || !conv.next_nudge_at || conv.next_nudge_at > this.clock.now()) return;
        if (conv.reminded_at) {
          const call = this.callSilent?.allowed(ndr.source) && !conv.last_customer_at;
          // Too late to ring anyone now: keep the call for the morning rather than skip it.
          if (call && quiet && !(await this.db.query(`SELECT 1 FROM timeline WHERE conversation_id=$1 AND type='voice_call_placed'`, [conv.id])).length) { await this.db.query('UPDATE conversations SET next_nudge_at=$2 WHERE id=$1', [conv.id, this.awake(this.clock.now())]); return; }
          if (this.callSilent && call && !quiet && !(await this.db.query(`SELECT 1 FROM timeline WHERE conversation_id=$1 AND type='voice_call_placed'`, [conv.id])).length) {
            const called = await this.callSilent.place(conv).then(() => true, (e: Error) => { logger.warn({ why: e.message }, 'automatic call failed; the desk gets the chat'); return false; });
            if (called) { await this.db.query('UPDATE conversations SET next_nudge_at=$2 WHERE id=$1', [conv.id, new Date(this.clock.now().getTime() + 30 * 60_000)]); return; }
          }
          if (!conv.outcome) await this.db.query(`UPDATE conversations SET outcome='no_reply' WHERE id=$1`, [conv.id]);
          await this.setNeedsOps(conv, conv.last_customer_at ? 'customer went quiet after one reminder' : 'no reply after one reminder');
          return;
        }
        if (await this.suppressed(this.db, ndr, conv.channel)) { conv.state.phase = 'opted_out'; await this.save(conv, conv.state, 'opted_out'); return; }
        // Claim before sending: a crash here loses a reminder rather than sending two.
        await this.db.query('UPDATE conversations SET reminded_at=$2, next_nudge_at=$3 WHERE id=$1', [conv.id, this.clock.now(), new Date(this.clock.now().getTime() + (conv.last_customer_at ? this.cfg.ESCALATE_AFTER_MIN : this.waitMin(ndr.source, this.cfg.ESCALATE_AFTER_MIN)) * 60_000)]);
        await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'reminder_sent', actor: 'agent' });
        await this.say(this.db, conv, reminderText(await this.caseFor(ndr), conv.state, istDate(this.clock.now()), h), 'agent');
      });
    }
  }

  // ── storage helpers ──
  async load(id: string): Promise<{ conv: ConvRow; ndr: NdrRow }> {
    const conv = (await this.db.query<ConvRow>('SELECT * FROM conversations WHERE id=$1', [id]))[0];
    if (!conv) throw new NotFound('Conversation not found');
    const ndr = (await this.db.query<NdrRow>('SELECT * FROM ndrs WHERE tenant_id=$1 AND ndr_id=$2', [conv.tenant_id, conv.ndr_id]))[0]!;
    return { conv, ndr };
  }
  private async say(q: Queryable, conv: ConvRow, text: string, sender: 'agent' | 'ops', onCall = false): Promise<Reply> {
    const m = (await q.query<Reply>('INSERT INTO messages(conversation_id, sender, text, via) VALUES ($1,$2,$3,$4) RETURNING id, text', [conv.id, sender, text, onCall ? 'call' : null]))[0]!;
    await q.query('UPDATE conversations SET last_agent_at=now(), updated_at=now() WHERE id=$1', [conv.id]);
    this.bus.emit({ kind: 'message', conversationId: conv.id, awb: conv.awb });
    return m;
  }
  private async save(conv: ConvRow, s: ConvState, status: ConvStatus): Promise<void> {
    const settled = status === 'resolved' || status === 'closed' || status === 'opted_out';
    // Still waiting on the customer: keep the single reminder armed if it hasn't been used.
    const nudge = status !== 'active' || conv.channel === 'eval' ? null : new Date(this.clock.now().getTime() + (conv.reminded_at ? this.cfg.ESCALATE_AFTER_MIN : this.cfg.REMINDER_AFTER_MIN) * 60_000);
    await this.db.query(
      `UPDATE conversations SET state=$2, status=$3, outcome=$4, lang=$5, ops_reason=$6, next_nudge_at=$7, resolved_at=CASE WHEN $8 THEN COALESCE(resolved_at, now()) ELSE resolved_at END, updated_at=now() WHERE id=$1`,
      [conv.id, JSON.stringify(s), status, s.outcome, s.lang, status === 'needs_ops' ? (s.handoffReason ?? null) : null, nudge, settled]);
    this.bus.emit({ kind: 'conversation', conversationId: conv.id, awb: conv.awb });
  }
  private async setNeedsOps(conv: ConvRow, reason: string): Promise<void> {
    await this.db.query(`UPDATE conversations SET status='needs_ops', ops_reason=$2, next_nudge_at=NULL, updated_at=now() WHERE id=$1`, [conv.id, reason]);
    await addTimeline(this.db, { tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'handed_to_ops', actor: 'system', detail: { reason } });
    this.bus.emit({ kind: 'conversation', conversationId: conv.id, awb: conv.awb });
  }
}
