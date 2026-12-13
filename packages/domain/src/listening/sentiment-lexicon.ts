/**
 * Sentiment lexicon for listening mentions: Arabic (MSA + Levantine, Gulf, Egyptian dialects)
 * and English. Entries are '|'-separated; multi-word entries are phrases. Everything is
 * normalized (diacritics, alef/ya/ta-marbuta forms, elongation) when the lexicon is compiled,
 * so entries can be written naturally.
 */

const list = (s: string) =>
  s
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean);

export type LexiconGroup = { weight: number; words: string[] };

/** Polar words and phrases by weight (−3 … +3). */
export const POLAR_GROUPS: LexiconGroup[] = [
  {
    weight: 3,
    words: list(
      ' ممتاز | رائع | مذهل | خرافي | اسطوري | مبهر | روعة | تحفة | يجنن | تجنن | بيجنن | مثالي | فاخر | خيال | عظيم | الاحلى | الافضل | اروع | اجمل | انصح بشدة | اوصي بشدة | انصحكم | هايل | جامد | يهبل | فنان | ابداع | مبدع | قمة | رهيب | جبار | ولا غلطة | ما في احسن | ' +
        ' excellent | amazing | awesome | fantastic | outstanding | perfect | superb | brilliant | incredible | flawless | exceptional | phenomenal | best | love | loved | loving | adore | highly recommend | 10/10 | five stars | 5 stars | wonderful | magnificent | stunning | gorgeous | marvelous | top notch | love it | must buy | must have ',
    ),
  },
  {
    weight: 2,
    words: list(
      ' جميل | جميلة | جيد | جيدة | حلو | حلوة | حلوين | ممتع | مفيد | مريح | انيق | انيقة | راقي | راقية | مميز | مميزة | متميز | ناجح | موفق | سريع | دقيق | محترف | احترافي | نظيف | لذيذ | شهي | طازج | فخم | منيح | كويس | كويسة | زين | وايد زين | حيل زين | ممنون | شكرا جزيلا | شكرا لكم | الف شكر | مشكور | متشكر | يعطيك العافية | الله يعطيك العافية | يعطيكم العافية | يسلمو | يسلم ايديك | تسلم ايدك | ما قصرت | ما قصرتوا | ما قصرتم | جزاك الله خير | جزاكم الله خير | بارك الله فيك | بارك الله فيكم | الله يبارك | اعجبني | عجبني | عجبتني | اعجبتني | احببت | حبيت | حبيته | حبيتها | احب | بحب | عاشق | عاشقة | اعشق | يستاهل | يستحق | انصح | ننصح | راضي | راضية | سعيد | سعيدة | مبسوط | مبسوطة | مرتب | مرتبة | شيك | واو | افضل | احسن | احلى | ' +
        ' good | great | nice | lovely | happy | pleased | satisfied | impressed | recommend | recommended | fast | quick | friendly | helpful | professional | clean | fresh | delicious | tasty | beautiful | cute | smooth | reliable | affordable | worth | worthwhile | enjoy | enjoyed | thanks | thank you | thankful | grateful | appreciate | appreciated | well done | good job | great job | solid | quality | stylish | comfortable | elegant | favorite | favourite | glad | cool | neat | handy | sweet | bravo | congrats | congratulations | works well | value for money | on time | fast delivery | well packed | wow | fan | happy with | satisfied with ',
    ),
  },
  {
    weight: 1,
    words: list(
      ' لا باس | لا باس به | ماشي الحال | مقبول | معقول | طيب | تمام | ماشاالله | ما شاء الله | ماشالله | الحمدلله | ان شاء الله | بخير | ' +
        ' like | liked | ok | okay | fine | decent | acceptable | alright | fair | easy | helpful | interesting | not bad | cant complain | no complaints ',
    ),
  },
  {
    weight: -1,
    words: list(
      ' غالي | استرجاع | استرداد | ارجاع | متوسط | عادي جدا | ' +
        ' meh | mediocre | pricey | so so | average | cheap quality | refund | return | returned | cancel | cancelled | canceled | sorry | unfortunately | confusing | boring | tired ',
    ),
  },
  {
    weight: -2,
    words: list(
      ' مزعج | غاضب | غضب | محبط | احباط | مخيب | مخيبة | استياء | مستاء | مستائة | زعلان | زعلانة | حزين | حزينة | شكوى | اشتكي | اشتكيت | شكاية | مشكلة | مشاكل | عطل | معطوب | مكسور | تالف | تالفة | متاخر | تاخير | تاخر | تاخرت | بطيء | بطيئة | بطي | ضعيف | ضعيفة | مضيعة | ضياع | ضايع | ضايعة | كذب | كاذب | كذاب | مخادع | تضليل | مضلل | مبالغ | استغلال | مستغلين | تعبان | سوء | اسوء | مهمل | اهمال | تجاهل | تجاهلوني | ما رد | ما ردوا | لا يردون | ما وصل | لم يصل | لم يصلني | ما وصلني | ما استلمت | لم استلم | خسارة | خسرت | ناقص | ناقصة | غلط | غلطة | خاطئ | خاطئة | ما يستاهل | ما يستحق | ممل | مملة | سخيفة | قليل الادب | قلة ادب | وقح | وقاحة | مستفز | استفزاز | يقرف | تفو | رديء | رديئة | تعيس | تعيسة | بعيد عن الصورة | مختلف عن الصورة | مو مطابق | غير مطابق | ' +
        " bad | poor | disappointing | disappointed | disappointment | unhappy | angry | annoyed | annoying | frustrating | frustrated | slow | late | delayed | delay | broken | damaged | defective | faulty | missing | wrong | incorrect | expensive | overpriced | rude | unprofessional | ignored | ignoring | complaint | complain | complained | problem | problems | issue | issues | never received | not received | lost | waste | wasted | fail | failed | failure | fails | dirty | uncomfortable | sad | regret | regretted | worse | lacking | rubbish | stale | spoiled | rotten | not as described | not working | stopped working | never arrived | not arrived | didnt arrive | did not arrive | didn't arrive ",
    ),
  },
  {
    weight: -3,
    words: list(
      ' سيء | سيئة | سيئ | فظيع | فظيعة | مروع | كارثة | كارثي | كارثية | اسوا | اسواء | الاسوا | احتيال | نصب | نصاب | نصابين | محتال | حرامي | حرامية | سرقة | سرقوني | غشاشين | غش | مقرف | قرف | مقزز | زبالة | زفت | خرا | وحش | وحشة | بشع | بشعة | حقير | تافه | سخيف | فاشل | فشل | خيبة | ندمت | اندم | ندم | حسبي الله | حسبنا الله ونعم الوكيل | عيب عليكم | لا انصح | ما انصح | ما انصحكم | لا انصحكم | ابتعدوا | ابتعد | حذار | اكره | كره | كرهت | معفن | خايس | غثيث | مصخرة | هباب | بايظ | باظ | خربان | خربانة | الله لا يعطيكم العافية | خسارة الفلوس | ضياع وقت | ضياع فلوس | ' +
        ' terrible | awful | horrible | worst | scam | scammer | fraud | fake | rip off | ripoff | ripped off | garbage | trash | useless | worthless | disgusting | pathetic | hate | hated | hating | disaster | nightmare | unacceptable | never again | waste of money | waste of time | do not buy | dont buy | avoid | stolen | liar | lies | shame | sucks | crap | junk | appalling | dreadful | atrocious | furious | rip-off | worst ever ',
    ),
  },
];

/** Entries that keep their meaning even right after a negator ("ما قصرت" = praise). */
export const FIXED_PHRASES: string[] = list(
  ' ما قصرت | ما قصرتوا | ما قصرتم | ما في احسن | ولا غلطة | لا باس | لا باس به | cant complain | no complaints | not bad | لا انصح | ما انصح | ما انصحكم | لا انصحكم | ما يستاهل | ما يستحق | never again | do not buy | dont buy | ما وصل | لم يصل | لم يصلني | ما وصلني | ما استلمت | لم استلم | ما رد | ما ردوا | لا يردون | الله لا يعطيكم العافية | حسبي الله | حسبنا الله ونعم الوكيل | not as described | not working | never received | not received | never arrived | not arrived | didnt arrive | did not arrive | stopped working | غير مطابق | مو مطابق | مختلف عن الصورة | بعيد عن الصورة ',
);

/** Negators (word-level). Attached forms (ماعجبني, معجبنيش) are handled in code. */
export const NEGATORS: string[] = list(
  ' لا | ما | مش | مو | موب | مب | ماهو | ماهي | ماني | مانا | ماله | ليس | ليست | ليسوا | لست | لم | لن | غير | بدون | بلا | ولا | مفيش | مافي | ما في | مو ب | مب ب | ' +
    " not | no | never | none | nobody | nothing | neither | nor | without | hardly | barely | cannot | cant | cannot | dont | doesnt | didnt | isnt | arent | wasnt | werent | wont | wouldnt | shouldnt | couldnt | havent | hasnt | hadnt | aint | isn't | aren't | wasn't | weren't | don't | doesn't | didn't | won't | wouldn't | shouldn't | couldn't | haven't | hasn't | hadn't | ain't | can't ",
);

/** Words that end a negation scope (contrast). */
export const CONTRAST: string[] = list(
  ' لكن | ولكن | لاكن | بس | الا ان | غير ان | but | however | although | though | yet ',
);

export const BOOSTERS: string[] = list(
  ' جدا | كتير | كثير | وايد | حيل | اوي | قوي | مره | بزاف | للغايه | تماما | فعلا | حقا | اكثر | اشد | ' +
    ' very | really | so | extremely | absolutely | totally | super | incredibly | highly | truly | insanely | damn | such | beyond | too | quite | pretty ',
);

export const DIMINISHERS: string[] = list(
  ' شوي | شويه | قليلا | نوعا | نوعا ما | بعض | احيانا | شبه | ' +
    ' little | bit | slightly | somewhat | kinda | sort of | a bit | kind of | fairly | mostly ',
);

/** Emoji weights (variation selector FE0F is stripped before lookup). */
export const EMOJI_WEIGHTS: Record<string, number> = {
  '😍': 2,
  '🥰': 2,
  '😘': 1,
  '🤩': 2,
  '❤': 1.5,
  '💖': 1.5,
  '💕': 1.5,
  '💗': 1.5,
  '💝': 1.5,
  '💙': 1,
  '💚': 1,
  '💛': 1,
  '🧡': 1,
  '💜': 1,
  '🖤': 0.5,
  '😊': 1,
  '😁': 1,
  '😄': 1,
  '😃': 1,
  '🙂': 0.5,
  '😉': 0.5,
  '😎': 1,
  '👍': 1.5,
  '👏': 1.5,
  '🙌': 1.5,
  '💯': 1.5,
  '🔥': 1.5,
  '✨': 0.5,
  '🌟': 1,
  '⭐': 0.5,
  '🎉': 1,
  '👌': 1,
  '💪': 0.5,
  '🙏': 0.5,
  '🌹': 0.5,
  '😂': 0.3,
  '🤣': 0.3,
  '🥳': 1,
  '😻': 1.5,
  '🏆': 1,
  '✅': 0.5,
  '💐': 0.5,
  '😡': -2,
  '🤬': -2.5,
  '😠': -2,
  '👎': -1.5,
  '💔': -1.5,
  '😢': -1,
  '😭': -0.8,
  '😞': -1.5,
  '😔': -1,
  '🤮': -2.5,
  '🤢': -2,
  '😤': -1.5,
  '😒': -1,
  '🙄': -1,
  '😩': -1,
  '😫': -1,
  '🤡': -1.5,
  '😱': -0.5,
  '⚠': -0.5,
  '🚫': -1,
  '❌': -1,
  '💩': -2,
  '🖕': -2.5,
  '😑': -0.5,
  '😕': -1,
  '🙁': -1,
  '☹': -1,
  '😖': -1,
  '😣': -1,
  '👿': -2,
};

/** Emoji that on their own signal sarcasm / disdain. */
export const SARCASM_EMOJI = ['🙄', '😒', '🤡'];

/** Plain-text sarcasm cues (normalized at compile time). */
export const SARCASM_PHRASES: string[] = list(
  ' yeah right | oh great | oh wow | thanks a lot | thanks for nothing | as if | yeah sure | wow just wow | so much for | real great | great job guys | /s | شكرا على لا شيء | شكرا ع لا شي | برافو عليكم | يا سلام عليكم | طبعا طبعا | اكيد اكيد | ايوه اكيد | ما شاء الله عليكم على التاخير ',
);

/** Terms that mark a mention as a complaint even without negative lexicon hits. */
export const COMPLAINT_TERMS: string[] = list(
  ' مشكلة | مشاكل | شكوى | شكاية | اشتكي | تاخير | متاخر | تاخر | لم يصل | ما وصل | ما وصلني | لم يصلني | مكسور | معطوب | تالف | خربان | بايظ | استرجاع | استرداد | ارجاع | غلط | خاطئ | ناقص | ما رد | ما ردوا | لا يردون | نصب | نصاب | احتيال | ' +
    ' problem | problems | issue | issues | complaint | complain | complained | refund | return | broken | damaged | defective | faulty | missing | wrong | late | delayed | delay | scam | fraud | never received | not received | not working | stopped working | not as described | cancel | cancelled | canceled ',
);

export const QUESTION_WORDS: string[] = list(
  ' هل | كم | كيف | وين | فين | اين | ليش | لماذا | لما | متى | شو | ايش | ايه | اي | ماذا | بكم | بكام | قديش | شنو | شلون | وش | ليه | ازاي | امتى | ' +
    ' how | what | where | when | why | who | which | does | do | is | are | can | could | will | would | should | how much | how many ',
);
