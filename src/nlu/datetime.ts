import { addDays, diffDays, weekday } from '../lib/clock.js';
import { normaliseSpoken } from './spoken.js';
import { asciiDigits } from '../safety/pii.js';

export type PartOfDay = 'morning' | 'afternoon' | 'evening';
export interface WhenParse {
  /** YYYY-MM-DD, in IST */
  date?: string;
  part?: PartOfDay;
  /** 24h clock hours when the customer gave explicit times */
  hours?: { from?: number; to?: number };
  /** customer named a day already gone, or one that doesn't exist (31 Feb) */
  invalidDate?: 'past' | 'nonexistent';
  /** "anytime" / "whenever": no time preference */
  anytime?: boolean;
  /** the customer says they are away, so a day in the message may be when they return */
  away?: boolean;
  /** two or more different days ("tomorrow or Friday"): the agent must ask */
  alternatives?: string[];
}

/**
 * \b is ASCII-only in JS and breaks on Indic scripts, so words are matched
 * with explicit letter/mark lookarounds. For Tamil, case endings are glued to
 * the stem (நாளை → நாளைக்கு), so `open` leaves the right edge unanchored.
 */
const w = (alts: string, open = false) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${alts})${open ? '' : '(?![\\p{L}\\p{M}])'}`, 'iu');

const DAY_AFTER = [w('day after(?: tomorrow)?|parso|parson|parsoo?n|परसों|परसो|naalai?\\s?ku?\\s?marunaal|nalai?\\s?marunal|naala?nnikku|nalannikku|marunaal|marunal'), w('நாளை\\s?மறு\\s?நாள்|நாளன்னைக்கு|நாளான்னைக்கு|நாளன்றைக்கு', true)];
const TOMORROW = [w('tomorrow|tomorow|tommorow|tommorrow|tomorrw|tmrw|tmrow|tmr|tmw|2moro|2morrow|kal|kl|कल|naalai|naalaikk?u|naalaikk?i|naalaiku|naalaki|nalai|nalaikk?u|nalaiki|naleku|nalaku'), w('நாளை|நாளைக்கு', true)];
const TODAY = [w('today|2day|tonight|aaj|aj|आज|inniku|innikku|innaiku|innaikku|inaiku|indru|indraikku'), w('இன்று|இன்னைக்கு|இன்னிக்கு|இன்றைக்கு', true)];

const WEEKDAYS: RegExp[] = [
  w('sunday|sun|itwar|ravivar|raviwar|रविवार|इतवार|nyayiru|gnayiru|nyaayiru|sundey'),
  w('monday|mon|somvar|somwar|सोमवार|thingal|tingal'),
  w('tuesday|tue|tues|mangalvar|mangalwar|मंगलवार|sevvai|sevvaai'),
  w('wednesday|weds|wed|budhvar|budhwar|बुधवार|budhan|puthan'),
  w('thursday|thu|thur|thurs|guruvar|guruwar|veervar|गुरुवार|बृहस्पतिवार|vyazhan|viyazhan'),
  w('friday|fri|shukravar|shukrawar|shukrvar|शुक्रवार|velli'),
  w('saturday|sat|shanivar|shaniwar|शनिवार|sani'),
];
/** Stems without the final pulli, so any case ending matches. */
const TA_WEEKDAYS = ['ஞாயி', 'திங்க', 'செவ்வா', 'புதன', 'வியாழ', 'வெள்ளி', 'சனி'].map((x) => w(x, true));
const MONTHS: RegExp[] = [
  'jan(?:uary)?|जनवरी|ஜனவரி', 'feb(?:ruary)?|फरवरी|பிப்ரவரி', 'mar(?:ch)?|मार्च|மார்ச்', 'apr(?:il)?|अप्रैल|ஏப்ரல்', 'may|मई|மே', 'june?|जून|ஜூன்',
  'july?|जुलाई|ஜூலை', 'aug(?:ust)?|अगस्त|ஆகஸ்ட்', 'sep(?:t(?:ember)?)?|सितंबर|सितम्बर|செப்டம்பர்', 'oct(?:ober)?|अक्टूबर|அக்டோபர்', 'nov(?:ember)?|नवंबर|नवम्बर|நவம்பர்', 'dec(?:ember)?|दिसंबर|दिसम्बर|டிசம்பர்',
].map((m) => new RegExp(`(?:(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(?<![\\p{L}\\p{M}])(?:${m})(?![\\p{L}\\p{M}])|(?<![\\p{L}\\p{M}])(?:${m})(?![\\p{L}\\p{M}])\\.?\\s*(\\d{1,2})(?:st|nd|rd|th)?(?!\\d|\\s*(?:am|pm|baje|mani)))`, 'iu'));

const PARTS: [PartOfDay, RegExp][] = [
  ['morning', w('morning|mrng|mornin|subah|subha|savere|sawere|सुबह|सवेरे|kaalai|kaalaila|kaalaiyil|kalaila|kaalaiku|before noon|forenoon')],
  ['morning', w('காலை|காலையில்', true)],
  ['afternoon', w('after lunch|post lunch|lunch ke baad|afternoon|aftrnoon|noon|lunch ?time|dopahar|dopehar|dupahar|दोपहर|madhiyam|mathiyam|madhyanam|madiyam')],
  ['afternoon', w('மதியம்|மதிய|பிற்பகல்', true)],
  ['evening', w('evening|evng|eve|evenin|shaam|sham|shyam|शाम|maalai|maalaila|malaila|maalaiyil|saayangalam|sayangalam|sayandram|saayandhram|night|tonight|raat|रात|office ke baad|after office|after work')],
  ['evening', w('மாலை|சாயங்காலம்|சாயந்திரம்|இரவு', true)],
];
const ANYTIME = [w('any ?time|whenever|kabhi bhi|kab bhi|kisi bhi (?:time|samay|waqt)|कभी भी|किसी भी समय|eppo venalum|epo venalum|eppo vena|epo vena|eppavum|whole day|all day|full day|din bhar|pura din|poora din'), w('எப்போ வேணும்னாலும்|எப்போது வேண்டுமானாலும்|எந்த நேரமும்', true)];

const PAST = /(?<![\p{L}\p{M}])(?:tha|thi|the|aaya|aaye|aayi|gaya|gayi|hua|kiya|bola|था|थी|थे|आया|आए|आयी|आई|गया|हुआ|किया)(?![\p{L}\p{M}])/iu;
const NEGATE_AFTER = /^[^.,;!?\n]{0,14}?(?<![\p{L}\p{M}])(?:nahi|nahin|nhi|mat|नहीं|मत|not possible|won'?t work|vendam|vendaam|venam|வேண்டாம்|illa|இல்லை|chhod|chod)(?![\p{L}\p{M}])/iu;
const NEGATE_BEFORE = /(?<![\p{L}\p{M}])(?:not|don'?t (?:come|deliver|send)(?: it)?|except|instead of|no)\s+(?:on\s+|in the\s+|for\s+)?$/iu;

/** Matches that aren't negated: "kal nahi, parso" must yield only parso. */
function affirmed(text: string, re: RegExp): boolean {
  for (const m of text.matchAll(new RegExp(re.source, `${re.flags.replace('g', '')}g`))) {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    if (NEGATE_BEFORE.test(before)) continue;
    if (NEGATE_AFTER.test(after)) continue;
    return true;
  }
  return false;
}

function hour24(h: number, mer: string | undefined, part: PartOfDay | undefined): number | undefined {
  if (h > 24) return undefined;
  const m = mer?.toLowerCase().replace(/\./g, '');
  if (m === 'pm') return h < 12 ? h + 12 : h;
  if (m === 'am') return h; // "10 to 12 am" is a slip for noon; no courier runs at midnight
  if (h > 12) return h;
  if (part === 'morning') return h;
  if (part === 'evening') return h < 12 ? h + 12 : h;
  // A bare "5 baje" means 17:00: nobody is asking a courier for 5 AM.
  return h >= 1 && h <= 7 ? h + 12 : h;
}

const MER = '(?:\\s*([ap]\\.?m)\\b\\.?)?';
const UNIT = '(?:\\s*(?:o.?clock|baje|bje|bajhe|बजे|mani|manikku|maniku|மணி(?:க்கு)?))?';
const NUM = '(\\d{1,2})(?:[:.](\\d{2}))?';
const RANGE = new RegExp(`(?<![\\d/:-])${NUM}${MER}${UNIT}\\s*(?:-|–|to|till|until|se|से|and|aur|முதல்|la irundhu|lendhu)\\s*${NUM}${MER}(${UNIT.slice(3, -2)})?(?![\\d/-])`, 'iu');
const AFTER = new RegExp(`(?:after|post|from|past)\\s+${NUM}${MER}${UNIT}(?!\\d)|(?<!\\d)${NUM}${MER}${UNIT}\\s*(?:ke\\s*baad|k\\s*baad|के\\s*बाद|onwards|mela|appuram|aprm|ku\\s*mela|kku\\s*mela|மேல்|பிறகு|அப்புறம்)`, 'iu');
const BEFORE = new RegExp(`(?:before|by|until|till)\\s+${NUM}${MER}${UNIT}(?!\\d)|(?<!\\d)${NUM}${MER}${UNIT}\\s*(?:se\\s*pehle|se\\s*pahle|tak|से\\s*पहले|तक|munnadi|munadi|kulla|ku\\s*munnadi|முன்|முன்னாடி|குள்ள)`, 'iu');
const AT = new RegExp(`(?<![\\d/:-])${NUM}(?:\\s*([ap]\\.?m)\\b\\.?|\\s*(?:o.?clock|baje|bje|बजे|mani|manikku|maniku|மணி))`, 'iu');

function parseHours(t: string, part: PartOfDay | undefined): WhenParse['hours'] {
  let m = t.match(RANGE);
  if (m) {
    const merB = m[6];
    const hasCue = m[3] || merB || part || /baje|bje|बजे|mani|மணி|o.?clock|between|time|slot/iu.test(t);
    if (hasCue) {
      const to = hour24(+m[4]!, merB, part);
      let from = hour24(+m[1]!, m[3] ?? (merB && +m[1]! <= +m[4]! && +m[4]! !== 12 ? merB : undefined), part);
      if (from !== undefined && to !== undefined && from > to && !m[3]) from = +m[1]!;
      if (from !== undefined && to !== undefined && from < to) return { from, to };
    }
  }
  m = t.match(AFTER);
  if (m) { const h = hour24(+(m[1] ?? m[4])!, m[3] ?? m[6], part); if (h !== undefined) return { from: h }; }
  m = t.match(BEFORE);
  if (m) { const h = hour24(+(m[1] ?? m[4])!, m[3] ?? m[6], part); if (h !== undefined) return { to: h }; }
  m = t.match(AT);
  if (m) { const h = hour24(+m[1]!, m[3], part); if (h !== undefined) return { from: h, to: h + 1 }; }
  return undefined;
}

export function partOfHours(h: NonNullable<WhenParse['hours']>): PartOfDay {
  const ref = h.from !== undefined && h.to !== undefined ? (h.from + h.to) / 2 : h.from !== undefined ? h.from + 0.5 : h.to! - 0.5;
  return ref < 12 ? 'morning' : ref < 16 ? 'afternoon' : 'evening';
}

const DAY = "(?:sun|mon|tues?|wed(?:nes|s)?|thur?s?|fri|sat(?:ur)?)(?:day)?|som(?:var|war)|mangal(?:var|war)|budh(?:var|war)|guru(?:var|war)|shukra?(?:var|war)|shani(?:var|war)|ravi(?:var|war)|itwar|tomorrow|kal|\\d{1,2}(?:st|nd|rd|th)|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार|कल|திங்கள்|திங்கட்கிழமை|செவ்வாய்|செவ்வாய்க்கிழமை|புதன்|புதன்கிழமை|வியாழன்|வெள்ளி|சனி|நாளை";
const PART_NEXT = '(?!\\s+(?:morning|afternoon|evening|night|subah|dopahar|shaam|sham|सुबह|दोपहर|शाम))';
const AWAY = /(?<![\p{L}\p{M}])(?:out of (?:town|station|city)|travell?ing|flight|train|away|on (?:leave|vacation|holiday)|not (?:at |in )?(?:home|town|here)|back (?:on|by)|(?:come|coming|return|returning|be) back|gaon|gaav|bahar|baahar|wapas aa\p{L}*|shaadi me(?:in)?|गाँव|गांव|बाहर|वापस आ[\p{L}\p{M}]*)(?![\p{L}\p{M}])|வெளியூர|ஊர்ல இல்ல|ஊரில் இல்லை/iu;
/** "Till Monday, come after that", "after Monday", "somvar ke baad": the day after the one named. */
const PAST_DAY = [w(`(?:till|until|til|upto|up to) (?:${DAY})(?=[^.!?]*(?:after|then|later))`), w(`after (?:${DAY})${PART_NEXT}`), w(`(?:${DAY}) (?:ke|k|के) (?:baad|bad|बाद)`), w(`(?:${DAY}) (?:tak|तक)(?=[^.!?]*(?:uske baad|baad me|bahar|baahar|nahi|नहीं|बाहर|उसके बाद))`), w(`(?:திங்கள்|செவ்வாய்|புதன்|வியாழன்|வெள்ளி|சனி)[\\p{L}\\p{M}]*\\s*(?:வரை|அப்புறம்|பிறகு)`, true)];

/** "Monday won't work, the day after": the day after the one named. */
const THE_NEXT = new RegExp(`(?<![\\p{L}\\p{M}])(${DAY})(?![\\p{L}\\p{M}])([^.!?]*?)(?:the day after(?! tomorrow)|(?:the )?next day|agle din|अगले दिन)(?![\\p{L}\\p{M}])`, 'iu');
const RETURN_DAY = new RegExp(`(?<![\\p{L}\\p{M}])(?:(?:${DAY}) (?:tak|ko|तक|को) (?:wapas|वापस)[^,.!?।]*|(?:back|return(?:ing)?|home) (?:on|by|till|until) (?:${DAY}))`, 'giu');

export function parseWhen(input: string, today: string): WhenParse {
  const t = normaliseSpoken(asciiDigits(input));
  const next = t.match(THE_NEXT), named = next && parseWhen(next[1]!, today).date;
  if (next && named) return { ...parseWhen(t.replace(next[0], ` ${next[2]} `), today), date: addDays(named, 1) };
  const out: WhenParse = {};
  const dates: string[] = [];
  const add = (d: string) => { if (!dates.includes(d)) dates.push(d); };
  let rest = t;

  const dayAfter = DAY_AFTER.filter((re) => affirmed(t, re));
  if (dayAfter.length) add(addDays(today, 2));
  // Strip "day after tomorrow" even when negated, or its "tomorrow" would match alone.
  for (const re of DAY_AFTER) rest = rest.replace(new RegExp(re.source, 'giu'), ' ');
  if (TOMORROW.some((re) => affirmed(rest, re))) {
    // Hindi "kal" is also yesterday: "kal koi nahi aaya" is a complaint, not a request.
    const onlyKal = !TOMORROW.some((re) => affirmed(rest.replace(/(?<![\p{L}\p{M}])(?:kal|kl|कल)(?![\p{L}\p{M}])/giu, ' '), re));
    const clause = rest.split(/[.,;!?\n।]|\b(?:but|lekin|par|to|toh)\b/iu).find((c) => /(?<![\p{L}\p{M}])(?:kal|kl|कल)(?![\p{L}\p{M}])/iu.test(c)) ?? rest;
    if (!onlyKal || !PAST.test(clause)) add(addDays(today, 1));
  }
  if (TODAY.some((re) => affirmed(rest, re))) add(today);

  let m = t.match(/(?:in|after)\s+(\d{1,2})\s+days?|(\d{1,2})\s*(?:din|दिन|naal|நாள்)\s*(?:ke\s*)?(?:baad|mein|me|में|बाद|kazhichu|kalichu|la|கழித்து)/iu);
  if (m) add(addDays(today, +(m[1] ?? m[2])!));
  if (/\bnext week\b|agle hafte|अगले हफ्ते|adutha vaaram|அடுத்த வாரம்/iu.test(t) && ![...WEEKDAYS, ...TA_WEEKDAYS].some((re) => re.test(t))) add(addDays(today, ((8 - weekday(today)) % 7) || 7));

  WEEKDAYS.forEach((re, dow) => {
    if (!affirmed(t, re) && !affirmed(t, TA_WEEKDAYS[dow]!)) return;
    let ahead = (dow - weekday(today) + 7) % 7 || 7;
    if (/\bnext\s+(?:sun|mon|tue|wed|thu|fri|sat)/i.test(t) && ahead < 7 && weekday(addDays(today, ahead)) > weekday(today) && dow !== 0) ahead += 7;
    add(addDays(today, ahead));
  });

  const tryDmy = (d: number, mo: number, y?: number) => {
    const base = +today.slice(0, 4);
    let year = y ? (y < 100 ? 2000 + y : y) : base;
    const mk = () => `${year}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const real = (iso: string) => { const x = new Date(`${iso}T00:00:00Z`); return !Number.isNaN(+x) && x.toISOString().slice(0, 10) === iso; };
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || !real(mk())) { out.invalidDate = 'nonexistent'; return; }
    // "2 January" said in late December is next year, not eleven months ago.
    if (!y && diffDays(today, mk()) < -180) year++;
    if (diffDays(today, mk()) < 0) { out.invalidDate = 'past'; return; }
    add(mk());
  };
  MONTHS.forEach((re, i) => { const x = t.match(re); if (x) tryDmy(+(x[1] ?? x[2])!, i + 1); });
  m = t.match(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/);
  if (m) tryDmy(+m[3]!, +m[2]!, +m[1]!);
  else {
    m = t.match(/(?<![\d/-])(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?(?![\d/-])/);
    // House numbers look like 12/4. Without a year, require a date cue and no address cue.
    if (m && +m[2]! <= 12 && +m[1]! <= 31 && (m[3] || !/flat|house|door|street|road|nagar|colony|near|no\.?\s*\d|makan|gali|address/i.test(t)) && !new RegExp(`${m[0]}\\s*(?:am|pm|baje|mani)`, 'i').test(t)) tryDmy(+m[1]!, +m[2]!, m[3] ? +m[3] : undefined);
  }
  if (!dates.length && !out.invalidDate) {
    m = t.match(/(?<!\d)(\d{1,2})(?:st|nd|rd|th|\s*(?:tarikh|tareekh|तारीख|aam thedhi|thethi|thedhi|ஆம் தேதி|தேதி))(?![\p{L}])/iu);
    if (m && +m[1]! <= 31 && !/floor|cross|main|street|block|phase|stage|sector/i.test(t.slice(m.index! + m[0].length, m.index! + m[0].length + 12))) {
      const d = +m[1]!;
      let mo = +today.slice(5, 7), y = +today.slice(0, 4);
      if (d < +today.slice(8, 10)) { mo++; if (mo > 12) { mo = 1; y++; } }
      tryDmy(d, mo, y);
    }
  }

  const parts = [...new Set(PARTS.filter(([, re]) => affirmed(t, re)).map(([p]) => p))];
  if (parts.length === 1) out.part = parts[0];
  const hours = parseHours(t, out.part);
  if (hours) { out.hours = hours; if (!out.part) out.part = partOfHours(hours); }
  if (!out.part && ANYTIME.some((re) => re.test(t))) out.anytime = true;

  if (AWAY.test(t)) out.away = true;
  // "Back by Monday, send it Tuesday": Monday is the journey, not the delivery.
  if (out.away && dates.length > 1) { const sent = t.replace(RETURN_DAY, ' '); if (sent !== t) return { ...parseWhen(sent, today), away: true }; }
  if (dates.length === 1) out.date = PAST_DAY.some((re) => re.test(rest)) ? addDays(dates[0]!, 1) : dates[0]!;
  else if (dates.length > 1) out.alternatives = dates.sort();
  return out;
}
