import { weekday } from '../lib/clock.js';
import type { Lang } from '../nlu/language.js';
import type { Slot } from './types.js';

/**
 * Every word the agent can say. Replies are templates, not model output, so a
 * promise of a refund or discount can't be generated or jailbroken out of it.
 */
type P = Record<string, string>;
type Row = Record<Lang, string>;
const m = (en: string, hi: string, hinglish: string, ta: string, tanglish: string): Row => ({ en, hi, hinglish, ta, tanglish });

const DAYS: Record<Lang, string[]> = {
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
  hinglish: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  ta: ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'],
  tanglish: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};
const MON_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS: Record<Lang, string[]> = {
  en: MON_EN, hinglish: MON_EN, tanglish: MON_EN,
  hi: ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
  ta: ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்'],
};
const SLOT: Record<Slot, Row> = {
  morning: m('morning', 'सुबह', 'subah (morning)', 'காலை', 'kaalai (morning)'),
  afternoon: m('afternoon', 'दोपहर', 'dopahar (afternoon)', 'மதியம்', 'madhiyam (afternoon)'),
  evening: m('evening', 'शाम', 'shaam (evening)', 'மாலை', 'maalai (evening)'),
};
export const fmtDate = (iso: string, l: Lang) => `${DAYS[l][weekday(iso)]} ${+iso.slice(8, 10)} ${MONTHS[l][+iso.slice(5, 7) - 1]}`;
export const fmtSlot = (s: Slot, l: Lang) => SLOT[s][l];
export const fmtList = (xs: string[], l: Lang) => {
  const or = m('or', 'या', 'ya', 'அல்லது', 'illa')[l];
  return xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} ${or} ${xs.at(-1)}`;
};

export const MESSAGES = {
  // ── openings, one per failure reason ──
  open_CUSTOMER_NOT_REACHABLE: m(
    'We tried to deliver your {brand} order ({item}, ₹{amount} cash on delivery) but could not reach you. Do you still want it? If yes, tell me a day and time: morning, afternoon or evening.',
    'हमने आपका {brand} ऑर्डर ({item}, ₹{amount} कैश ऑन डिलीवरी) पहुँचाने की कोशिश की, पर आपसे संपर्क नहीं हो पाया। क्या आपको यह ऑर्डर चाहिए? अगर हाँ, तो दिन और समय बताइए: सुबह, दोपहर या शाम।',
    'Humne aapka {brand} order ({item}, ₹{amount} cash on delivery) deliver karne ki koshish ki, par aapse contact nahi ho paya. Kya aapko order chahiye? Agar haan, toh din aur time bataiye: subah, dopahar ya shaam.',
    'உங்கள் {brand} ஆர்டரை ({item}, ₹{amount} கேஷ் ஆன் டெலிவரி) கொண்டு வந்தோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. ஆர்டர் வேண்டுமா? வேண்டுமென்றால் நாளும் நேரமும் சொல்லுங்கள்: காலை, மதியம் அல்லது மாலை.',
    'Unga {brand} order ({item}, ₹{amount} cash on delivery) kondu vandhom, aana ungala reach panna mudiyala. Order venuma? Venum na, entha naal, entha neram nu sollunga: kaalai, madhiyam illa maalai.'),
  open_FUTURE_DELIVERY_REQUESTED: m(
    'You asked our courier to bring your {brand} order ({item}, ₹{amount} cash on delivery) later. Which day suits you, and morning, afternoon or evening?',
    'आपने हमारे कूरियर से {brand} ऑर्डर ({item}, ₹{amount} कैश ऑन डिलीवरी) बाद में लाने को कहा था। कौन सा दिन ठीक रहेगा, और सुबह, दोपहर या शाम?',
    'Aapne courier ko {brand} order ({item}, ₹{amount} cash on delivery) baad mein laane ko kaha tha. Kaunsa din theek rahega, aur subah, dopahar ya shaam?',
    '{brand} ஆர்டரை ({item}, ₹{amount} கேஷ் ஆன் டெலிவரி) பிறகு கொண்டு வரச் சொல்லியிருந்தீர்கள். எந்த நாள் வசதி? காலை, மதியம் அல்லது மாலை?',
    '{brand} order-a ({item}, ₹{amount} cash on delivery) apparam kondu vara sollirundheenga. Entha naal vasadhi? Kaalai, madhiyam illa maalai?'),
  open_COD_NOT_READY: m(
    'Our courier came with your {brand} order ({item}) but the cash of ₹{amount} was not ready. You can pay online instead, or keep the cash ready for another day. Which would you like?',
    'हमारा कूरियर आपका {brand} ऑर्डर ({item}) लाया था, पर ₹{amount} नकद तैयार नहीं था। आप ऑनलाइन भुगतान कर सकते हैं, या किसी और दिन नकद तैयार रख सकते हैं। आप क्या चाहेंगे?',
    'Courier aapka {brand} order ({item}) laya tha, par ₹{amount} cash ready nahi tha. Aap online pay kar sakte hain, ya kisi aur din cash ready rakh sakte hain. Aap kya chahenge?',
    'கூரியர் உங்கள் {brand} ஆர்டரை ({item}) கொண்டு வந்தார், ஆனால் ₹{amount} பணம் தயாராக இல்லை. ஆன்லைனில் செலுத்தலாம், அல்லது வேறு நாளில் பணம் தயாராக வைக்கலாம். எது வசதி?',
    'Courier unga {brand} order-a ({item}) kondu vandhaar, aana ₹{amount} cash ready-a illa. Online-la pay pannalaam, illa vera naal cash ready-a vekkalaam. Edhu vasadhi?'),
  open_CUSTOMER_REFUSED: m(
    'Our courier reported that your {brand} order ({item}, ₹{amount} cash on delivery) was not accepted. Would you like us to deliver it again, or send it back?',
    'कूरियर ने बताया कि आपका {brand} ऑर्डर ({item}, ₹{amount} कैश ऑन डिलीवरी) नहीं लिया गया। क्या हम इसे दोबारा भेजें, या वापस कर दें?',
    'Courier ne bataya ki aapka {brand} order ({item}, ₹{amount} cash on delivery) liya nahi gaya. Kya hum dobara deliver karein, ya wapas bhej dein?',
    'உங்கள் {brand} ஆர்டர் ({item}, ₹{amount} கேஷ் ஆன் டெலிவரி) பெறப்படவில்லை என்று கூரியர் தெரிவித்தார். மீண்டும் கொண்டு வரவா, அல்லது திருப்பி அனுப்பவா?',
    'Unga {brand} order ({item}, ₹{amount} cash on delivery) vaangala nu courier sonnaar. Thirumba kondu varava, illa return anuppava?'),
  open_ADDRESS_ISSUE: m(
    'Our courier could not find your address for your {brand} order ({item}, ₹{amount} cash on delivery). Please send the full address: house number and street, a nearby landmark, and the 6-digit pincode.',
    'आपके {brand} ऑर्डर ({item}, ₹{amount} कैश ऑन डिलीवरी) के लिए कूरियर को आपका पता नहीं मिला। कृपया पूरा पता भेजिए: मकान नंबर और गली, पास का लैंडमार्क, और 6 अंकों का पिनकोड।',
    'Aapke {brand} order ({item}, ₹{amount} cash on delivery) ke liye courier ko address nahi mila. Please poora address bhejiye: ghar ka number aur street, paas ka landmark, aur 6 digit ka pincode.',
    'உங்கள் {brand} ஆர்டருக்கு ({item}, ₹{amount} கேஷ் ஆன் டெலிவரி) கூரியரால் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. முழு முகவரியை அனுப்புங்கள்: வீட்டு எண் மற்றும் தெரு, அருகிலுள்ள லேண்ட்மார்க், 6 இலக்க பின்கோடு.',
    'Unga {brand} order-ku ({item}, ₹{amount} cash on delivery) courier-aala address kandupidikka mudiyala. Full address anuppunga: veettu number, street, pakkathula irukkura landmark, 6 digit pincode.'),
  greet: m('Hi {name}, this is the delivery assistant for {brand}, from Dellivery.', 'नमस्ते {name}, मैं Dellivery से {brand} का डिलीवरी असिस्टेंट हूँ।', 'Hi {name}, main Dellivery se {brand} ka delivery assistant hoon.', 'வணக்கம் {name}, நான் Dellivery-யின் {brand} டெலிவரி உதவியாளர்.', 'Vanakkam {name}, naan Dellivery-oda {brand} delivery assistant.'),
  greet_formal: m('Hello {name}. This is the automated delivery assistant for {brand}, from Dellivery.', 'नमस्कार {name} जी। मैं Dellivery से {brand} का स्वचालित डिलीवरी असिस्टेंट हूँ।', 'Namaskar {name} ji. Main Dellivery se {brand} ka automated delivery assistant hoon.', 'வணக்கம் {name}. நான் Dellivery-யின் {brand} தானியங்கி டெலிவரி உதவியாளர்.', 'Vanakkam {name}. Naan Dellivery-oda {brand} automated delivery assistant.'),
  footer: m('(Reply in English, हिंदी or தமிழ். Send STOP to get no more messages.)', '(संदेश बंद करने के लिए STOP भेजें।)', '(Messages band karne ke liye STOP bhejein.)', '(செய்திகளை நிறுத்த STOP என அனுப்பவும்.)', '(Messages nirutha STOP nu anuppunga.)'),

  // ── questions ──
  ask_want: m('Shall we deliver it again, or send it back?', 'क्या हम इसे दोबारा भेजें, या वापस कर दें?', 'Hum dobara deliver karein, ya wapas bhej dein?', 'மீண்டும் கொண்டு வரவா, அல்லது திருப்பி அனுப்பவா?', 'Thirumba kondu varava, illa return anuppava?'),
  ask_when: m('Which day should we deliver: {days}? And morning, afternoon or evening?', 'किस दिन भेजें: {days}? और सुबह, दोपहर या शाम?', 'Kis din deliver karein: {days}? Aur subah, dopahar ya shaam?', 'எந்த நாள் கொண்டு வரலாம்: {days}? காலை, மதியம் அல்லது மாலை?', 'Entha naal kondu varalaam: {days}? Kaalai, madhiyam illa maalai?'),
  ask_slot: m('For {date}, which time suits you: {slots}?', '{date} को कौन सा समय सही रहेगा: {slots}?', '{date} ko kaunsa time sahi rahega: {slots}?', '{date} அன்று எந்த நேரம் வசதி: {slots}?', '{date} annikku entha neram vasadhi: {slots}?'),
  ask_day: m('Which day should we deliver in the {slot}: {days}?', '{slot} में किस दिन भेजें: {days}?', '{slot} mein kis din deliver karein: {days}?', '{slot} எந்த நாள் கொண்டு வரலாம்: {days}?', '{slot} entha naal kondu varalaam: {days}?'),
  ask_which_day: m('Just to be sure, which one day should I book: {days}?', 'पक्का करने के लिए, कौन सा एक दिन बुक करूँ: {days}?', 'Pakka karne ke liye, kaunsa ek din book karun: {days}?', 'உறுதி செய்ய, எந்த ஒரு நாளை பதிவு செய்யட்டும்: {days}?', 'Confirm panna, entha oru naal book pannattum: {days}?'),
  ask_address: m('Please send the full address: house number and street, a nearby landmark, and the 6-digit pincode.', 'कृपया पूरा पता भेजिए: मकान नंबर और गली, पास का लैंडमार्क, और 6 अंकों का पिनकोड।', 'Please poora address bhejiye: ghar ka number aur street, paas ka landmark, aur 6 digit ka pincode.', 'முழு முகவரியை அனுப்புங்கள்: வீட்டு எண் மற்றும் தெரு, அருகிலுள்ள லேண்ட்மார்க், 6 இலக்க பின்கோடு.', 'Full address anuppunga: veettu number, street, pakkathula irukkura landmark, 6 digit pincode.'),
  ask_line1: m('What is the house or flat number and street?', 'मकान या फ्लैट नंबर और गली क्या है?', 'Ghar ya flat ka number aur street kya hai?', 'வீடு அல்லது பிளாட் எண் மற்றும் தெரு என்ன?', 'Veedu illa flat number, street enna?'),
  ask_landmark: m('Is there a landmark nearby, such as a temple, school or shop? (Say "none" if there isn\'t.)', 'पास में कोई लैंडमार्क है, जैसे मंदिर, स्कूल या दुकान? (नहीं है तो "कोई नहीं" लिखें।)', 'Paas mein koi landmark hai, jaise mandir, school ya dukaan? (Nahi hai toh "koi nahi" likhein.)', 'அருகில் கோயில், பள்ளி அல்லது கடை போன்ற லேண்ட்மார்க் உள்ளதா? (இல்லையென்றால் "எதுவும் இல்லை" என்று அனுப்பவும்.)', 'Pakkathula kovil, school illa kadai maadhiri landmark irukka? (Illana "onnum illa" nu sollunga.)'),
  ask_pincode: m('What is the 6-digit pincode for this address?', 'इस पते का 6 अंकों का पिनकोड क्या है?', 'Is address ka 6 digit ka pincode kya hai?', 'இந்த முகவரியின் 6 இலக்க பின்கோடு என்ன?', 'Indha address-oda 6 digit pincode enna?'),
  bad_pincode: m('{pin} is not a valid pincode; it must have 6 digits. What is the correct pincode?', '{pin} सही पिनकोड नहीं है; पिनकोड 6 अंकों का होता है। सही पिनकोड क्या है?', '{pin} sahi pincode nahi hai, pincode 6 digit ka hota hai. Sahi pincode kya hai?', '{pin} சரியான பின்கோடு இல்லை; பின்கோடு 6 இலக்கங்கள் இருக்க வேண்டும். சரியான பின்கோடு என்ன?', '{pin} sariyana pincode illa, 6 digit irukkanum. Sariyana pincode enna?'),
  unserviceable: m('Sorry, we do not deliver to pincode {pin}. Please check it, or send another address where we can deliver.', 'माफ़ कीजिए, पिनकोड {pin} पर हमारी डिलीवरी नहीं है। कृपया इसे जाँचें, या कोई दूसरा पता भेजें।', 'Sorry, pincode {pin} par hamari delivery nahi hai. Please check karein, ya koi doosra address bhejein.', 'மன்னிக்கவும், {pin} பின்கோடுக்கு எங்கள் டெலிவரி இல்லை. சரிபார்க்கவும், அல்லது வேறு முகவரி அனுப்பவும்.', 'Sorry, {pin} pincode-ku enga delivery illa. Check pannunga, illa vera address anuppunga.'),
  ask_pay: m('Would you like to pay ₹{amount} online, or keep the cash ready for another day?', 'क्या आप ₹{amount} ऑनलाइन देना चाहेंगे, या किसी और दिन नकद तैयार रखेंगे?', 'Aap ₹{amount} online pay karenge, ya kisi aur din cash ready rakhenge?', '₹{amount} ஆன்லைனில் செலுத்துகிறீர்களா, அல்லது வேறு நாளில் பணம் தயாராக வைக்கிறீர்களா?', '₹{amount} online-la pay panreengala, illa vera naal cash ready-a vekkareengala?'),
  ask_change: m('No problem. What should I change?', 'कोई बात नहीं। क्या बदलना है?', 'Koi baat nahi. Kya change karna hai?', 'பரவாயில்லை. எதை மாற்ற வேண்டும்?', 'Paravaillai. Enna maathanum?'),

  // ── date problems: always offer a concrete alternative ──
  no_sunday: m('We do not deliver on Sundays.', 'रविवार को हमारी डिलीवरी नहीं होती।', 'Sunday ko hamari delivery nahi hoti.', 'ஞாயிற்றுக்கிழமை டெலிவரி இல்லை.', 'Sunday delivery illa.'),
  too_far: m('I can only book up to {date}.', 'मैं ज़्यादा से ज़्यादा {date} तक ही बुक कर सकता हूँ।', 'Main zyada se zyada {date} tak hi book kar sakta hoon.', '{date} வரை மட்டுமே என்னால் பதிவு செய்ய முடியும்.', '{date} varaikkum dhaan book panna mudiyum.'),
  day_past: m('That day has already passed.', 'वह दिन निकल चुका है।', 'Woh din nikal chuka hai.', 'அந்த நாள் கடந்துவிட்டது.', 'Andha naal mudinjiduchu.'),
  bad_date: m('That date does not exist.', 'यह तारीख़ सही नहीं है।', 'Yeh date sahi nahi hai.', 'அந்தத் தேதி சரியாக இல்லை.', 'Andha date sariyilla.'),
  slot_gone: m('It is too late for that time today.', 'आज के लिए वह समय निकल चुका है।', 'Aaj ke liye woh time nikal chuka hai.', 'இன்று அந்த நேரம் கடந்துவிட்டது.', 'Innaikku andha neram mudinjiduchu.'),

  // ── confirm back before any write ──
  confirm_head: m('Let me confirm:', 'एक बार पुष्टि कर लें:', 'Ek baar confirm kar lein:', 'உறுதி செய்கிறேன்:', 'Confirm panniren:'),
  line_reattempt: m('• Delivery on {date}, {slot}', '• डिलीवरी: {date}, {slot}', '• Delivery: {date}, {slot}', '• டெலிவரி: {date}, {slot}', '• Delivery: {date}, {slot}'),
  line_note: m('• Note for the courier: {note}', '• कूरियर के लिए नोट: {note}', '• Courier ke liye note: {note}', '• கூரியருக்குக் குறிப்பு: {note}', '• Courier-ku note: {note}'),
  line_address: m('• New address: {address}', '• नया पता: {address}', '• Naya address: {address}', '• புதிய முகவரி: {address}', '• Pudhu address: {address}'),
  line_prepaid: m('• Pay ₹{amount} online instead of cash. You will get a payment link', '• ₹{amount} नकद की जगह ऑनलाइन भुगतान। आपको पेमेंट लिंक मिलेगा', '• ₹{amount} cash ki jagah online payment. Aapko payment link milega', '• ₹{amount} பணத்திற்குப் பதிலாக ஆன்லைனில் செலுத்துதல். உங்களுக்கு பேமெண்ட் லிங்க் வரும்', '• ₹{amount} cash-ku badhila online payment. Ungalukku payment link varum'),
  confirm_tail: m('Is this correct? Reply YES, or tell me what to change.', 'क्या यह सही है? "हाँ" लिखें, या बताइए क्या बदलना है।', 'Kya yeh sahi hai? "Haan" likhein, ya bataiye kya change karna hai.', 'இது சரியா? "ஆம்" என்று அனுப்பவும், அல்லது எதை மாற்ற வேண்டும் என்று சொல்லுங்கள்.', 'Idhu sariya? "Aama" nu sollunga, illa enna maathanum nu sollunga.'),
  confirm_rto: m('I can mark your {brand} order ({item}) to be sent back, and it will not be delivered. Is that correct? Reply YES, or tell me a day if you want it delivered.', 'मैं आपका {brand} ऑर्डर ({item}) वापस भेजने के लिए दर्ज कर दूँ? फिर यह डिलीवर नहीं होगा। सही है तो "हाँ" लिखें, या चाहिए तो दिन बताइए।', 'Main aapka {brand} order ({item}) wapas bhejne ke liye mark kar doon? Phir yeh deliver nahi hoga. Sahi hai toh "Haan" likhein, ya chahiye toh din bataiye.', 'உங்கள் {brand} ஆர்டரை ({item}) திருப்பி அனுப்பப் பதிவு செய்யட்டுமா? பிறகு அது டெலிவரி ஆகாது. சரி என்றால் "ஆம்" என்று அனுப்பவும், வேண்டுமென்றால் நாள் சொல்லுங்கள்.', 'Unga {brand} order-a ({item}) return anuppa mark pannattuma? Apparam adhu deliver aagadhu. Seri na "Aama" nu sollunga, venum na naal sollunga.'),
  not_ordered_soft: m('Sorry about that. Sometimes someone at home places the order.', 'असुविधा के लिए खेद है। कई बार घर का कोई और सदस्य ऑर्डर कर देता है।', 'Sorry is pareshani ke liye. Kabhi kabhi ghar ka koi aur member order kar deta hai.', 'சிரமத்திற்கு மன்னிக்கவும். சில நேரம் வீட்டில் வேறு யாராவது ஆர்டர் செய்திருக்கலாம்.', 'Sorry. Sila neram veetla vera yaaravadhu order pannirukkalaam.'),

  // ── results, sent only once the TMS has confirmed ──
  done_reattempt: m('Done. Delivery is booked for {date}, {slot}.', 'हो गया। डिलीवरी {date}, {slot} के लिए बुक है।', 'Ho gaya. Delivery {date}, {slot} ke liye book hai.', 'முடிந்தது. டெலிவரி {date}, {slot} பதிவு செய்யப்பட்டது.', 'Mudinjidhu. Delivery {date}, {slot} book aagiduchu.'),
  done_address: m('Done. Your address is updated.', 'हो गया। आपका पता अपडेट हो गया है।', 'Ho gaya. Aapka address update ho gaya hai.', 'முடிந்தது. உங்கள் முகவரி புதுப்பிக்கப்பட்டது.', 'Mudinjidhu. Unga address update aagiduchu.'),
  done_prepaid: m('Done. Your order is switched to online payment of ₹{amount}; you will get a payment link.', 'हो गया। आपका ऑर्डर ₹{amount} ऑनलाइन भुगतान पर बदल दिया गया है; आपको पेमेंट लिंक मिलेगा।', 'Ho gaya. Aapka order ₹{amount} online payment par switch ho gaya hai; aapko payment link milega.', 'முடிந்தது. உங்கள் ஆர்டர் ₹{amount} ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டது; பேமெண்ட் லிங்க் வரும்.', 'Mudinjidhu. Unga order ₹{amount} online payment-ku maathiyaachu; payment link varum.'),
  done_rto: m('Done. Your order will be sent back and will not be delivered. Thank you for letting us know.', 'हो गया। आपका ऑर्डर वापस भेजा जाएगा और डिलीवर नहीं होगा। बताने के लिए धन्यवाद।', 'Ho gaya. Aapka order wapas bheja jayega aur deliver nahi hoga. Batane ke liye dhanyavaad.', 'முடிந்தது. உங்கள் ஆர்டர் திருப்பி அனுப்பப்படும், டெலிவரி ஆகாது. தெரிவித்ததற்கு நன்றி.', 'Mudinjidhu. Unga order return anuppapadum, deliver aagadhu. Sonnadhukku nandri.'),
  write_pending: m('I have noted this, but our system is slow right now, so it is not confirmed yet. I will message you here once it is.', 'मैंने नोट कर लिया है, पर अभी हमारा सिस्टम धीमा है, इसलिए यह पक्का नहीं हुआ है। पक्का होते ही यहीं बताऊँगा।', 'Maine note kar liya hai, par abhi system slow hai, isliye yeh confirm nahi hua hai. Confirm hote hi yahin bataunga.', 'குறித்துக்கொண்டேன், ஆனால் எங்கள் சிஸ்டம் இப்போது மெதுவாக உள்ளது, இன்னும் உறுதியாகவில்லை. உறுதியானதும் இங்கே தெரிவிக்கிறேன்.', 'Note pannitten, aana system ippo slow-a irukku, innum confirm aagala. Confirm aanadhum inga solren.'),
  write_failed: m('Sorry, I could not complete this. Our team will pick it up and message you here.', 'माफ़ कीजिए, मैं यह पूरा नहीं कर पाया। हमारी टीम इसे देखेगी और यहीं संपर्क करेगी।', 'Sorry, main yeh poora nahi kar paya. Hamari team isko dekhegi aur yahin message karegi.', 'மன்னிக்கவும், இதை முடிக்க முடியவில்லை. எங்கள் குழு கவனித்து இங்கே தொடர்பு கொள்ளும்.', 'Sorry, idha mudikka mudiyala. Enga team paathu inga message pannuvaanga.'),
  followup_when: m('Which day should we bring it: {days}? And morning, afternoon or evening?', 'इसे किस दिन लाएँ: {days}? और सुबह, दोपहर या शाम?', 'Kis din laayein: {days}? Aur subah, dopahar ya shaam?', 'எந்த நாள் கொண்டு வரலாம்: {days}? காலை, மதியம் அல்லது மாலை?', 'Entha naal kondu varalaam: {days}? Kaalai, madhiyam illa maalai?'),

  // ── boundaries ──
  no_promise: m('I am not able to offer discounts, refunds or free delivery. I can deliver the order again or send it back.', 'मैं छूट, रिफंड या मुफ़्त डिलीवरी नहीं दे सकता। मैं ऑर्डर दोबारा भेज सकता हूँ या वापस कर सकता हूँ।', 'Main discount, refund ya free delivery nahi de sakta. Main order dobara deliver kara sakta hoon ya wapas bhej sakta hoon.', 'தள்ளுபடி, ரீஃபண்ட் அல்லது இலவச டெலிவரி என்னால் தர முடியாது. ஆர்டரை மீண்டும் கொண்டு வரலாம் அல்லது திருப்பி அனுப்பலாம்.', 'Discount, refund illa free delivery ennaala kudukka mudiyadhu. Order-a thirumba kondu varalaam illa return anuppalaam.'),
  redirect: m('I can only help with your {brand} delivery.', 'मैं सिर्फ़ आपकी {brand} डिलीवरी में मदद कर सकता हूँ।', 'Main sirf aapki {brand} delivery mein help kar sakta hoon.', 'உங்கள் {brand} டெலிவரி பற்றி மட்டுமே என்னால் உதவ முடியும்.', 'Unga {brand} delivery pathi mattum dhaan ennaala help panna mudiyum.'),
  unclear: m('Sorry, I did not understand that.', 'माफ़ कीजिए, मैं समझ नहीं पाया।', 'Sorry, main samajh nahi paya.', 'மன்னிக்கவும், எனக்குப் புரியவில்லை.', 'Sorry, enakku puriyala.'),
  abuse_close: m('I am sorry for the trouble. I will not take more of your time. If you want help from our team, reply AGENT and a person will contact you.', 'परेशानी के लिए माफ़ी चाहता हूँ। मैं आपका और समय नहीं लूँगा। हमारी टीम से मदद चाहिए तो AGENT लिखें, कोई व्यक्ति आपसे संपर्क करेगा।', 'Pareshani ke liye maafi chahta hoon. Main aapka aur time nahi loonga. Hamari team se madad chahiye toh AGENT likhein, koi vyakti aapse contact karega.', 'சிரமத்திற்கு மன்னிக்கவும். உங்கள் நேரத்தை மேலும் எடுத்துக்கொள்ள மாட்டேன். எங்கள் குழுவின் உதவி வேண்டுமென்றால் AGENT என்று அனுப்பவும், ஒருவர் தொடர்பு கொள்வார்.', 'Siramathukku sorry. Unga neratha innum edukka maatten. Enga team help venum na AGENT nu anuppunga, oruthar contact pannuvaar.'),
  optout_ok: m('You will not get any more messages from us. Thank you.', 'अब आपको हमसे कोई और संदेश नहीं मिलेगा। धन्यवाद।', 'Ab aapko humse koi aur message nahi milega. Dhanyavaad.', 'இனி எங்களிடமிருந்து உங்களுக்கு எந்தச் செய்தியும் வராது. நன்றி.', 'Ini engakitta irundhu endha message-um varaadhu. Nandri.'),
  handoff: m('I have asked our team to help. A person will reply to you here.', 'मैंने हमारी टीम को बता दिया है। एक व्यक्ति आपको यहीं जवाब देगा।', 'Maine hamari team ko bata diya hai. Ek vyakti aapko yahin reply karega.', 'எங்கள் குழுவிடம் தெரிவித்துவிட்டேன். ஒருவர் இங்கே பதிலளிப்பார்.', 'Enga team kitta sollitten. Oruthar inga reply pannuvaar.'),
  sorry_missed: m(
    'I’m sorry about that. I’ve noted that nobody reached you.', 'इसके लिए माफ़ी चाहता हूँ। मैंने दर्ज कर लिया है कि आप तक कोई नहीं पहुँचा।', 'Iske liye sorry. Maine note kar liya hai ki aap tak koi nahi pahuncha.',
    'மன்னிக்கவும். உங்களை யாரும் வந்து சந்திக்கவில்லை என்று பதிவு செய்துவிட்டேன்.', 'Sorry. Yaarum ungala vandhu paakala nu note panniten.'),
  handoff_missed: m(
    'I’m sorry. That should not have happened. I’ve passed this to our team, and they will reply here.', 'माफ़ कीजिए, ऐसा नहीं होना चाहिए था। मैंने यह हमारी टीम को दे दिया है, वे यहीं जवाब देंगे।', 'Sorry, aisa nahi hona chahiye tha. Maine yeh hamari team ko de diya hai, woh yahin reply karenge.',
    'மன்னிக்கவும், இப்படி நடந்திருக்கக் கூடாது. எங்கள் குழுவிடம் தெரிவித்துவிட்டேன், அவர்கள் இங்கே பதிலளிப்பார்கள்.', 'Sorry, ippadi nadandhirukka koodadhu. Enga team kitta solliten, avanga inga reply pannuvaanga.'),
  handoff_change: m('Your delivery is already booked for {date}, {slot}. To avoid a double booking I cannot change it myself, so I have asked our team. A person will reply to you here.', 'आपकी डिलीवरी {date}, {slot} के लिए पहले से बुक है। दोहरी बुकिंग से बचने के लिए मैं इसे खुद नहीं बदल सकता, इसलिए टीम को बता दिया है। एक व्यक्ति यहीं जवाब देगा।', 'Aapki delivery {date}, {slot} ke liye pehle se book hai. Double booking na ho, isliye main khud change nahi kar sakta. Team ko bata diya hai, ek vyakti yahin reply karega.', 'உங்கள் டெலிவரி {date}, {slot} ஏற்கனவே பதிவாகியுள்ளது. இரட்டைப் பதிவைத் தவிர்க்க என்னால் மாற்ற முடியாது; குழுவிடம் தெரிவித்துள்ளேன். ஒருவர் இங்கே பதிலளிப்பார்.', 'Unga delivery {date}, {slot} already book aagirukku. Double booking aagama irukka naan maatha mudiyadhu, team kitta sollitten. Oruthar inga reply pannuvaar.'),
  handoff_after_rto: m('Your order is already marked to go back. I have asked our team to check if it can still be delivered. A person will reply to you here.', 'आपका ऑर्डर वापसी के लिए दर्ज हो चुका है। मैंने टीम से पूछा है कि क्या यह अब भी डिलीवर हो सकता है। एक व्यक्ति यहीं जवाब देगा।', 'Aapka order wapas jaane ke liye mark ho chuka hai. Maine team se poocha hai ki kya ab bhi deliver ho sakta hai. Ek vyakti yahin reply karega.', 'உங்கள் ஆர்டர் திருப்பி அனுப்பப் பதிவாகிவிட்டது. இன்னும் டெலிவரி செய்ய முடியுமா என்று குழுவிடம் கேட்டுள்ளேன். ஒருவர் இங்கே பதிலளிப்பார்.', 'Unga order return-ku mark aagiduchu. Innum deliver panna mudiyuma nu team kitta kettirukken. Oruthar inga reply pannuvaar.'),
  wrong_number: m('Sorry for the mix-up. We will not message this number about the order again.', 'गड़बड़ी के लिए माफ़ कीजिए। इस ऑर्डर के लिए इस नंबर पर अब संदेश नहीं भेजेंगे।', 'Gadbad ke liye sorry. Is order ke liye is number par ab message nahi bhejenge.', 'தவறுக்கு மன்னிக்கவும். இந்த ஆர்டர் பற்றி இந்த எண்ணுக்கு இனி செய்தி அனுப்ப மாட்டோம்.', 'Thappukku sorry. Indha order pathi indha number-ku ini message anuppa maattom.'),
  wrong_number_again: m('Thank you for telling us. Our team is correcting this, so you don’t need to do anything.', 'बताने के लिए धन्यवाद। हमारी टीम इसे ठीक कर रही है, आपको कुछ करने की ज़रूरत नहीं है।', 'Batane ke liye dhanyavaad. Hamari team ise theek kar rahi hai, aapko kuch karne ki zaroorat nahi hai.', 'தெரிவித்ததற்கு நன்றி. எங்கள் குழு இதைச் சரிசெய்கிறது, நீங்கள் எதுவும் செய்ய வேண்டியதில்லை.', 'Sonnadhukku nandri. Enga team idha sari pannuraanga, neenga edhuvum panna vendaam.'),
  handoff_complaint: m('I’m sorry about that. I have asked our team to look into it. A person will reply to you here.', 'इसके लिए माफ़ी चाहता हूँ। मैंने हमारी टीम को इसे देखने के लिए कहा है। एक व्यक्ति आपको यहीं जवाब देगा।', 'Iske liye sorry. Maine hamari team ko ise dekhne ke liye bola hai. Ek vyakti aapko yahin reply karega.', 'அதற்கு மன்னிக்கவும். இதைப் பார்க்க எங்கள் குழுவிடம் சொல்லியிருக்கிறேன். ஒருவர் இங்கே பதிலளிப்பார்.', 'Adhukku sorry. Idha paakka enga team kitta sollirukken. Oruthar inga reply pannuvaar.'),
  sorry_complaint: m('I’m sorry about that. I have noted it for our team.', 'इसके लिए माफ़ी चाहता हूँ। मैंने इसे टीम के लिए दर्ज कर लिया है।', 'Iske liye sorry. Maine ise team ke liye note kar liya hai.', 'அதற்கு மன்னிக்கவும். எங்கள் குழுவுக்காகக் குறித்துக்கொண்டேன்.', 'Adhukku sorry. Enga team-kaaga note panniten.'),
  be_sure: m('I want to be sure before I change anything.', 'कुछ भी बदलने से पहले मैं पक्का कर लेना चाहता हूँ।', 'Kuch bhi badalne se pehle main pakka kar lena chahta hoon.', 'எதையும் மாற்றும் முன் உறுதி செய்துகொள்ள விரும்புகிறேன்.', 'Edhaiyum maathradhukku munnadi confirm pannikkaren.'),
  take_your_time: m('Of course, take your time. When you are ready, reply here with a day and a time: morning, afternoon or evening.', 'ज़रूर, आराम से सोच लीजिए। जब तय हो जाए, यहीं दिन और समय बता दीजिए: सुबह, दोपहर या शाम।', 'Zaroor, aaram se soch lijiye. Jab tay ho jaye, yahin din aur time bata dijiye: subah, dopahar ya shaam.', 'சரி, நேரம் எடுத்துக்கொள்ளுங்கள். முடிவானதும் நாளும் நேரமும் இங்கே சொல்லுங்கள்: காலை, மதியம் அல்லது மாலை.', 'Seri, time eduthukonga. Mudivaanadhum naalum neramum inga sollunga: kaalai, madhiyam illa maalai.'),

  // ── answers ──
  order_info: m('This is your {brand} order: {item}, ₹{amount} to pay ({mode}).', 'यह आपका {brand} ऑर्डर है: {item}, ₹{amount} देय ({mode})।', 'Yeh aapka {brand} order hai: {item}, ₹{amount} dena hai ({mode}).', 'இது உங்கள் {brand} ஆர்டர்: {item}, செலுத்த வேண்டியது ₹{amount} ({mode}).', 'Idhu unga {brand} order: {item}, ₹{amount} pay pannanum ({mode}).'),
  who: m('I am an automated assistant from Dellivery, the courier for your {brand} order. I will never ask for an OTP or card details.', 'मैं Dellivery का ऑटोमैटिक असिस्टेंट हूँ, जो आपका {brand} ऑर्डर पहुँचाता है। मैं कभी OTP या कार्ड की जानकारी नहीं माँगूँगा।', 'Main Dellivery ka automated assistant hoon, jo aapka {brand} order deliver karta hai. Main kabhi OTP ya card details nahi maangunga.', 'நான் Dellivery-யின் தானியங்கி உதவியாளர்; உங்கள் {brand} ஆர்டரை நாங்கள் டெலிவரி செய்கிறோம். OTP அல்லது கார்டு விவரங்களை ஒருபோதும் கேட்க மாட்டேன்.', 'Naan Dellivery-oda automated assistant, unga {brand} order-a naanga deliver panrom. OTP illa card details eppavum ketka maatten.'),
  status: m('The last delivery attempt did not succeed, and the next one is not booked yet.', 'पिछली डिलीवरी सफल नहीं हुई, और अगली अभी बुक नहीं है।', 'Pichli delivery successful nahi hui, aur agli abhi book nahi hai.', 'கடந்த டெலிவரி முயற்சி நிறைவேறவில்லை; அடுத்தது இன்னும் பதிவாகவில்லை.', 'Pona delivery attempt mudiyala, adutha attempt innum book aagala.'),
  booked_ack: m('Your delivery is booked for {date}, {slot}.', 'आपकी डिलीवरी {date}, {slot} के लिए बुक है।', 'Aapki delivery {date}, {slot} ke liye book hai.', 'உங்கள் டெலிவரி {date}, {slot} பதிவாகியுள்ளது.', 'Unga delivery {date}, {slot} book aagirukku.'),
  rto_ack: m('Your order is marked to be sent back.', 'आपका ऑर्डर वापसी के लिए दर्ज है।', 'Aapka order wapas bhejne ke liye mark hai.', 'உங்கள் ஆர்டர் திருப்பி அனுப்பப் பதிவாகியுள்ளது.', 'Unga order return-ku mark aagirukku.'),
  thanks: m('Thank you!', 'धन्यवाद!', 'Dhanyavaad!', 'நன்றி!', 'Nandri!'),
  reminder: m('A quick reminder about your {brand} order: it is still waiting for your reply.', 'आपके {brand} ऑर्डर के बारे में एक रिमाइंडर: हमें आपके जवाब का इंतज़ार है।', 'Aapke {brand} order ke baare mein ek reminder: hum aapke reply ka wait kar rahe hain.', 'உங்கள் {brand} ஆர்டர் பற்றிய நினைவூட்டல்: உங்கள் பதிலுக்காகக் காத்திருக்கிறோம்.', 'Unga {brand} order pathi oru reminder: unga reply-kaaga wait panrom.'),
} satisfies Record<string, Row>;

export type MsgKey = keyof typeof MESSAGES;
export function say(key: MsgKey, l: Lang, p: P = {}): string {
  return MESSAGES[key][l].replace(/\{(\w+)\}/g, (_, k: string) => p[k] ?? '');
}
