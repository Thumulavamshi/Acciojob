import { useEffect, useState, type ReactNode } from 'react';
import { dur, LANG, OUTCOME, REASON, useLoad, words } from './api.js';
interface M { total: number; contacted: number; replied: number; simulated: number; resolved: number; resolved_by_agent: number; rescued: number; rto: number; needs_ops: number; human: number; opted_out: number; median_resolve_s: number | null; median_first_contact_s: number | null; byReason: G[]; byLang: G[]; byOutcome: { key: string; n: number }[]; writes: Record<string, number>; cost: { llm_inr: number; llm_reads: number; channel_inr: number; voice_inr: number; calls: number; per_rescue_inr: number | null; per_rescue_replied_inr: number | null; channel_rate_inr: number } }
interface G { key: string; contacted: number; rescued: number }
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function Metrics({ rev }: { rev: number }) {
  const { data: m, error, reload } = useLoad<M>('/api/ops/metrics');
  useEffect(() => { if (rev) reload(); }, [rev, reload]);
  if (!m) return <div className="center"><p>{error ?? 'Loading…'}</p></div>;
  const over = m.cost.per_rescue_inr != null && m.cost.per_rescue_inr > 10;
  return (
    <main className="metrics">
      {m.simulated > 0 && <p className="note">{m.simulated === m.replied ? 'All' : m.simulated.toLocaleString('en-IN')} of the {m.replied.toLocaleString('en-IN')} customer replies here come from the demo script, not real people.</p>}
      <div className="tiles">
        <Tile label="Rescued" value={pct(m.rescued, m.contacted)} sub={`${m.rescued.toLocaleString('en-IN')} of ${m.contacted.toLocaleString('en-IN')} contacted have a new delivery slot`} />
        <Tile label="Contacted" value={m.contacted.toLocaleString('en-IN')} sub={`of ${m.total.toLocaleString('en-IN')} failed deliveries; ${pct(m.replied, m.contacted)} replied`} />
        <Tile label="Resolved" value={m.resolved.toLocaleString('en-IN')} sub={`${pct(m.resolved_by_agent, m.resolved)} without a person`} />
        <Tile label="Median time to resolve" value={dur(m.median_resolve_s)} sub={<Goal ok={m.median_resolve_s == null ? null : m.median_resolve_s < 7200}>Target: under 2 h</Goal>} />
        <Tile label="Cost per rescue" value={m.cost.per_rescue_inr == null ? '–' : inr(m.cost.per_rescue_inr)} sub={<Goal ok={m.cost.per_rescue_inr == null ? null : !over}>Limit: ₹10</Goal>} />
      </div>
      {over && m.cost.per_rescue_replied_inr != null && <p className="note">Customers who replied cost {inr(m.cost.per_rescue_replied_inr)} per rescue. The rest of the {inr(m.cost.per_rescue_inr!)} is messages to the {(m.contacted - m.replied).toLocaleString('en-IN')} who haven’t replied. In the sandbox those customers are made up, so they can’t.</p>}
      <div className="charts">
        <Rate title="Rescue rate by failure reason" rows={m.byReason} name={(k) => REASON[k] ?? k} />
        <Rate title="Rescue rate by language" rows={m.byLang} name={(k) => LANG[k] ?? k} />
        <section className="card"><h2>Main outcome of each conversation</h2><table><tbody>{m.byOutcome.map((o) => <tr key={o.key}><th scope="row">{OUTCOME[o.key] ?? words(o.key)}</th><td>{o.n.toLocaleString('en-IN')}</td></tr>)}<tr><th scope="row">Waiting for the desk now</th><td>{(m.needs_ops + m.human).toLocaleString('en-IN')}</td></tr></tbody></table></section>
        <section className="card"><h2>What it cost</h2><table><tbody><tr><th scope="row">AI, {m.cost.llm_reads.toLocaleString('en-IN')} messages read</th><td>{inr(m.cost.llm_inr)}</td></tr><tr><th scope="row">Messages, assumed {inr(m.cost.channel_rate_inr)} each</th><td>{inr(m.cost.channel_inr)}</td></tr>{m.cost.calls > 0 && <tr><th scope="row">Calls, {m.cost.calls} placed</th><td>{inr(m.cost.voice_inr)}</td></tr>}<tr><th scope="row">TMS updates confirmed</th><td>{(m.writes.ok ?? 0).toLocaleString('en-IN')}</td></tr><tr><th scope="row">TMS updates retrying</th><td>{(m.writes.pending ?? 0).toLocaleString('en-IN')}</td></tr></tbody></table></section>
      </div>
      <p className="muted defs">Rescued means the TMS accepted a new delivery slot. It does not mean delivered: RTO rate and re-attempt success need the courier’s delivery result, which the sandbox doesn’t report.</p>
    </main>
  );
}
const Tile = ({ label, value, sub }: { label: string; value: string; sub: ReactNode }) => <div className="tile"><p>{label}</p><strong>{value}</strong><span>{sub}</span></div>;
const Goal = ({ ok, children }: { ok: boolean | null; children: ReactNode }) => <>{ok == null ? '' : ok ? <b className="g-ok">✓ Met. </b> : <b className="g-no">✕ Missed. </b>}{children}</>;
function Rate({ title, rows, name }: { title: string; rows: G[]; name: (k: string) => string }) {
  const [table, setTable] = useState(false);
  return <section className="card"><div className="row between"><h2>{title}</h2>{rows.length > 0 && <button className="link" onClick={() => setTable(!table)}>{table ? 'Chart' : 'Table'}</button>}</div><p className="muted">Share of customers who replied</p>
    {!rows.length ? <p className="empty">No replies yet.</p> : table ? <table><thead><tr><th>Group</th><td>Replied</td><td>Rescued</td><td>Rate</td></tr></thead><tbody>{rows.map((r) => <tr key={r.key}><th scope="row">{name(r.key)}</th><td>{r.contacted}</td><td>{r.rescued}</td><td>{pct(r.rescued, r.contacted)}</td></tr>)}</tbody></table>
      : <div className="bars">{rows.map((r) => <div key={r.key} className="bar" tabIndex={0} data-tip={`${r.rescued} of ${r.contacted} rescued`}><span>{name(r.key)}</span><div><i style={{ width: `${(r.rescued / Math.max(1, r.contacted)) * 100}%` }} /><em>{pct(r.rescued, r.contacted)}</em></div></div>)}</div>}</section>;
}
