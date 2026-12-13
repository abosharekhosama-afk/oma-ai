import { describe, expect, it } from 'vitest';
import {
  competitorEvidenceSummary,
  competitorEvidenceText,
  detectPostFormat,
  resolveListeningRuleKind,
  shareOfVoice,
  summarizeCompetitorContent,
  type OwnPost,
} from './competitors';

const NOW = new Date('2026-12-13T12:00:00Z');

describe('detectPostFormat', () => {
  it('maps provider media types', () => {
    expect(detectPostFormat({ mediaType: 'IMAGE' })).toBe('IMAGE');
    expect(detectPostFormat({ mediaType: 'photo' })).toBe('IMAGE');
    expect(detectPostFormat({ mediaType: 'CAROUSEL_ALBUM' })).toBe('CAROUSEL');
    expect(detectPostFormat({ mediaType: 'VIDEO' })).toBe('VIDEO');
    expect(detectPostFormat({ mediaType: 'animated_gif' })).toBe('VIDEO');
  });
  it('treats an instagram video on a /reel/ permalink as a reel', () => {
    expect(
      detectPostFormat({
        platform: 'INSTAGRAM',
        mediaType: 'VIDEO',
        url: 'https://www.instagram.com/reel/abc/',
      }),
    ).toBe('REEL');
  });
  it('multiple images are a carousel', () => {
    expect(detectPostFormat({ mediaType: 'IMAGE', mediaCount: 3 })).toBe('CAROUSEL');
  });
  it('is unavailable (null) when the source says nothing, never guessed as text', () => {
    expect(detectPostFormat({ platform: 'FACEBOOK' })).toBeNull();
    expect(detectPostFormat({ platform: 'WEB', url: 'https://example.com/a' })).toBeNull();
  });
  it('text only when the source positively reports no media', () => {
    expect(detectPostFormat({ platform: 'X', noMedia: true })).toBe('TEXT');
  });
  it('youtube and tiktok are video by nature', () => {
    expect(detectPostFormat({ platform: 'YOUTUBE' })).toBe('VIDEO');
    expect(detectPostFormat({ platform: 'TIKTOK' })).toBe('VIDEO');
    expect(
      detectPostFormat({ platform: 'YOUTUBE', url: 'https://www.youtube.com/shorts/xyz' }),
    ).toBe('REEL');
  });
});

describe('resolveListeningRuleKind', () => {
  it('uses kind, then the legacy name fallback', () => {
    expect(resolveListeningRuleKind({ kind: 'competitor' })).toBe('COMPETITOR');
    expect(resolveListeningRuleKind({ name: 'Topic: summer' })).toBe('TOPIC');
    expect(resolveListeningRuleKind({ name: 'Acme' })).toBe('BRAND');
  });
});

describe('shareOfVoice', () => {
  it('splits by mentions and by engagement', () => {
    const sov = shareOfVoice([
      {
        id: 'me',
        name: 'Me',
        isYou: true,
        hits: [
          { likes: 10, comments: 0, shares: 0 },
          { likes: 10, comments: 0, shares: 0 },
        ],
      },
      { id: 'c', name: 'Rival', isYou: false, hits: [{ likes: 60, comments: 10, shares: 10 }] },
    ]);
    expect(sov.totalMentions).toBe(3);
    const me = sov.rows.find((r) => r.id === 'me')!;
    const c = sov.rows.find((r) => r.id === 'c')!;
    expect(me.mentionsSharePct).toBeCloseTo(66.7, 1);
    expect(c.engagementSharePct).toBe(80);
    expect(me.engagementSharePct).toBe(20);
    expect(sov.engagementAvailable).toBe(true);
  });
  it('engagement share is unavailable (null) when no hit has engagement', () => {
    const sov = shareOfVoice([
      { id: 'a', name: 'A', isYou: true, hits: [{ likes: 0, comments: 0, shares: 0 }] },
      { id: 'b', name: 'B', isYou: false, hits: [{ likes: 0, comments: 0, shares: 0 }] },
    ]);
    expect(sov.engagementAvailable).toBe(false);
    expect(sov.rows.every((r) => r.engagementSharePct === null)).toBe(true);
    expect(sov.rows[0]!.mentionsSharePct).toBe(50);
  });
  it('handles an empty set', () => {
    expect(shareOfVoice([]).rows).toEqual([]);
  });
});

function post(day: string, over: Partial<OwnPost> = {}): OwnPost {
  return {
    competitorId: 'c1',
    platform: 'YOUTUBE',
    text: 'Post ' + day,
    format: 'VIDEO',
    postedAt: new Date(day + 'T10:00:00Z'),
    likes: 10,
    comments: 1,
    shares: 0,
    views: 100,
    url: 'https://example.com/' + day,
    ...over,
  };
}

describe('summarizeCompetitorContent', () => {
  const posts: OwnPost[] = [
    post('2026-12-12', { format: 'REEL', likes: 500, comments: 50, text: 'Best seller launch' }),
    post('2026-12-10', { format: 'REEL', likes: 300 }),
    post('2026-12-05', { format: 'IMAGE', likes: 20 }),
    post('2026-12-01', { format: 'VIDEO', likes: 40 }),
    post('2026-01-01', { format: 'IMAGE', likes: 9999 }), // outside the window
  ];
  const s = summarizeCompetitorContent(posts, { now: NOW, windowDays: 30 });

  it('counts only the window and computes cadence', () => {
    expect(s.posts).toBe(4);
    expect(s.postsPerWeek).toBeCloseTo(0.9, 1);
    expect(s.lastPostAt).toBe('2026-12-12T10:00:00.000Z');
    expect(s.byWeekday.reduce((a, b) => a + b, 0)).toBe(4);
    expect(s.avgGapHours).not.toBeNull();
  });
  it('builds the format mix and the best format by average engagement', () => {
    expect(s.formatAvailable).toBe(true);
    expect(s.formats.find((f) => f.format === 'REEL')!.posts).toBe(2);
    expect(s.topFormat).toBe('REEL');
  });
  it('ranks top posts by engagement', () => {
    expect(s.engagementAvailable).toBe(true);
    expect(s.topPosts[0]!.text).toBe('Best seller launch');
    expect(s.topPosts[0]!.engagement).toBe(550);
  });
  it('marks formats and engagement unavailable when the source gives none', () => {
    const bare = summarizeCompetitorContent(
      [post('2026-12-12', { format: null, likes: null, comments: null, shares: null })],
      { now: NOW, windowDays: 30 },
    );
    expect(bare.formatAvailable).toBe(false);
    expect(bare.topFormat).toBeNull();
    expect(bare.engagementAvailable).toBe(false);
  });
  it('is empty and safe with no posts', () => {
    const e = summarizeCompetitorContent([], { now: NOW, windowDays: 30 });
    expect(e.posts).toBe(0);
    expect(e.postsPerWeek).toBeNull();
    expect(e.lastPostAt).toBeNull();
  });
});

describe('competitor evidence', () => {
  const sov = shareOfVoice([
    { id: 'me', name: 'Me', isYou: true, hits: [{ likes: 5, comments: 0, shares: 0 }] },
    { id: 'c1', name: 'Rival', isYou: false, hits: [{ likes: 15, comments: 0, shares: 0 }] },
  ]);
  const content = [
    {
      name: 'Rival',
      summary: summarizeCompetitorContent([post('2026-12-12'), post('2026-12-11')], {
        now: NOW,
        windowDays: 30,
      }),
    },
  ];
  it('builds a compact, bounded summary', () => {
    const ev = competitorEvidenceSummary({ windowDays: 30, sov, content })!;
    expect(ev.share_of_voice!.competitors[0]).toMatchObject({ name: 'Rival', mentions_pct: 50 });
    expect(ev.content[0]!.posts_per_week).not.toBeNull();
    const text = competitorEvidenceText(ev)!;
    expect(text).toContain('Rival');
    expect(text.length).toBeLessThan(500);
  });
  it('is null when nothing is known', () => {
    expect(competitorEvidenceSummary({ windowDays: 30, sov: null, content: [] })).toBeNull();
    expect(competitorEvidenceText(null)).toBeNull();
  });
});
