import { getPrisma } from '@oma/db';
import { RedditAdapter, type FetchLike } from '@oma/domain';
import { ingestInboundMessage } from './ingest-conversation';

/**
 * Pull top-level comments on Reddit posts published through OMA (last `sinceDays`) into the
 * inbox as POST_COMMENT conversations. Reddit has no webhooks, so this runs with inbox.sync.
 */
export async function syncRedditPage(
  input: {
    tenantId: string;
    brandId: string;
    socialPageId: string;
    pageName: string;
    accessToken: string;
    meta: Record<string, unknown>;
    sinceDays: number;
  },
  deps: { fetchFn?: FetchLike; ingest?: typeof ingestInboundMessage } = {},
): Promise<{ ingested: number; skipped: number; errors: string[] }> {
  const ingest = deps.ingest ?? ingestInboundMessage;
  const adapter = new RedditAdapter(process.env, deps.fetchFn ?? fetch);
  const since = new Date(Date.now() - input.sinceDays * 86400_000);
  const targets = await getPrisma().contentPublishTarget.findMany({
    where: {
      tenantId: input.tenantId,
      socialPageId: input.socialPageId,
      publishState: 'PUBLISHED',
      externalPostId: { startsWith: 't3_' },
      publishedAt: { gte: since },
    },
    select: { externalPostId: true, externalPostUrl: true },
    orderBy: { publishedAt: 'desc' },
    take: 25,
  });
  const username = String(input.meta.username ?? input.pageName.replace(/^u\//, '')).toLowerCase();
  const page = {
    externalId: input.socialPageId,
    name: input.pageName,
    accessToken: input.accessToken,
    meta: input.meta,
  };
  let ingested = 0;
  let skipped = 0;
  const errors: string[] = [];
  const metadataJson = JSON.stringify({
    source: 'reddit-inbox-sync',
    channelName: `${input.pageName} · Reddit`,
  });
  for (const t of targets) {
    try {
      const comments = await adapter.listComments(page, t.externalPostId!, 50);
      for (const c of comments) {
        if (c.author.toLowerCase() === username) continue;
        const r = await ingest({
          tenantId: input.tenantId,
          brandId: input.brandId,
          socialPageId: input.socialPageId,
          platform: 'REDDIT',
          externalThreadId: `reddit-comment:${c.id}`,
          type: 'POST_COMMENT',
          externalMessageId: c.id,
          senderExternalId: c.author,
          senderName: `u/${c.author}`,
          content: c.body,
          metadataJson,
          createdAt: c.createdAt,
          parentExternalId: t.externalPostId,
        });
        if (r === 'duplicate') skipped += 1;
        else ingested += 1;
      }
    } catch (e) {
      errors.push(`Reddit comments: ${e instanceof Error ? e.message : String(e)}`);
      break;
    }
  }
  return { ingested, skipped, errors };
}
