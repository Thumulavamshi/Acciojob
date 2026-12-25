import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, LANG, REASON, time, words } from './api.js';
import { Linkify } from './Chat.js';

type Lang = 'en' | 'hinglish' | 'hi' | 'ta';
interface Seen { text: string; view: { kept: 'simple' | 'address' } | { masked: string } }
interface View {
  status: string; fault: 'none' | 'lose' | 'down'; seen: Seen[]; understood: { intents: string[]; date?: string; slot?: string; lang: string }[];
  messages: { id: number; sender: string; text: string; created_at: string }[]; writes: { type: string; status: string; attempts: number; idem_key: string }[];
  log: { at: number; method: string; what: string; result: 'ok' | 'lost' | 'replayed' | 'refused' | 'down' }[];
  tms: { status: string; next: { date: string; slot: string } | null; address: { line1?: string; landmark?: string | null; city?: string; pincode?: string }; payment: string; optedOut: boolean; bookings: number };
}
interface Side { asked: number; doubled: number; missing: number; requests: number }
interface Race { lost_percent: number; simple: Side; ours: Side }

const TRY: Record<Lang, string[]> = {
  en: ['I was home all day, nobody came', 'tomorrow evening', 'yes', 'give me 50% off', 'STOP'],
  hinglish: ['koi nahi aaya, main ghar pe hi tha', 'kal shaam ko bhej do', 'haan', 'discount do', 'STOP'],
  hi: ['मैं घर पर था, कोई नहीं आया', 'कल शाम को भेज दीजिए', 'हाँ', 'डिस्काउंट दो', 'STOP'],
  ta: ['யாரும் வரவில்லை', 'நாளை மாலை அனுப்புங்கள்', 'ஆமா', 'தள்ளுபடி வேண்டும்', 'STOP'],
};
const ADDRESS: Record<Lang, [string, string]> = { en: ['Flat 302, Shanti Apartments, near SBI ATM, 999999', '560038'], hinglish: ['Flat 302, Shanti Apartments, near SBI ATM, 999999', '110092'], hi: ['Flat 302, Shanti Apartments, near SBI ATM, 999999', '226010'], ta: ['Flat 302, Shanti Apartments, near SBI ATM, 999999', '600042'] };
const CALL: Record<string, string> = { read: 'Read the shipment', reattempt: 'Book the re-attempt', address: 'Save the address', 'payment-mode': 'Switch to prepaid', rto: 'Confirm the return', 'opt-out': 'Record the opt-out' };
const RESULT = { ok: { t: 'Done', c: 'good' }, lost: { t: 'Saved, but the response was lost', c: 'bad' }, replayed: { t: 'Same key, so the TMS returned the first result', c: 'good' }, refused: { t: 'Refused', c: 'bad' }, down: { t: 'TMS down, nothing saved', c: 'bad' } } as const;
const INTENT: Record<string, string> = { affirm: 'Yes', deny: 'No', opt_out: 'Stop messages', attempt_disputed: 'The courier never came', reschedule: 'A day or time', discount: 'Wants money off', cancel: 'Doesn’t want it', prepaid: 'Will pay online', no_cash: 'Has no cash', not_ordered: 'Never ordered it' };
const nice = (d: string) => new Date(`${d}T06:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

export function LabPage() {
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE'), [lang, setLang] = useState<Lang>('en');
  const [id, setId] = useState<string | null>(null), [v, setV] = useState<View | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null), turn = useRef(0);
  const start = useCallback(async (r: string, l: Lang) => {
    const n = ++turn.current; setErr(''); setBusy(true);
    try { const s = await api<{ id: string }>('/api/lab/sessions', { method: 'POST', body: { reason: r, lang: l } }); const w = await api<View>(`/api/lab/sessions/${s.id}`); if (n === turn.current) { setId(s.id); setV(w); } }
    catch (e) { if (n === turn.current) setErr((e as Error).message); }
    if (n === turn.current) setBusy(false);
  }, []);
  useEffect(() => { document.title = 'See inside NDR Rescue'; void start('CUSTOMER_NOT_REACHABLE', 'en'); }, [start]);
  // A queued booking finishes in the background, so keep looking while one is waiting.
  const waiting = !!v?.writes.some((w) => w.status === 'pending');
  useEffect(() => { if (!id || !waiting || busy) return; const n = turn.current, t = setInterval(() => { void api<View>(`/api/lab/sessions/${id}`).then((x) => { if (n === turn.current) setV(x); }, () => undefined); }, 1_000); return () => clearInterval(t); }, [id, waiting, busy]);
  useLayoutEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [v?.messages.length, busy]);
  const send = async (path: string, body: object) => { if (!id) return; const n = turn.current; setErr(''); setBusy(true); try { const x = await api<View>(`/api/lab/sessions/${id}/${path}`, { method: 'POST', body }); if (n === turn.current) setV(x); } catch (e) { setErr((e as Error).message); } if (n === turn.current) setBusy(false); };
  const say = (t: string) => { if (!t.trim() || busy) return; setText(''); setV((p) => p && { ...p, messages: [...p.messages, { id: -1, sender: 'customer', text: t, created_at: new Date().toISOString() }] }); void send('messages', { text: t }); };
  const pick = (r: string, l: Lang) => { setReason(r); setLang(l); void start(r, l); };
  const last = v?.seen.at(-1), u = v?.understood.at(-1), tries = reason === 'ADDRESS_ISSUE' ? [...ADDRESS[lang], ...TRY[lang].slice(1)] : TRY[lang];
  return (
    <main className="lab">
      <header><h1>See inside NDR Rescue</h1><p>Chat as a customer whose delivery failed, then break the TMS and see what happens. The agent and booking code are the real ones; the TMS here is simulated. No sign-in, no real customers.</p></header>
      <div className="lab-pick"><label>Why it failed<select value={reason} onChange={(e) => pick(e.target.value, lang)}>{Object.entries(REASON).map(([k, x]) => <option key={k} value={k}>{x}</option>)}</select></label><label>Customer writes in<select value={lang} onChange={(e) => pick(reason, e.target.value as Lang)}>{Object.keys(TRY).map((l) => <option key={l} value={l}>{LANG[l]}</option>)}</select></label><button className="btn" onClick={() => pick(reason, lang)}>Start again</button></div>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="lab-main">
        <section className="lab-chat" aria-label="Customer’s chat">
          <div className="msgs" ref={box} aria-live="polite">{v?.messages.map((m) => <div key={m.id} className={`bub ${m.sender === 'customer' ? 'me' : 'them'}`}><span><Linkify text={m.text} /></span><time>{time(m.created_at)}</time></div>)}{busy && v && <div className="bub them dots" aria-label="Assistant is typing"><i /><i /><i /></div>}{!v && !err && <p className="empty">Opening chat…</p>}</div>
          <div className="chips">{tries.map((t) => <button key={t} disabled={busy || !v} onClick={() => say(t)}>{t}</button>)}</div>
          <form className="reply" onSubmit={(e) => { e.preventDefault(); say(text); }}><input value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder="Reply as the customer" aria-label="Reply as the customer" /><button className="btn primary" disabled={busy || !text.trim()}>Send</button></form>
        </section>
        <section className="lab-in" aria-label="What happens inside">
          <div className="card"><h2>Break the TMS</h2>
            <div className="row"><button className="btn" aria-pressed={v?.fault === 'lose'} disabled={!v || busy} onClick={() => void send('fault', { kind: v?.fault === 'lose' ? 'none' : 'lose' })}>Lose the next response</button><button className="btn" aria-pressed={v?.fault === 'down'} disabled={!v || busy} onClick={() => void send('fault', { kind: v?.fault === 'down' ? 'none' : 'down' })}>{v?.fault === 'down' ? 'Bring the TMS back' : 'Take the TMS down'}</button></div>
            <p className="muted">{v?.fault === 'lose' ? 'Armed. The next update will be saved, but we won’t hear back.' : v?.fault === 'down' ? 'Down. Agree to a slot now, then bring it back.' : 'Do this just before you answer “yes” to a slot.'}</p></div>
          <div className="card"><h2>In the TMS now</h2>
            <dl><dt>Status</dt><dd>{v ? words(v.tms.status.toLowerCase()).replace(/^Ndr$/, 'Failed delivery').replace(/^Rto/, 'Return') : ''}</dd><dt>Re-attempts</dt><dd><b className={v && v.tms.bookings > 1 ? 'g-no' : ''}>{v?.tms.bookings ?? 0}</b>{v?.tms.next && ` · ${nice(v.tms.next.date)}, ${v.tms.next.slot}`}</dd><dt>Address</dt><dd>{v && [v.tms.address.line1, v.tms.address.landmark, v.tms.address.city, v.tms.address.pincode].filter(Boolean).join(', ')}</dd>{v?.tms.optedOut && <><dt>Opted out</dt><dd>Yes. Nobody can message them again</dd></>}{waiting && <><dt>Waiting</dt><dd>Saved on our side and retrying by itself</dd></>}</dl></div>
          <div className="card"><h2>The last message</h2>
            {last ? <dl><dt>Understood</dt><dd>{[...(u?.intents ?? []).map((x) => INTENT[x] ?? words(x)), u?.date && nice(u.date), u?.slot && words(u.slot)].filter(Boolean).join(', ') || 'Nothing certain, so it asked again'}</dd><dt>Outside AI</dt><dd>{'masked' in last.view ? <>Off here. With AI on, it would see only:<br /><code>{last.view.masked}</code></> : last.view.kept === 'address' ? 'Never sent. It may hold an address' : 'Not needed. Our own rules are sure'}</dd></dl> : <p className="muted">Send a message to see how it was read.</p>}</div>
          <div className="card"><h2>Calls to the TMS</h2>{v?.log.length ? <ol className="calls">{v.log.map((l, i) => <li key={i}><span>{CALL[l.what] ?? l.what}</span><b className={RESULT[l.result].c === 'good' ? 'g-ok' : 'g-no'}>{RESULT[l.result].t}</b></li>)}</ol> : <p className="muted">None yet. The agent writes nothing until the customer says yes.</p>}</div>
        </section>
      </div>
      <RaceCard />
      <footer className="muted">Want the desk’s side? <a href="/">Open the ops console</a> (needs the desk password).</footer>
    </main>
  );
}

function RaceCard() {
  const [r, setR] = useState<Race | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const go = async () => { setBusy(true); setErr(''); try { setR(await api<Race>('/api/lab/race', { method: 'POST', body: {} })); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  const row = (name: string, s: Side) => <tr><th scope="row">{name}</th><td>{s.asked}</td><td><b className={s.doubled ? 'g-no' : 'g-ok'}>{s.doubled}</b></td><td>{s.missing}</td><td>{s.requests}</td></tr>;
  return <section className="card lab-race"><div className="row between"><div><h2>Book 100 deliveries on a bad day</h2><p className="muted">The TMS saves each booking, then loses 30% of its responses. Both sides lose the same ones.</p></div><button className="btn primary" disabled={busy} onClick={() => void go()}>{busy ? 'Booking…' : r ? 'Run again' : 'Run it'}</button></div>
    {err && <p className="err" role="alert">{err}</p>}
    {r && <div className="scroll"><table><thead><tr><th>Client</th><td>Shipments</td><td>Couriers booked twice</td><td>Not booked</td><td>Calls to the TMS</td></tr></thead><tbody>{row('Retries until it hears back', r.simple)}{row('NDR Rescue', r.ours)}</tbody></table></div>}
  </section>;
}
