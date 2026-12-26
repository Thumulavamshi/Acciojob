import { expect, it } from 'vitest';
import { handleMessage, openConversation, type AgentPorts } from '../src/agent/engine.js';
import type { CaseContext, WriteOp } from '../src/agent/types.js';
import type { Lang } from '../src/nlu/language.js';

/** Found by playing customers against the deployed site. */
const c: CaseContext = { brand: 'Wakefit', brandConfig: { tone: 'friendly', languages: ['en', 'hi', 'hinglish', 'ta', 'tanglish'], allow: { prepaid: true, rto: true, address: true } }, reason: 'COD_NOT_READY', remark: '', customerName: 'Asha', codAmount: 399, paymentMode: 'COD', item: 'Kurta', address: { line1: '12 MG Road', city: 'Pune', pincode: '411001' } };
const play = async (turns: string[], lang: Lang = 'en', language?: Lang) => {
  const ops: WriteOp[] = []; let state = openConversation(c, lang).state, last = '';
  const llm = language ? { model: 'm', extract: async () => ({ value: { language, intents: ['no_cash'], delivery_date: null, slot: null }, usage: { model: 'm', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 0, costInr: 0 } }) } : undefined;
  const ports = { today: '2026-12-26', hour: 12, llm, checkPincode: async () => ({ status: 'ok' as const }), execute: async (o: WriteOp[]) => { ops.push(...o); return o.map(() => ({ status: 'ok' as const })); } } as unknown as AgentPorts;
  for (const t of turns) { const r = await handleMessage(state, c, t, ports); state = r.state; last = r.replies.join(' '); }
  return { state, last, ops };
};

it.each<[string, Lang, Lang]>([['cash nahi hai abhi', 'hi', 'hinglish'], ['ippo kaasu illa sir', 'ta', 'tanglish']])('Roman script gets a Roman-script answer even if the model says otherwise: %s', async (text, said, want) => {
  const r = await play([text], want, said); expect(r.state.lang).toBe(want); expect(r.last).not.toMatch(/[\u0900-\u097f\u0b80-\u0bff]/);
});
it('after "wrong number" a stranger can’t book, change or return the parcel, but STOP still works', async () => {
  const r = await play(['wrong number', 'tomorrow evening', 'yes', 'send it back', 'yes']); expect(r.ops).toEqual([]); expect(r.state.phase).toBe('handoff'); expect(r.last).toMatch(/our team/);
  expect((await play(['wrong number', 'STOP'])).ops).toEqual([{ type: 'opt_out' }]);
});
