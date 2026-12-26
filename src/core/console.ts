import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { maskPhone } from '../safety/pii.js';

export interface ListFilter { status?: string | undefined; reason?: string | undefined; brand?: string | undefined; lang?: string | undefined; q?: string | undefined; page: number }
const PAGE = 40;

/** Read models for the ops console. */
export class ConsoleQueries {
  constructor(private db: Db, private cfg: Config, private tenantId: string | undefined) {}

  async list(f: ListFilter) {
    const where = ['n.tenant_id = $1'], p: unknown[] = [this.tenantId ?? ''];
    const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replaceAll('?', `$${p.length}`)); };
    if (f.status === 'not_contacted') where.push('c.id IS NULL');
    else if (f.status === 'awaiting') where.push(`c.status='active'`);
    else if (f.status) add('c.status = ?', f.status);
    if (f.reason) add('n.reason_code = ?', f.reason);
    if (f.brand) add('n.brand = ?', f.brand);
    if (f.lang) add('c.lang = ?', f.lang);
    if (f.q) add(`(n.awb ILIKE '%' || ? || '%' OR n.customer_name ILIKE '%' || ? || '%' OR right(n.phone, 4) = ?)`, f.q);
    const from = `FROM ndrs n LEFT JOIN conversations c ON c.tenant_id=n.tenant_id AND c.ndr_id=n.ndr_id AND c.channel='web' WHERE ${where.join(' AND ')}`;
    const [rows, total] = await Promise.all([
      this.db.query<Record<string, unknown>>(
        `SELECT n.ndr_id, n.awb, n.brand, n.reason_code, n.city, n.customer_name, n.item, n.cod_amount, n.attempted_at, n.attempt_no, c.id, c.status, c.outcome, c.lang, c.ops_reason, c.assignee, c.unread, c.updated_at, c.reminded_at,
          (SELECT m.text FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_text, (SELECT m.sender FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_sender
         ${from} ORDER BY (c.status='needs_ops') DESC NULLS LAST, c.updated_at DESC NULLS LAST, n.attempted_at DESC LIMIT ${PAGE} OFFSET ${(f.page - 1) * PAGE}`, p),
      this.db.query<{ n: number }>(`SELECT count(*) AS n ${from}`, p)]);
    return { rows: rows.map((r) => ({ ...r, last_text: String(r.last_text ?? '').slice(0, 140) })), total: total[0]!.n, page: f.page, pageSize: PAGE };
  }

  async facets() {
    const t = [this.tenantId ?? ''];
    const [status, brands, reasons, un] = await Promise.all([
      this.db.query<{ status: string; n: number }>(`SELECT status, count(*) AS n FROM conversations WHERE tenant_id=$1 AND channel='web' GROUP BY 1`, t),
      this.db.query<{ brand: string }>('SELECT DISTINCT brand FROM ndrs WHERE tenant_id=$1 ORDER BY 1', t),
      this.db.query<{ reason_code: string }>('SELECT DISTINCT reason_code FROM ndrs WHERE tenant_id=$1 ORDER BY 1', t),
      this.db.query<{ n: number }>(`SELECT count(*) AS n FROM ndrs n WHERE tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant_id=n.tenant_id AND c.ndr_id=n.ndr_id AND c.channel='web')`, t)]);
    return { status: { ...Object.fromEntries(status.map((s) => [s.status, s.n])), not_contacted: un[0]!.n }, brands: brands.map((b) => b.brand), reasons: reasons.map((r) => r.reason_code) };
  }

  async detail(id: string) {
    const c = (await this.db.query<Record<string, unknown>>(
      `SELECT c.id, c.status, c.outcome, c.lang, c.ops_reason, c.assignee, c.chat_token, c.created_at, c.resolved_at, c.reminded_at, c.next_nudge_at, c.state->'booked' AS booked, n.ndr_id, n.awb, n.brand, n.reason_code, n.remark, n.attempt_no, n.attempted_at, n.source = 'test' AS is_test,
        n.payment_mode, n.cod_amount, n.item, n.customer_name, n.phone, n.line1, n.landmark, n.city, n.pincode FROM conversations c JOIN ndrs n ON n.tenant_id=c.tenant_id AND n.ndr_id=c.ndr_id WHERE c.id=$1 AND c.tenant_id=$2`, [id, this.tenantId ?? '']))[0];
    if (!c) return undefined;
    const [messages, timeline, writes, cost] = await Promise.all([
      this.db.query('SELECT id, sender, text, via, created_at FROM messages WHERE conversation_id=$1 ORDER BY id', [id]),
      this.db.query('SELECT id, at, type, actor, detail FROM timeline WHERE tenant_id=$1 AND awb=$2 ORDER BY at, id', [this.tenantId, c.awb]),
      this.db.query('SELECT id, type, status, attempts, error_code, error, actor, created_at, settled_at FROM write_ops WHERE tenant_id=$1 AND ndr_id=$2 ORDER BY created_at', [this.tenantId, c.ndr_id]),
      this.db.query<{ c: number }>('SELECT COALESCE(sum(cost_inr),0) AS c FROM llm_calls WHERE conversation_id=$1', [id])]);
    return { ...c, phone: maskPhone(String(c.phone)), messages, timeline, writes, llm_cost_inr: Number(cost[0]!.c) };
  }

  /**
   * "Rescued" is counted strictly: the TMS has accepted a new delivery slot.
   * A corrected address or a payment switch alone leaves the parcel in NDR.
   */
  async metrics() {
    const t = [this.tenantId ?? ''];
    const [a] = await this.db.query<Record<string, number | null>>(
      `WITH c AS (SELECT c.*, n.attempted_at, n.first_seen_at,
          EXISTS (SELECT 1 FROM write_ops w WHERE w.tenant_id=c.tenant_id AND w.ndr_id=c.ndr_id AND w.type='reattempt' AND w.status='ok') AS rescued,
          EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.sender IN ('agent','ops')) AS contacted
        FROM conversations c JOIN ndrs n ON n.tenant_id=c.tenant_id AND n.ndr_id=c.ndr_id WHERE c.tenant_id=$1 AND c.channel='web')
       SELECT (SELECT count(*) FROM ndrs WHERE tenant_id=$1) AS total, count(*) FILTER (WHERE contacted) AS contacted, count(*) FILTER (WHERE last_customer_at IS NOT NULL) AS replied,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.client_id LIKE 'sim-%')) AS simulated,
        count(*) FILTER (WHERE status='resolved') AS resolved, count(*) FILTER (WHERE rescued) AS rescued, count(*) FILTER (WHERE outcome='rto') AS rto, count(*) FILTER (WHERE status='needs_ops') AS needs_ops,
        count(*) FILTER (WHERE status='opted_out') AS opted_out, count(*) FILTER (WHERE status='human') AS human, count(*) FILTER (WHERE status='resolved' AND NOT EXISTS (SELECT 1 FROM timeline tl WHERE tl.conversation_id=c.id AND tl.type='human_took_over')) AS resolved_by_agent,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM resolved_at - created_at)) FILTER (WHERE status='resolved') AS median_resolve_s,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM created_at - first_seen_at)) AS median_first_contact_s FROM c`, t);
    const [disputes, byReason, byLang, byOutcome, cost, wr] = await Promise.all([
      this.db.query<{ key: string; n: number }>(`SELECT n.city AS key, count(DISTINCT t.conversation_id) AS n FROM timeline t JOIN conversations c ON c.id=t.conversation_id JOIN ndrs n ON n.tenant_id=c.tenant_id AND n.ndr_id=c.ndr_id WHERE t.tenant_id=$1 AND t.type='attempt_disputed' AND c.channel='web' GROUP BY 1 ORDER BY 2 DESC`, t),
      this.db.query(`SELECT n.reason_code AS key, count(*) AS contacted, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM write_ops w WHERE w.tenant_id=c.tenant_id AND w.ndr_id=c.ndr_id AND w.type='reattempt' AND w.status='ok')) AS rescued
         FROM conversations c JOIN ndrs n ON n.tenant_id=c.tenant_id AND n.ndr_id=c.ndr_id WHERE c.tenant_id=$1 AND c.channel='web' AND c.last_customer_at IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`, t),
      this.db.query(`SELECT lang AS key, count(*) AS contacted, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM write_ops w WHERE w.tenant_id=c.tenant_id AND w.ndr_id=c.ndr_id AND w.type='reattempt' AND w.status='ok')) AS rescued
         FROM conversations c WHERE tenant_id=$1 AND channel='web' AND last_customer_at IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`, t),
      this.db.query(`SELECT outcome AS key, count(*) AS n FROM conversations WHERE tenant_id=$1 AND channel='web' AND outcome IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`, t),
      this.db.query<{ llm: number; reads: number; calls: number; msgs: number; msgs_replied: number }>(`SELECT (SELECT count(*) FROM llm_calls l JOIN conversations c ON c.id=l.conversation_id WHERE c.tenant_id=$1 AND c.channel='web') AS reads, (SELECT count(*) FROM timeline tl WHERE tl.tenant_id=$1 AND tl.type='voice_call_placed') AS calls, (SELECT COALESCE(sum(l.cost_inr),0) FROM llm_calls l JOIN conversations c ON c.id=l.conversation_id WHERE c.tenant_id=$1 AND c.channel='web') AS llm, (SELECT count(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.tenant_id=$1 AND c.channel='web' AND m.sender<>'customer' AND m.via IS NULL) AS msgs, (SELECT count(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.tenant_id=$1 AND c.channel='web' AND m.sender<>'customer' AND m.via IS NULL AND c.last_customer_at IS NOT NULL) AS msgs_replied`, t),
      this.db.query<{ status: string; n: number }>('SELECT status, count(*) AS n FROM write_ops WHERE tenant_id=$1 GROUP BY 1', t)]);
    const llm = Number(cost[0]!.llm), channel = cost[0]!.msgs * this.cfg.CHANNEL_COST_INR, voice = Number(cost[0]!.calls) * this.cfg.VOICE_COST_INR, rescued = Number(a!.rescued);
    return { ...a, disputes, byReason, byLang, byOutcome, writes: Object.fromEntries(wr.map((w) => [w.status, w.n])), cost: { llm_inr: llm, llm_reads: Number(cost[0]!.reads), channel_inr: channel, voice_inr: voice, calls: Number(cost[0]!.calls), per_rescue_inr: rescued ? (llm + channel + voice) / rescued : null, per_rescue_replied_inr: rescued ? (llm + cost[0]!.msgs_replied * this.cfg.CHANNEL_COST_INR + voice) / rescued : null, channel_rate_inr: this.cfg.CHANNEL_COST_INR } };
  }
}
