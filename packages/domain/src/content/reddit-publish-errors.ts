/**
 * Bilingual copy for Reddit submit errors (json.errors codes and HTTP failures). The adapter
 * formats errors as `reddit [CODE]: message`. Browser-safe (no Node imports).
 */
export const REDDIT_PUBLISH_ERROR_COPY: Record<string, { en: string; ar: string }> = {
  SUBMIT_VALIDATION_FLAIR_REQUIRED: {
    en: 'This subreddit requires post flair. Pick a flair in the Reddit options of the post, then publish again.',
    ar: 'هذا المجتمع (subreddit) يشترط اختيار وسم (flair) للمنشور. اختر وسمًا من خيارات Reddit في المنشور ثم أعد النشر.',
  },
  RATELIMIT: {
    en: 'Reddit is rate-limiting this account (new or low-karma accounts must wait between posts). OMA will retry automatically.',
    ar: 'يحدّ Reddit من عدد منشورات هذا الحساب (الحسابات الجديدة أو قليلة الكارما يجب أن تنتظر بين المنشورات). سيعيد OMA المحاولة تلقائيًا.',
  },
  SUBREDDIT_NOEXIST: {
    en: 'That subreddit does not exist. Check the name in the Reddit options.',
    ar: 'هذا المجتمع غير موجود. تحقق من الاسم في خيارات Reddit.',
  },
  SUBREDDIT_NOTALLOWED: {
    en: 'This account is not allowed to post in that subreddit (private, restricted or banned).',
    ar: 'هذا الحساب غير مسموح له بالنشر في هذا المجتمع (خاص أو مقيّد أو محظور).',
  },
  SUBREDDIT_REQUIRED: {
    en: 'Choose a subreddit (or your profile) in the Reddit options.',
    ar: 'اختر مجتمعًا (subreddit) أو ملفك الشخصي من خيارات Reddit.',
  },
  BAD_SR_NAME: {
    en: 'The subreddit name is invalid. Use the name without r/ (for example: marketing).',
    ar: 'اسم المجتمع غير صالح. اكتب الاسم بدون r/ (مثلًا: marketing).',
  },
  NO_SELFS: {
    en: 'This subreddit does not allow text posts. Post a link or image instead.',
    ar: 'هذا المجتمع لا يسمح بالمنشورات النصية. انشر رابطًا أو صورة بدلًا من ذلك.',
  },
  NO_LINKS: {
    en: 'This subreddit does not allow link posts. Post text instead.',
    ar: 'هذا المجتمع لا يسمح بمنشورات الروابط. انشر نصًا بدلًا من ذلك.',
  },
  NO_IMAGES: {
    en: 'This subreddit does not allow image posts.',
    ar: 'هذا المجتمع لا يسمح بمنشورات الصور.',
  },
  NO_TITLE: {
    en: 'Reddit posts need a title. Add one in the Reddit options or as the first line of the caption.',
    ar: 'منشورات Reddit تحتاج عنوانًا. أضفه في خيارات Reddit أو اجعله السطر الأول من النص.',
  },
  TOO_LONG: {
    en: 'The title or text is too long for Reddit (title max 300 characters).',
    ar: 'العنوان أو النص أطول من المسموح في Reddit (العنوان 300 حرف كحد أقصى).',
  },
  TOO_SHORT: {
    en: 'The title is shorter than this subreddit allows.',
    ar: 'العنوان أقصر من الحد الذي يسمح به هذا المجتمع.',
  },
  ALREADY_SUB: {
    en: 'This link was already posted in that subreddit.',
    ar: 'هذا الرابط منشور مسبقًا في هذا المجتمع.',
  },
  BAD_URL: {
    en: 'The link URL is not valid.',
    ar: 'رابط المنشور غير صالح.',
  },
  USER_REQUIRED: {
    en: 'Reddit session expired. Reconnect the Reddit account.',
    ar: 'انتهت جلسة Reddit. أعد ربط حساب Reddit.',
  },
  INVALID_GRANT: {
    en: 'Reddit access was revoked or expired. Reconnect the Reddit account.',
    ar: 'تم إلغاء وصول Reddit أو انتهت صلاحيته. أعد ربط حساب Reddit.',
  },
  VIDEO_UNSUPPORTED: {
    en: 'Reddit video posts are not supported yet. Publish an image, link or text post.',
    ar: 'منشورات الفيديو على Reddit غير مدعومة بعد. انشر صورة أو رابطًا أو نصًا.',
  },
  MEDIA_TYPE: {
    en: 'Reddit image posts accept JPEG, PNG, GIF or WebP.',
    ar: 'منشورات الصور في Reddit تقبل JPEG أو PNG أو GIF أو WebP.',
  },
  MEDIA_UPLOAD: {
    en: 'Uploading the image to Reddit failed. OMA will retry.',
    ar: 'فشل رفع الصورة إلى Reddit. سيعيد OMA المحاولة.',
  },
  SPAM: {
    en: 'Reddit flagged this post as spam. Check the subreddit rules and the account’s karma.',
    ar: 'صنّف Reddit هذا المنشور كرسائل مزعجة. راجع قواعد المجتمع وكارما الحساب.',
  },
};

/** Specific copy for a `reddit [CODE]` error, or null. */
export function redditPublishErrorCopy(
  raw: string | null | undefined,
  locale: 'en' | 'ar' = 'en',
): string | null {
  const code = /reddit\s*\[([A-Za-z0-9_]+)\]/i.exec(raw ?? '')?.[1]?.toUpperCase();
  if (!code) return null;
  const copy = REDDIT_PUBLISH_ERROR_COPY[code];
  return copy ? copy[locale] : null;
}
