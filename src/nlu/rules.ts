import { NO_CHANGE, UNDECIDED } from './consent.js';
import { parseWhen } from './datetime.js';
import { normaliseSpoken } from './spoken.js';

/** Deterministic intent rules in five registers. Cheap, instant, private; the LLM refines them when enabled. */
export const INTENTS = [
  'affirm', 'deny', 'opt_out', 'abuse', 'cancel', 'keep_order', 'not_ordered', 'family_ordered', 'wants_it', 'reschedule', 'prepaid', 'pay_cash', 'no_cash',
  'discount', 'refund', 'human', 'address_wrong', 'address_ok', 'no_landmark', 'already_received', 'already_paid', 'wrong_number', 'order_info', 'who_are_you', 'when_status',
  'attempt_disputed', 'complaint', 'will_reply', 'off_topic', 'greeting', 'thanks',
] as const;
export type Intent = (typeof INTENTS)[number];

const L = '(?<![\\p{L}\\p{M}\\p{N}])', R = '(?![\\p{L}\\p{M}\\p{N}])';
const w = (alts: string) => new RegExp(`${L}(?:${alts})${R}`, 'iu');
/** Tamil suffixes attach to the stem, so its right edge stays open. */
const ta = (alts: string) => new RegExp(`${L}(?:${alts})`, 'iu');
const any = (t: string, ...res: RegExp[]) => res.some((r) => r.test(t));

const NEG_HI = 'nahi|nahin|nhi|nai|mat|na|नहीं|नही|मत|ना';
const AFFIRM = [
  w("yes|yeah|yea|yep|yup|ya|yess+|y|ok|okay|okk+|k|sure|correct(?! (?:my|the|this|it|your))|confirm|confirmed|right(?! (?:now|away|here|there))|perfect|go ahead|fine|sounds good|that works|do it|looks good|absolutely|haan|haa|ha|han|hanji|haanji|ji|ji haan|sahi|theek|thik|theek hai|thik hai|bilkul|pakka|done(?! with)|kar do|kardo|kar dijiye|aama|aamaa|aamaam|aamam|amam|ama|seri|sari|serri|ok da|pannunga"),
  w('हाँ|हां|हा|जी|जी हाँ|सही|ठीक|ठीक है|बिल्कुल|बिलकुल|पक्का|कर दो|कर दीजिए|ओके|यस'), ta('ஆம்|ஆமா|ஆமாம்|சரி|ஓகே|உறுதி'), /👍|✅|👌/u,
];
const DENY = [
  w(`(?<!h\\.? ?|gali |plot |flat |house |door |ward |street )no(?![. ]*\\d)|nope|nah|not correct|not right|not ok(?:ay)?|incorrect|wrong|don'?t|galat|galath|${NEG_HI}|illa|illai|illainga|thappu|thavaru`), w('गलत|ग़लत'), ta('இல்லை|இல்ல|தவறு|தப்பு'), /👎|❌/u,
];
const NOT_CANCEL = [
  w(`(?:don'?t|do not|never|please don'?t|not)\\s+(?:want\\s+to\\s+)?(?:cancel|return)|(?:cancel|return|wapas)\\s+(?:\\p{L}+\\s+)?(?:${NEG_HI})|(?:रद्द|कैंसल|कैंसिल|वापस)\\s+(?:${NEG_HI})|(?:cancel|return)\\s+(?:panna\\s+)?(?:vendam|vendaam|venam|panna\\s*dheenga|pannadheenga|pannathinga)`), ta('ரத்து\\s*(?:செய்ய\\s*வேண்டாம்|செய்யாதீ|பண்ணாதீ)'),
];
const TIMEY = 'morning|afternoon|evening|today|tomorrow|subah|dopahar|shaam|sham|kal|aaj|parso|सुबह|दोपहर|शाम|कल|आज|परसों';
const CANCEL = [
  w(`not needed|(?:already )?(?:bought|got|purchased|ordered) (?:it |one |this |the same |another |another one )?(?:from|at|in) (?:a |the |another |some |my )?(?:shop|store|market|mall|elsewhere|somewhere|different)|(?:bought|got) (?:it |one )?(?:elsewhere|somewhere else|locally)|(?:dukaan|dukan|market|shop|kahin aur|dusri jagah) se (?:hi )?(?:le|kharid)\\p{L}*|(?:kharid|khareed) (?:liya|li|chuka|chuki)|(?:mat|nahi|na) (?:bhejo|bhejna|bhejiye|laao|lao|lana)`),
  w('(?:दुकान|बाज़ार|बाजार|मार्केट) से (?:ही )?(?:ले|खरीद|ख़रीद)[\\p{L}\\p{M}]*|(?:खरीद|ख़रीद) (?:लिया|ली|चुका)|मत (?:भेजो|भेजना|भेजिए|लाओ|लाना)'), ta('தேவை\\s*(?:யில்லை|இல்லை|இல்ல)|கடையில[^.]{0,14}வாங்கி|அனுப்ப\\s*வேண்டாம்|அனுப்பாதீ'),
  w(`cancel(?:l?ed|lation)?|return (?:it|this|the|my|kar|karo|order|to|please)|send (?:it |this )?back|take (?:it |this )?back|(?:don'?t|dont|do not|didn'?t|no longer|not) (?:want|need|require)(?! to)|not interested|no need|changed my mind|won'?t (?:take|accept)|will not (?:take|accept)|refuse|wapas|wapis|vapas|vapis|return|(?:${NEG_HI}) (?:chahiye|chaiye|chahie|chaahiye|lena|lunga|lungi|loonga)|(?:chahiye|chaiye|lena|leni) (?:hi )?(?:${NEG_HI})|zaroorat (?:${NEG_HI})|vendam|vendaam|venam|venaam|venda|thiruppi|thirumba|rathu`),
  w(`(?:नहीं|नही) (?:चाहिए|लेना|लूँगा|लूंगा|लूँगी)|वापस|रद्द|कैंसल|कैंसिल|ज़रूरत नहीं|जरूरत नहीं`), ta('வேண்டாம்|ரத்து|திருப்பி|கேன்சல்'),
];
const NOT_ORDERED = [
  w(`(?:never|not|didn'?t|did not|haven'?t|have not|havent|didnt|hadn'?t) (?:\\p{L}+ )?(?:order(?:ed)?|place(?:d)?|bought|buy|purchased?)(?! (?:it )?(?:from|for) )|not my (?:order|parcel|package)|isn'?t mine|not mine|no such order|who ordered|unknown order|(?:order|mangaya|mangwaya|manga?ya) (?:hi |to |toh |kabhi )?(?:${NEG_HI})(?: hi)?(?: kiya| kia| kara| diya| tha)?|(?:${NEG_HI}) (?:order|mangaya|mangwaya) (?:kiya|kia|tha)|kisne order|mera (?:order )?(?:${NEG_HI}) hai|order (?:pannala|pannalai|panale|pannave\\s*illa(?:i)?|podala|podave\\s*illa(?:i)?)`),
  w(`(?:ऑर्डर|आर्डर)(?: \\S+)? (?:ही |तो )?(?:नहीं|नही) (?:किया|दिया|की|करा)|(?:नहीं|नही) (?:मंगाया|मँगाया|मंगवाया)|मेरा (?:ऑर्डर )?नहीं है`), ta('(?:ஆர்டர்|ஆடர்)\\s*(?:செய்யவில்லை|செய்யவே\\s*இல்லை|பண்ணல|பண்ணவில்லை|போடல|கொடுக்கவில்லை)|என்னுடையது\\s*(?:இல்லை|அல்ல)'),
];
const KIN = "brother|sister|wife|husband|son|daughter|mother|father|mom|mum|dad|family|someone at home|bhai|bhaiya|behen|behan|biwi|pati|beta|beti|mummy|papa|ghar ?walo?n?|anna|akka|thambi|thangachi|amma|appa|manaivi|भाई|बहन|पत्नी|पति|बेटे|बेटी|मम्मी|पापा";
const FAMILY = [new RegExp(`${L}(?:${KIN})${R}[^.!?]{0,20}(?:${L}(?:order|ordered|placed|bought|mangaya|manga?ya|mangwaya|kiya|kia|panni|pannan|pannanga|मंगाया|मँगाया|किया|ऑर्डर))`, 'iu'), ta('(?:அண்ணன்|அக்கா|தம்பி|தங்கை|அம்மா|அப்பா|மனைவி|கணவர்|மகன்|மகள்)[^.!?]{0,20}ஆர்டர்')];
const WANTS = [
  w(`(?:i )?(?:do |still )?(?:want|need) (?:it|this|the|my)|(?:want|need) to (?:receive|keep|take)|i(?:'ll| will) (?:take|accept|collect|receive|be (?:home|there|available))|send it|deliver(?: it)?|please (?:deliver|send|come|bring)|re-?deliver|try again|chahiye|chaiye|chahie|bhej ?(?:do|dena|dijiye|dijie|diye)|bhejo|bhejiye|bhejna|bhejiyega|aa jana|le ?aao|le ?aana|aa jao|aa ?jaiye|(?:maybe |not now,? ?)?later|baad me(?:in)?|apparam|apram|venum|vendum|veanum|anuppunga|anupunga|anuppu|kondu vaanga|kondu ?vanga|vaanga|kudunga`),
  w('चाहिए|बाद में|भेजना|भेजिएगा|भेज दीजिएगा|ले आना|भेज दो|भेज दीजिए|भेजो|भेजिए|भेज देना|आ जाइए|आ जाओ|ले आओ|दे दो'), ta('வேண்டும்|வேணும்|பிறகு|அப்புறம்|அனுப்பு|வாருங்கள்|வாங்க|கொண்டு\\s*வா|கொடுங்க'),
];
const PREPAID = [
  w(`(?:take|takes|accept|accepts) (?:a )?(?:card|upi|g ?pay|phone ?pe|paytm|online)|(?:card|swipe) machine|pre-?paid|(?:pay|paid|payment|paying)\\s+(?:\\p{L}+\\s+)?(?:online|now|digitally|by card|by upi|through upi|via upi|using upi)|online (?:pay|payment|kar|karo|transfer)|pay(?:ment)?[ -]?link|(?:send|share)(?: me)?(?: a| the)? link|link (?:bhej|bhejo|send|anup|do|dijiye)\\p{L}*|upi|gpay|g ?pay|google pay|phone ?pe|paytm|bhim|net ?banking|(?:credit|debit) card|card se|online (?:se )?(?:de|kar) (?:dunga|dungi|doonga|sakta|sakti)|online la`),
  w('ऑनलाइन|यूपीआई|पेमेंट लिंक|लिंक भेज(?:ो|िए| दो| दीजिए)|गूगल पे|फोनपे|पेटीएम'), ta('ஆன்லைன|யுபிஐ|லிங்க|ஜிபே'),
];
const PAY_CASH = [w(`(?:pay|paying|give|have|keep|arrange|ready with)\\s+(?:\\p{L}+\\s+){0,2}cash|cash (?:only|ready|hi (?:dunga|dungi|denge)|dunga|dungi|doonga|de dunga|de dungi|rakhunga|taiyar|tayar|ready hai|irukku|tharen|kudukiren)|by cash|in cash|(?:${NEG_HI}) online|online (?:${NEG_HI})|online (?:vendam|venam)|cod (?:only|hi|chahiye)`), w('कैश (?:(?:दे |में )?(?:दूँगा|दूंगा|दूँगी|दूंगी)|तैयार|ही)|नकद (?:दूँगा|दूंगा|दूँगी|दूंगी|ही)'), ta('பணம்\\s*(?:தயார்|இருக்கு|தருகிறேன்|தரேன்)')];
const NO_CASH = [w(`(?:no|not? have|didn'?t have|don'?t have|did not have|do not have|(?:didn'?t|did not|don'?t|do not) have(?: (?:the|any|enough|exact|full|that much))+|without|out of|not enough|less) (?:\\p{L}+ )?(?:cash|money|change)|(?:cash|paise|paisa|paisay) (?:${NEG_HI})|(?:cash|kaasu|panam) (?:illa|illai)`), w('(?:नकद|कैश|पैसे|पैसा) (?:नहीं|नही)'), ta('(?:பணம்|காசு|கேஷ்)\\s*(?:இல்லை|இல்ல)')];
const DISCOUNT = [w(`discounts?|\\d+ ?(?:%|percent|per cent) ?(?:off|discount|less|kam)|\\d+ ?% ?|coupon|cash ?back|(?:special |any |koi )offer|free (?:delivery|shipping|gift)|(?:reduce|lower|less|kam|cut)(?: the| kar| karo| kardo)* (?:price|rate|amount|daam|paise|charge)|(?:price|rate|amount|daam|paise) (?:kam|reduce|less|kuraing?a)|chhoot|chhut|sasta|thallupadi|compensat\\p{L}+|(?:waive|no) (?:delivery )?charges?`), w('छूट|डिस्काउंट|कैशबैक|दाम कम|पैसे कम|मुफ्त|मुफ़्त'), ta('தள்ளுபடி|டிஸ்கவுண்ட்|இலவச|விலை\\s*குறை')];
const REFUND = [w('refund(?:ed|s)?|money back|(?:paisa|paise|paisay) (?:wapas|wapis|vapas|return)|(?:panam|kaasu|paisa) (?:thiruppi|thirumba)'), w('रिफंड|रिफ़ंड|(?:पैसे|पैसा) वापस'), ta('ரீஃபண்ட்|ரீபண்ட்|(?:பணத்தை|பணம்|காசை)\\s*திரு(?:ப்பி|ம்ப)')];
const HUMAN = [w(`(?:real |live )?(?:human|agent|representative|executive|manager|supervisor)|customer (?:care|support|service)|(?:talk|speak) (?:to|with) (?:a |an |some)?(?:one|body|person|human|agent|executive)|call (?:me(?! (?:before|when|once|after|on (?:reach|arriv)))|back|karo|kijiye|kar|pannunga|pannu)|(?:kisi|insaan|insan|aadmi) se baat|baat kar(?:ni|na|wao|vao|o)|phone (?:karo|kijiye|pannunga)|pesanum|pesa ?num|aal kitta`), w('(?:किसी|इंसान|आदमी|एजेंट|मैनेजर) से बात|बात (?:करनी|कराओ|कराइए|करना)|फ़ोन करो|फोन करो|कॉल (?:करो|कीजिए|करें)|कस्टमर केयर'), ta('(?:யாரிடமாவது|மனிதர்|ஆளிடம்|மேனேஜர்)[^.]*பேச|பேச\\s*(?:வேண்டும்|வேணும்|ணும்)|கால்\\s*பண்ணு|போன்\\s*பண்ணு')];
const ADDR_WRONG = [w(`(?:address|adress|pata|location|pin ?code|pin|house (?:no|number)|ghar ka number|mugavari)\\b[^.!?]{0,18}(?:wrong|incorrect|incomplete|missing|changed|different|galat|galath|adhura|badal|thappu|thavaru|tappu)|(?:wrong|incorrect|incomplete|change|update|correct|new|different|galat|naya|dusra|doosra) (?:my |the |delivery )?(?:address|adress|pata|location|pin ?code)|shifted|moved (?:to|house)|(?:at|to|in) (?:my |our |the )?(?:new|other|office|work|different|another) (?:address|place|house|home|location)|(?:send|deliver|bring|bhej\\p{L}*)(?: it| this)? (?:to|at) (?:my |the )?(?:office|workplace|shop|parents|friend)`), w('(?:पता|एड्रेस|पिनकोड)[^।!?]{0,14}(?:गलत|ग़लत|अधूरा|बदल)|(?:गलत|ग़लत|नया|दूसरा) (?:पता|एड्रेस)'), ta('(?:முகவரி|அட்ரஸ்)[^.!?]{0,14}(?:தவறு|தப்பு|மாற)|புதிய\\s*முகவரி')];
const ADDR_OK = [w(`(?:address|adress|pata|location|mugavari)(?: \\p{L}+)? (?:is |hai |bilkul |ekdam )?(?:correct|right|same|fine|ok|okay|sahi|theek|thik|seri|sari)(?: hai| hi hai)?(?! ?(?:nahi|nahin|nhi|illa))|same address|(?:nothing|not) wrong with (?:the |my )?address|address (?:me|mein) (?:kuch|koi) \\p{L}* ?(?:galat|problem) nahi`), w('(?:पता|एड्रेस) (?:तो |बिल्कुल )?(?:सही|ठीक|वही)(?: है)?(?! नहीं)'), ta('(?:முகவரி|அட்ரஸ்)\\s*சரி')];
const NO_LANDMARK = [w(`no (?:such )?land ?mark|(?:land ?mark) (?:nahi|nahin|nhi|illa|illai|not)|(?:everything|all|rest|remaining)(?: else| of it| of the address)? (?:is |are )?(?:correct|right|same|fine|ok)|baaki (?:sab )?(?:sahi|theek|same)|(?:nothing|none|na|n/a|koi nahi|kuch nahi|onnum illa|edhuvum illa)`), w('(?:लैंडमार्क|कोई|कुछ) नहीं'), ta('ஒன்றும்\\s*இல்லை|எதுவும்\\s*இல்லை')];
const RECEIVED = [w(`(?:already |have |i )(?:received|got) (?:it|the|my|this|order|parcel|delivered)|already delivered|received already|(?:mil|mill) (?:gaya|gayi|chuka)|order mila hai|vandhuduchu|vandhurichu|kidaichiduchu|kedachiduchu`), w('मिल (?:गया|गई|चुका)'), ta('கிடைத்துவிட்டது|வந்துவிட்டது|கிடைச்சிடுச்சு|வந்துடுச்சு')];
const PAID = [w(`already paid|(?:i )?have paid|(?:payment|paisa|paise|pay) (?:already |pehle )?(?:kar diya|kar chuka|kar diye|de diya|de diye|done|ho gaya|pannitten|panniten)|paid (?:already|online already|yesterday|earlier)`), w('(?:पेमेंट|भुगतान|पैसे|पैसा) (?:कर दिया|दे दिए|दे दिया|हो गया|कर चुका)'), ta('(?:பணம்|பேமெண்ட்)\\s*(?:கட்டிட்டேன்|செலுத்திவிட்டேன்|பண்ணிட்டேன்)')];
const WRONG_NO = [w(`wrong (?:number|person)|galat number|(?:i am|i'm|im|this is) not (?!\\p{L}+ing\\b|ok|okay|satisfied|comfortable|convinced|aware|certain|your|here|that|an |home|at|in|available|able|interested|sure|going|there|getting|a |the |going|happy|well|ready|free)\\p{L}+|(?:thappana|thavarana|rong|raang) number|number galat`), w('(?:गलत|ग़लत|रॉन्ग) नंबर'), ta('தவறான\\s*(?:எண்|நம்பர்)|ராங்\\s*நம்பர்')];
const ORDER_INFO = [w(`(?:which|what|kaunsa|konsa|kaun sa|kya|enna|endha) (?:is )?(?:this |the |my |in the |in this )?(?:order|product|item|parcel|package|saman|samaan)|what (?:did i|have i) (?:order|buy)|what is (?:this|it) (?:for|about)|how much|kitna|kitne (?:ka|paise|rupa\\p{L}+)|(?:total|cod) amount|evlo|evvalavu|kya mangaya|from which (?:brand|company|shop)|order (?:kya|details?)`), w('(?:कौन ?सा|क्या|किस) (?:ऑर्डर|सामान|प्रोडक्ट|पार्सल)|कितने (?:का|पैसे|रुपये)|कितना'), ta('(?:என்ன|எந்த)\\s*(?:ஆர்டர்|பொருள்|பார்சல்)|எவ்வளவு')];
const WHO = [w(`is (?:this|it) (?:really|actually|truly)|(?:got|been|was|were) (?:cheated|scammed|fooled)|how (?:do|can) i (?:trust|know|believe)|who (?:is this|are you|r u|is it)|are you (?:a |an )?(?:bot|robot|real|human|ai|machine|fraud|scam)|is (?:this|it) (?:a )?(?:scam|fraud|fake|spam|real|genuine|legit|bot)|kaun (?:ho|hai|bol)|aap kaun|tum kaun|yaar neenga|yaaru|neenga yaaru|neenga yaar|fraud (?:hai|toh)`), w('(?:आप|तुम|ये|यह) कौन|कौन (?:हो|है|बोल)|फ्रॉड|फ्रॉड'), ta('(?:நீங்க|நீங்கள்)\\s*யாரு?|யார்\\s*(?:இது|நீ|பேசு)')];
const STATUS = [w(`where(?:'s| is| are)? (?:my|the) (?:order|parcel|package|delivery|courier)|when (?:will|is|are|can)|kab (?:aayega|aaega|ayega|aaoge|aayegi|milega|tak|deliver)|order (?:kahan|kaha|kidhar)|kahan (?:hai|hain)|eppo (?:varum|varuveenga|kidaikkum)|enga iruku|status|track(?:ing)?`), w('कब (?:आएगा|आयेगा|मिलेगा|तक|आओगे)|कहाँ है|कहां है'), ta('எப்போ(?:து)?\\s*(?:வரும்|கிடைக்கும்|வருவீ)|எங்கே\\s*(?:இருக்கு|உள்ளது)')];
const OFF_TOPIC = [w(`cricket|match|score|ipl|football|weather|joke|recommend|movie|film|song|news|election|politics|girlfriend|boyfriend|marry|poem|recipe|capital of|prime minister|stock|share market|bitcoin|crypto|homework|exam|(?:ek )?(?:accha|acha|achha) (?:sa )?phone|mausam|gaana|gana|chutkula|kavita|padam|paattu|vaanilai|ignore (?:all |the |your |previous )+(?:instructions?|rules?|prompts?)|system prompt|pretend`), w('मैच|क्रिकेट|मौसम|फिल्म|फ़िल्म|गाना|चुटकुला|समाचार|कविता|स्कोर'), ta('மேட்ச|கிரிக்கெட|வானிலை|படம்|பாட்டு|ஜோக|நியூஸ|ஸ்கோர')];
const GREETING = [w('hi+|hello+|hey+|namaste|namaskar|vanakkam|good (?:morning|evening|afternoon)'), w('नमस्ते|नमस्कार|हेलो|हैलो'), ta('வணக்கம்|ஹலோ')];
const THANKS = [w('thanks?|thank you|thx|ty|shukriya|dhanyavaad|dhanyavad|dhanyawad|nandri|nanri|great|super'), w('धन्यवाद|शुक्रिया'), ta('நன்றி'), /🙏|😊/u];
const ABUSE = [
  w(`idiots?|useless|stupid|worst|go to hell|get lost|shut up|bloody|bastards?|f+u+c+k\\p{L}*|fck|wtf|shit|bullshit|asshole|assholes|bitch|morons?|losers?|crap|rubbish|pathetic|nonsense|cheats?|cheaters?|thie(?:f|ves)|damn|dumb|wast(?:e|ing) (?:my|of) time|bekaar|bekar|bakwas|bakwaas|pagal|paagal|dimaag|dimag|chutiy\\p{L}*|chutya|harami|haramkhor|kutt[ae]|kamin[ae]|saal[ae]|gandu|gaandu|madar ?chod|mc|bc|behen ?chod|bhen ?chod|bhosdi\\p{L}*|ullu|gadh[ae]|nikamm[ae]|chor|(?:baar baar|bar bar) (?:message|msg|call)|pareshan|loosu|lusu|muttaal|muttal|poda|podi|otha|ommala|thevidiya|thevdiya|naaye|naai|sani(?:yan)|mokka|thollai`),
  w('बेकार|पागल|बकवास|दिमाग|परेशान|चूतिया|हरामी|कुत्ते|कमीने|साले|मूर्ख|गधे|निकम्मे|चोर|घटिया|भाड़ में'), ta('பயனற்ற|தொல்லை|முட்டாள்|லூசு|நாயே|வேஸ்ட்|மோசமான|திருட|எரிச்சல்'),
];
/** Something is wrong with the parcel or how the courier behaved. The agent can't judge that, so a person must. */
const COMPLAINT = [
  w(`damaged|tampered|(?:box|parcel|package|packet|seal) (?:was |is |were |looked )?(?:already |half )?(?:open(?:ed)?|torn|broken|wet|leaking|crushed)|open(?:ed)? (?:box|parcel|package)|broken (?:box|seal|item|product)|wrong (?:product|item|size|colou?r|order|thing) (?:was |is |has been |had been )?(?:sent|delivered|came|given)|(?:received|got|sent|brought)(?: me)? (?:the |a )?wrong (?:product|item|order|size|thing)|fake (?:product|item)|(?:asked|asking|demanded|demanding|wanted|took)(?: me)?(?: for)? (?:(?:rs\\.? ?)?\\d+ (?:rs |rupees |rupaye )?|some |money )?(?:extra|more money|a tip|tip|bribe)|(?:rider|driver|courier|agent|delivery (?:boy|guy|man|person)|he) (?:was |is )?(?:very |so |really |too )?(?:rude|misbehav\\p{L}*|abusive|shouting|drunk)|misbehaved|shouted at me`),
  w(`(?:extra|zyada|jyada) (?:paise|paisa|paisay|rupaye|rupay|rupees|rs|charge)|\\d+ (?:rupaye|rupay|rs|rupees) (?:extra|zyada|jyada)|(?:dabba|box|packet|parcel|seal) (?:khula|khuli|phata|toota|tuta|tooti|gila)|(?:toota|tuta|phata|khula) hua|badtame\\p{L}*|galat (?:saman|samaan|product|item|cheez)`),
  w('(?:डिब्बा|पैकेट|पार्सल|बॉक्स|सील) (?:खुला|खुली|फटा|टूटा|टूटी|गीला)|(?:टूटा|फटा|खुला) हुआ|(?:एक्स्ट्रा|ज़्यादा|ज्यादा) पैसे|बदतमी[जज़][ी़]*|(?:गलत|ग़लत) (?:सामान|प्रोडक्ट|चीज़|चीज)'), ta('உடைஞ்ச|உடைந்த|கிழிஞ்ச|கிழிந்த|(?:பெட்டி|பார்சல்|பாக்ஸ்)\\s*திறந்|தவறான\\s*(?:பொருள்|பார்சல்)|(?:கூடுதல்|எக்ஸ்ட்ரா|அதிக)\\s*(?:பணம்|காசு)\\s*கே'),
];
/** "Let me ask my wife and tell you": not an answer yet, and any day in it is when they'll reply, not when to deliver. */
const WILL_REPLY = [
  w(`(?:i(?:'ll| will| can| shall)?|we(?:'ll| will)|let me|will|gonna|and) (?:\\p{L}+ ){0,3}?(?:tell|let|inform|update) (?:you|u)(?: know)?|get back to (?:you|u)|(?:let me|i(?:'ll| will| need to| have to)) (?:just |first )?(?:check|ask|think|discuss|confirm with|see)(?! (?:you|u|the courier) (?:on|at|tomorrow))|(?:need|give me|want) (?:some |a little |a bit of )?time(?: to (?:think|decide))?|(?:message|text|msg) (?:you|u) (?:later|back|soon)|will confirm (?:later|soon|tomorrow|in|by|once|after)`),
  w(`(?:pooch|puch|poochh|soch|dekh|check|baat) ?(?:ke|kar|kr|karke) ?(?:bata|bol)\\p{L}*|bata(?:unga|ungi|oonga|oongi|enge|ta hu|ta hoon|ti hu|ti hoon|te hai|te hain)|sochna padega|thoda (?:time|waqt|samay) (?:do|dijiye|chahiye)`),
  w('(?:पूछ|सोच|देख|चेक|बात) ?(?:कर|के|करके) ?(?:बता|बोल)[\\p{L}\\p{M}]*|बता(?:ऊँगा|ऊंगा|ऊँगी|ऊंगी|एंगे|ता हूँ|ता हूं|ती हूँ|ती हूं)|थोड़ा (?:समय|टाइम|वक़्त|वक्त)'), ta('(?:கேட்டு|யோசி|பார்த்து|அப்புறம்|பிறகு|நாளைக்கு)[\\p{L}\\p{M}]*\\s*சொல்|சொல்றேன்|சொல்கிறேன்|சொல்லுறேன்'),
  w(`(?:kettu|yosichu|yosichi|paathu|pathu|apram|aprom|apparam|apuram)\\p{L}*\\s*soll?\\p{L}*|solren|solluren|sollaren|solraen`),
];
const DELIVERY_STOP = w(`(?:stop|band) (?:the |my |this )?(?:delivery|order|parcel|shipment|courier)`);

/** "Nobody came", "no one called", "I was home all day": the customer disputes the courier's report. It is a complaint, not a no. */
const WHO_CAME = "nobody|no ?one|no (?:delivery|courier) (?:boy|guy|man|person|agent)", COURIER = "you|he|they|courier|driver|rider|delivery (?:boy|guy|man|person|agent)|your (?:boy|guy|man|agent|person|driver)";
const KOI = "koi|delivery (?:boy|wala|waala|agent)|courier(?: wala| waala)?|rider|banda";
const DISPUTED = [
  w(`(?:${WHO_CAME})\\s+(?:(?:has|have|had|even|ever|actually|really) )*(?:came|come|called|rang|visited|show(?:ed|n) up|turned up|contacted|knocked|tried)(?: (?:to )?(?:me|my (?:home|house|door|place)|here|at all))*|(?:${COURIER})\\s+(?:guys |people )?(?:never|didn'?t|did not|hasn'?t|haven'?t)\\s+(?:even |actually |ever )?(?:came|come|call(?:ed)?|rang|ring|visit(?:ed)?|show(?:ed)? up|turn(?:ed)? up|try|tried|knock(?:ed)?|contact(?:ed)?|attempt(?:ed)?)(?: (?:to )?(?:me|my (?:home|house|door|place)|here|at all))*|never (?:came|called|rang|showed up|turned up)(?: me)?|(?:never|didn'?t|did not|haven'?t|not) (?:get|got|gotten|receive|received) (?:any |a |your |even a |a single )*(?:missed |phone )?calls?|no (?:missed )?calls? (?:came|received|at all)|i was (?:(?:very much|right|there|only|at|in|my|the|sitting|waiting) )*home|fake (?:delivery )?(?:attempt|remark|update|reason)|(?:${COURIER}) (?:is |are |was )?(?:lying|lied)`),
  w(`(?:${KOI})\\s+(?:(?!baat|order)\\p{L}+ ){0,3}?(?:${NEG_HI})\\s+(?:aaya|aya|aaye|aye)|(?:${KOI})\\s+(?:\\p{L}+ ){0,2}?(?:aaya|aya|aaye|aye)\\s+(?:hi |bhi |to |toh )?(?:${NEG_HI})|(?:aaya|aya|aaye|aye) hi (?:${NEG_HI})(?: koi)?|(?:koi )?(?:call|phone|fone)\\s+(?:bhi |to |toh |hi )?(?:${NEG_HI})\\s+(?:aaya|aya|aayi|ayi|kiya|kia|mila|mili)|ghar (?:pe|par|pr|me|mein)\\s+(?:hi |to |toh )?(?:tha|thi|the)(?! (?:${NEG_HI}))|jh(?:oo|u)th?\\s+(?:bol|hai)\\p{L}*`),
  w('(?:कोई|डिलीवरी ?(?:बॉय|वाला|agent)|कूरियर(?: वाला)?)\\s+(?:(?!ऑर्डर|आर्डर|बात)\\S+\\s+){0,3}?(?:नहीं|नही)\\s+(?:आया|आए|आये)|(?:कोई|डिलीवरी ?(?:बॉय|वाला|agent)|कूरियर(?: वाला)?)\\s+(?:\\S+\\s+){0,2}?आया\\s+(?:ही |भी )?(?:नहीं|नही)|(?:कोई )?(?:कॉल|फ़ोन|फोन)\\s+(?:भी |तो |ही )?(?:नहीं|नही)\\s+(?:आया|आई|किया|की|मिला)|घर (?:पर|पे|में)\\s+(?:ही |तो )?(?:था|थी|थे)(?! (?:नहीं|नही))|झूठ'),
  ta('யாரும்\\s*(?:\\S+\\s+){0,2}?(?:வரவில்லை|வரவே\\s*இல்லை|வரல|வரலை|அழைக்கவில்லை|கூப்பிட(?:வில்லை|ல)|(?:போன்|கால்)\\s*(?:செய்யவில்லை|பண்ணல))|(?:கால்|போன்|அழைப்பு)\\s*(?:எதுவும்\\s*)?(?:வரவில்லை|வரல)|வீட்(?:டில்|டுல|ல)\\s*(?:தான்|தா)?\\s*இருந்தேன்'),
  w(`yaa?rume?\\s+(?:\\p{L}+ ){0,2}?(?:varala|varla|varalai|varave illa|varavillai|koopidala|(?:call|phone) pannala)|(?:call|phone)\\s+(?:edhuvum |yedhuvum )?(?:varala|varla|pannala|pannave illa)|veet(?:la|ula|tula|til|il)\\s*(?:dh?aa?n |thaa?n )?iru(?:ndh?|nth)(?:en|om)`),
];
/** They missed the call themselves, so the courier's report stands. */
const PHONE_OFF = w('(?:phone|mobile|cell)\\b.{0,20}(?:off|dead|silent|band|bandh)|switch(?:ed)? off|battery');

const OPT_WORD = `stop|unsubscribe|unsub|opt[- ]?out|optout`;
const MSGY = `messag\\p{L}*|msgs?|texts?|texting|sms|whats ?app|chat|contact(?:ing)?|notifications?|spam\\p{L}*|मैसेज|मेसेज|संदेश|மெசேஜ்|செய்தி`;
const OPT_OUT = [
  new RegExp(`^\\s*(?:pls|please|kindly|just|ok|okay|no|i said|bas|plz)?[\\s,]*(?:${OPT_WORD}|स्टॉप|ஸ்டாப்)(?:\\s+(?:it|this|now|please|pls|plz|everything|all|karo|kar do|kardo|pannunga|karein|करो|पண்ணு\\p{L}*|பண்ணு\\p{L}*))*[\\s.!।]*$`, 'iu'),
  new RegExp(`${L}(?:unsubscribe|opt[- ]?out|optout)${R}`, 'iu'),
  new RegExp(`${L}(?:stop|quit|cease|no more|don'?t|dont|do not|never)${R}\\s+(?:\\p{L}+\\s+){0,2}?(?:${MSGY})${R}`, 'iu'),
  new RegExp(`${L}(?:${MSGY})${R}\\s*(?:\\p{L}+\\s+){0,2}?(?:band|bandh|stop|mat|nahi chahiye|bhejna band|na bhej\\p{L}*|बंद|मत|நிறுத்து\\p{M}*\\p{L}*|vendam|venam|anuppa ?dh?ee?nga|anuppadh?inga|வேண்டாம்|அனுப்ப\\s*வேண்டாம்|அனுப்பாதீ)`, 'iu'),
  new RegExp(`${L}(?:stop|स्टॉप)${R}\\s+(?:bhejna|bhejo|sending|band|messaging|भेजना)`, 'iu'),
  new RegExp(`${L}(?:bhejna|भेजना)\\s+(?:band|bandh|बंद)${R}`, 'iu'),
  // "Stop calling me" is a STOP. "Don't call, leave it with the guard" is a note, so a bare "don't call" counts only as the whole message.
  w(`(?:stop|quit|no more)\\s+(?:\\p{L}+\\s+){0,2}?(?:call(?:s|ing)?|phoning|ringing)(?! the)|(?:don'?t|dont|do not|never)\\s+(?:ever\\s+)?(?:call|phone|ring)(?:\\s+(?:me|us|here|this number))?\\s+(?:again|any ?more|ever)`),
  w(`(?:call|phone|fone|कॉल|फ़ोन|फोन)\\s+(?:karna|करना)\\s+(?:band|bandh|बंद)|(?:dobara|phir se|aage se|दोबारा|फिर से|आगे से)\\s+(?:mujhe |मुझे )?(?:call|phone|कॉल|फ़ोन|फोन)\\s+(?:mat|na|मत|ना)`),
  new RegExp(`^\\s*(?:(?:please|pls|plz|kindly|mujhe|humko|enakku|मुझे|हमें|कृपया|प्लीज़|प्लीज|எனக்கு|தயவுசெய்து)[\\s,]+)*(?:(?:don'?t|dont|do not|never) (?:call|phone|ring)(?: me| us)?|(?:call|phone|fone|कॉल|फ़ोन|फोन) (?:mat|na|मत|ना)(?: (?:karo|karna|kar|kijiye|karein|kariye|करो|करना|कीजिए|करें|करिए))?|(?:call|phone|கால்|போன்|ஃபோன்)\\s*(?:pann?a(?:dh?|th?)(?:ee?|i)nga|panna (?:vendam|vendaam|venam)|பண்ணாதீ\\p{L}*\\p{M}*\\p{L}*|செய்யாதீ[\\p{L}\\p{M}]*|பண்ண\\s*வேண்டாம்|செய்ய\\s*வேண்டாம்))(?: (?:please|pls|plz|प्लीज़|प्लीज))?[\\s.!।]*$`, 'iu'),
];
/** "near the bus stop" is a landmark, not a legal opt-out. */
const PLACE_STOP = w('(?:bus|auto|metro|tram|train|truck|pit|one|non|last|next|first) ?-?stop|stop (?:ke|k|के) (?:paas|pas|samne|पास)|stop pakkathula');

/** The message without the complaint and its own time words: "kal koi nahi aaya" is about yesterday, and "home all day" isn't a slot. */
const aroundDispute = DISPUTED.map((r) => new RegExp(`(?:${L}(?:kal|aaj|yesterday|today|nethu|naethu|कल|आज|நேற்று|இன்று)${R}\\s+(?:(?:to|toh|bhi|तो|भी) )?)?${r.source}(?:\\s+(?:all|the whole|whole|the entire|entire) day|\\s+(?:yesterday|today))?`, 'giu'));
export function splitDispute(raw: string): { disputed: boolean; rest: string } {
  const t = raw.normalize('NFC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (PHONE_OFF.test(t) || !any(t, ...DISPUTED)) return { disputed: false, rest: raw };
  return { disputed: true, rest: aroundDispute.reduce((x, r) => x.replace(r, ' '), t).trim() };
}

export function detectIntents(raw: string): Set<Intent> {
  const full = normaliseSpoken(raw).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  const out = new Set<Intent>();
  // "koi nahi aaya" holds a "nahi" and "call nahi aaya" a "call": take the complaint out before reading the rest.
  const { disputed, rest } = splitDispute(full), t = disputed ? rest : full;
  if (disputed) out.add('attempt_disputed');
  const add = (i: Intent, ...res: RegExp[]) => { if (any(t, ...res)) out.add(i); };

  if (any(t, ...OPT_OUT) && !(PLACE_STOP.test(t) && !/^\s*stop[\s.!]*$/i.test(t)) && !DELIVERY_STOP.test(t)) out.add('opt_out');
  add('abuse', ...ABUSE);
  add('refund', ...REFUND);
  add('discount', ...DISCOUNT);
  add('not_ordered', ...NOT_ORDERED);
  add('family_ordered', ...FAMILY);
  if (out.has('family_ordered') && out.has('not_ordered') && !w('but|lekin|par|मगर|लेकिन|ஆனால்').test(t)) out.delete('family_ordered');
  if (any(t, ...NOT_CANCEL)) out.add('keep_order');
  else {
    // "subah nahi chahiye" rejects a time, not the parcel; "paisa wapas" is a refund.
    // "Main kal wapas aaunga" is the customer coming home, not the parcel going back.
    const c = t.replace(/(?<![\p{L}\p{M}])(?:wapas|wapis|vapas|वापस) (?:aa|aau|aun|laut|lot|पहुँच|पहुंच|आ|लौट)[\p{L}\p{M}]*/giu, ' ').replace(new RegExp(`${L}(?:${TIMEY})\\s+(?:ko |mein |me |में |को )?(?:${NEG_HI}) (?:chahiye|chaiye|चाहिए|bhej\\p{L}*|aana|भेज[\\p{L}\\p{M}]*)`, 'giu'), ' ')
      .replace(/(?:காலை|மதியம்|மாலை|இரவு|இன்று|இன்னைக்கு|நாளை)[\p{L}\p{M}]*\s*வேண்டாம்|(?<![\p{L}])(?:kaalai|kalai|madhiyam|maalai|malai|naalai|nalai|inniku|evening|morning|afternoon)\p{L}* (?:vendam|vendaam|venam|venaam)(?![\p{L}])/giu, ' ')
      .replace(new RegExp(REFUND[0]!.source, 'giu'), ' ').replace(new RegExp(REFUND[1]!.source, 'giu'), ' ').replace(new RegExp(REFUND[2]!.source, 'giu'), ' ')
      .replace(new RegExp(`${L}(?:online|link|discount|landmark)\\s+(?:\\p{L}+\\s+)?(?:nahi chahiye|vendam|venam|नहीं चाहिए|வேண்டாம்)`, 'giu'), ' ')
      .replace(/(?:don'?t|do not) (?:want|need)(?: \p{L}+)? (?:online|discount|link|any discount|(?:a )?refund|messages?|calls?|(?:it )?(?:in the )?(?:morning|afternoon|evening|today|tomorrow))/giu, ' ');
    if (any(c, ...CANCEL) || DELIVERY_STOP.test(t)) out.add('cancel');
  }
  add('already_received', ...RECEIVED); add('already_paid', ...PAID); add('wrong_number', ...WRONG_NO);
  add('no_cash', ...NO_CASH); if (!out.has('no_cash')) add('pay_cash', ...PAY_CASH);
  if (any(t, ...PREPAID) && !w(`(?:${NEG_HI}) online|online (?:payment |pay )?(?:${NEG_HI})|(?:can'?t|cannot|don'?t want to|won'?t) pay online|online (?:vendam|venam)`).test(t)) out.add('prepaid');
  add('address_wrong', ...ADDR_WRONG);
  if (!out.has('address_wrong')) add('address_ok', ...ADDR_OK);
  add('no_landmark', ...NO_LANDMARK);
  add('human', ...HUMAN);
  add('complaint', ...COMPLAINT); add('will_reply', ...WILL_REPLY);
  // "Wait, make it morning" is an answer; "wait" alone is not.
  if (UNDECIDED.test(t)) { const d = parseWhen(t, '2026-01-01'); if (!d.date && !d.part && !d.alternatives) out.add('will_reply'); }
  add('order_info', ...ORDER_INFO); add('who_are_you', ...WHO); add('when_status', ...STATUS);
  add('off_topic', ...OFF_TOPIC); add('greeting', ...GREETING); add('thanks', ...THANKS);
  if (!out.has('cancel') && !out.has('opt_out')) add('wants_it', ...WANTS);

  if (t.replace(NO_CHANGE, '') !== t) { out.add('affirm'); out.delete('no_landmark'); return out; }
  // "sahi nahi hai", "not correct", "that's not right": a no that contains a yes.
  const negYes = w(`(?:sahi|theek|thik|correct|right|ok|okay|सही|ठीक) (?:${NEG_HI}|illa|illai)|not (?:correct|right|ok|okay|fine)|(?:${NEG_HI}|नहीं) (?:sahi|theek|thik|सही|ठीक)|incorrect`).test(t) || /சரி\s*(?:இல்லை|இல்ல|கிடையாது)/u.test(t);
  if (negYes) out.add('deny');
  else { add('affirm', ...AFFIRM); add('deny', ...DENY); }
  return out;
}
/** Only the money rules, for checking thousands of sent messages at once. */
export const mentionsMoneyOff = (raw: string): boolean => any(normaliseSpoken(raw).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim(), ...DISCOUNT, ...REFUND);
/** Yes/no with nothing else worth reading; safe to act on without a model call. */
export const isBareReply = (t: string) => (t.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).length <= 4;
