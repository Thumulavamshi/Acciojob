import { normaliseSpoken } from './spoken.js';

/**
 * Nothing is written to the TMS without a clear yes. Spotting "sure" or "ok"
 * isn't enough: "I'm not sure" and "ok wait" contain them too. So a yes counts
 * only when nothing in the message holds it back.
 */
const L = '(?<![\\p{L}\\p{M}])', R = '(?![\\p{L}\\p{M}])';
const w = (alts: string) => new RegExp(`${L}(?:${alts})${R}`, 'iu');

/** Requests to the courier that go along with a yes: "but call me before coming", "leave it with the guard". */
const NOTES: [RegExp, string][] = [
  [w("(?:but |and |also |just |please |pls )*(?:call|phone|ring|text|message) (?:me |us |once )*(?:before|when|once|after|on|upon)(?: (?:you )?(?:come|coming|reach|reaching|arrive|arriving|arrival|delivery|delivering|you are near|near))?|(?:lekin |par |bas |aur |please )*(?:aane|pahunchne|pohochne) se pehle (?:ek baar )?(?:call|phone) (?:karna|karo|kar dena|kar lena|kijiye|kijiyega)|(?:call|phone) (?:karke|kar ke) aana|varadhukku munnadi (?:call|phone) pannunga"), 'call before coming'],
  [/(?:लेकिन |पर |बस |और )*(?:आने|पहुँचने|पहुंचने) से पहले (?:एक बार )?(?:कॉल|फ़ोन|फोन) (?:करना|करें|कर देना|कर लेना|कीजिए|कीजिएगा)|வரதுக்கு முன்னாடி\s*(?:கால்|போன்)\s*[\p{L}\p{M}]*|வருவதற்கு முன்\s*(?:கால்|போன்|அழை)[\p{L}\p{M}]*(?:\s*(?:செய்யுங்கள்|பண்ணுங்க))?/iu, 'call before coming'],
  [w("(?:but |and |also |just |please |pls |you can )*(?:leave|give|hand|drop) (?:it |the parcel )?(?:over )?(?:with|to|at) (?:the |my |our )?(?:security|guard|security guard|watchman|gate|reception)(?: (?:guard|desk|please))?|(?:aur |bas )?(?:guard|watchman|security) (?:ko|ke paas) (?:de|chhod|chod|rakh) ?(?:dena|do|dijiye|dijiyega)"), 'leave with the guard'],
];

/** "Tell me what to change": "no changes" is a yes. A bare "nothing" is not clear enough. */
export const NO_CHANGE = new RegExp(`${L}(?:no (?:need (?:to|for) )?(?:any )?changes?(?: needed| required)?|nothing (?:to|needs) (?:be )?chang\\p{L}*|(?:don'?t|do not) change anything|(?:kuch|koi) (?:bhi )?(?:change|badalna|badlaav) nahi(?: hai| karna)?|(?:kuch|koi) nahi badalna|कुछ नहीं बदलना|कोई बदलाव नहीं)${R}|எதுவும்\\s*மாற்ற\\s*வேண்டாம்`, 'giu');
const QUESTION = new RegExp(`\\?\\s*$|\\?\\s|^\\s*(?:(?:ok|okay|yes|haan|and|but)[\\s,]+)*(?:what|who|whom|why|how|when|where|which|is|are|am|can|could|will|would|do|does|did|kya|kaun|kab|kyu|kyun|kyon|kaise|kitna|kitne|kahan|क्या|कौन|कब|क्यों|कैसे|कितना|कितने|कहाँ|enna|yaaru|eppo|yen|என்ன|யார்|எப்போ|ஏன்)${R}`, 'iu');
/** "Not sure", "wait", "maybe": no decision yet. */
export const UNDECIDED = new RegExp(`${L}(?:not (?:so |very |too |really |yet )?(?:sure|certain|decided)|(?:don'?t|do not) know|no idea|(?:please )?wait|hold on|hang on|one (?:min|minute|sec|second|moment)|just a (?:min|minute|sec|second|moment)|maybe|may be|perhaps|probably|i think so|ruko|rukiye|ruk jao|ek (?:min|minute|sec|second)|zara ruk\\p{L}*|pata nahi|pata nahin|shayad|pakka nahi|रुको|रुकिए|रुक जाओ|एक मिनट|पता नहीं|शायद|पक्का नहीं|konjam iru\\p{L}*|theriyala|theriyalai|oru nimisham)${R}|தெரியல|தெரியவில்லை|தெரியாது|கொஞ்சம்\\s*இரு|ஒரு\\s*நிமிஷ|ஒரு\\s*நிமிட|ஒருவேளை`, 'iu');
/** Something in the agreed summary isn't right. */
const HOLDS_BACK = new RegExp(`${L}(?:not|never|cannot|can'?t|won'?t|don'?t|doesn'?t|didn'?t|isn'?t|but|however|instead|except|unless|if|change|changed|different|another|other|new|later|first|before|until|till|bye|goodbye|problem|issue|done with|lekin|magar|agar|badal\\p{L}*|pehle|baad|dusr[aei]|doosr[aei]|naya|nay[ei]|लेकिन|मगर|अगर|बदल[\\p{L}\\p{M}]*|पहले|बाद|दूसर[\\p{L}\\p{M}]*|नया|नई|aana|aanaa|maathu\\p{L}*|vera)${R}|${L}(?:haan|han|ha|ji|yes|ok|okay|theek hai|thik hai|हाँ|हां|जी|ठीक है)[\\s,]+(?:par|पर)${R}|ஆனா|மாத்த|மாற்ற|வேற|வேண்டாம்`, 'iu');

export type Doubt = 'question' | 'undecided' | 'change';
export interface Consent { doubt: Doubt | null; note?: string; /** the message without the courier's note */ rest: string }

export function readConsent(raw: string): Consent {
  let rest = normaliseSpoken(raw).replace(/[’‘]/g, "'").replace(/\bwhy not\b/gi, 'yes').replace(/\bno (?:problem|issues?|worries)\b/gi, 'ok').replace(NO_CHANGE, 'ok');
  let note: string | undefined;
  for (const [re, label] of NOTES) if (re.test(rest)) { note = note ? `${note}, ${label}` : label; rest = rest.replace(re, ' '); }
  rest = rest.replace(/\s+/g, ' ').trim();
  const doubt: Doubt | null = UNDECIDED.test(rest) ? 'undecided' : QUESTION.test(rest) ? 'question' : HOLDS_BACK.test(rest) ? 'change' : null;
  return { doubt, rest, ...(note ? { note } : {}) };
}
