import type { ConvState } from '../agent/types.js';
import { redact } from '../safety/pii.js';
import type { Spoken } from './bolna.js';

export const spokenLang = (lang: string): Spoken => (lang === 'hi' || lang === 'hinglish' ? 'hi' : lang === 'ta' || lang === 'tanglish' ? 'ta' : 'en');

/** The few lines that exist only on a call. */
export const LINES = {
  intro: { en: 'This is an automated call. You can say stop at any time.', hi: 'यह एक ऑटोमेटेड कॉल है। कॉल और मैसेज बंद करने के लिए कभी भी स्टॉप बोलें।', ta: 'இது ஒரு தானியங்கி அழைப்பு. நிறுத்த எப்போது வேண்டுமானாலும் ஸ்டாப் என்று சொல்லுங்கள்.' },
  address: { en: 'We need to check your delivery address. For your privacy we don’t take addresses on a call. Please reply to our message instead. Thank you, goodbye.', hi: 'हमें आपका डिलीवरी पता जाँचना है। आपकी प्राइवेसी के लिए हम कॉल पर पता नहीं लेते। कृपया हमारे मैसेज का जवाब दें। धन्यवाद, नमस्ते।', ta: 'உங்கள் டெலிவரி முகவரியைச் சரிபார்க்க வேண்டும். உங்கள் பாதுகாப்பிற்காக அழைப்பில் முகவரி கேட்பதில்லை. எங்கள் செய்திக்குப் பதில் அனுப்புங்கள். நன்றி, வணக்கம்.' },
  listening: { en: 'Yes, please go ahead.', hi: 'जी, बोलिए।', ta: 'சொல்லுங்கள்.' },
  wait: { en: 'One moment, please.', hi: 'एक मिनट, देखता हूँ।', ta: 'ஒரு நிமிடம், பார்க்கிறேன்.' },
  bye: { en: 'Goodbye.', hi: 'नमस्ते।', ta: 'வணக்கம்.' },
  team: { en: 'Our team already has your request and will contact you. Goodbye.', hi: 'हमारी टीम आपकी रिक्वेस्ट देख रही है और आपसे संपर्क करेगी। नमस्ते।', ta: 'எங்கள் குழு உங்கள் கோரிக்கையைப் பார்க்கிறது, உங்களைத் தொடர்புகொள்ளும். வணக்கம்.' },
  trouble: { en: 'Sorry, something went wrong on our side. Please reply to our message instead. Goodbye.', hi: 'माफ़ कीजिए, हमारी तरफ़ कुछ गड़बड़ हुई। कृपया हमारे मैसेज का जवाब दें। नमस्ते।', ta: 'மன்னிக்கவும், எங்கள் பக்கம் ஒரு சிக்கல். எங்கள் செய்திக்குப் பதில் அனுப்புங்கள். வணக்கம்.' },
} as const;

/** "Ah", "um", "hmm": thinking aloud, not an answer. */
export const isFiller = (t: string) => /^(?:(?:a+h*|u+h+|u+m+|h+m+|e+r+|m+|आ+ह?|अ+|उम्+|हम्+म*|ஆ+|அ+|ம்+)[\s.,!?…।-]*)+$/iu.test(t.trim());

/** The chat templates say "reply" and "send"; on a call people speak. */
const SAY: [RegExp, string][] = [
  [/\bReply (YES|AGENT)\b/g, 'Say $1'], [/\breply (YES|AGENT)\b/g, 'say $1'], [/\breply to you here\b/g, 'message you'], [/I will message you here/g, 'I will message you'],
  [/"([^"]+)" लिखें/g, '$1 बोलें'], [/AGENT लिखें/g, 'एजेंट बोलें'], [/यहीं (जवाब देगा|बताऊँगा)/g, 'मैसेज पर $1'],
  [/"([^"]+)" என்று அனுப்பவும்/g, '$1 என்று சொல்லுங்கள்'], [/AGENT (என்று|என) அனுப்பவும்/g, 'ஏஜென்ட் என்று சொல்லுங்கள்'],
];
/** Links, footers, bullets and currency signs make no sense read aloud. */
export function speakable(t: string, l: Spoken): string {
  const rupees = { en: 'rupees', hi: 'रुपये', ta: 'ரூபாய்' }[l];
  let s = t.replace(/\([^)]*STOP[^)]*\)/g, '').replace(/https?:\/\/\S+/g, '').replace(/₹\s?([\d,]+)/g, `$1 ${rupees}`);
  for (const [re, to] of SAY) s = s.replace(re, to);
  return s.replace(/\s*•\s*/g, ', ').replace(/\n+/g, '. ').replace(/([.:,?!।])(?:\s*[.,])+/g, '$1').replace(/\s+/g, ' ').trim();
}

const ADDRESS_STEPS = new Set(['address', 'line1', 'landmark', 'pincode']);
/** Addresses are settled in chat: what we say on a call is stored by the calling company. */
export const needsAddress = (s: ConvState) => ADDRESS_STEPS.has(s.asked ?? '') || !!s.pending?.some((o) => o.type === 'address');

/** Last check before words leave for the calling company: an address, phone or AWB in them means the address line instead. */
export function safeToSay(text: string, l: Spoken, ndr: { line1: string; phone: string }): string {
  return redact(text, { address: ndr.line1, phone: ndr.phone }) === text ? text : LINES.address[l];
}
