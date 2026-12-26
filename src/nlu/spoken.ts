/**
 * Speech-to-text writes English words in the caller's script ("टुमॉरो इवनिंग")
 * and numbers as words ("twenty eighth", "six p m"). People type like this too.
 * Turning them into the forms the rules already know keeps one set of rules.
 */
const HI: [string, string][] = [
  ['ट[ुू]म[ॉोा]र[ोौ]', 'tomorrow'], ['टुडे', 'today'], ['म[ॉोा]र्निंग', 'morning'], ['[आअ]फ्?टरनून', 'afternoon'], ['[इई]व[े]?निंग', 'evening'], ['नाइट', 'night'],
  ['संडे', 'sunday'], ['मंडे', 'monday'], ['ट्यू[जस]\u093c?डे', 'tuesday'], ['वे[डन]्?(?:ने)?सडे|वेडन्सडे', 'wednesday'], ['थर्सडे', 'thursday'], ['फ्रा[इय]डे', 'friday'], ['सै[टच]र्?डे|सैटरडे', 'saturday'],
  ['य[ेै]?स', 'yes'], ['नो', 'no'], ['स्ट[ॉा]प', 'stop'], ['क[ॉा]लिंग', 'calling'], ['मी', 'me'], ['रिटर्न', 'return'], ['एजे[ंन]्?ट', 'agent'], ['कैं?सि?ल|कैन्सि?ल', 'cancel'], ['एनी\\s?टाइम', 'anytime'], ['पी\\.?\\s?एम\\.?', 'pm'], ['ए\\.?\\s?एम\\.?', 'am'],
];
/** Tamil glues case endings on, so the rest of the word goes too. */
const TA: [string, string][] = [
  ['ட[ுூ]ம[ாோ]ரோ', 'tomorrow'], ['டுடே', 'today'], ['மா?ர்னிங்', 'morning'], ['ஆஃப்டர்நூன்|ஆப்டர்நூன்', 'afternoon'], ['[ஈஇ]வ[ினீெ]*ங்', 'evening'], ['நைட்', 'night'],
  ['சண்டே', 'sunday'], ['மண்டே', 'monday'], ['டியூஸ்டே', 'tuesday'], ['வெட்னஸ்டே|வெனஸ்டே', 'wednesday'], ['தர்ஸ்டே', 'thursday'], ['ஃ?ப[ி்]ரைடே|ஃபிரைடே', 'friday'], ['சாட்டர்டே|சேட்டர்டே', 'saturday'],
  ['எஸ்|யெஸ்', 'yes'], ['நோ', 'no'], ['ரிட்டர்ன்|ரிட்டன்', 'return'], ['ஏஜெ?[ணன]்ட்', 'agent'], ['கேன்சல்|கான்சல்', 'cancel'], ['எனி\\s?டைம்', 'anytime'],
];
const EXACT = new Set(['yes', 'no', 'me', 'am', 'pm']);
const word = (src: string, tail: boolean) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${src})${tail ? '[\\p{Script=Tamil}]*' : ''}(?![\\p{L}\\p{M}])`, 'giu');
const LOANS: [RegExp, string][] = [...HI.map(([s, to]): [RegExp, string] => [word(s, false), to]), ...TA.map(([s, to]): [RegExp, string] => [word(s, !EXACT.has(to)), to])];

const ONES = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];
const TEENS = ['tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth'];
const ORDINAL = new Map<string, number>([...ONES.map((x, i): [string, number] => [x, i + 1]), ...TEENS.map((x, i): [string, number] => [x, i + 10]), ['twentieth', 20], ['thirtieth', 30], ['thirty first', 31], ...ONES.map((x, i): [string, number] => [`twenty ${x}`, 21 + i])]);
const ORD_RE = new RegExp(`\\b(?:${[...ORDINAL.keys()].sort((a, b) => b.length - a.length).map((k) => k.replace(' ', '[ -]')).join('|')})\\b`, 'gi');
const HOURS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  एक: 1, दो: 2, तीन: 3, चार: 4, पाँच: 5, पांच: 5, छह: 6, छः: 6, छे: 6, सात: 7, आठ: 8, नौ: 9, दस: 10, ग्यारह: 11, बारह: 12,
};
const HOUR_RE = new RegExp(`(?<![\\p{L}\\p{M}])(${Object.keys(HOURS).join('|')})(?=\\s*(?:[ap]\\.?\\s?m\\b|o.?clock|बजे))`, 'giu');

export function normaliseSpoken(input: string): string {
  let s = input.normalize('NFC');
  if (/[\p{Script=Devanagari}\p{Script=Tamil}]/u.test(s)) for (const [re, to] of LOANS) s = s.replace(re, to);
  return s
    // "first floor" and "second cross" are places; only a number near a day or time is a date.
    .replace(ORD_RE, (m, at: number, all: string) => (/^\s*(?:floor|cross|main|street|lane|block|stage|phase|time|attempt|of all)/i.test(all.slice(at + m.length)) || /^(?:first|second|third)$/i.test(m) && !/\bthe\s*$/i.test(all.slice(0, at)) ? m : `${ORDINAL.get(m.toLowerCase().replace('-', ' '))}th`))
    .replace(HOUR_RE, (m) => String(HOURS[m.toLowerCase()]))
    .replace(/(\d)\s*([ap])\.?\s+m\b/gi, '$1 $2m');
}
