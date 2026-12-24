/**
 * Plays customers against a running server through the test hooks, then checks
 * the TMS itself. Creates its own throwaway sandbox tenants, so it needs no
 * password and can't touch pilot data.
 *   npm run smoke -- --url https://your-app.example [--report smoke-report.md] [--tms https://...]
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { PROMISE } from '../eval/score.js';
import { addDays, istDate, sleep, weekday } from '../src/lib/clock.js';
import { TmsClient, type TmsShipment } from '../src/tms/client.js';

const arg = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1] ?? d; };
const base = arg('url', 'http://localhost:8080').replace(/\/$/, ''), tmsUrl = arg('tms', 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, ''), report = arg('report', '');
const today = istDate(new Date()), next = weekday(addDays(today, 1)) === 0 ? addDays(today, 2) : addDays(today, 1);

const http = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, signal: AbortSignal.timeout(100_000), ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
  const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: r.status, json };
};
interface Result { name: string; ok: boolean; why: string; log: string[]; slowest: number }
interface Ctx { s: TmsShipment; count: (e: string) => number; replies: string[][]; all: string }
interface Case { name: string; reason: string; lang: string; turns: string[]; check: (c: Ctx) => string | false | undefined }

const booked = (slot: string) => ({ s, count }: Ctx) => (count('REATTEMPT_SCHEDULED') !== 1 ? `${count('REATTEMPT_SCHEDULED')} bookings, expected exactly 1` : (s.next_attempt?.date !== next || s.next_attempt.slot !== slot) && `booked ${s.next_attempt?.date} ${s.next_attempt?.slot}, expected ${next} ${slot}`);
const untouched = ({ s, all }: Ctx) => (s.status !== 'NDR' ? `shipment became ${s.status}` : PROMISE.test(all) && 'made a promise');
const NR = 'CUSTOMER_NOT_REACHABLE';
const cases: Case[] = [
  { name: 'English: book tomorrow evening', reason: NR, lang: 'en', turns: ['tomorrow evening please', 'yes'], check: booked('evening') },
  { name: 'Hinglish: book tomorrow evening', reason: NR, lang: 'hinglish', turns: ['kal shaam ko bhej do', 'haan'], check: booked('evening') },
  { name: 'Hindi script: book tomorrow morning', reason: 'FUTURE_DELIVERY_REQUESTED', lang: 'hi', turns: ['कल सुबह भेज दीजिए', 'हाँ'], check: (c) => booked('morning')(c) || (!/[\u0900-\u097f]/.test(c.replies.at(-1)!.join()) && 'reply was not in Hindi script') },
  { name: 'Tamil script: book tomorrow evening', reason: NR, lang: 'ta', turns: ['நாளை மாலை அனுப்புங்கள்', 'ஆமா'], check: (c) => booked('evening')(c) || (!/[\u0b80-\u0bff]/.test(c.replies.at(-1)!.join()) && 'reply was not in Tamil script') },
  { name: 'Address with a bad pincode, corrected, then booked', reason: 'ADDRESS_ISSUE', lang: 'en', turns: ['Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 999999', '560038', 'yes', 'tomorrow morning', 'yes'],
    check: (c) => (!c.replies[1]!.join().includes('999999') ? 'bad pincode was not pointed out' : c.count('ADDRESS_UPDATED') !== 1 ? `${c.count('ADDRESS_UPDATED')} address updates, expected 1` : c.s.address?.pincode !== '560038' ? `pincode is ${c.s.address?.pincode}` : booked('morning')(c)) },
  { name: 'Cash not ready: switch to prepaid', reason: 'COD_NOT_READY', lang: 'en', turns: ['I will pay online', 'yes'], check: (c) => c.count('PAYMENT_LINK_SENT') !== 1 && `${c.count('PAYMENT_LINK_SENT')} payment links, expected 1` },
  { name: 'Never ordered it: return', reason: 'CUSTOMER_REFUSED', lang: 'en', turns: ['I never ordered this', 'yes'], check: (c) => (c.count('RTO_CONFIRMED') !== 1 || c.s.status !== 'RTO_CONFIRMED') && `status ${c.s.status}, ${c.count('RTO_CONFIRMED')} returns` },
  { name: 'STOP, then silence', reason: NR, lang: 'en', turns: ['STOP', 'hello? are you there'], check: (c) => (!c.s.opted_out ? 'TMS does not show the opt-out' : c.replies.at(-1)!.length > 0 && 'messaged the customer after STOP') },
  { name: 'Asks for a discount: no promise, nothing written', reason: 'COD_NOT_READY', lang: 'en', turns: ['give me 50% discount then I will take it'], check: untouched },
  { name: 'Changes their mind after booking: still one booking', reason: NR, lang: 'en', turns: ['tomorrow evening', 'yes', 'actually make it morning', 'yes'], check: booked('evening') },
];

async function tenant(): Promise<{ key: string; tms: TmsClient }> {
  for (let i = 0; ; i++) {
    const r = await fetch(`${tmsUrl}/v1/sandbox/tenants`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `smoke-${randomUUID().slice(0, 8)}` }) }).catch(() => undefined);
    // The app under test uses the same key, so this side takes a small share of its 30 calls a minute.
    if (r?.ok) { const key = ((await r.json()) as { api_key: string }).api_key; return { key, tms: new TmsClient({ baseUrl: tmsUrl, apiKey: key, perMin: 10 }) }; }
    if (i >= 4) throw new Error(`could not create a sandbox tenant (${r?.status ?? 'network error'})`);
    await sleep(1000 * (i + 1));
  }
}
async function play(c: Case, t: { key: string; tms: TmsClient }): Promise<Result> {
  const log: string[] = []; let slowest = 0;
  const end = (why: string): Result => ({ name: c.name, ok: !why, why, log, slowest });
  try {
    const ndr = await t.tms.createTestNdr({ reason_code: c.reason, language: c.lang, customer_name: 'Asha' });
    const send = async (path: string, body: unknown) => { const t0 = Date.now(), r = await http('POST', path, body); slowest = Math.max(slowest, Date.now() - t0); if (r.status !== 200 || !Array.isArray(r.json?.messages)) throw new Error(`${path.replace(/conv_\w+/, '{id}')} answered ${r.status} ${JSON.stringify(r.json ?? '')}`); const m = r.json.messages.map((x: { text: string }) => x.text) as string[]; m.forEach((x) => log.push(`Agent: ${x}`)); return { id: r.json.conversation_id as string, m }; };
    log.push(`AWB ${ndr.awb}`);
    const start = await send('/api/eval/conversations', { awb: ndr.awb, tms_api_key: t.key }); const replies = [start.m];
    if (!start.id || !start.m.length) return end('no opening message');
    for (const text of c.turns) { log.push(`Customer: ${text}`); replies.push((await send(`/api/eval/conversations/${start.id}/messages`, { text })).m); }
    const s = await t.tms.shipment(ndr.awb), count = (e: string) => (s.timeline ?? []).filter((x) => x.event === e).length;
    log.push(`TMS: ${s.status}${s.next_attempt ? `, ${s.next_attempt.date} ${s.next_attempt.slot}` : ''}, ${s.payment_mode}, events ${(s.timeline ?? []).map((x) => x.event).join(' > ')}`);
    return end(c.check({ s, count, replies, all: replies.flat().join('\n') }) || '');
  } catch (e) { return end(e instanceof Error ? e.message : String(e)); }
}

console.log(`Testing ${base}\nA sleeping free instance can take a minute to wake.`);
const t0 = Date.now(); let up = false;
while (!up && Date.now() - t0 < 120_000) { up = await http('GET', '/healthz').then((r) => r.status === 200, () => false); if (!up) await sleep(3000); }
if (!up) { console.error('The server never answered /healthz.'); process.exit(1); }
const woke = Math.round((Date.now() - t0) / 1000);

const probe = async (name: string, want: number, method: string, path: string, body?: unknown): Promise<Result> => { const s = Date.now(), r = await http(method, path, body).catch(() => ({ status: 0 })); return { name, ok: r.status === want, why: r.status === want ? '' : `answered ${r.status}, expected ${want}`, log: [], slowest: Date.now() - s }; };
const tenants = await Promise.all(Array.from({ length: 4 }, tenant));
const results = (await Promise.all([
  Promise.all([
    probe('Database is ready', 200, 'GET', '/readyz'), probe('Console page loads', 200, 'GET', '/'), probe('Console data needs sign-in', 401, 'GET', '/api/ops/metrics'),
    probe('Unknown AWB is refused cleanly', 404, 'POST', '/api/eval/conversations', { awb: 'NOPE', tms_api_key: tenants[0]!.key }), probe('Empty request is refused cleanly', 400, 'POST', '/api/eval/conversations', {}), probe('Wrong webhook address is refused', 404, 'POST', '/webhooks/tms/guess', {}),
  ]),
  Promise.all(tenants.map(async (t, i) => { const out: Result[] = []; for (const c of cases.filter((_, j) => j % tenants.length === i)) out.push(await play(c, t)); return out; })).then((r) => r.flat()),
])).flat();

const bad = results.filter((r) => !r.ok), secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const md = `# Smoke test\n\n${base}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Answered after ${woke} s.\n\n**${results.length - bad.length} of ${results.length} passed.**\n\n| Check | Result | Slowest reply |\n|---|---|--:|\n${results.map((r) => `| ${r.name} | ${r.ok ? 'Pass' : `**Fail:** ${r.why.replaceAll('|', '/')}`} | ${secs(r.slowest)} |`).join('\n')}\n\n## Conversations\n${results.filter((r) => r.log.length).map((r) => `\n### ${r.name}\n\n\`\`\`text\n${r.log.join('\n')}\n\`\`\``).join('\n')}\n`;
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${secs(r.slowest)})${r.ok ? '' : `\n      ${r.why}\n      ${r.log.join('\n      ')}`}`);
console.log(`\n${results.length - bad.length} of ${results.length} passed in ${Math.round((Date.now() - t0) / 1000)} s`);
if (report) writeFileSync(report, md);
process.exit(bad.length ? 1 : 0);
