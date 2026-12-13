import { enforceAndConsumeUsage, getPrisma } from '@oma/db';
import { DomainError, analyzeSentiment, classifySentimentText, newId } from '@oma/domain';

function matchedTerms(content: string, keywords: string[], hashtags: string[]) {
  const lower = content.toLowerCase();
  const hits: string[] = [];
  for (const k of keywords) {
    if (k && lower.includes(k.toLowerCase())) hits.push(k);
  }
  for (const h of hashtags) {
    const tag = h.replace(/^#/, '').toLowerCase();
    if (tag && (lower.includes(`#${tag}`) || lower.includes(tag)))
      hits.push(h.startsWith('#') ? h : `#${h}`);
  }
  return [...new Set(hits)];
}

export async function recordListeningHit(input: {
  tenantId: string;
  ruleId: string;
  platform:
    'META_FB' | 'META_IG' | 'TIKTOK' | 'LINKEDIN' | 'X' | 'WHATSAPP' | 'REDDIT' | 'WEB' | 'YOUTUBE';
  externalPostId: string;
  authorName?: string | null;
  authorHandle?: string | null;
  authorAvatar?: string | null;
  content: string;
  url?: string | null;
  mediaUrls?: string[];
  matchedKeywords?: string[];
  likeCount?: number;
  commentCount?: number;
  shareCount?: number;
  capturedAt?: Date;
  /** When the source says the post was published (else capturedAt is the best estimate). */
  postedAt?: Date | null;
  /** IMAGE | VIDEO | REEL | CAROUSEL | TEXT; leave unset when the source does not say. */
  contentFormat?: string | null;
  viewCount?: number | null;
}): Promise<'created' | 'updated' | 'duplicate' | 'limit'> {
  const prisma = getPrisma();
  const analysis = analyzeSentiment(input.content);
  const sentiment = analysis.label;
  const isHighPriority = sentiment === 'NEGATIVE';

  const existing = await prisma.listeningHit.findUnique({
    where: {
      tenantId_ruleId_platform_externalPostId: {
        tenantId: input.tenantId,
        ruleId: input.ruleId,
        platform: input.platform,
        externalPostId: input.externalPostId,
      },
    },
  });

  if (existing) {
    await prisma.listeningHit.update({
      where: { id: existing.id },
      data: {
        content: input.content,
        url: input.url ?? existing.url,
        authorName: input.authorName ?? existing.authorName,
        authorHandle: input.authorHandle ?? existing.authorHandle,
        authorAvatar: input.authorAvatar ?? existing.authorAvatar,
        likeCount: input.likeCount ?? existing.likeCount,
        commentCount: input.commentCount ?? existing.commentCount,
        shareCount: input.shareCount ?? existing.shareCount,
        ...(input.contentFormat ? { contentFormat: input.contentFormat } : {}),
        ...(input.viewCount != null ? { viewCount: input.viewCount } : {}),
        ...(input.postedAt && !existing.postedAt ? { postedAt: input.postedAt } : {}),
        matchedKeywordsJson: JSON.stringify(
          input.matchedKeywords?.length
            ? input.matchedKeywords
            : JSON.parse(existing.matchedKeywordsJson || '[]'),
        ),
        // Sentiment is only labelled for new mentions; re-polls never re-label stored ones.
        ...(existing.sentimentLocked || existing.sentiment
          ? {}
          : {
              sentiment,
              sentimentScore: analysis.score,
              sentimentConfidence: analysis.confidence,
              sentimentSource: 'LEXICON',
              isHighPriority: existing.isHighPriority || isHighPriority,
            }),
      },
    });
    return 'updated';
  }

  try {
    await enforceAndConsumeUsage(input.tenantId, 'mentions_per_month', 1);
  } catch (err) {
    if (
      err instanceof DomainError &&
      (err.code === 'PLAN_LIMIT_REACHED' || err.code === 'PLAN_INACTIVE')
    ) {
      return 'limit';
    }
    throw err;
  }

  await prisma.listeningHit.create({
    data: {
      id: newId(),
      tenantId: input.tenantId,
      ruleId: input.ruleId,
      platform: input.platform,
      externalPostId: input.externalPostId,
      authorName: input.authorName ?? null,
      authorHandle: input.authorHandle ?? null,
      authorAvatar: input.authorAvatar ?? null,
      content: input.content,
      url: input.url ?? null,
      mediaUrlsJson: input.mediaUrls?.length ? JSON.stringify(input.mediaUrls) : null,
      sentiment,
      sentimentScore: analysis.score,
      sentimentConfidence: analysis.confidence,
      sentimentSource: 'LEXICON',
      isHighPriority,
      likeCount: input.likeCount ?? 0,
      commentCount: input.commentCount ?? 0,
      shareCount: input.shareCount ?? 0,
      matchedKeywordsJson: JSON.stringify(input.matchedKeywords ?? []),
      capturedAt: input.capturedAt ?? new Date(),
      postedAt: input.postedAt ?? input.capturedAt ?? null,
      contentFormat: input.contentFormat ?? null,
      viewCount: input.viewCount ?? null,
    },
  });
  return 'created';
}

export { matchedTerms, classifySentimentText as classifyListeningSentiment };
