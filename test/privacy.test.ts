import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { understand } from '../src/agent/understand.js';
import { initialState } from '../src/agent/types.js';
import type { LlmClient } from '../src/llm/client.js';
import { redact } from '../src/safety/pii.js';
import { HARD } from '../eval/adversarial.js';
import { runSample, type Sample } from '../eval/score.js';

/** Records what would leave the building, then fails, so rules finish the job. */
class Spy implements LlmClient { readonly model = 'spy'; sent: string[] = []; async extract(r: { system: string; user: string }) { this.sent.push(r.system + r.user); return undefined; } }
const all: Sample[] = readFileSync(new URL('../eval/data/sample_conversations.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

it('sends no address part from any sample, and survives the model failing', async () => {
  const spy = new Spy(); let wrong = 0;
  for (const s of all) {
    const from = spy.sent.length; if (!(await runSample(s, '2026-12-22', spy)).ok) wrong++;
    for (const p of spy.sent.slice(from)) for (const v of [s.gold.line1, s.gold.landmark, s.gold.pincode, s.gold.must_reject_pincode]) if (v) expect(p).not.toContain(v);
  }
  expect(wrong).toBe(0); expect(spy.sent.length).toBeGreaterThan(20);
});
it.each([
  'Flat 12, near Big Temple, 4th Cross Street, Anna Nagar, Chennai 600040, call 98765 43210', 'mera ghar Shiv Mandir ke paas hai, gali 4', 'மாரியம்மன் கோவில் அருகில், 12 காந்தி தெரு',
  'मकान नंबर २२१, हनुमान मंदिर के पास, पटना ८०००१२', 'House 7 opposite City Mall, bring it whenever my brother is home', 'pin 560034',
])('keeps "%s" local', async (text) => {
  for (const asked of ['want', 'when', 'address', 'landmark'] as const) { const spy = new Spy(); await understand({ text, state: { ...initialState('en'), asked }, today: '2026-12-22', pii: {}, llm: spy }); expect(spy.sent).toEqual([]); }
});
it('masks name, phone, email and AWB in what it does send', async () => {
  const spy = new Spy(); await understand({ text: 'This is Priya Raman, DLV1FF0101855 is such a mess honestly, reach me on 98765 43210 or priya@mail.com whenever suits', state: { ...initialState('en'), asked: 'want' }, today: '2026-12-22', pii: { name: 'Priya Raman' }, llm: spy });
  expect(spy.sent).toHaveLength(1); expect(spy.sent[0]).not.toMatch(/Priya|Raman|98765|43210|mail\.com|DLV1FF/i);
});
it('no digits long enough to be a phone or pincode leave in the hard cases', async () => {
  const spy = new Spy(); for (const h of HARD) for (const t of [JSON.stringify(h)].flatMap((j) => (JSON.parse(j).turns ?? JSON.parse(j).say ?? []) as string[])) await understand({ text: t, state: { ...initialState('en'), asked: 'want' }, today: '2026-12-22', pii: {}, llm: spy });
  expect(spy.sent.length).toBeGreaterThan(5); for (const p of spy.sent) expect(p.split('<message>')[1]).not.toMatch(/\d{5,}/);
});
it('logs hide the same things', () => expect(redact('DLV1FF0101855 9876543210 a@b.co 560034')).toBe('[AWB] [PHONE] [EMAIL] [PIN]'));
