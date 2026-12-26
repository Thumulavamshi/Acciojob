import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, time, useStream } from './api.js';
interface Msg { id: number; sender: 'me' | 'agent' | 'ops'; text: string; via: string | null; created_at: string }
interface Chat { brand: string; lang: string; status: string; messages: Msg[] }

function useChat(token: string) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Chat>(`/api/chat/${token}`).then((c) => { setChat(c); setError(null); return c; }, (e: Error) => { setError(e.message); return null; }), [token]);
  useEffect(() => { void load(); }, [load]);
  useStream(`/api/chat/${token}/stream`, () => void load(), 100);
  return { chat, error, load };
}
export const Linkify = ({ text }: { text: string }) => <>{text.split(/(https:\/\/\S+)/).map((p, i) => (p.startsWith('https://') ? <a key={i} href={p} target="_blank" rel="noopener noreferrer">{p}</a> : p))}</>;

export function ChatPage({ token }: { token: string }) {
  const { chat, error, load } = useChat(token);
  const [out, setOut] = useState<{ id: string; text: string; state: 'sending' | 'failed' }[]>([]);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const n = (chat?.messages.length ?? 0) + out.length;
  useLayoutEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [n]);
  useEffect(() => { document.title = chat ? `${chat.brand} delivery` : 'Delivery chat'; }, [chat]);

  // The same id is reused on retry, so a lost response never sends a message twice.
  const deliver = async (id: string, body: string) => {
    setOut((o) => [...o.filter((x) => x.id !== id), { id, text: body, state: 'sending' }]);
    try { await api(`/api/chat/${token}/messages`, { method: 'POST', body: { text: body, client_id: id } }); await load(); setOut((o) => o.filter((x) => x.id !== id)); }
    catch { setOut((o) => o.map((x) => (x.id === id ? { ...x, state: 'failed' } : x))); }
  };
  const submit = () => { const t = text.trim(); if (!t) return; setText(''); void deliver(crypto.randomUUID(), t); input.current?.focus(); };
  if (!chat) return <div className="center">{error ? <><p>{error === 'Chat not found' ? 'This chat link isn’t valid.' : error}</p>{error !== 'Chat not found' && <button className="btn" onClick={() => void load()}>Try again</button>}</> : <p>Opening chat…</p>}</div>;
  // While a message is in flight the server has usually stored it already: don't show it twice.
  const lastMine = chat.messages.findLast((m) => m.sender === 'me');
  const pending = out.filter((o) => o.state === 'failed' || !(lastMine?.text === o.text && Date.now() - new Date(lastMine.created_at).getTime() < 90_000));
  const typing = out.some((o) => o.state === 'sending') && chat.status !== 'human';
  return (
    <div className="wa">
      <header><div className="wa-av" aria-hidden>{chat.brand.charAt(0)}</div><div><h1>{chat.brand} delivery</h1><p>{typing ? 'typing…' : chat.status === 'human' ? 'You’re chatting with our team' : 'Delivery assistant, via Dellivery'}</p></div></header>
      <main aria-live="polite">
        {chat.messages.map((m) => <div key={m.id} className={`bub ${m.sender === 'me' ? 'me' : 'them'}`}>{m.sender === 'ops' && <b>Dellivery team</b>}{m.via === 'call' && <em className="via">On a call</em>}<span><Linkify text={m.text} /></span><time>{time(m.created_at)}</time></div>)}
        {pending.map((m) => <div key={m.id} className="bub me"><span>{m.text}</span>{m.state === 'failed' ? <button className="retry" onClick={() => void deliver(m.id, m.text)}>Not sent. Tap to retry</button> : <time>sending</time>}</div>)}
        {typing && <div className="bub them dots" aria-label="Assistant is typing"><i /><i /><i /></div>}
        <div ref={end} />
      </main>
      <footer>
        <textarea ref={input} rows={1} value={text} maxLength={2000} placeholder="Message" aria-label="Message" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
        <button onClick={submit} disabled={!text.trim()} aria-label="Send"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path fill="currentColor" d="M3 20.5 21 12 3 3.500v6.600L14 12 3 13.900z" /></svg></button>
      </footer>
    </div>
  );
}

const LOCALE: Record<string, string> = { en: 'en-IN', hi: 'hi-IN', hinglish: 'hi-IN', ta: 'ta-IN', tanglish: 'ta-IN' };
interface Heard { text: string; lang: string; over: boolean }
/** Browser phone call: the same server code as a real call, with the browser as the phone line. Lets anyone try it without a Bolna account. */
export function CallPage({ token }: { token: string }) {
  const { chat } = useChat(token);
  const [phase, setPhase] = useState<'ringing' | 'speaking' | 'listening' | 'thinking' | 'ended'>('ringing');
  const [note, setNote] = useState(''), [typed, setTyped] = useState(''), [heard, setHeard] = useState('');
  const on = useRef(false), rec = useRef<{ stop(): void } | null>(null), line = useRef({ call: '', n: 0, lang: 'en' });
  const Rec = (window as unknown as Record<string, new () => any>).SpeechRecognition ?? (window as unknown as Record<string, new () => any>).webkitSpeechRecognition;
  const hang = () => { on.current = false; speechSynthesis.cancel(); rec.current?.stop(); setPhase('ended'); };
  useEffect(() => () => { on.current = false; speechSynthesis.cancel(); rec.current?.stop(); }, []);
  const listen = (lang: string) => {
    if (!on.current) return; setPhase('listening');
    if (!Rec) { setNote('This browser can’t hear speech. Type the customer’s words instead, or use Chrome.'); return; }
    const r = new Rec(); rec.current = r; r.lang = LOCALE[lang] ?? 'en-IN'; let heard = '';
    r.onresult = (e: any) => { heard = e.results[0][0].transcript; };
    r.onerror = (e: any) => setNote(e.error === 'not-allowed' ? 'Microphone is blocked. Allow it, or type below.' : 'Didn’t catch that. Tap Listen again, or type below.');
    r.onend = () => { if (heard) void turn(heard); };
    try { r.start(); setNote(''); } catch { setNote('Couldn’t start the microphone. Type below.'); }
  };
  const speak = (t: string, lang: string, then: () => void) => {
    if (!on.current) return; setPhase('speaking');
    const u = new SpeechSynthesisUtterance(t); u.lang = LOCALE[lang] ?? 'en-IN'; const v = speechSynthesis.getVoices().find((x) => x.lang.replace('_', '-') === u.lang); if (v) u.voice = v;
    let done = false; const fin = () => { if (!done) { done = true; then(); } }; u.onend = fin; u.onerror = fin; speechSynthesis.speak(u);
  };
  const turn = async (words: string) => {
    rec.current?.stop(); setPhase('thinking'); setNote(`Customer: “${words}”`);
    try {
      // The same number on a retry, so a lost response never says it twice.
      const r = await api<Heard>(`/api/chat/${token}/call/say`, { method: 'POST', body: { text: words, call: line.current.call, n: line.current.n + 1 } });
      line.current.n++; say(r);
    } catch { setNote('The line dropped. Say it again.'); setPhase('listening'); }
  };
  const say = (r: Heard) => { line.current.lang = r.lang; setHeard(r.text); speak(r.text, r.lang, () => (r.over ? hang() : listen(r.lang))); };
  const answer = async () => {
    on.current = true; setNote('');
    try { const r = await api<Heard & { call: string }>(`/api/chat/${token}/call`, { method: 'POST', body: {} }); line.current = { call: r.call, n: 0, lang: r.lang }; say(r); }
    catch { on.current = false; setNote('The call didn’t connect. Try again.'); }
  };
  if (!chat) return <div className="center"><p>Connecting…</p></div>;
  return (
    <div className="call">
      <p className="call-tag">Simulated call in your browser</p>
      <div className={`call-av ${phase}`} aria-hidden>{chat.brand.charAt(0)}</div><h1>{chat.brand} delivery</h1>
      <p role="status">{{ ringing: 'Incoming call', speaking: 'Assistant is speaking', listening: 'Listening', thinking: 'One moment', ended: 'Call ended' }[phase]}</p>
      {heard && <p className="call-note" aria-live="polite">{heard}</p>}
      <p className="call-note">{note}</p>
      {phase === 'ringing' || phase === 'ended' ? <button className="btn primary" onClick={() => void answer()}>{phase === 'ended' ? 'Call again' : 'Answer'}</button> : <>
        <form onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { void turn(typed.trim()); setTyped(''); } }}><input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type what the customer says" aria-label="What the customer says" /><button className="btn" disabled={phase !== 'listening'}>Say</button></form>
        <div className="row">{phase === 'listening' && Rec && <button className="btn" onClick={() => listen(line.current.lang)}>Listen again</button>}<button className="btn danger" onClick={hang}>Hang up</button></div></>}
      <a href={`/c/${token}`}>See this as a chat</a>
    </div>
  );
}
