/**
 * Reply register. Romanised Hindi and Tamil are separate registers: someone
 * typing "kal bhej do" should be answered in Hinglish, not Devanagari.
 */
export type Lang = 'en' | 'hi' | 'hinglish' | 'ta' | 'tanglish';
export const LANGS: Lang[] = ['en', 'hi', 'hinglish', 'ta', 'tanglish'];

const words = (s: string) => new Set(s.trim().split(/\s+/));
const HINGLISH = words(`hai hain haan nahi nahin nhi mat kya kyu kyun kyon kab kal parso parson aaj abhi subah shaam sham dopahar raat bhai bhaiya
  mujhe mera meri mere hum humne maine aap aapka tum tera karo karna kar kardo karde kijiye do dedo dena bhejo bhej bhejna bhejdo chahiye chaiye
  ghar pata galat sahi theek thik tha thi raha rahi rahe wala wale wali ke ki ka ko se mein par aur lekin toh bas koi kuch sab ek
  jaldi baad pehle liya lena lunga lungi loonga kiya hua hoga hogi hu hoon ho gaya gayi aaya aayega aana ruk ruko samay din paas samne saamne
  paisa paise wapas wapis yaar achha accha acha bilkul shukriya dhanyavad namaste kripya nahi`);
const TANGLISH = words(`vanakkam venum vendam venam venaam illa illai illainga iruku irukku irukken irukkum naalai naalaiku naalaikku nalaikku naalaki nalaiku inniku innikku indru
  kaalai kaalaila maalai maalaila saayangalam sayangalam madhiyam pannunga panunga pannu pannuga anuppunga anupunga kudunga kodunga vaanga vandhu varala varum
  naan enna enaku enakku unga ungal en epo eppo eppadi yen romba nandri seri sari aama aamaam amam ange inge anga inga veedu veetla veettula mugavari thappu
  thavaru order-ah pannala pannalai panninen pannen solunga sollunga la-ku pakkathula pakkam ethir ethirla appuram vera vendaam venda podhum`);
const ENGLISH = words(`the is are was were am i my me you your please can could will would deliver delivery tomorrow today evening morning afternoon address order wrong not yes no
  it this that to at on in for of and but have has did do don't didn't what when where why how want need send again after before after cancel thanks thank change time new number call`);

export interface LangGuess { lang: Lang; confidence: number }

export function detectLanguage(text: string): LangGuess | undefined {
  const dev = (text.match(/\p{Script=Devanagari}/gu) ?? []).length;
  const tam = (text.match(/\p{Script=Tamil}/gu) ?? []).length;
  const lat = (text.match(/\p{Script=Latin}/gu) ?? []).length;
  // Native script is decisive even beside English loan words ("கல delivery வேணும்").
  if (tam > 1 && tam >= dev && tam * 3 >= lat) return { lang: 'ta', confidence: 0.99 };
  if (dev > 1 && dev * 3 >= lat) return { lang: 'hi', confidence: 0.99 };
  if (lat < 2) return undefined;
  const toks = text.toLowerCase().normalize('NFKC').match(/[a-z']+/g) ?? [];
  let hi = 0, ta = 0, en = 0;
  for (const t of toks) {
    if (HINGLISH.has(t)) hi++;
    if (TANGLISH.has(t)) ta++;
    if (ENGLISH.has(t)) en++;
  }
  if (ta && ta >= hi) return { lang: 'tanglish', confidence: ta > hi ? Math.min(0.95, 0.6 + ta * 0.12) : 0.55 };
  // "do" and "me" are both languages; one shared word shouldn't flip an English sentence.
  const shared = toks.filter((t) => (t === 'do' || t === 'me' || t === 'to' || t === 'par' || t === 'ho')).length;
  if (hi - shared > 0 && (hi - shared) * 2 >= en - shared) return { lang: 'hinglish', confidence: Math.min(0.95, 0.6 + (hi - shared) * 0.1) };
  if (en) return { lang: 'en', confidence: Math.min(0.95, 0.5 + en * 0.1) };
  return undefined; // "ok", a name, a number: not evidence of anything
}

/** Sticky choice: switch only on real evidence, so a lone "ok" keeps the thread's language. */
export function nextLanguage(current: Lang, text: string): Lang {
  const g = detectLanguage(text);
  if (!g || g.lang === current) return current;
  const n = (text.match(/[\p{L}\p{M}]+/gu) ?? []).length;
  if (g.lang === 'en' && current !== 'en' && n < 3) return current;
  return g.confidence >= 0.6 ? g.lang : current;
}

const REQUEST: [RegExp, Lang][] = [
  [/\b(?:in|speak|talk|reply|use|only)\s+(?:in\s+)?tamil\b|\btamil(?:la|\s*la|\s+mein|\s+please|\s+pls)\b|தமிழ(?:ில்|்ல)/iu, 'ta'],
  [/\b(?:in|speak|talk|reply|use|only)\s+(?:in\s+)?hindi\b|\bhindi\s*(?:mein|me|main|la|please|pls)\b|(?:हिंदी|हिन्दी)\s*में/iu, 'hi'],
  [/\b(?:in|speak|talk|reply|use|only)\s+(?:in\s+)?english\b|\benglish\s*(?:mein|me|main|la|please|pls)\b|(?:अंग्रेजी|इंग्लिश)\s*में|ஆங்கிலத்தில்/iu, 'en'],
];
/** "Hindi mein baat karo" is an instruction and beats detection. */
export const requestedLanguage = (text: string): Lang | undefined => REQUEST.find(([re]) => re.test(text))?.[1];
