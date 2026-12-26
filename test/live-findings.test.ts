import { expect, it } from 'vitest';
import { handleMessage, openConversation, type AgentPorts } from '../src/agent/engine.js';
import type { CaseContext, WriteOp } from '../src/agent/types.js';
import type { Lang } from '../src/nlu/language.js';
import { mayHoldAddress, parseAddress, plainCity, stripCity } from '../src/agent/address.js';
import { detectIntents } from '../src/nlu/rules.js';

/** Found by playing customers against the deployed site. */
const c: CaseContext = { brand: 'Wakefit', brandConfig: { tone: 'friendly', languages: ['en', 'hi', 'hinglish', 'ta', 'tanglish'], allow: { prepaid: true, rto: true, address: true } }, reason: 'COD_NOT_READY', remark: '', customerName: 'Asha', codAmount: 399, paymentMode: 'COD', item: 'Kurta', address: { line1: '12 MG Road', city: 'Pune', pincode: '411001' } };
const play = async (turns: string[], lang: Lang = 'en', language?: Lang, intents = ['no_cash'], when: { today: string; hour: number }[] = []) => {
  const ops: WriteOp[] = []; let state = openConversation(c, lang).state, last = '';
  const llm = language ? { model: 'm', extract: async () => ({ value: { language, intents, delivery_date: null, slot: null }, usage: { model: 'm', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 0, costInr: 0 } }) } : undefined;
  const ports = { today: '2026-12-26', hour: 12, llm, checkPincode: async () => ({ status: 'ok' as const }), execute: async (o: WriteOp[]) => { ops.push(...o); return o.map(() => ({ status: 'ok' as const })); } } as unknown as AgentPorts;
  for (const [i, t] of turns.entries()) { const r = await handleMessage(state, c, t, { ...ports, ...when[i] }); state = r.state; last = r.replies.join(' '); }
  return { state, last, ops };
};

it.each<[string, Lang, Lang]>([['cash nahi hai abhi', 'hi', 'hinglish'], ['ippo kaasu illa sir', 'ta', 'tanglish']])('Roman script gets a Roman-script answer even if the model says otherwise: %s', async (text, said, want) => {
  const r = await play([text], want, said); expect(r.state.lang).toBe(want); expect(r.last).not.toMatch(/[\u0900-\u097f\u0b80-\u0bff]/);
});
it('after "wrong number" a stranger can’t book, change or return the parcel, but STOP still works', async () => {
  const r = await play(['wrong number', 'tomorrow evening', 'yes', 'send it back', 'yes']); expect(r.ops).toEqual([]); expect(r.state.phase).toBe('handoff'); expect(r.last).toMatch(/Our team is correcting this/); expect(r.last).not.toMatch(/reply to you/);
  expect((await play(['wrong number', 'STOP'])).ops).toEqual([{ type: 'opt_out' }]);
});
it.each(['AGENT', 'agent', 'Agent please', 'एजेंट', 'ஏஜென்ட்'])('"%s" reaches a person, even after a polite goodbye and whatever the model says', async (word) => {
  for (const turns of [[word], ['this is a useless pathetic service', word]]) expect((await play(turns, 'en', 'en', ['off_topic'])).state).toMatchObject({ phase: 'handoff', handoffReason: 'customer asked for a person' });
});
it.each(['delivery agent nahi aaya', 'डिलीवरी एजेंट नहीं आया'])('%s is a complaint, not a request for a person', (t) => { const i = detectIntents(t); expect(i.has('attempt_disputed')).toBe(true); expect(i.has('human')).toBe(false); });
it.each([['two days later', { today: '2026-12-30', hour: 10 }, '2026-12-30'], ['the same night', { today: '2026-12-28', hour: 21 }, '2026-12-29']])('a yes that comes %s does not book a slot that has passed', async (_n, later, offered) => {
  const at = { today: '2026-12-28', hour: 9 }, r = await play(['today evening', 'yes'], 'en', undefined, [], [at, later]);
  expect(r.ops).toEqual([]); expect(r.state.pending).toEqual([{ type: 'reattempt', date: offered, slot: 'evening' }]); expect(r.last).toMatch(/Is this correct/);
  expect((await play(['today evening', 'yes', 'yes'], 'en', undefined, [], [at, later, later])).ops).toEqual([{ type: 'reattempt', date: offered, slot: 'evening' }]);
});
it('after switching to online payment, the order is no longer cash on delivery', async () => { expect((await play(['I will pay online', 'yes', 'what is this order'])).last).toMatch(/\(online\)/); });

/** Legal: addresses never reach an outside model. People say numbers as words, on calls above all. */
it.each(['my address is flat twelve, M G Road, Bengaluru', 'house number forty two gandhi nagar', 'पता है फ्लैट नंबर बारह एमजी रोड', 'मकान नंबर बयालीस गांधी नगर', 'பிளாட் பன்னிரண்டு எம் ஜி ரோடு', 'pincode five six zero zero three eight', 'पिनकोड पाँच छह शून्य शून्य तीन आठ', 'my number is nine eight seven six five double four three two one', 'behind the school on temple street'])('never shown to the model: %s', async (text) => {
  let asked = 0; const llm = { model: 'm', extract: async () => { asked++; return undefined; } }, state = openConversation(c, 'en').state;
  await handleMessage(state, c, text, { today: '2026-12-26', hour: 12, llm, checkPincode: async () => ({ status: 'ok' }), execute: async () => [] } as unknown as AgentPorts);
  expect(asked).toBe(0); expect(mayHoldAddress(text)).toBe(true);
});
it('numbers said as words are read as numbers', () => {
  expect(parseAddress('flat four zero two, sai residency, pincode five six zero zero three eight')).toMatchObject({ line1: 'flat 402, sai residency', pincode: '560038' });
  expect(parseAddress('house number forty two gandhi nagar')).toMatchObject({ line1: 'house number 42 gandhi nagar' });
});
it.each(['tomorrow evening after office', 'no one came to my house', 'send it to my house tomorrow', 'address is wrong', 'one of my family ordered it', 'kal shaam ko do baje bhej do'])('ordinary messages still get the model’s help: %s', (t) => { expect(mayHoldAddress(t)).toBe(false); });
it.each([['flat 12 MG Road Bengaluru', 'flat 12 MG Road'], ['flat 12, MG Road, Bangalore', 'flat 12, MG Road'], ['12 Bengaluru Road', '12 Bengaluru Road'], ['Bengaluru', 'Bengaluru']])('the city is not repeated: %s', (line, want) => { expect(stripCity(line, 'Bengaluru')).toBe(want); });
it('"Ended politely" goes away once they ask for a person, but a booking stays', async () => {
  expect((await play(['this is a useless pathetic service', 'AGENT'])).state.outcome).toBe('handoff');
  expect((await play(['tomorrow evening', 'yes', 'I want to talk to a person'])).state.outcome).toBe('reattempt');
});
it('Delhi pincodes are in Delhi, not in a city called "South"', () => { expect(plainCity('South', '110016')).toBe('Delhi'); expect(plainCity('Bengaluru Urban', '560038')).toBe('Bengaluru'); });
