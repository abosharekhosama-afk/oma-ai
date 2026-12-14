import type { PlanWorkRequestDraft } from '../strategy/plan-work-requests';
import type { Track } from './states';

/** Strategy plan lines always get a calendar draft (publishing approval is still separate). */
export function shouldCreatePlanContentDraft(_draft: PlanWorkRequestDraft): boolean {
  return true;
}

export function planDraftTrack(draft: PlanWorkRequestDraft): Track {
  return draft.track === 'paid' ? 'PAID' : 'ORGANIC';
}

/**
 * Distinct creative angles for a pillar's extra calendar slots, so slot posts are not identical
 * copies of the brief's key message (they start with an empty caption, ready to generate).
 */
export const PLAN_SLOT_ANGLES = [
  { key: 'spotlight', en: 'Spotlight', ar: 'تسليط الضوء' },
  { key: 'how_to', en: 'How-to / tip', ar: 'نصيحة / طريقة استخدام' },
  { key: 'social_proof', en: 'Social proof / review', ar: 'تجربة عميل / مراجعة' },
  { key: 'behind_the_scenes', en: 'Behind the scenes', ar: 'من خلف الكواليس' },
  { key: 'faq', en: 'Question / FAQ', ar: 'سؤال شائع' },
  { key: 'offer', en: 'Offer / call to action', ar: 'عرض / دعوة لاتخاذ إجراء' },
] as const;

export type PlanSlotAngle = (typeof PLAN_SLOT_ANGLES)[number];

/** Angle for the n-th extra slot (0-based), rotating; the anchor post keeps the spotlight. */
export function planSlotAngle(slotIndex: number): PlanSlotAngle {
  const n = PLAN_SLOT_ANGLES.length;
  const i = (((Math.floor(slotIndex) + 1) % n) + n) % n;
  return PLAN_SLOT_ANGLES[i]!;
}

/** Title/caption for an extra slot: differentiated title + proposed caption, marked needs-writing. */
export function planSlotContentText(
  draft: Pick<PlanWorkRequestDraft, 'title'> & Partial<Pick<PlanWorkRequestDraft, 'brief'>>,
  slotIndex: number,
): {
  titleEn: string;
  titleAr: string;
  captionEn: string | null;
  captionAr: string | null;
  angle: PlanSlotAngle;
} {
  const angle = planSlotAngle(slotIndex);
  return {
    titleEn: (draft.title.en + ' · ' + angle.en).slice(0, 300),
    titleAr: (draft.title.ar + ' · ' + angle.ar).slice(0, 300),
    // Proposed caption (key message + angle) so no slot draft is empty;
    // the needs-writing label still marks it for a human pass (OMA-006).
    captionEn: draft.brief?.keyMessage.en
      ? `${draft.brief.keyMessage.en} (${angle.en})`.slice(0, 2000)
      : null,
    captionAr: draft.brief?.keyMessage.ar
      ? `${draft.brief.keyMessage.ar} (${angle.ar})`.slice(0, 2000)
      : null,
    angle,
  };
}
