/**
 * Competitor content intelligence (pure): post format detection, share of voice (mentions and
 * engagement), per-competitor cadence, top posts and format mix, plus the compact summary fed to
 * the strategy evidence pack.
 *
 * Only data the existing sources return is used. Anything a source does not provide (no format,
 * no engagement, no posts for a platform) stays null / unavailable and is never guessed.
 */

export const POST_FORMATS = ['IMAGE', 'VIDEO', 'REEL', 'CAROUSEL', 'TEXT'] as const;
export type PostFormat = (typeof POST_FORMATS)[number];

export function isPostFormat(value: unknown): value is PostFormat {
  return typeof value === 'string' && (POST_FORMATS as readonly string[]).includes(value);
}

const SHORT_VIDEO_URL = /\/(reels?|shorts)\//i;

/**
 * Format of a post from what the source gave us. Returns null when the source says nothing about
 * the media (web results, plain Facebook tags): "unavailable", not "text".
 */
export function detectPostFormat(input: {
  platform?: string | null;
  /** Provider media type, e.g. IG VIDEO / CAROUSEL_ALBUM / IMAGE, X photo / video, Reddit hint. */
  mediaType?: string | null;
  mediaCount?: number | null;
  url?: string | null;
  /** True only when the source positively tells us the post has no media (X without attachments). */
  noMedia?: boolean | null;
}): PostFormat | null {
  const raw = String(input.mediaType ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  const url = input.url ?? '';
  let format: PostFormat | null = null;
  if (['IMAGE', 'PHOTO', 'PICTURE', 'STATIC'].includes(raw)) format = 'IMAGE';
  else if (['VIDEO', 'ANIMATED_GIF', 'GIF', 'CLIP'].includes(raw)) format = 'VIDEO';
  else if (['REEL', 'REELS', 'SHORT', 'SHORTS'].includes(raw)) format = 'REEL';
  else if (['CAROUSEL', 'CAROUSEL_ALBUM', 'ALBUM', 'GALLERY'].includes(raw)) format = 'CAROUSEL';
  else if (['TEXT', 'STATUS', 'SELF'].includes(raw)) format = 'TEXT';

  if (format === 'IMAGE' && (input.mediaCount ?? 0) > 1) format = 'CAROUSEL';
  if ((format === 'VIDEO' || format === null) && SHORT_VIDEO_URL.test(url)) {
    if (format === 'VIDEO' || /youtube\.com|youtu\.be|instagram\.com/i.test(url)) format = 'REEL';
  }
  if (format) return format;
  const platform = String(input.platform ?? '').toUpperCase();
  if (platform === 'YOUTUBE' || platform === 'TIKTOK') return 'VIDEO';
  if (input.noMedia) return 'TEXT';
  return null;
}

export type ListeningRuleKind = 'BRAND' | 'COMPETITOR' | 'TOPIC';

/** Rule kind with the legacy name-based fallback used by the listening pages. */
export function resolveListeningRuleKind(row: {
  kind?: string | null;
  name?: string | null;
}): ListeningRuleKind {
  const k = String(row.kind || '').toUpperCase();
  if (k === 'COMPETITOR' || k === 'TOPIC') return k;
  const name = String(row.name ?? '');
  if (/competitor/i.test(name)) return 'COMPETITOR';
  if (/topic|hashtag/i.test(name)) return 'TOPIC';
  return 'BRAND';
}

/* ───────────────────────────── share of voice ───────────────────────────── */

export type VoiceHit = { likes: number; comments: number; shares: number };
export type VoiceEntity = { id: string; name: string; isYou: boolean; hits: readonly VoiceHit[] };

export type ShareOfVoiceRow = {
  id: string;
  name: string;
  isYou: boolean;
  mentions: number;
  mentionsSharePct: number;
  engagement: number;
  /** Null when no mention in the window carries engagement numbers (source gives none). */
  engagementSharePct: number | null;
};

export type ShareOfVoice = {
  totalMentions: number;
  totalEngagement: number;
  engagementAvailable: boolean;
  rows: ShareOfVoiceRow[];
};

const pct1 = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);

export function shareOfVoice(entities: readonly VoiceEntity[]): ShareOfVoice {
  const base = entities.map((e) => ({
    id: e.id,
    name: e.name,
    isYou: e.isYou,
    mentions: e.hits.length,
    engagement: e.hits.reduce((s, h) => s + h.likes + h.comments + h.shares, 0),
  }));
  const totalMentions = base.reduce((s, e) => s + e.mentions, 0);
  const totalEngagement = base.reduce((s, e) => s + e.engagement, 0);
  const engagementAvailable = totalEngagement > 0;
  return {
    totalMentions,
    totalEngagement,
    engagementAvailable,
    rows: base.map((e) => ({
      ...e,
      mentionsSharePct: pct1(e.mentions, totalMentions),
      engagementSharePct: engagementAvailable ? pct1(e.engagement, totalEngagement) : null,
    })),
  };
}

/* ───────────────────── competitors' own posts: cadence / formats ───────────────────── */

export type OwnPost = {
  competitorId: string;
  platform: string;
  text: string | null;
  format: string | null;
  postedAt: Date | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
  url: string | null;
};

export type TopPost = {
  text: string | null;
  format: PostFormat | null;
  platform: string;
  postedAt: string | null;
  engagement: number | null;
  views: number | null;
  url: string | null;
};

export type FormatMix = {
  format: PostFormat | 'UNKNOWN';
  posts: number;
  sharePct: number;
  /** Average likes+comments+shares for posts of that format that report engagement. */
  avgEngagement: number | null;
};

export type CompetitorContentSummary = {
  competitorId: string;
  posts: number;
  postsWithText: number;
  platforms: string[];
  /** Posts per week over the window (posts with a posted time only). */
  postsPerWeek: number | null;
  activeDays: number;
  /** Posts per weekday, index 0 = Sunday (UTC). */
  byWeekday: number[];
  peakWeekday: number | null;
  avgGapHours: number | null;
  lastPostAt: string | null;
  formats: FormatMix[];
  formatAvailable: boolean;
  topFormat: PostFormat | null;
  engagementAvailable: boolean;
  topPosts: TopPost[];
};

const engagementOf = (p: Pick<OwnPost, 'likes' | 'comments' | 'shares'>): number | null =>
  p.likes == null && p.comments == null && p.shares == null
    ? null
    : (p.likes ?? 0) + (p.comments ?? 0) + (p.shares ?? 0);

function excerpt(text: string | null, max = 160): string | null {
  if (!text) return null;
  const one = text
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!one) return null;
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one;
}

export function summarizeCompetitorContent(
  posts: readonly OwnPost[],
  opts: { now: Date; windowDays: number; topN?: number },
): CompetitorContentSummary {
  const topN = opts.topN ?? 3;
  const since = opts.now.getTime() - opts.windowDays * 86_400_000;
  const inWindow = posts.filter((p) => !p.postedAt || p.postedAt.getTime() >= since);
  const dated = inWindow.filter((p): p is OwnPost & { postedAt: Date } => Boolean(p.postedAt));
  const byWeekday = [0, 0, 0, 0, 0, 0, 0];
  const days = new Set<string>();
  for (const p of dated) {
    byWeekday[p.postedAt.getUTCDay()]! += 1;
    days.add(p.postedAt.toISOString().slice(0, 10));
  }
  const times = dated.map((p) => p.postedAt.getTime()).sort((a, b) => a - b);
  let avgGapHours: number | null = null;
  if (times.length >= 2) {
    avgGapHours =
      Math.round(((times[times.length - 1]! - times[0]!) / (times.length - 1) / 3_600_000) * 10) /
      10;
  }
  const peak = Math.max(...byWeekday);

  const fmtKey = (p: OwnPost): PostFormat | 'UNKNOWN' =>
    isPostFormat(p.format) ? p.format : 'UNKNOWN';
  const groups = new Map<PostFormat | 'UNKNOWN', OwnPost[]>();
  for (const p of inWindow) {
    const k = fmtKey(p);
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  const formats: FormatMix[] = [...groups.entries()]
    .map(([format, list]) => {
      const eng = list.map(engagementOf).filter((n): n is number => n != null);
      return {
        format,
        posts: list.length,
        sharePct: pct1(list.length, inWindow.length),
        avgEngagement: eng.length ? Math.round(eng.reduce((a, b) => a + b, 0) / eng.length) : null,
      };
    })
    .sort((a, b) => b.posts - a.posts);
  const known = formats.filter((f) => f.format !== 'UNKNOWN');
  // Best format = highest average engagement among formats with ≥2 posts; else the most used.
  const measured = known.filter((f) => f.avgEngagement != null && f.posts >= 2);
  const topFormat = (
    measured.length
      ? [...measured].sort((a, b) => (b.avgEngagement ?? 0) - (a.avgEngagement ?? 0))[0]
      : known[0]
  )?.format as PostFormat | undefined;

  const withEng = inWindow
    .map((p) => ({ p, e: engagementOf(p) }))
    .filter((x): x is { p: OwnPost; e: number } => x.e != null)
    .sort((a, b) => b.e - a.e || (b.p.views ?? 0) - (a.p.views ?? 0));
  const topPosts: TopPost[] = withEng.slice(0, topN).map(({ p, e }) => ({
    text: excerpt(p.text),
    format: isPostFormat(p.format) ? p.format : null,
    platform: p.platform,
    postedAt: p.postedAt ? p.postedAt.toISOString() : null,
    engagement: e,
    views: p.views,
    url: p.url,
  }));
  const last = times.length ? new Date(times[times.length - 1]!).toISOString() : null;
  return {
    competitorId: posts[0]?.competitorId ?? '',
    posts: inWindow.length,
    postsWithText: inWindow.filter((p) => Boolean(p.text?.trim())).length,
    platforms: [...new Set(inWindow.map((p) => p.platform.toUpperCase()))].sort(),
    postsPerWeek: dated.length
      ? Math.round((dated.length / (opts.windowDays / 7)) * 10) / 10
      : null,
    activeDays: days.size,
    byWeekday,
    peakWeekday: dated.length && peak > 0 ? byWeekday.indexOf(peak) : null,
    avgGapHours,
    lastPostAt: last,
    formats,
    formatAvailable: known.length > 0,
    topFormat: topFormat ?? null,
    engagementAvailable: withEng.length > 0,
    topPosts,
  };
}

/* ───────────────────────────── evidence pack summary ───────────────────────────── */

export type EvidenceCompetitors = {
  window_days: number;
  share_of_voice: {
    you_mentions_pct: number | null;
    you_engagement_pct: number | null;
    competitors: Array<{ name: string; mentions_pct: number; engagement_pct: number | null }>;
  } | null;
  content: Array<{
    name: string;
    posts_per_week: number | null;
    top_format: PostFormat | null;
    top_post: string | null;
  }>;
};

const MAX_EVIDENCE_COMPETITORS = 4;

/** Compact, bounded competitor summary for the evidence pack; null when nothing is known. */
export function competitorEvidenceSummary(input: {
  windowDays: number;
  sov: ShareOfVoice | null;
  content: ReadonlyArray<{ name: string; summary: CompetitorContentSummary }>;
}): EvidenceCompetitors | null {
  const clean = (t: string, n: number) => {
    const one = t
      .replace(/\p{Cc}+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return one.length > n ? one.slice(0, n - 1).trimEnd() + '…' : one;
  };
  let share: EvidenceCompetitors['share_of_voice'] = null;
  if (input.sov && input.sov.totalMentions > 0) {
    const you = input.sov.rows.find((r) => r.isYou);
    const others = input.sov.rows
      .filter((r) => !r.isYou)
      .sort((a, b) => b.mentions - a.mentions)
      .slice(0, MAX_EVIDENCE_COMPETITORS);
    if (others.length) {
      share = {
        you_mentions_pct: you ? you.mentionsSharePct : null,
        you_engagement_pct: you ? you.engagementSharePct : null,
        competitors: others.map((r) => ({
          name: clean(r.name, 40),
          mentions_pct: r.mentionsSharePct,
          engagement_pct: r.engagementSharePct,
        })),
      };
    }
  }
  const content = input.content
    .filter((c) => c.summary.posts > 0)
    .sort((a, b) => b.summary.posts - a.summary.posts)
    .slice(0, MAX_EVIDENCE_COMPETITORS)
    .map((c) => ({
      name: clean(c.name, 40),
      posts_per_week: c.summary.postsPerWeek,
      top_format: c.summary.topFormat,
      top_post: c.summary.topPosts[0]?.text ? clean(c.summary.topPosts[0].text, 90) : null,
    }));
  if (!share && !content.length) return null;
  return { window_days: input.windowDays, share_of_voice: share, content };
}

/** One bounded line (≤ ~420 chars) describing competitors, for prompts. */
export function competitorEvidenceText(c: EvidenceCompetitors | null | undefined): string | null {
  if (!c) return null;
  const parts: string[] = [];
  if (c.share_of_voice) {
    const s = c.share_of_voice;
    const you =
      s.you_mentions_pct != null
        ? 'you ' +
          s.you_mentions_pct +
          '% of mentions' +
          (s.you_engagement_pct != null ? ' / ' + s.you_engagement_pct + '% of engagement' : '')
        : null;
    const others = s.competitors
      .map(
        (x) =>
          x.name +
          ' ' +
          x.mentions_pct +
          '%' +
          (x.engagement_pct != null ? '/' + x.engagement_pct + '%' : ''),
      )
      .join(', ');
    parts.push(
      'Share of voice (' + c.window_days + 'd): ' + [you, others].filter(Boolean).join('; '),
    );
  }
  if (c.content.length) {
    parts.push(
      'Competitor content: ' +
        c.content
          .map(
            (x) =>
              x.name +
              (x.posts_per_week != null ? ' ~' + x.posts_per_week + ' posts/wk' : '') +
              (x.top_format ? ', best format ' + x.top_format : '') +
              (x.top_post ? ', top post "' + x.top_post + '"' : ''),
          )
          .join('; '),
    );
  }
  return parts.length ? parts.join('. ') : null;
}
