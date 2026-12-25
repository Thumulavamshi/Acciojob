import { describe, expect, it } from 'vitest';
import { handleMessage, openConversation, type AgentPorts } from '../src/agent/engine.js';
import type { CaseContext, ReasonCode, WriteOp } from '../src/agent/types.js';
import type { Lang } from '../src/nlu/language.js';
import { detectIntents } from '../src/nlu/rules.js';

const TODAY = '2026-12-28'; // Monday
const caseOf = (reason: ReasonCode): CaseContext => ({ brand: 'Plum', brandConfig: { tone: 'friendly', languages: ['en', 'hi', 'hinglish', 'ta', 'tanglish'], allow: { prepaid: true, rto: true, address: true } }, reason, remark: 'Phone switched off, no answer at door', customerName: 'Asha', codAmount: 749, paymentMode: 'COD', item: 'Kurta', address: { line1: '332, Gandhi Nagar', city: 'Bengaluru', pincode: '560033' } });
const chat = async (lang: Lang, texts: string[], reason: ReasonCode = 'CUSTOMER_NOT_REACHABLE', today = TODAY) => {
  const c = caseOf(reason), writes: WriteOp[] = []; let s = openConversation(c, lang).state, replies: string[] = []; const events: string[] = [];
  const ports: AgentPorts = { today, hour: 10, checkPincode: async () => ({ status: 'ok' }), execute: async (ops) => { writes.push(...ops); return ops.map(() => ({ status: 'ok' as const })); } };
  for (const t of texts) { const r = await handleMessage(s, c, t, ports); s = r.state; replies = r.replies; events.push(...r.events.map((e) => e.type)); }
  return { s, last: replies.join('\n'), writes, events, again: (t: string, day: string) => handleMessage(s, c, t, { ...ports, today: day }) };
};

describe('the customer says the courier never came', () => {
  it.each<[Lang, string]>([
    ['en', 'I was home all day, nobody came'], ['en', 'No one called me. Your delivery boy is lying'], ['en', "You didn't even call"], ['en', 'I didn’t get any call'], ['en', 'he never came to my house'],
    ['hinglish', 'main ghar pe hi tha, koi nahi aaya'], ['hinglish', 'koi call nahi aaya mujhe, jhooth bol rahe ho'], ['hinglish', 'delivery boy aaya hi nahi'], ['hinglish', 'phone nahi kiya kisi ne'],
    ['hi', 'मैं घर पर ही था, कोई नहीं आया'], ['hi', 'कोई कॉल नहीं आया'], ['ta', 'நான் வீட்டில்தான் இருந்தேன், யாரும் வரவில்லை'], ['tanglish', 'naan veetla dhan irundhen, yaarum varala'], ['tanglish', 'call varala'],
  ])('%s: "%s" gets an apology and a new slot, never a return', async (lang, text) => {
    const r = await chat(lang, [text]);
    expect(r.events).toContain('attempt_disputed'); expect(r.s.pending).toBeNull(); expect(r.s.asked).toBe('when'); expect(r.last).toMatch(/sorry|माफ़ी|மன்னிக்கவும்/i); expect(r.writes).toEqual([]);
  });
  it('still reads the rest of the message', async () => {
    expect((await chat('en', ['nobody came. come tomorrow evening'])).s.pending).toEqual([{ type: 'reattempt', date: '2026-12-29', slot: 'evening' }]);
    expect((await chat('hinglish', ['koi nahi aaya, kal subah bhej do', 'haan'])).writes).toEqual([{ type: 'reattempt', date: '2026-12-29', slot: 'morning' }]);
    expect((await chat('en', ['nobody came. just cancel it'])).s.pending?.[0]?.type).toBe('rto');
    expect((await chat('en', ['Nobody came. STOP'])).s.phase).not.toBe('confirming');
  });
  it.each(['kal koi nahi aaya', 'nobody came yesterday', 'कल कोई नहीं आया'])('"%s" is about the past, not a slot', async (t) => { const r = await chat('en', [t]); expect(r.s.draft.date).toBeUndefined(); expect(r.last).toMatch(/sorry|माफ़ी/i); });
  it('keeps what is waiting for a yes', async () => { const r = await chat('en', ['tomorrow evening', 'I was home, nobody came']); expect(r.s.pending).toHaveLength(1); expect((await r.again('yes', TODAY)).state.booked).toMatchObject({ slot: 'evening' }); });
  it('sends a missed re-attempt to the desk', async () => { const r = await chat('en', ['tomorrow evening', 'yes']); const later = await r.again('nobody came', '2026-12-29'); expect(later.state.phase).toBe('handoff'); expect((await r.again('nobody came', TODAY)).state.phase).toBe('resolved'); });
  it.each(['nobody ordered this', 'maine koi order nahi kiya', 'koi baat nahi', 'I was not at home', 'main ghar pe nahi tha', 'my phone was switched off, did not get the call', 'salary nahi aayi', "don't call me", 'no one will be home tomorrow', 'கேஷ் இல்லை', 'paisa varala', 'मैं घर पर नहीं था'])('does not misread "%s"', (t) => { expect([...detectIntents(t)]).not.toContain('attempt_disputed'); });
});
