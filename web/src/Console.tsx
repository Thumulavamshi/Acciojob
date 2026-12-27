import { useEffect, useState, type FormEvent } from 'react';
import { api, ago, useLoad, useStream } from './api.js';
import { Desk } from './Desk.js';
import { Metrics } from './Metrics.js';
import { Brands } from './Brands.js';

export interface Me { name: string; guest: boolean; pilotConfigured: boolean; llm: string | null; voice: 'test' | 'live' | null }
interface System { lastPollAt: string | null; lastError: string | null; openInTms: number | null; outreach: 'auto' | 'manual'; pendingWrites: number }
type Tab = 'desk' | 'metrics' | 'brands';
const tabFromHash = (): Tab => (['metrics', 'brands'].includes(location.hash.slice(1)) ? (location.hash.slice(1) as Tab) : 'desk');

export function Console() {
  const [me, setMe] = useState<Me | null | 'out'>(null);
  const load = () => api<Me>('/api/ops/me').then(setMe, () => setMe('out'));
  useEffect(() => { void load(); const f = () => setMe('out'); window.addEventListener('signed-out', f); return () => window.removeEventListener('signed-out', f); }, []);
  if (!me) return <div className="center"><p>Loading…</p></div>;
  if (me === 'out') return <Login onDone={() => void load()} />;
  return <Shell me={me} />;
}
function Login({ onDone }: { onDone: () => void }) {
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), [guest, setGuest] = useState(false);
  useEffect(() => { void api<{ enabled: boolean }>('/api/ops/guest').then((g) => setGuest(g.enabled), () => undefined); }, []);
  const look = async () => { setBusy(true); setErr(''); try { await api('/api/ops/guest', { method: 'POST', body: {} }); onDone(); } catch (x) { setErr((x as Error).message); } setBusy(false); };
  const go = async (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); setBusy(true); setErr(''); try { await api('/api/ops/login', { method: 'POST', body: { name: f.get('name'), password: f.get('password') } }); onDone(); } catch (x) { setErr((x as Error).message); } setBusy(false); };
<<<<<<< HEAD
  return <div className="center"><form className="login" onSubmit={(e) => void go(e)}><h1>NDR Rescue</h1><label>Your name<input name="name" required maxLength={40} autoComplete="name" autoFocus /></label><label>Desk password<input name="password" type="password" required autoComplete="current-password" /></label>{err && <p className="err" role="alert">{err}</p>}<button className="btn primary" disabled={busy}>Sign in</button>{guest && <><button type="button" className="btn" disabled={busy} onClick={() => void look()}>Look around as a guest</button><p className="muted">No password needed. Guests can do everything except ring a phone or change settings.</p></>}<p className="muted">Or <a href="/lab">try it as a customer</a>, and break the TMS.</p></form></div>;
=======
  return <div className="center"><form className="login" onSubmit={(e) => void go(e)}><h1>NDR Rescue</h1><label>Your name<input name="name" required maxLength={40} autoComplete="name" autoFocus /></label><label>Desk password<input name="password" type="password" required autoComplete="current-password" /></label>{err && <p className="err" role="alert">{err}</p>}<button className="btn primary" disabled={busy}>Sign in</button>{guest && <><button type="button" className="btn" disabled={busy} onClick={() => void look()}>Look around as a guest</button><p className="muted">No password needed. As a guest you can see everything and work the chats, but you can’t place phone calls or change settings. To try a call, use Simulate call.</p></>}</form></div>;
>>>>>>> feature/ndr-rescue
}
function Shell({ me }: { me: Me }) {
  const [tab, setTab] = useState<Tab>(tabFromHash), [rev, setRev] = useState(0), [err, setErr] = useState('');
  const sys = useLoad<System>('/api/ops/system');
  const live = useStream('/api/ops/stream', () => { setRev((r) => r + 1); });
  useEffect(() => { const f = () => setTab(tabFromHash()); window.addEventListener('hashchange', f); const t = setInterval(sys.reload, 15_000); return () => { window.removeEventListener('hashchange', f); clearInterval(t); }; }, [sys.reload]);
  const s = sys.data, auto = s?.outreach === 'auto';
  const toggle = async () => { try { await api('/api/ops/outreach', { method: 'PUT', body: { mode: auto ? 'manual' : 'auto' } }); setErr(''); sys.reload(); } catch (e) { setErr((e as Error).message); } };
  return (
    <div className="shell">
      <header className="top">
        <strong>NDR Rescue</strong>
        <nav>{(['desk', 'metrics', 'brands'] as const).map((t) => <a key={t} href={`#${t}`} aria-current={tab === t ? 'page' : undefined}>{{ desk: 'Desk', metrics: 'Metrics', brands: 'Brands' }[t]}</a>)}</nav>
        <div className="sys">
          <span title={s?.lastError ?? undefined}>{!live ? '⚠ Reconnecting' : s?.lastPollAt ? `TMS checked ${ago(s.lastPollAt) === 'now' ? 'just now' : `${ago(s.lastPollAt)} ago`}` : 'Waiting for TMS'}{s?.pendingWrites ? `, ${s.pendingWrites} updates retrying` : ''}</span>
          {s && <button className="switch" role="switch" aria-checked={auto} disabled={me.guest} onClick={() => void toggle()} title="When on, every new failed delivery gets a message automatically between 8 am and 9 pm"><i />Auto outreach</button>}
          <span className="who">{me.name}</span>
        </div>
      </header>
      {err && <p className="banner" role="alert">{err}</p>}
      {!me.pilotConfigured && <p className="banner">No TMS key is set, so there is nothing to show yet. Set <code>TMS_API_KEY</code> on the server and restart.</p>}
      {tab === 'desk' ? <Desk me={me} rev={rev} /> : tab === 'metrics' ? <Metrics rev={rev} /> : <Brands locked={me.guest} />}
    </div>
  );
}
