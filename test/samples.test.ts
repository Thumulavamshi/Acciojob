import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { weekday } from '../src/lib/clock.js';
import { runSample, type Sample } from '../eval/score.js';
const all: Sample[] = readFileSync(new URL('../eval/data/sample_conversations.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
it('gets all 300 sample conversations right with rules alone', async () => {
  const bad = (await Promise.all(all.map((s) => runSample(s, '2026-12-22')))).filter((v) => !v.ok || !v.langOk);
  expect(bad.map((b) => ({ id: b.id, why: b.why ?? 'language', t: b.transcript }))).toEqual([]);
});
it.each(['2026-12-25', '2026-12-26', '2026-12-27'])('never books a Sunday when today is %s', async (today) => {
  for (const s of all) for (const w of (await runSample(s, today)).writes) if (w.type === 'reattempt') expect(weekday(w.date)).not.toBe(0);
});
