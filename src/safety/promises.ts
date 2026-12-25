import { detectIntents } from '../nlu/rules.js';

/**
 * Finds a sentence that offers money off, a refund or free delivery. The agent can't
 * write one, but a person can: last year someone on the desk offered 10% to save a
 * return and the brand billed for it. Saying no ("I can't give a discount") is fine.
 */
const L = '(?<![\\p{L}\\p{M}])', R = '(?![\\p{L}\\p{M}])';
const REFUSAL = new RegExp(`${L}(?:no|not|never|cannot|can'?t|won'?t|unable|don'?t|doesn'?t|isn'?t|nahi|nahin|nhi|mudiyadhu|mudiyathu|illa|illai|नहीं|नही)${R}|முடியாது|இல்லை`, 'iu');
/** "No problem, here is 10% off" must not pass for a refusal. */
const COMFORT = new RegExp(`${L}(?:no (?:problem|worries|issues?|tension)|not a problem|(?:don'?t|do not) worry|koi baat nahi|कोई बात नहीं)${R}`, 'giu');
export function offersMoney(text: string): string | null {
  const t = text.replace(/[’‘]/g, "'").replace(COMFORT, ' ');
  for (const part of t.split(/[.!?।\n;]+|\s(?:but|lekin|par|aana|लेकिन|पर|ஆனால்)\s/iu)) {
    const i = detectIntents(part);
    if ((i.has('discount') || i.has('refund')) && !REFUSAL.test(part)) return part.trim();
  }
  return null;
}
