import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, dur, LANG, OUTCOME, REASON, useLoad, words } from './api.js';
interface M { total: number; contacted: number; replied: number; simulated: number; resolved: number; resolved_by_agent: number; rescued: number; rto: number; needs_ops: number; human: number; opted_out: number; median_resolve_s: number | null; median_first_contact_s: number | null; byReason: G[]; byLang: G[]; byOutcome: { key: string; n: number }[]; disputes: { key: string; n: number }[]; writes: Record<string, number>; cost: { llm_inr: number; llm_reads: number; channel_inr: number; voice_inr: number; calls: number; per_rescue_inr: number | null; per_rescue_replied_inr: number | null; channel_rate_inr: number } }
interface G { key: string; contacted: number; rescued: number }
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function Metrics({ rev }: { rev: number }) {
  const { data: m, error, reload } = useLoad<M>('/api/ops/metrics');
  useEffect(() => { if (rev) reload(); }, [rev, reload]);
  const [note, setNote] = useState(false);
  if (!m) return <div className="center"><p>{error ?? 'Loading…'}</p></div>;
  const over = m.cost.per_rescue_inr != null && m.cost.per_rescue_inr > 10;
  return (
    <main className="metrics">
      <div className="row between"><p className="muted">Everything since launch</p><button className="btn" onClick={() => setNote(true)}>Write Friday’s note</button></div>
      {note && <FridayNote onClose={() => setNote(false)} />}
      {m.simulated > 0 && <p className="note">{m.simulated === m.replied ? 'All' : m.simulated.toLocaleString('en-IN')} of the {m.replied.toLocaleString('en-IN')} customer replies here come from the demo script, not real people.</p>}
      <div className="tiles">
        <Tile label="Rescued" value={pct(m.rescued, m.contacted)} sub={`${m.rescued.toLocaleString('en-IN')} of ${m.contacted.toLocaleString('en-IN')} contacted have a new delivery slot`} />
        <Tile label="Contacted" value={m.contacted.toLocaleString('en-IN')} sub={`of ${m.total.toLocaleString('en-IN')} failed deliveries; ${pct(m.replied, m.contacted)} replied`} />
        <Tile label="Resolved" value={m.resolved.toLocaleString('en-IN')} sub={`${pct(m.resolved_by_agent, m.resolved)} without a person`} />
        <Tile label="Median time to resolve" value={dur(m.median_resolve_s)} sub={<Goal ok={m.median_resolve_s == null ? null : m.median_resolve_s < 7200}>Target: under 2 h</Goal>} />
        <Tile label="Cost per rescue" value={m.cost.per_rescue_inr == null ? '–' : inr(m.cost.per_rescue_inr)} sub={<Goal ok={m.cost.per_rescue_inr == null ? null : !over}>Limit: ₹10</Goal>} />
      </div>
      {over && m.cost.per_rescue_replied_inr != null && <p className="note">Customers who replied cost {inr(m.cost.per_rescue_replied_inr)} per rescue. The rest of the {inr(m.cost.per_rescue_inr!)} is messages to the {(m.contacted - m.replied).toLocaleString('en-IN')} who haven’t replied. In the sandbox those customers are made up, so they can’t.</p>}
      <Safety rev={rev} />
      <div className="charts">
        <Rate title="Rescue rate by failure reason" rows={m.byReason} name={(k) => REASON[k] ?? k} />
        <Rate title="Rescue rate by language" rows={m.byLang} name={(k) => LANG[k] ?? k} />
        <section className="card"><h2>Main outcome of each conversation</h2><table><tbody>{m.byOutcome.map((o) => <tr key={o.key}><th scope="row">{OUTCOME[o.key] ?? words(o.key)}</th><td>{o.n.toLocaleString('en-IN')}</td></tr>)}<tr><th scope="row">Waiting for the desk now</th><td>{(m.needs_ops + m.human).toLocaleString('en-IN')}</td></tr></tbody></table></section>
        <section className="card"><h2>“The courier never came”</h2>{m.disputes.length ? <><p className="muted">{m.disputes.reduce((t, d) => t + d.n, 0).toLocaleString('en-IN')} of {m.replied.toLocaleString('en-IN')} customers who replied say so. It’s their word, not proof, but a city that stands out is worth raising with the courier.</p><table><tbody>{m.disputes.slice(0, 6).map((d) => <tr key={d.key}><th scope="row">{d.key || 'City unknown'}</th><td>{d.n.toLocaleString('en-IN')}</td></tr>)}</tbody></table></> : <p className="muted">No customer has said this yet.</p>}</section>
        <section className="card"><h2>What it cost</h2><table><tbody><tr><th scope="row">AI, {m.cost.llm_reads.toLocaleString('en-IN')} messages read</th><td>{inr(m.cost.llm_inr)}</td></tr><tr><th scope="row">Messages, assumed {inr(m.cost.channel_rate_inr)} each</th><td>{inr(m.cost.channel_inr)}</td></tr>{m.cost.calls > 0 && <tr><th scope="row">Calls, {m.cost.calls} placed</th><td>{inr(m.cost.voice_inr)}</td></tr>}<tr><th scope="row">TMS updates confirmed</th><td>{(m.writes.ok ?? 0).toLocaleString('en-IN')}</td></tr><tr><th scope="row">TMS updates retrying</th><td>{(m.writes.pending ?? 0).toLocaleString('en-IN')}</td></tr></tbody></table></section>
      </div>
      <p className="muted defs">Rescued means the TMS accepted a new delivery slot. It does not mean delivered: RTO rate and re-attempt success need the courier’s delivery result, which the sandbox doesn’t report.</p>
    </main>
  );
}
/** The kick-off call asks for "a story for finance" when a rescue costs more than ₹10. Drafted from the week's numbers, for a person to edit and send. */
function FridayNote({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), { data: f, error } = useLoad<{ note: string }>('/api/ops/friday'), [text, setText] = useState(''), [copied, setCopied] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => { if (f) setText(f.note); }, [f]);
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { ref.current?.querySelector('textarea')?.select(); } };
  return <dialog ref={ref} className="why-dlg" onClose={onClose}><h2>Friday’s note, for ops and finance</h2><p className="muted">Written from the last 7 days. Edit it before you send it.</p>
    {f ? <textarea rows={18} value={text} onChange={(e) => setText(e.target.value)} aria-label="Friday’s note" /> : <p className="muted">{error ?? 'Adding up the week…'}</p>}
    <div className="row">{f && <button className="btn primary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy note'}</button>}<button className="btn" onClick={() => ref.current?.close()}>Close</button></div></dialog>;
}
interface Check { checked: number; found: { awb: string; what: string }[] }
/** Counted from stored messages and bookings, not assumed from the design. */
function Safety({ rev }: { rev: number }) {
  const { data: a, error, reload } = useLoad<{ double_bookings: Check; after_stop: Check; money: Check }>('/api/ops/audit');
  const [tms, setTms] = useState<(Check & { unanswered: number }) | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  // Reads every message sent, so at most once a minute however busy the desk is.
  const last = useRef(Date.now());
  useEffect(() => { if (rev && Date.now() - last.current > 60_000) { last.current = Date.now(); reload(); } }, [rev, reload]);
  const ask = async () => { setBusy(true); setErr(''); try { setTms(await api('/api/ops/audit/tms', { method: 'POST', body: {} })); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  const n = (x: number) => x.toLocaleString('en-IN');
  if (!a) return error ? <p className="err">{error}</p> : null;
  const rows: [string, Check, string][] = [['Shipments booked twice', a.double_bookings, `${n(a.double_bookings.checked)} booked shipments checked`], ['Messages sent after STOP', a.after_stop, `${n(a.after_stop.checked)} ${a.after_stop.checked === 1 ? 'customer' : 'customers'} said STOP`], ['Promises of money', a.money, `${n(a.money.checked)} messages read, the desk’s included`]];
  return <section className="card safety"><div className="row between"><div><h2>Must stay at zero</h2><p className="muted">If any of these isn’t zero, stop outreach and look.</p></div><button className="btn" disabled={busy || !a.double_bookings.checked} onClick={() => void ask()}>{busy ? 'Asking the TMS…' : 'Check bookings in the TMS'}</button></div>
    <div className="zeros">{rows.map(([name, c, sub]) => <div key={name}><strong className={c.found.length ? 'g-no' : 'g-ok'}>{c.found.length}</strong><p>{name}</p><span className="muted">{sub}</span>{c.found.slice(0, 5).map((f, i) => <p key={i} className="err"><span className="mono">{f.awb}</span>: {f.what}</p>)}</div>)}</div>
    {err && <p className="err" role="alert">{err}</p>}
    {tms && <p role="status">{tms.found.length ? <b className="g-no">{tms.found.length} of {tms.checked} don’t match the TMS. </b> : tms.checked ? <><b className="g-ok">✓ </b>The TMS agrees on the last {tms.checked} {tms.checked === 1 ? 'booking' : 'bookings'}: one each, same slot. </> : null}{tms.unanswered > 0 && `${tms.unanswered} got no answer; try again in a minute. `}{tms.found.map((f) => `${f.awb}: ${f.what}`).join('. ')}</p>}
  </section>;
}
const Tile = ({ label, value, sub }: { label: string; value: string; sub: ReactNode }) => <div className="tile"><p>{label}</p><strong>{value}</strong><span>{sub}</span></div>;
const Goal = ({ ok, children }: { ok: boolean | null; children: ReactNode }) => <>{ok == null ? '' : ok ? <b className="g-ok">✓ Met. </b> : <b className="g-no">✕ Missed. </b>}{children}</>;
function Rate({ title, rows, name }: { title: string; rows: G[]; name: (k: string) => string }) {
  const [table, setTable] = useState(false);
  return <section className="card"><div className="row between"><h2>{title}</h2>{rows.length > 0 && <button className="link" onClick={() => setTable(!table)}>{table ? 'Chart' : 'Table'}</button>}</div><p className="muted">Share of customers who replied</p>
    {!rows.length ? <p className="empty">No replies yet.</p> : table ? <table><thead><tr><th>Group</th><td>Replied</td><td>Rescued</td><td>Rate</td></tr></thead><tbody>{rows.map((r) => <tr key={r.key}><th scope="row">{name(r.key)}</th><td>{r.contacted}</td><td>{r.rescued}</td><td>{pct(r.rescued, r.contacted)}</td></tr>)}</tbody></table>
      : <div className="bars">{rows.map((r) => <div key={r.key} className="bar" tabIndex={0} data-tip={`${r.rescued} of ${r.contacted} rescued`}><span>{name(r.key)}</span><div><i style={{ width: `${(r.rescued / Math.max(1, r.contacted)) * 100}%` }} /><em>{pct(r.rescued, r.contacted)}</em></div></div>)}</div>}</section>;
}
