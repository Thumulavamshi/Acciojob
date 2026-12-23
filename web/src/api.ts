import { useCallback, useEffect, useRef, useState } from 'react';
export class ApiError extends Error { constructor(m: string, readonly status: number) { super(m); } }
export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(path, { method: init?.method ?? 'GET', ...(init?.body !== undefined ? { body: JSON.stringify(init.body), headers: { 'content-type': 'application/json' } } : {}) }).catch(() => { throw new ApiError('Can’t reach the server. Check your connection.', 0); });
  const j = await r.json().catch(() => null) as { error?: { message?: string } } | null;
  if (r.status === 401 && !path.endsWith('/login')) window.dispatchEvent(new Event('signed-out'));
  if (!r.ok) throw new ApiError(j?.error?.message ?? `Request failed (${r.status})`, r.status);
  return j as T;
}
/** Loads, reloads on demand, and ignores answers that arrive out of order. */
export function useLoad<T>(path: string | null): { data: T | null; error: string | null; reload: () => void } {
  const [s, set] = useState<{ path: string | null; data: T | null; error: string | null }>({ path: null, data: null, error: null });
  const seq = useRef(0);
  const reload = useCallback(() => {
    if (!path) return;
    const n = ++seq.current;
    api<T>(path).then((data) => { if (n === seq.current) set({ path, data, error: null }); }, (e: Error) => { if (n === seq.current) set((p) => ({ path, data: p.path === path ? p.data : null, error: e.message })); });
  }, [path]);
  useEffect(reload, [reload]);
  return { data: s.path === path ? s.data : null, error: s.path === path ? s.error : null, reload };
}
/** Server events carry ids only; each one just triggers a refetch, at most every `ms`. */
export function useStream(url: string, onEvent: () => void, ms = 600): boolean {
  const [live, setLive] = useState(true);
  const cb = useRef(onEvent); cb.current = onEvent;
  useEffect(() => {
    const es = new EventSource(url); let t: ReturnType<typeof setTimeout> | undefined; let dropped = false;
    const fire = () => { t ??= setTimeout(() => { t = undefined; cb.current(); }, ms); };
    es.onmessage = fire;
    es.onopen = () => { setLive(true); if (dropped) fire(); dropped = false; };
    es.onerror = () => { dropped = true; setLive(false); };
    return () => { es.close(); clearTimeout(t); };
  }, [url, ms]);
  return live;
}
export const REASON: Record<string, string> = { CUSTOMER_NOT_REACHABLE: 'Not reachable', ADDRESS_ISSUE: 'Address issue', FUTURE_DELIVERY_REQUESTED: 'Asked for later', CUSTOMER_REFUSED: 'Refused', COD_NOT_READY: 'Cash not ready' };
export const LANG: Record<string, string> = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish', ta: 'Tamil', tanglish: 'Tamil (Latin)' };
export const STATUS: Record<string, { label: string; icon: string; tone: string }> = {
  needs_ops: { label: 'Needs you', icon: '!', tone: 'bad' }, human: { label: 'With desk', icon: '●', tone: 'info' }, active: { label: 'Waiting on customer', icon: '…', tone: 'mute' },
  resolved: { label: 'Resolved', icon: '✓', tone: 'good' }, closed: { label: 'Closed politely', icon: '–', tone: 'mute' }, opted_out: { label: 'Opted out', icon: '⦸', tone: 'mute' }, not_contacted: { label: 'Not contacted', icon: '○', tone: 'mute' },
};
export const OUTCOME: Record<string, string> = { reattempt: 'Re-attempt booked', address_update: 'Address fixed', prepaid: 'Switched to prepaid', rto: 'Return confirmed', opt_out: 'Opted out', no_reply: 'No reply', closed_abuse: 'Ended politely', handoff: 'Sent to desk' };
export const words = (k: string) => { const s = k.replaceAll('_', ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
export const time = (d: string) => new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
export function ago(d: string): string { const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000); return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 86400)} d`; }
export function dur(s: number | null | undefined): string { if (s == null) return '–'; return s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`; }
