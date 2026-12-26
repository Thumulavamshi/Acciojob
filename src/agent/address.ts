import { ANY_NUMBER_WORD, hasSpokenDigits, spokenNumbers } from '../nlu/spoken.js';
import { asciiDigits } from '../safety/pii.js';
import { findMalformedPincode, findPincode } from '../geo/pincode.js';

/**
 * Local address parser. Runs in-process because the client's legal team bars
 * customer addresses from third-party AI: the LLM only ever sees [ADDRESS].
 */
export interface AddressParse { line1?: string; landmark?: string; pincode?: string; badPincode?: string; spans: string[] }

const B = '(?<![\\p{L}\\p{M}])', E = '(?![\\p{L}\\p{M}])';
const PIN_LABEL = `(?:pin\\s*-?\\s*code|pincode|pin|पिन\\s?कोड|पिन|பின்\\s?கோடு|பின்கோட்|பின்)`;
const PHONE = /(?<!\d)(?:\+?91[\s-]?|0)?[6-9](?:[\s-]?\d){9}(?!\d)/g;

// Words that carry the complaint rather than the address, cut from the front.
const LEAD = new RegExp(
  `^\\s*(?:(?:yes|no|ok(?:ay)?|sorry|hi|hello|haan|ha|ji|nahi|please|pls|actually|हाँ|हां|जी|नमस्ते|माफ़ कीजिए|ஆம்|வணக்கம்|மன்னிக்கவும்)${E}[\\s,.!]*)*` +
  `(?:(?:[^,.।:]*?${B}(?:wrong|incorrect|missing|incomplete|changed|shifted|moved|galat|galath|adhura|badal\\s*gaya|गलत|ग़लत|अधूरा|thappu|thavaru|tappu|தவறு|தப்பு|மாறி)${E}[^,.।:]*?(?:[.।:,-]+|$))\\s*)?`, 'iu');
const LABEL = new RegExp(
  `^\\s*(?:(?:it\\s+is|it's|its|this\\s+is|here\\s+is|use|please\\s+(?:use|update\\s+to|change\\s+to)|deliver\\s+(?:it\\s+)?to|send\\s+(?:it\\s+)?to|update\\s+(?:it\\s+)?to|change\\s+(?:it\\s+)?to|i\\s+live\\s+(?:at|in)|main|mera|meri|my|the|naya|new|full|complete|correct|right|sahi|pura|poora|actual|updated|en|ennoda|puthu|pudhu|मेरा|नया|सही|पूरा|என்|புதிய|சரியான|முழு)${E}\\s*)*` +
  `(?:(?:address|adress|addres|pata|mugavari|पता|முகவரி)${E}\\s*(?:is|hai|ye\\s+hai|yeh\\s+hai|है|यह\\s+है)?\\s*[:\\-,]?\\s*)?`, 'iu');

const LM_WORD = '[^,.;\\n।]+?';
const LANDMARKS: RegExp[] = [
  new RegExp(`${B}(?:land\\s?mark|लैंडमार्क|லேண்ட்மார்க்|அடையாளம்)${E}\\s*(?:is|hai|है|:|-)*\\s*(?:near\\s+)?(${LM_WORD})\\s*(?=[,;\\n।]|\\.(?:\\s|$)|$|${PIN_LABEL}|(?<!\\d)\\d{5,6}(?!\\d))`, 'iu'),
  new RegExp(`(?:^|[,;.\\n।]|\\s)\\s*((?:[^,;.\\n।])+?)\\s*(?:ke\\s+(?:paas|pas|samne|saamne|peeche|piche|bagal\\s+mein|bagal\\s+me|nazdeek)|k\\s+(?:paas|pas|samne)|के\\s+(?:पास|सामने|पीछे|बगल\\s+में|नज़दीक)|அருகில்|அருகே|பக்கத்தில்|பக்கத்துல|எதிரில்|எதிரே|பின்னால்|(?:ku\\s+|kku\\s+)?(?:pakkathula|pakkathil|pakkam|arugil|aruge|edhiril|ethiril|ethirla|edhirla|opposite\\s+la))${E}(?:\\s*(?:hai|है|irukku|இருக்கு|உள்ளது))?`, 'iu'),
  new RegExp(`${B}(?:near(?:\\s*by|\\s+to)?|opp(?:osite)?(?:\\s+to)?\\.?|behind|beside|besides|next\\s+to|adjacent\\s+to|in\\s+front\\s+of|across\\s+from|close\\s+to)${E}\\.?\\s*(?:the\\s+)?(${LM_WORD})\\s*(?=[,;\\n।]|\\.(?:\\s|$)|$|${PIN_LABEL}|(?<!\\d)\\d{5,6}(?!\\d))`, 'iu'),
];
const TAIL = new RegExp(`[\\s,]*(?:${B}(?:please|pls|plz|thanks|thank you|hai|hoga|है|hain|update\\s+(?:it|kar\\s*do|karo|pannunga)?|deliver\\s+(?:here|there)|yahan\\s+bhej\\s*do|pe\\s+bhej\\s*do|par\\s+bhej\\s*do|bhej\\s*do|kar\\s*do|kijiye|anuppunga|and|aur|और|மற்றும்)${E}[\\s,.।!]*)+$`, 'iu');
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.;:।-]+|[\s,;:।.-]+$/gu, '').trim();

const STREETY = new RegExp(`${B}(?:flat|house|h\\.?\\s?no|door|plot|shop|room|villa|apt|apartments?|block|tower|wing|floor|gali|street|st|road|rd|cross|main(?=\\s+(?:road|rd|street|st|cross|bazaar|bazar|market|gate)${E})|(?<=\\d(?:st|nd|rd|th)\\s)main|lane|sector|phase|stage|nagar|colony|layout|society|enclave|extension|vihar|marg|chowk|bazaar|bazar|salai|theru|puram|makan|mohalla|फ्लैट|मकान|गली|रोड|नगर|कॉलोनी|सेक्टर|தெரு|நகர்|சாலை|வீடு|பிளாட்|காலனி)${E}`, 'iu');
export const looksLikeAddress = (t: string) => {
  const s = asciiDigits(t);
  return (STREETY.test(s) && /\d/.test(s)) || LANDMARKS.some((re) => re.test(s)) && /\d|,/.test(s);
};

const PLACE = new RegExp(`${B}(?:road|rd|street|nagar|colony|layout|society|enclave|extension|vihar|marg|chowk|bazaar|bazar|salai|theru|puram|mohalla|apartments?|residency|building|towers?|heights|complex|sector|गली|रोड|स्ट्रीट|नगर|कॉलोनी|सेक्टर|मोहल्ला|चौक|अपार्टमेंट|बिल्डिंग|सोसाइटी|தெரு|நகர்|சாலை|ரோடு|ரோட்|ஸ்ட்ரீட்|காலனி|அபார்ட்மெண்ட்)${E}`, 'iu');
const ADDRESS_WORD = /(?<![\p{L}\p{M}])(?:address|adress|pata|mugavari|landmark|pin ?code|पता|पते|एड्रेस|लैंडमार्क|पिनकोड|முகவரி|அட்ரஸ்|பின்கோடு|லேண்ட்மார்க்)/iu;
/**
 * Broader than looksLikeAddress, and used only to keep text away from the model (and to
 * end the topic on a call), so false alarms are cheap. A miss breaks a legal rule.
 */
export const mayHoldAddress = (raw: string): boolean => {
  const t = asciiDigits(raw).normalize('NFC').replace(/\b(?:no|some|any|every)[ -]?one\b/gi, 'nobody'); // not a number
  return looksLikeAddress(t) || LANDMARKS.some((re) => re.test(t)) || PLACE.test(t) || hasSpokenDigits(t) || (STREETY.test(t) && ANY_NUMBER_WORD.test(t))
    || (ADDRESS_WORD.test(t) && (t.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).length >= 6);
};

export interface ParseHints { expecting?: 'address' | 'line1' | 'landmark' | 'pincode' | null }

export function parseAddress(input: string, hints: ParseHints = {}): AddressParse {
  let s = spokenNumbers(asciiDigits(input)).replace(PHONE, ' ');
  const out: AddressParse = { spans: [] };
  const pin = findPincode(s);
  const labelled = findMalformedPincode(s);
  if (pin) out.pincode = pin;
  else if (labelled) out.badPincode = labelled;
  const hasBody = looksLikeAddress(s);
  if (!pin && !labelled) {
    // An unlabelled 4/5/7-digit tail in an address ("…, landmark SBI ATM, 40002") is a mistyped pincode.
    const tail = s.match(/(?:^|[,\s])(\d{4,5}|\d{7})\s*[.।]?\s*$/u)?.[1];
    if (tail && (hasBody || hints.expecting === 'pincode')) out.badPincode = tail;
  }
  if (!hasBody && hints.expecting !== 'address' && hints.expecting !== 'line1' && hints.expecting !== 'landmark') return out;

  const num = out.pincode ? `${out.pincode.slice(0, 3)}\\s?${out.pincode.slice(3)}` : out.badPincode;
  if (num) s = s.replace(new RegExp(`(?:${PIN_LABEL}\\s*(?:is|hai|no|number|है|:|-)*\\s*)?(?<!\\d)${num}(?!\\d)`, 'iu'), ' , ');
  s = s.replace(LEAD, '').replace(LABEL, '');

  for (const re of LANDMARKS) {
    const m = s.match(re);
    if (!m?.[1]) continue;
    const lm = tidy(m[1].replace(TAIL, ''));
    if (lm.length < 2) continue;
    out.landmark = lm;
    out.spans.push(lm);
    const at = m.index! + m[0].indexOf(m[1]);
    // Cut the landmark phrase, keeping the separator that preceded it.
    s = s.slice(0, m.index!) + (/^[,;.\s।]/u.test(m[0]) ? ' , ' : '') + s.slice(Math.max(at, m.index!) + (m[0].length - m[0].indexOf(m[1])));
    break;
  }
  // Drop trailing sentences that hold no address content ("Please deliver tomorrow evening").
  const kept = s.split(/(?<!(?<![\p{L}])(?:no|h|st|rd|dr|opp|nr|apt|bldg|sec))[.।\n](?=\s|$)/iu).filter((p) => /\d/.test(p) || STREETY.test(p));
  const body = tidy((hints.expecting === 'landmark' || !kept.length ? s : kept.join(', ')).replace(TAIL, '').replace(/(?:\s*,\s*){2,}/g, ', '));
  if (hints.expecting === 'landmark' && !out.landmark && body.length >= 3 && !hasBody) { out.landmark = body; out.spans.push(body); }
  else if (body.length >= 3 && /[\p{L}]/u.test(body) && (STREETY.test(body) || /\d/.test(body))) { out.line1 = body; out.spans.push(body); }
  else if ((hints.expecting === 'line1' || hints.expecting === 'address') && /^[a-z]?[-/]?\d+[\w/-]*$/i.test(body)) { out.line1 = body; out.spans.push(body); }
  return out;
}

/** The courier needs a door/plot number, not just a locality. */
export const hasHouseNumber = (line1: string) => /\d/.test(line1);

const ALIAS: Record<string, string> = { bangalore: 'bengaluru', bombay: 'mumbai', madras: 'chennai', calcutta: 'kolkata', gurgaon: 'gurugram', mysore: 'mysuru', poona: 'pune', baroda: 'vadodara', trivandrum: 'thiruvananthapuram' };
const cityKey = (s: string) => { const k = s.toLowerCase().trim(); return ALIAS[k] ?? k; };
/** India Post districts read oddly to customers: "Bengaluru Urban" is Bengaluru. */
/** Delhi's districts are "South", "East" and so on, which name no city at all. */
export const plainCity = (district: string, pin = '') => pin.startsWith('110') ? 'Delhi' : district.replace(/\s+(?:urban|rural|city|suburban)$/i, '').trim();
/** "Flat 4, Koramangala, Bengaluru" with city Bengaluru: the city has its own field, so don't repeat it. */
export function stripCity(line1: string, city: string): string {
  const parts = line1.split(',');
  if (parts.length > 1 && cityKey(parts.at(-1)!) === cityKey(city)) return parts.slice(0, -1).join(',').trim();
  // On a call there are no commas: "flat 12 MG Road Bengaluru".
  const words = line1.trim().split(/\s+/);
  for (const n of [1, 2]) if (words.length >= n + 2 && cityKey(words.slice(-n).join(' ')) === cityKey(city)) return words.slice(0, -n).join(' ').replace(/[\s,]+$/, '');
  return line1;
}
