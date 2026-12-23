/**
 * Plays customers from the sample set against a running server, through the same
 * chat API the browser uses. Every message is tagged sim-, and the Metrics page
 * says how many replies were simulated.
 *   npm run demo -- --count 30 [--url http://localhost:8080] [--minutes 5]
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sleep } from '../src/lib/clock.js';
import type { Sample } from '../eval/score.js';
const arg = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1] ?? d; };
const url = arg('url', 'http://localhost:8080').replace(/\/$/, ''), count = Number(arg('count', '20')), until = Date.now() + Number(arg('minutes', '10')) * 60_000;
const samples: Sample[] = readFileSync(new URL('../eval/data/sample_conversations.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Sample);
let cookie = '';
const call = async <T>(path: string, body?: unknown): Promise<T> => {
  const r = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]!;
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
};
await call('/api/ops/login', { name: 'Demo script', password: process.env.OPS_PASSWORD ?? 'dev' });
type Row = { id: string; reason_code: string; lang: string; status: string; last_sender: string };
const used = new Set<string>(); let done = 0;
const play = async (r: Row) => {
  const pool = samples.filter((s) => s.reason_code === r.reason_code && (s.language === r.lang || r.lang === 'en'));
  const s = pool[Math.floor(Math.random() * pool.length)]; if (!s) return;
  const { chat_token } = await call<{ chat_token: string }>(`/api/ops/conversations/${r.id}`);
  const send = (text: string) => call(`/api/chat/${chat_token}/messages`, { text, client_id: `sim-${randomUUID()}` });
  for (const t of s.customer_turns) { await send(t); await sleep(300 + Math.random() * 900); }
  // Address and prepaid samples stop before choosing a slot; most real customers wouldn't.
  if (['address_update', 'prepaid'].includes(s.gold.action) && Math.random() < 0.8) { await send({ hi: 'कल शाम', ta: 'நாளை மாலை' }[s.language] ?? (s.language === 'en' ? 'tomorrow evening' : s.language === 'hinglish' ? 'kal shaam' : 'naalai maalai')); await send({ hi: 'हाँ', ta: 'ஆமா' }[s.language] ?? 'yes'); }
  console.log(`${++done}. ${r.reason_code} ${s.language}: ${s.gold.action}`);
};
while (done < count && Date.now() < until) {
  const { rows } = await call<{ rows: Row[] }>('/api/ops/conversations?status=awaiting');
  const batch = rows.filter((r) => r.last_sender === 'agent' && !used.has(r.id)).slice(0, Math.min(4, count - done));
  if (!batch.length) { await sleep(3000); continue; }
  batch.forEach((b) => used.add(b.id));
  // Four at a time: every booking costs two of the 30 TMS calls a minute.
  await Promise.all(batch.map((b) => play(b).catch((e: Error) => console.error(e.message))));
}
console.log(`${done} conversations played`);
