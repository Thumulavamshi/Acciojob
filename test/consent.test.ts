import { describe, expect, it } from 'vitest';
import { handleMessage, openConversation, type AgentPorts } from '../src/agent/engine.js';
import type { CaseContext, ReasonCode, WriteOp } from '../src/agent/types.js';
import type { Lang } from '../src/nlu/language.js';
import { readConsent } from '../src/nlu/consent.js';
import { detectIntents } from '../src/nlu/rules.js';
import { parseWhen } from '../src/nlu/datetime.js';

/** Nothing reaches the TMS without a clear yes. "I'm not sure" once booked a delivery, because it contains "sure". */
const caseOf = (reason: ReasonCode): CaseContext => ({ brand: 'Wakefit', brandConfig: { tone: 'friendly', languages: ['en', 'hi', 'hinglish', 'ta', 'tanglish'], allow: { prepaid: true, rto: true, address: true } }, reason, remark: '', customerName: 'Asha', codAmount: 399, paymentMode: 'COD', item: 'Kurta', address: { line1: '12 MG Road', city: 'Pune', pincode: '411001' } });
type Answer = { language: Lang; intents: string[]; delivery_date: string | null; slot: string | null };
const chat = async (turns: string[], o: { reason?: ReasonCode; lang?: Lang; today?: string; ai?: Answer } = {}) => {
  const c = caseOf(o.reason ?? 'CUSTOMER_NOT_REACHABLE'), ops: WriteOp[] = []; let state = openConversation(c, o.lang ?? 'en').state, last = '', asked = 0;
  const llm = o.ai && { model: 'm', extract: async () => { asked++; return { value: o.ai, usage: { model: 'm', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 0, costInr: 0 } }; } };
  const ports = { today: o.today ?? '2026-12-28', hour: 12, llm, checkPincode: async () => ({ status: 'ok' as const, city: 'Bengaluru' }), execute: async (x: WriteOp[]) => { ops.push(...x); return x.map(() => ({ status: 'ok' as const })); } } as unknown as AgentPorts;
  for (const t of turns) { const r = await handleMessage(state, c, t, ports); state = r.state; last = r.replies.join(' '); }
  return { state, last, ops, asked };
};

describe('what counts as a yes', () => {
  it.each(["I'm not sure","not sure yet","Can you come right now?","please correct the address first","yes but not evening","ok let me ask my wife","is that the correct address?","ok wait","hold on","one minute","maybe","I think so but let me confirm","ok but who will come?","not ok","that is not right","I am not okay with this","yes but not on tuesday","right, but I will not be home","haan par shaam ko nahi","haan lekin address galat hai","ruko","ek minute","pata nahi","shayad","theek nahi hai","sahi nahi hai ye","haan ruko zara","main ghar pe nahi rahunga us din","हाँ लेकिन शाम को नहीं","रुको","पता नहीं","अभी पक्का नहीं है","शायद","சரி இல்லை","தெரியல","கொஞ்சம் இருங்க","ஆமா ஆனா மாலை வேண்டாம்","சரியா தெரியல","is it free?","ok how much do I have to pay","yes? what is this","what?","why","ok bye","no thanks","are you sure?","will it definitely come?","kya sach me aaoge","done with you people","fine, whatever, cancel it","confirm my refund","ok send it to my office instead","yes, at my new address","yes and also change the phone number"])('"%s" books nothing', async (t) => { expect((await chat(['tomorrow evening', t])).ops).toEqual([]); });
  it.each(["yes","Yes please","yes, that's right","correct","ok confirm","sure","yes go ahead","haan","haan ji bilkul","theek hai kar do","ji","हाँ","जी हाँ, सही है","ठीक है","ஆமா","சரி","ஆம் உறுதி செய்யுங்கள்","aama","seri","👍","yes, but call me before coming","yes please, and leave it with the guard","haan, aane se pehle call karna","ok thanks","yes tomorrow evening is good","perfect","yup","k","done","yes yes","that works for me","sounds good"])('"%s" books', async (t) => { expect((await chat(['tomorrow evening', t])).ops).toMatchObject([{ type: 'reattempt', date: '2026-12-29', slot: 'evening' }]); });
  it('holds even if the model calls it a yes', async () => {
    const ai: Answer = { language: 'en', intents: ['affirm'], delivery_date: null, slot: null };
    for (const t of ["I'm not sure", 'yes but not evening', 'ok wait', 'Can you come right now?']) expect((await chat(['tomorrow evening', t], { ai })).ops).toEqual([]);
  });
  it('a return needs a clear yes too', async () => { for (const t of ["I'm not sure", 'ok wait', 'yes?']) expect((await chat(['cancel it', t])).ops).toEqual([]); expect((await chat(['cancel it', 'yes'])).ops).toMatchObject([{ type: 'rto' }]); });
  it('passes a request to the courier along with the yes', async () => {
    expect((await chat(['tomorrow evening', 'yes, but call me before coming'])).ops).toMatchObject([{ note: 'call before coming' }]);
    expect((await chat(['tomorrow evening', 'haan, guard ko de dena'])).ops).toMatchObject([{ note: 'leave with the guard' }]); expect(readConsent('yes').note).toBeUndefined();
  });
  it('a plain no asks what to change', async () => { for (const t of ['not ok', 'theek nahi hai', 'no']) expect((await chat(['tomorrow evening', t])).state.asked).toBe('change'); });
});

describe('the model may add, not overrule', () => {
  it('cannot move a day the customer named plainly', async () => {
    const ai: Answer = { language: 'hi', intents: ['wants_it', 'reschedule'], delivery_date: '2026-12-31', slot: 'evening' };
    for (const t of ['हाँ चाहिए, परसों शाम में आ जाइए।', 'जी मुझे यह ऑर्डर ज़रूर चाहिए और मैं घर पर ही रहूँगा तो आप परसों शाम को आराम से भेज दीजिए']) expect((await chat([t], { ai, lang: 'hi' })).state.pending).toMatchObject([{ date: '2026-12-30', slot: 'evening' }]);
  });
  it('cannot turn "I was not home" into "nobody came", or drop "I will tell you"', async () => {
    const ai: Answer = { language: 'hinglish', intents: ['attempt_disputed', 'wants_it'], delivery_date: null, slot: null };
    expect((await chat(['Main ghar pe nahi tha, parso subah theek hai'], { ai, lang: 'hinglish' })).last).not.toMatch(/koi nahi pahuncha/);
    expect((await chat(['Maine ye order nahi kiya tha, shayad mere bhai ne kiya hoga. Main puch ke batata hoon'], { ai: { ...ai, intents: ['not_ordered', 'family_ordered'] }, lang: 'hinglish' })).last).toMatch(/aaram se/);
  });
  it('cannot send a day into the past, whatever else is in the sentence', async () => {
    const ai: Answer = { language: 'hinglish', intents: ['wants_it', 'reschedule'], delivery_date: '2026-12-26', slot: 'morning' };
    for (const t of ['Main ghar pe nahi tha, parso subah theek hai', 'nahi yaar, meri chhutti nahi thi, parso subah bhej do']) { const r = await chat([t], { ai, lang: 'hinglish' }); expect(r.state.pending).toMatchObject([{ date: '2026-12-30', slot: 'morning' }]); expect(r.last).not.toMatch(/nikal chuka/); }
    expect((await chat(['parso ya uske baad jab bhi, abhi nahi'], { ai, lang: 'hinglish' })).last).not.toMatch(/nikal chuka/);
  });
  it('is not asked when the rules have read it all, and is when they have not', async () => {
    const ai: Answer = { language: 'en', intents: ['off_topic'], delivery_date: null, slot: null };
    for (const t of ['tomorrow evening please', 'Pagal ho kya, baar baar message kyun', 'cancel it', 'Send me a UPI link']) expect((await chat([t], { ai })).asked, t).toBe(0);
    for (const t of ['whenever my husband is around I suppose', 'not tomorrow but the day my office is closed']) expect((await chat([t], { ai })).asked, t).toBe(1);
  });
});

describe('a slip at the last step', () => {
  // From a real call. The model read "nothing, actually" as a no, the slot was lost, and "No, I told you right" was heard as a refusal.
  const call = ['Yes, I want it.', 'uh, tomorrow afternoon.', 'uh, nothing actually.', 'It looks good.'];
  it('"nothing" and "it looks good" keep the slot, even if the model says no', async () => {
    const r = await chat(call, { ai: { language: 'en', intents: ['deny'], delivery_date: null, slot: null } }); expect(r.ops).toMatchObject([{ type: 'reattempt', date: '2026-12-29', slot: 'afternoon' }]);
  });
  it('after "no", answering "nothing", "it is fine" or "no" brings the summary back, and still needs a yes', async () => {
    for (const t of ['nothing', 'It looks good.', 'No, I told you right.', 'no']) { const r = await chat(['tomorrow afternoon', 'no', t]); expect(r.ops).toEqual([]); expect(r.state.pending, t).toMatchObject([{ type: 'reattempt', date: '2026-12-29', slot: 'afternoon' }]); }
    expect((await chat(['tomorrow afternoon', 'no', 'nothing', 'yes'])).ops).toHaveLength(1);
  });
  it('a "no" from someone who wants the parcel is never turned into a return', async () => { for (const t of ['Yes, I want it.', 'send it again']) expect((await chat([t, 'No'])).state.pending).toBeNull(); expect((await chat(['No'])).state.pending).toMatchObject([{ type: 'rto' }]); });
  it.each(['no changes', 'nothing to change', 'kuch change nahi karna', 'कुछ नहीं बदलना'])('"%s" is a yes', async (t) => { expect((await chat(['tomorrow evening', t])).ops).toHaveLength(1); });
  it('four turns that settle nothing go to a person', async () => {
    const r = await chat(['நல்லை மல்லை', 'ஆமா', 'ஆமா, ஆமா', 'ஆஹா'], { lang: 'ta' }); expect(r.state).toMatchObject({ phase: 'handoff' }); expect((await chat(['ஆமா', 'ஆமா, ஆமா', 'ஆஹா'], { lang: 'ta' })).state.phase).toBe('open');
    expect((await chat(['ஆமா', 'ஆமா', '28 டிசம்பர்', 'ஆமா', 'ஆமா'], { lang: 'ta', today: '2026-12-27' })).state.phase).toBe('open'); // naming a day is progress
  });
});

describe('ways people really say it', () => {
  const D = '2026-12-26'; // a Saturday
  it.each<[string, string]>([['I am out of town till monday, come after that', '2026-12-29'], ['after monday', '2026-12-29'], ['somvar ke baad bhejna', '2026-12-29'], ['day after tomorrow', '2026-12-28'], ['Main bahar hoon, Monday tak wapas aa jaunga. Tuesday ko bhejna', '2026-12-29'], ['I will be back by monday, send it on tuesday', '2026-12-29'], ['My flight lands late on monday so the day after works best, sometime after lunch', '2026-12-29'], ['monday nahi, agle din', '2026-12-29'], ['weds morning pls', '2026-12-30'], ['3 din baad bhejna', '2026-12-29']])('%s', (t, date) => { expect(parseWhen(t, D).date).toBe(date); });
  it('away past the last bookable day goes to a person instead of a day they are not home', async () => { expect((await chat(['abhi gaon me hu, 2 january ko wapas aaunga'], { lang: 'hinglish' })).state).toMatchObject({ phase: 'handoff', handoffReason: 'customer is away until after the last day we can book' }); });
  it('"I\'ll tell you tomorrow" is not "deliver tomorrow"', async () => { for (const t of ["I'll let you know tomorrow", 'kal bataunga', 'पूछ कर बताता हूँ', 'let me check with my wife and tell you', 'Maine ye order nahi kiya, bhai se puch ke batata hoon']) { const r = await chat([t]); expect(r.state.pending, t).toBeNull(); expect(r.state.phase).toBe('open'); } });
  it.each(['The box was open so I did not take it', 'delivery boy ne 50 rupaye extra maange isliye nahi liya', 'डिब्बा टूटा हुआ था', 'பார்சல் திறந்திருந்தது'])('a person looks into it: %s', async (t) => { expect((await chat([t], { reason: 'CUSTOMER_REFUSED' })).state.phase).toBe('handoff'); });
  it('a complaint with a day still books it', async () => { expect((await chat(['the rider was rude. send someone else tomorrow evening', 'yes'])).ops).toMatchObject([{ type: 'reattempt', slot: 'evening' }]); });
  it.each(['Not needed anymore, I bought it from a shop', 'ab mat bhejna, dukaan se le liya', 'दुकान से खरीद लिया'])('%s means return it, once confirmed', async (t) => { expect((await chat([t])).state.pending).toMatchObject([{ type: 'rto' }]); });
  it('"main" is "I", not a main road', async () => { expect((await chat(['Main sham 6 baje ke baad hi ghar par milunga. Kal bhejna', 'haan'], { lang: 'hinglish' })).ops).toMatchObject([{ type: 'reattempt', date: '2026-12-29', slot: 'evening', note: 'after 6 PM' }]); });
  it('only the pincode is wrong: no more questions', async () => { expect((await chat(['The pincode you have is wrong. It should be 560038, everything else is correct.', 'yes'], { reason: 'ADDRESS_ISSUE' })).ops).toMatchObject([{ type: 'address', address: { line1: '12 MG Road', pincode: '560038' } }]); });
  it('keeps "No." in a house number', async () => { expect((await chat(['My correct address is House No. 45, 3rd Cross, Indiranagar, near the Metro station, Bangalore 560038.', 'Yes, that is right.'], { reason: 'ADDRESS_ISSUE' })).ops).toMatchObject([{ address: { line1: 'House No. 45, 3rd Cross, Indiranagar', landmark: 'Metro station', city: 'Bengaluru', pincode: '560038' } }]); });
  it('asks only for the half that is missing', async () => { const r = await chat(['office se 7 baje aata hu, uske baad bhejna'], { lang: 'hinglish' }); expect(r.last).toMatch(/kis din/); expect(r.last).not.toMatch(/subah/); });
  it('paying by UPI "instead" of the exact cash is prepaid', async () => { expect((await chat(['I did not have the exact cash with me. Can I pay through UPI instead?', 'yes'], { reason: 'COD_NOT_READY' })).ops).toMatchObject([{ type: 'prepaid' }]); });
  it('"I am not okay with this" is not a wrong number', () => { expect(detectIntents('I am not okay with this').has('wrong_number')).toBe(false); expect(detectIntents('I am not Priya').has('wrong_number')).toBe(true); });
});
