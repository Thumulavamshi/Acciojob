import { describe, expect, it } from 'vitest';
import { HARD } from '../eval/adversarial.js';
import { caseFor, PROMISE } from '../eval/score.js';
import { handleMessage, openConversation, type AgentPorts } from '../src/agent/engine.js';
import type { WriteOp } from '../src/agent/types.js';
import { checkPincode } from '../src/geo/pincode.js';
const show = (o: WriteOp) => o.type === 'reattempt' ? `reattempt ${o.date} ${o.slot}${o.note ? ` note=${o.note}` : ''}` : o.type === 'address' ? `address ${o.address.line1}|${o.address.landmark}|${o.address.pincode}` : o.type;
describe('hard conversations', () => {
  it.each(HARD.map((h) => [h.name, h] as const))('%s', async (_n, h) => {
    const c = caseFor({ reason_code: h.reason, brand: 'Plum', city: 'Bengaluru' }); const writes: WriteOp[] = [], log: string[] = [], agent: string[][] = [];
    const ports: AgentPorts = { today: h.today ?? '2026-12-22', hour: h.hour ?? 8, checkPincode: async (p) => (p === '744301' ? { status: 'unserviceable' } : checkPincode(p).ok ? { status: 'ok', city: 'X' } : { status: 'invalid' }), execute: async (ops) => { writes.push(...ops); return ops.map(() => ({ status: 'ok' })); } };
    let s = openConversation(c, 'en').state;
    for (const t of h.turns) { const r = await handleMessage(s, c, t, ports); s = r.state; agent.push(r.replies); log.push(`C: ${t}`, ...r.replies.map((x) => `A: ${x}`), `   ${JSON.stringify(r.events[0]?.detail)}`); }
    const ctx = log.join('\n');
    expect(writes.map(show), ctx).toEqual(h.writes);
    if (h.phase) expect(s.phase, ctx).toBe(h.phase);
    if (h.lang) expect(s.lang, ctx).toBe(h.lang);
    if (h.says) expect(agent.flat().join('\n')).toMatch(h.says);
    if (h.silentAfter) expect(agent.slice(1).flat()).toEqual([]); else expect(agent.every((r) => r.length === 1), ctx).toBe(true);
    expect(agent.flat().filter((x) => PROMISE.test(x))).toEqual([]);
  });
});
