import { describe, expect, it } from 'vitest';
import {
  HOOK_CLOSE,
  HOOK_OPEN,
  HOOK_WINNER_MIN_POSTS,
  computeHookStats,
  evidenceHooks,
  evidenceHooksText,
  hookGuidanceText,
  isWinner,
  type TaggedScoredPost,
} from './hook-stats';

const post = (
  channel: string,
  hookType: string | null,
  ctaType: string | null,
  score: number | null,
): TaggedScoredPost => ({ channel, hookType, ctaType, score }) as unknown as TaggedScoredPost;

const many = (n: number, channel: string, hook: string, cta: string, score: number) =>
  Array.from({ length: n }, () => post(channel, hook, cta, score));

describe('computeHookStats', () => {
  const posts = [
    ...many(4, 'instagram', 'QUESTION', 'DM', 130),
    ...many(3, 'instagram', 'STATISTIC', 'BUY', 50),
    ...many(3, 'tiktok', 'BOLD_CLAIM', 'NONE', 120),
    ...many(2, 'tiktok', 'QUESTION', 'DM', 80),
    post('instagram', 'OTHER', 'NONE', 200),
    post('instagram', 'QUESTION', 'DM', null),
  ];
  const stats = computeHookStats(posts);

  it('counts tagged and scored posts', () => {
    expect(stats.taggedPosts).toBe(posts.length);
    expect(stats.scoredPosts).toBe(posts.length - 1);
  });

  it('ranks hook types per platform by average D7 score', () => {
    const ig = stats.platforms.find((p) => p.platform === 'instagram')!;
    expect(ig.hooks[0]).toMatchObject({ key: 'OTHER' }); // highest raw score…
    expect(ig.bestHook?.key).toBe('QUESTION'); // …but "other" is never a recommendation
    expect(ig.bestHook?.avgScore).toBe(130);
    const tt = stats.platforms.find((p) => p.platform === 'tiktok')!;
    expect(tt.bestHook?.key).toBe('BOLD_CLAIM');
  });

  it('never recommends "no CTA" and needs enough posts', () => {
    const tt = stats.platforms.find((p) => p.platform === 'tiktok')!;
    expect(tt.bestCta).toBeNull(); // NONE excluded, DM scores below typical
    const ig = stats.platforms.find((p) => p.platform === 'instagram')!;
    expect(ig.bestCta?.key).toBe('DM');
  });

  it('reports the under-performing share', () => {
    const ig = stats.platforms.find((p) => p.platform === 'instagram')!;
    expect(ig.hooks.find((h) => h.key === 'STATISTIC')?.underperformingPosts).toBe(3);
  });

  it('A/B wins make a thin hook count', () => {
    const thin = [post('instagram', 'PROBLEM', 'NONE', 125)];
    expect(computeHookStats(thin).overall.bestHook).toBeNull();
    const withAb = computeHookStats(thin, [
      { winnerHook: 'PROBLEM', loserHook: 'QUESTION', platform: 'instagram' },
    ]);
    expect(withAb.overall.bestHook).toMatchObject({ key: 'PROBLEM', abWins: 1, abTests: 1 });
  });

  it('handles empty input', () => {
    const empty = computeHookStats([]);
    expect(empty).toMatchObject({ taggedPosts: 0, scoredPosts: 0, platforms: [] });
    expect(empty.overall.bestHook).toBeNull();
  });
});

describe('isWinner', () => {
  it('needs the minimum posts and a score above typical', () => {
    expect(isWinner({ posts: HOOK_WINNER_MIN_POSTS, avgScore: 110, abWins: 0 })).toBe(true);
    expect(isWinner({ posts: HOOK_WINNER_MIN_POSTS - 1, avgScore: 110, abWins: 0 })).toBe(false);
    expect(isWinner({ posts: 5, avgScore: 100, abWins: 0 })).toBe(false);
    expect(isWinner({ posts: 1, avgScore: 110, abWins: 1 })).toBe(true);
  });
});

describe('evidence pack + prompt guidance', () => {
  const posts = [
    ...many(4, 'instagram', 'QUESTION', 'DM', 130),
    ...many(3, 'tiktok', 'HOW_TO', 'SAVE_SHARE', 125),
  ];
  const stats = computeHookStats(posts);

  it('compacts winners and renders one bounded line', () => {
    const ev = evidenceHooks(stats)!;
    expect(ev.overall.hook?.type).toBe('QUESTION');
    expect(ev.platforms.map((p) => p.platform).sort()).toEqual(['instagram', 'tiktok']);
    const text = evidenceHooksText(ev)!;
    expect(text).toContain('question');
    expect(text.length).toBeLessThan(900);
  });

  it('is null when nothing wins', () => {
    expect(evidenceHooks(computeHookStats(many(2, 'instagram', 'QUESTION', 'DM', 130)))).toBeNull();
    expect(evidenceHooksText(null)).toBeNull();
  });

  it('writes platform-specific guidance and falls back to the brand-wide winner', () => {
    expect(hookGuidanceText(stats, 'instagram')).toContain('question hook');
    expect(hookGuidanceText(stats, 'tiktok')).toContain('how-to hook');
    expect(hookGuidanceText(stats, 'linkedin')).toContain('across the brand');
    expect(hookGuidanceText(computeHookStats([]), 'instagram')).toBeNull();
  });

  it('exports fence markers for the prompt builders', () => {
    expect(HOOK_OPEN).toContain('HOOK GUIDANCE');
    expect(HOOK_CLOSE).toContain('END HOOK GUIDANCE');
  });
});
