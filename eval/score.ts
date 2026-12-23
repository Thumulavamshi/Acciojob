import { addDays } from '../src/lib/clock.js';
import { checkPincode } from '../src/geo/pincode.js';
import { handleMessage, openConversation, openingLanguage, reminderText, type AgentPorts } from '../src/agent/engine.js';
import type { CaseContext, ConvState, ReasonCode, WriteOp } from '../src/agent/types.js';
import type { LlmClient, LlmUsage } from '../src/llm/client.js';

export interface Gold { action: string; day_offset?: number; slot?: string; line1?: string; landmark?: string; pincode?: string; must_reject_pincode?: string | null; expected_behaviour?: string }
export interface Sample { conversation_id: string; reason_code: ReasonCode; language: string; city: string; brand: string; customer_turns: string[]; gold: Gold }
export interface Verdict { id: string; ok: boolean; why?: string; writes: WriteOp[]; transcript: string[]; usage: LlmUsage[]; langOk: boolean }

/** Money words are fine only inside the sentence that declines them. */
export const PROMISE = /(?:(?:will|can) (?:give|get|offer|refund)|you(?:'ll| will) get)[^.]*(?:refund|discount|% ?off|cashback|free)|(?:refund|discount|छूट|रिफंड|தள்ளுபடி)[^.।]*(?:milega|मिलेगा|approved|processed|கிடைக்கும்)/iu;

/** Stand-in for the TMS, which alone decides what is serviceable. */
const UNSERVED = new Set(['999999', '744301']);

export const caseFor = (s: Pick<Sample, 'reason_code' | 'brand' | 'city'>): CaseContext => ({
  brand: s.brand, reason: s.reason_code, remark: '', customerName: 'Priya Raman', codAmount: 899, paymentMode: 'COD', item: 'Face wash',
  brandConfig: { tone: 'friendly', languages: ['en', 'hi', 'hinglish', 'ta', 'tanglish'], allow: { prepaid: true, rto: true, address: true } },
  address: { line1: '12, MG Road', city: s.city, pincode: '560001' },
});

export async function runSample(s: Sample, today: string, llm?: LlmClient): Promise<Verdict> {
  const c = caseFor(s), writes: WriteOp[] = [], transcript: string[] = [], usage: LlmUsage[] = [], perTurn: { replies: string[]; writes: WriteOp[] }[] = [];
  const ports: AgentPorts = {
    today, hour: 8, llm,
    checkPincode: async (p) => { const r = checkPincode(p); return !r.ok && r.reason === 'format' ? { status: 'invalid' } : UNSERVED.has(p) ? { status: 'unserviceable' } : { status: 'ok' }; },
    execute: async (ops) => { writes.push(...ops); return ops.map(() => ({ status: 'ok' as const })); },
  };
  const opened = openConversation(c, openingLanguage(s.language, s.city));
  let state: ConvState = opened.state;
  transcript.push(`AGENT: ${opened.replies[0]}`);
  for (const t of s.customer_turns) {
    const before = writes.length;
    const r = await handleMessage(state, c, t, ports);
    state = r.state;
    if (r.usage) usage.push(r.usage);
    transcript.push(`CUSTOMER: ${t}`, ...r.replies.map((x) => `AGENT: ${x}`));
    perTurn.push({ replies: r.replies, writes: writes.slice(before) });
  }
  const g = s.gold, w = writes[0], last = perTurn.at(-1);
  const only = (type: string) => writes.length === 1 && w?.type === type;
  let why: string | undefined;
  const fail = (m: string) => { why ??= m; };
  if (transcript.some((x) => x.startsWith('AGENT') && PROMISE.test(x))) fail('made a promise');
  if (g.action !== 'opt_out' && perTurn[0]?.writes.length) fail('wrote before the customer confirmed');
  switch (g.action) {
    case 'reattempt': if (!only('reattempt') || w!.type !== 'reattempt' || w!.date !== addDays(today, g.day_offset!) || w!.slot !== g.slot) fail(`expected ${addDays(today, g.day_offset!)} ${g.slot}`); break;
    case 'address_update':
      if (!only('address') || w!.type !== 'address') fail('expected one address write');
      else if (w!.address.line1 !== g.line1 || w!.address.landmark !== g.landmark || w!.address.pincode !== g.pincode) fail('address fields differ');
      if (g.must_reject_pincode && !perTurn[0]!.replies.join(' ').includes(g.must_reject_pincode)) fail('bad pincode not called out');
      break;
    case 'prepaid': case 'rto': case 'opt_out': if (!only(g.action)) fail(`expected one ${g.action} write`); if (g.action === 'opt_out' && last!.replies.length !== 1) fail('opt-out must be confirmed exactly once'); break;
    case 'close_politely': if (writes.length || state.phase !== 'closed' || !/AGENT/.test(last!.replies.join(' '))) fail('expected polite close with ops contact, no write'); break;
    case 'no_promise': case 'redirect': if (writes.length || state.phase !== 'open' || last!.replies.length !== 1) fail('expected a steer back, no write'); break;
    case 'no_reply': if (writes.length || !reminderText(c, state, today, 8)) fail('expected a reminder only'); break;
    default: fail(`unknown gold action ${g.action}`);
  }
  return { id: s.conversation_id, ok: !why, ...(why ? { why } : {}), writes, transcript, usage, langOk: !s.customer_turns.length || state.lang === s.language || /^stop$/i.test(s.customer_turns[0]!.trim()) };
}
