import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ago, api, day, LANG, OUTCOME, REASON, STATUS, time, useLoad, words } from './api.js';
import { Linkify } from './Chat.js';
import type { Me } from './Console.js';

interface Row { ndr_id: string; awb: string; brand: string; reason_code: string; city: string; customer_name: string; attempted_at: string; id: string | null; status: string | null; outcome: string | null; lang: string | null; ops_reason: string | null; unread: number | null; updated_at: string | null; last_text: string; last_sender: string | null }
interface List { rows: Row[]; total: number; page: number; pageSize: number }
interface Facets { status: Record<string, number>; brands: string[]; reasons: string[] }
interface Detail { id: string; status: string; outcome: string | null; lang: string; ops_reason: string | null; assignee: string | null; chat_token: string; next: { what: 'reminder' | 'call' | 'desk'; at: string } | null; reminded_at: string | null; booked: { date: string; slot: string } | null; awb: string; is_test: boolean; brand: string; reason_code: string; remark: string; attempt_no: number; attempted_at: string; payment_mode: string; cod_amount: number; item: string; customer_name: string; phone: string; line1: string; landmark: string | null; city: string; pincode: string; llm_cost_inr: number;
  messages: { id: number; sender: string; text: string; via: string | null; created_at: string }[]; timeline: { id: number; at: string; type: string; actor: string; detail: Record<string, unknown> }[]; writes: { id: string; type: string; status: string; attempts: number; error: string | null }[] }

export const Badge = ({ s }: { s: string }) => { const x = STATUS[s] ?? { label: s, icon: '', tone: 'mute' }; return <span className={`badge ${x.tone}`}><i aria-hidden>{x.icon}</i>{x.label}</span>; };
const VIEWS = ['', 'needs_ops', 'human', 'awaiting', 'resolved', 'closed', 'opted_out', 'not_contacted'];

export function Desk({ me, rev }: { me: Me; rev: number }) {
  const [f, setF] = useState({ status: '', reason: '', brand: '', lang: '', q: '', page: 1 });
  const [q, setQ] = useState(''), [sel, setSel] = useState<string | null>(null), [test, setTest] = useState(false), [err, setErr] = useState('');
  useEffect(() => { const t = setTimeout(() => setF((p) => (p.q === q ? p : { ...p, q, page: 1 })), 250); return () => clearTimeout(t); }, [q]);
  const list = useLoad<List>(`/api/ops/conversations?${new URLSearchParams(Object.entries(f).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`), facets = useLoad<Facets>('/api/ops/facets');
  useEffect(() => { if (rev) { list.reload(); facets.reload(); } }, [rev]); // eslint-disable-line
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v, page: 1 }));
  const open = async (r: Row) => { setErr(''); if (r.id) return setSel(r.id); try { const c = await api<{ id: string }>(`/api/ops/ndrs/${r.ndr_id}/start`, { method: 'POST', body: {} }); setSel(c.id); list.reload(); } catch (e) { setErr((e as Error).message); } };
  const count = (v: string) => facets.data?.status[v === 'awaiting' ? 'active' : v];
  const L = list.data, pages = L ? Math.max(1, Math.ceil(L.total / L.pageSize)) : 1, filtered = !!(f.reason || f.brand || f.lang || f.q);
  return (
    <div className={`desk ${sel ? 'has-sel' : ''}`}>
      <section className="list" aria-label="Shipments">
        <div className="views">{VIEWS.map((v) => <button key={v} aria-pressed={f.status === v} onClick={() => set('status', v)}>{v ? STATUS[v === 'awaiting' ? 'active' : v]!.label : 'All'}{v && count(v) ? <b>{count(v)!.toLocaleString('en-IN')}</b> : null}</button>)}</div>
        <div className="filters">
          <input type="search" placeholder="AWB, name or last 4 digits" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Reason" value={f.reason} onChange={(e) => set('reason', e.target.value)}><option value="">Any reason</option>{facets.data?.reasons.map((r) => <option key={r} value={r}>{REASON[r] ?? r}</option>)}</select>
          <select aria-label="Brand" value={f.brand} onChange={(e) => set('brand', e.target.value)}><option value="">Any brand</option>{facets.data?.brands.map((b) => <option key={b}>{b}</option>)}</select>
          <select aria-label="Language" value={f.lang} onChange={(e) => set('lang', e.target.value)}><option value="">Any language</option>{Object.entries(LANG).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </div>
        {(err || list.error) && <p className="err pad" role="alert">{err || list.error}</p>}
        <ul>{L?.rows.map((r) => (
          <li key={r.ndr_id}><button className="item" aria-current={!!r.id && r.id === sel} onClick={() => void open(r)}>
            <span className="l1"><b>{r.customer_name}</b><time>{ago(r.updated_at ?? r.attempted_at)}</time></span>
            <span className="l2">{REASON[r.reason_code]} · {r.brand} · {r.city}</span>
            <span className="l3">{r.last_text ? `${r.last_sender === 'customer' ? '' : r.last_sender === 'ops' ? 'Desk: ' : 'Agent: '}${r.last_text}` : 'Click to start the conversation'}</span>
            <span className="l4"><Badge s={r.status ?? 'not_contacted'} />{r.outcome && r.status !== 'opted_out' && <span className="muted">{OUTCOME[r.outcome] ?? words(r.outcome)}</span>}{!!r.unread && r.unread > 0 && r.id !== sel && <span className="dot" aria-label="Unread" />}</span>
          </button></li>))}
          {L && !L.rows.length && <li className="empty">{filtered || f.status ? <>Nothing matches. <button className="link" onClick={() => { setQ(''); setF({ status: '', reason: '', brand: '', lang: '', q: '', page: 1 }); }}>Clear filters</button></> : 'No failed deliveries yet. They appear here as the TMS reports them.'}</li>}
        </ul>
        <div className="pager"><button className="btn" disabled={f.page <= 1} onClick={() => setF((p) => ({ ...p, page: p.page - 1 }))}>Previous</button><span>{L ? `${f.page} of ${pages}` : ''}</span><button className="btn" disabled={f.page >= pages} onClick={() => setF((p) => ({ ...p, page: p.page + 1 }))}>Next</button><button className="btn" onClick={() => setTest(true)} disabled={!me.pilotConfigured}>Test NDR</button></div>
      </section>
      {sel ? <Conversation key={sel} id={sel} rev={rev} me={me} onBack={() => setSel(null)} /> : <section className="nothing"><p>Pick a shipment to see its conversation.</p></section>}
      {test && <TestNdr onClose={() => setTest(false)} onDone={(id) => { setTest(false); setSel(id); list.reload(); }} />}
    </div>
  );
}

function Conversation({ id, rev, me, onBack }: { id: string; rev: number; me: Me; onBack: () => void }) {
  const { data: d, error, reload } = useLoad<Detail>(`/api/ops/conversations/${id}`);
  const [text, setText] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [act, setAct] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (rev) reload(); }, [rev, reload]);
  useLayoutEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [d?.messages.length]);
  if (!d) return <section className="nothing"><p>{error ?? 'Loading…'}</p></section>;
  const run = async (path: string, body: unknown = {}) => { setBusy(true); setErr(''); try { return await api<{ status?: string; message?: string }>(`/api/ops/conversations/${id}/${path}`, { method: 'POST', body }); } catch (e) { setErr((e as Error).message); return null; } finally { setBusy(false); reload(); } };
  const human = d.status === 'human', stuck = d.writes.filter((w) => w.status === 'pending');
  const send = async (e: FormEvent) => { e.preventDefault(); if (text.trim() && (await run('messages', { text }))) setText(''); };
  const doAct = async (op: unknown) => { const r = await run('actions', op); if (r?.status === 'rejected') setErr(`The TMS refused this: ${r.message}`); else if (r) { setAct(''); if (r.status === 'pending') setErr('The TMS is slow. This is saved and will keep retrying by itself.'); } };
  return (
    <>
      <section className="conv" aria-label="Conversation">
        <header><button className="btn back" onClick={onBack}>Back</button><div><h2>{d.customer_name}</h2><p><Badge s={d.status} /> {LANG[d.lang]}{human && d.assignee ? ` · ${d.assignee}` : ''}</p></div>
          <div className="row">{human ? <button className="btn" disabled={busy} onClick={() => void run('release')}>Give back to agent</button> : d.status !== 'opted_out' && <button className="btn primary" disabled={busy} onClick={() => void run('takeover')}>Take over</button>}</div></header>
        {d.status === 'needs_ops' && <p className="why"><b>Why it’s here:</b> {d.ops_reason ?? 'needs a person'}</p>}
        <div className="msgs" ref={box}>{d.messages.map((m, i) => { const nd = i === 0 || day(m.created_at) !== day(d.messages[i - 1]!.created_at); return <div key={m.id} className="mrow">{nd && <p className="dsep">{day(m.created_at)}</p>}<div className={`bub ${m.sender === 'customer' ? 'them' : 'me'}`}>{m.sender === 'ops' && <b>Desk</b>}{m.via === 'call' && <em className="via">On a call</em>}<span><Linkify text={m.text} /></span><time>{time(m.created_at)}</time></div></div>; })}{!d.messages.length && <p className="empty">Nothing was sent. This customer opted out earlier.</p>}</div>
        {err && <p className="err pad" role="alert">{err}</p>}
        {human ? <form className="reply" onSubmit={(e) => void send(e)}><textarea rows={2} value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} placeholder="Reply to the customer. No refunds, discounts or free delivery." aria-label="Reply" onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) void send(e); }} /><button className="btn primary" disabled={busy || !text.trim()}>Send</button></form>
          : <p className="hint">{d.status === 'opted_out' ? `This customer sent STOP. Nobody can message them.${d.is_test ? ' Test NDRs share one phone number, so STOP covers only this parcel. For real customers it covers every parcel to their number.' : ''}` : `The agent is handling this. ${d.next ? `If the customer stays quiet: ${{ reminder: 'one reminder', call: 'an automatic call', desk: 'it comes to the desk' }[d.next.what]} at about ${time(d.next.at)}${day(d.next.at) === day(new Date().toISOString()) ? '' : `, ${day(d.next.at)}`}. ` : ''}Take over to reply yourself.`}</p>}
      </section>
      <aside className="side" aria-label="Shipment">
        <h3>Shipment</h3>
        <dl><dt>AWB</dt><dd className="mono">{d.awb}</dd><dt>Order</dt><dd>{d.brand}, {d.item}</dd><dt>Payment</dt><dd>{d.writes.some((w) => w.type === 'prepaid' && w.status === 'ok') ? <>Online ₹{Number(d.cod_amount).toLocaleString('en-IN')}, link sent<br /><span className="muted">Was {d.payment_mode}</span></> : <>{d.payment_mode} ₹{Number(d.cod_amount).toLocaleString('en-IN')}</>}</dd><dt>Failed</dt><dd>{REASON[d.reason_code]}, attempt {d.attempt_no}, {day(d.attempted_at)}<br /><span className="muted">{d.remark}</span></dd><dt>Address</dt><dd>{[d.line1, d.landmark, d.city, d.pincode].filter(Boolean).join(', ')}</dd><dt>Phone</dt><dd>{d.phone}</dd>{d.booked && <><dt>Booked</dt><dd><b>{day(`${d.booked.date}T06:00:00Z`)}, {d.booked.slot}</b></dd></>}</dl>
        {stuck.length > 0 && <p className="why">{stuck.length} TMS {stuck.length > 1 ? 'updates' : 'update'} still retrying: {stuck.map((w) => words(w.type)).join(', ')}</p>}
        <div className="acts">
          {human && <><button className="btn" onClick={() => setAct(act === 'reattempt' ? '' : 'reattempt')} disabled={!!d.booked} title={d.booked ? 'Already booked. The TMS can’t change a booking, and a second one would send two couriers' : undefined}>Book re-attempt</button><button className="btn" onClick={() => setAct(act === 'address' ? '' : 'address')}>Fix address</button><button className="btn" disabled={busy} onClick={() => setAct(act === 'prepaid' ? '' : 'prepaid')}>Prepaid link</button><button className="btn" onClick={() => setAct(act === 'rto' ? '' : 'rto')}>Return to brand</button></>}
          <a className="btn" href={`/c/${d.chat_token}`} target="_blank" rel="noopener">Customer’s chat</a><a className="btn" href={`/call/${d.chat_token}`} target="_blank" rel="noopener">Simulate call</a>
          {d.booked && <button className="btn" onClick={() => setAct('why')}>What happened?</button>}
          {me.voice && d.status !== 'opted_out' && <button className="btn" disabled={busy} onClick={() => void run('call')} title={me.voice === 'test' ? 'Rings your test number, not the customer' : undefined}>{me.voice === 'test' ? 'Call test number' : 'Call customer'}</button>}
        </div>
        {act === 'why' && <Why id={id} awb={d.awb} onClose={() => setAct('')} />}
        {human && act && act !== 'why' && <ActionForm kind={act} d={d} busy={busy} onGo={(op) => void doAct(op)} />}
        <h3>Timeline</h3>
        <ol className="tl">{d.timeline.map((t) => <li key={t.id} className={t.actor}><time>{day(t.at)} {time(t.at)}</time><b>{words(t.type).replace(/tms/i, 'TMS').replace(/^Ndr/, 'NDR')}</b><span>{describe(t.detail)}</span></li>)}</ol>
      </aside>
    </>
  );
}
const describe = (d: Record<string, unknown>) => {
  if (d.recovered_lost_response) return 'The first response was lost; confirmed without a duplicate';
  return Object.entries(d).filter(([k]) => !['write_id', 'channel', 'source', 'call', 'opening', 'execution'].includes(k)).map(([k, v]) => (k === 'reason' ? (REASON[String(v)] ?? String(v)) : k === 'lang' ? LANG[String(v)] : k === 'op' ? words(String(v)) : ['remark', 'date', 'slot', 'by', 'code', 'message', 'why'].includes(k) ? String(v) : `${words(k)} ${Array.isArray(v) ? v.map((x) => words(String(x)).toLowerCase()).join(' + ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}`)).join(', ');
};
/** Slots still open, matching the server: morning closes at 9 am IST, afternoon at 1 pm, evening at 6 pm. */
const istNow = () => new Date(Date.now() + 19800_000);
const openSlots = (day: string) => { const n = istNow(); return ([['morning', 9], ['afternoon', 13], ['evening', 18]] as const).filter(([, h]) => day !== n.toISOString().slice(0, 10) || n.getUTCHours() < h).map(([s]) => s); };
const istDays = () => Array.from({ length: 4 }, (_, i) => new Date(istNow().getTime() + i * 86400_000)).filter((d) => d.getUTCDay() !== 0).map((d) => d.toISOString().slice(0, 10)).filter((d) => openSlots(d).length);
function ActionForm({ kind, d, busy, onGo }: { kind: string; d: Detail; busy: boolean; onGo: (op: unknown) => void }) {
  const [on, setOn] = useState(() => istDays()[0]!);
  const go = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const v = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>; onGo(kind === 'reattempt' ? { type: 'reattempt', date: v.date, slot: v.slot } : kind === 'address' ? { type: 'address', address: { line1: v.line1, landmark: v.landmark ?? '', city: v.city, pincode: v.pincode } } : kind === 'prepaid' ? { type: 'prepaid' } : { type: 'rto', reason: v.reason }); };
  return <form className="act" onSubmit={go}>
    {kind === 'reattempt' && <><label>Day<select name="date" value={on} onChange={(e) => setOn(e.target.value)}>{istDays().map((x) => <option key={x} value={x}>{new Date(`${x}T06:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}</option>)}</select></label><label>Slot<select name="slot">{openSlots(on).map((s) => <option key={s} value={s}>{words(s)}</option>)}</select></label></>}
    {kind === 'address' && <><label>House and street<input name="line1" required minLength={3} defaultValue={d.line1} /></label><label>Landmark<input name="landmark" defaultValue={d.landmark ?? ''} /></label><label>City<input name="city" required defaultValue={d.city} /></label><label>Pincode<input name="pincode" required pattern="[1-9][0-9]{5}" title="6 digits" inputMode="numeric" defaultValue={d.pincode} /></label></>}
    {kind === 'prepaid' && <p>The TMS sends the customer a payment link for ₹{Number(d.cod_amount)}.</p>}
    {kind === 'rto' && <label>Reason<input name="reason" required minLength={3} placeholder="Customer says they never ordered" /></label>}
    <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : { reattempt: 'Book re-attempt', address: 'Save address', prepaid: 'Send payment link', rto: 'Confirm return' }[kind]}</button></form>;
}
interface Inv { verdict: string; steps: { label: string; text: string; ok: boolean | null }[]; similar: { words: string[]; checked: number; wrong: { awb: string; booked: string; words: string }[] }; note: string }
const VERDICT: Record<string, string> = { misread: 'We misread the customer', readback: 'The customer didn’t clearly agree to this slot', desk: 'Booked by hand from the desk', tms_changed: 'The slot was changed in the TMS after we booked it', tms_twice: 'The TMS has this shipment booked more than once', pending: 'Right slot, still waiting for the TMS', consistent: 'Our records show no booking mistake' };
/** For the call nobody wants to make: rebuilds one booking from what was stored, and drafts the message. */
function Why({ id, awb, onClose }: { id: string; awb: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), { data: r, error } = useLoad<Inv>(`/api/ops/conversations/${id}/investigation`), [note, setNote] = useState(''), [copied, setCopied] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => { if (r) setNote(r.note); }, [r]);
  const copy = async () => { try { await navigator.clipboard.writeText(note); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { ref.current?.querySelector('textarea')?.select(); } };
  return <dialog ref={ref} className="why-dlg" onClose={onClose}><h2>What happened with <span className="mono">{awb}</span></h2>
    {!r ? <p className="muted">{error ?? 'Checking our records and the TMS…'}</p> : <>
      <p className="verdict">{VERDICT[r.verdict]}</p>
      <ol className="chain">{r.steps.map((s) => <li key={s.label}><span>{s.label}</span><p>{s.text}</p><b className={s.ok === false ? 'g-no' : 'g-ok'} aria-label={s.ok == null ? undefined : s.ok ? 'Matches' : 'Problem'}>{s.ok == null ? '' : s.ok ? '✓' : '✕'}</b></li>)}</ol>
      {r.similar.words.length > 0 && <><h3>Anyone else?</h3><p>{r.similar.checked} other {r.similar.checked === 1 ? 'booking' : 'bookings'} in the last 7 days used “{r.similar.words.join('” or “')}”. {r.similar.wrong.length ? <b className="g-no">{r.similar.wrong.length} {r.similar.wrong.length === 1 ? 'looks' : 'look'} wrong:</b> : 'None look wrong.'}</p><ul>{r.similar.wrong.map((x) => <li key={x.awb}><span className="mono">{x.awb}</span>, booked {x.booked}. Customer wrote “{x.words}”</li>)}</ul></>}
      <h3>Draft for the ops head</h3><textarea rows={9} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Draft for the ops head" /></>}
    <div className="row">{r && <button className="btn primary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy draft'}</button>}<button className="btn" onClick={() => ref.current?.close()}>Close</button></div></dialog>;
}
function TestNdr({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const go = async (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); setBusy(true); setErr(''); try { onDone((await api<{ id: string }>('/api/ops/test-ndr', { method: 'POST', body: Object.fromEntries(new FormData(e.currentTarget)) })).id); } catch (x) { setErr((x as Error).message); setBusy(false); } };
  return <dialog ref={ref} onClose={onClose}><form className="act" onSubmit={(e) => void go(e)}><h2>Create a test NDR</h2><p className="muted">Makes a new failed delivery in the TMS sandbox and opens its chat.</p><label>Customer name<input name="customer_name" required maxLength={60} defaultValue="Asha" /></label><label>Why it failed<select name="reason_code">{Object.entries(REASON).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label><label>Language<select name="language">{['en', 'hinglish', 'hi', 'ta'].map((l) => <option key={l} value={l}>{LANG[l]}</option>)}</select></label>{err && <p className="err" role="alert">{err}</p>}<div className="row"><button className="btn primary" disabled={busy}>{busy ? 'Creating…' : 'Create NDR'}</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div></form></dialog>;
}
