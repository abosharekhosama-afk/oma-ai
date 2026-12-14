import { describe, expect, it } from 'vitest';
import {
  AB_MIN_MARGIN,
  AB_UNPUBLISHED_EXPIRY_DAYS,
  abHookGuidance,
  abResultForStats,
  abScheduleConflict,
  decideAbWinner,
  normalizeAbLabel,
  pickDistinctHookVariants,
  planAbHooks,
  planVariantB,
} from './ab-variants';
import { computeHookStats, type TaggedScoredPost } from '../analytics/hook-stats';

const DAY = 86_400_000;
const t0 = new Date('2026-12-01T10:00:00Z');

describe('planVariantB', () => {
  it('same platform → one week later', () => {
    const p = planVariantB({ baseChannel: 'instagram', baseAt: t0 });
    expect(p.mode).toBe('WEEK_APART');
    expect(p.plannedAt?.getTime()).toBe(t0.getTime() + 7 * DAY);
    expect(p.channel).toBe('instagram');
  });
  it('other platform → same time', () => {
    const p = planVariantB({ baseChannel: 'instagram', baseAt: t0, otherChannel: 'TikTok' });
    expect(p).toMatchObject({ mode: 'OTHER_CHANNEL', channel: 'TikTok' });
    expect(p.plannedAt?.getTime()).toBe(t0.getTime());
  });
  it('choosing the same platform again stays week-apart; no plan date stays null', () => {
    expect(planVariantB({ baseChannel: 'x', baseAt: null, otherChannel: 'X' })).toMatchObject({
      mode: 'WEEK_APART',
      plannedAt: null,
    });
  });
});

describe('abScheduleConflict', () => {
  const sib = { id: 'b', channel: 'instagram', socialPageIds: ['p1'], at: t0 };
  it('blocks the same account within 24h', () => {
    const r = abScheduleConflict([sib], {
      id: 'a',
      channel: 'instagram',
      socialPageIds: ['p1'],
      at: new Date(t0.getTime() + 3_600_000),
    });
    expect(r).toEqual({ conflict: true, withId: 'b' });
  });
  it('allows a week apart, another account, or another platform', () => {
    const base = { id: 'a', channel: 'instagram', socialPageIds: ['p1'] };
    expect(
      abScheduleConflict([sib], { ...base, at: new Date(t0.getTime() + 7 * DAY) }).conflict,
    ).toBe(false);
    expect(abScheduleConflict([sib], { ...base, socialPageIds: ['p2'], at: t0 }).conflict).toBe(
      false,
    );
    expect(
      abScheduleConflict([sib], { ...base, channel: 'tiktok', socialPageIds: [], at: t0 }).conflict,
    ).toBe(false);
  });
  it('falls back to the platform when accounts are not chosen yet', () => {
    const r = abScheduleConflict([{ ...sib, socialPageIds: [] }], {
      id: 'a',
      channel: 'Instagram',
      socialPageIds: [],
      at: t0,
    });
    expect(r.conflict).toBe(true);
  });
  it('ignores unscheduled candidates', () => {
    expect(
      abScheduleConflict([sib], { id: 'a', channel: 'instagram', socialPageIds: ['p1'], at: null })
        .conflict,
    ).toBe(false);
  });
});

describe('decideAbWinner', () => {
  const createdAt = new Date('2026-12-01T00:00:00Z');
  const v = (label: 'A' | 'B', score: number | null, hook = 'QUESTION') => ({
    contentId: 'c' + label,
    label,
    hookType: hook,
    channel: 'instagram',
    publishedAt: new Date('2026-12-02T00:00:00Z'),
    score,
  });
  const now = new Date('2026-12-20T00:00:00Z');

  it('picks the higher D7 score', () => {
    expect(
      decideAbWinner([v('A', 120), v('B', 100, 'STATISTIC')], { now, createdAt }),
    ).toMatchObject({
      status: 'DECIDED',
      winnerLabel: 'A',
      winnerContentId: 'cA',
      margin: 20,
    });
  });
  it('is a tie inside the margin', () => {
    const r = decideAbWinner([v('A', 100 + AB_MIN_MARGIN - 1), v('B', 100)], { now, createdAt });
    expect(r.status).toBe('TIE');
    expect(r.winnerLabel).toBeNull();
  });
  it('stays running while a variant is still inside its D7 window', () => {
    const early = new Date('2026-12-05T00:00:00Z');
    expect(decideAbWinner([v('A', 120), v('B', null)], { now: early, createdAt }).status).toBe(
      'RUNNING',
    );
  });
  it('times out to NO_DATA when a variant never got a score', () => {
    expect(decideAbWinner([v('A', 120), v('B', null)], { now, createdAt }).status).toBe('NO_DATA');
    const unpublished = { ...v('B', null), publishedAt: null };
    const late = new Date(createdAt.getTime() + (AB_UNPUBLISHED_EXPIRY_DAYS + 1) * DAY);
    expect(decideAbWinner([v('A', 120), unpublished], { now: late, createdAt }).status).toBe(
      'NO_DATA',
    );
  });
  it('needs two variants', () => {
    expect(decideAbWinner([v('A', 120)], { now, createdAt }).status).toBe('NO_DATA');
  });
});

describe('A/B feeds hook stats', () => {
  it('only decided groups produce a stats row', () => {
    const variants = [
      {
        contentId: 'a',
        label: 'A' as const,
        hookType: 'QUESTION',
        channel: 'Instagram',
        publishedAt: null,
        score: 130,
      },
      {
        contentId: 'b',
        label: 'B' as const,
        hookType: 'STATISTIC',
        channel: 'instagram',
        publishedAt: null,
        score: 90,
      },
    ];
    const decided = {
      status: 'DECIDED' as const,
      winnerContentId: 'a',
      winnerLabel: 'A' as const,
      margin: 40,
    };
    expect(abResultForStats(variants, decided)).toEqual({
      winnerHook: 'QUESTION',
      loserHook: 'STATISTIC',
      platform: 'instagram',
    });
    expect(abResultForStats(variants, { ...decided, status: 'TIE' as const })).toBeNull();
  });
});

describe('hook plan', () => {
  it('uses the best measured hook for A and the best different one for B', () => {
    const posts = [
      ...Array.from({ length: 3 }, () => ({
        channel: 'instagram',
        hookType: 'PROBLEM',
        ctaType: 'NONE',
        score: 125,
      })),
      ...Array.from({ length: 3 }, () => ({
        channel: 'instagram',
        hookType: 'OFFER',
        ctaType: 'NONE',
        score: 110,
      })),
    ] as unknown as TaggedScoredPost[];
    expect(planAbHooks(computeHookStats(posts), 'instagram')).toEqual(['PROBLEM', 'OFFER']);
  });
  it('defaults to a question vs a bold claim with no data', () => {
    expect(planAbHooks(null, 'instagram')).toEqual(['QUESTION', 'BOLD_CLAIM']);
  });
  it('guidance pins one hook per variant', () => {
    const g = abHookGuidance('QUESTION', 'STATISTIC');
    expect(g).toContain('Variant 1');
    expect(g).toContain('question hook');
    expect(g).toContain('statistic');
  });
  it('picks two variants with different hooks when possible', () => {
    const vs = [
      { hookType: 'QUESTION', text: '1' },
      { hookType: 'QUESTION', text: '2' },
      { hookType: 'OFFER', text: '3' },
    ];
    expect(pickDistinctHookVariants(vs)?.map((x) => x.text)).toEqual(['1', '3']);
    expect(pickDistinctHookVariants(vs.slice(0, 2))?.map((x) => x.text)).toEqual(['1', '2']);
    expect(pickDistinctHookVariants(vs.slice(0, 1))).toBeNull();
  });
  it('normalizes labels', () => {
    expect(normalizeAbLabel(' b ')).toBe('B');
    expect(normalizeAbLabel('c')).toBeNull();
  });
});
