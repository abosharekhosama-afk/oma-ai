/**
 * Ads AI Intelligence persistence + recomputation.
 *
 * Deterministic only: this layer scores promote-worthy content, evaluates
 * campaign warnings/anomalies, builds the per-brand insights payload and
 * notifies ads.manage holders about new severe warnings (deduped). It never
 * spends, resumes, or changes a campaign — applying a recommendation is a
 * separate human action in the API layer. AI-provider narrative enrichment
 * also lives in the API layer (explicit human-triggered recompute), so the
 * worker tick below can never burn AI budget unattended.
 *
 * Tenant isolation: every query is scoped by tenantId (and brandId where
 * applicable); client-supplied ids are never trusted without that scope.
 */
import {
  PROMOTE_SUGGESTION_MIN_SCORE,
  aggregateAdMetrics,
  buildInsightsNarrative,
  buildListeningAlerts,
  buildBrandContext,
  crossCampaignPatterns,
  detectAdAnomalies,
  evaluateCampaignWarnings,
  forecastNextCampaign,
  isAdObjective,
  isAdPlatform,
  newId,
  parseStoredAdAudience,
  parseStoredAdCreative,
  scorePromoteCandidate,
  suggestBudgetAllocation,
  summarizeSentiment,
  type AdMetricRow,
  type AdObjective,
  type AdPlatform,
  type CampaignForAnalysis,
  type CampaignHistorySummary,
  type ListeningAlertDraft,
  type SentimentSummary,
} from '@oma/domain';
import { getPrisma } from './prisma.service';

type Row = Record<string, unknown>;
type Delegate = {
  findFirst(args: Row): Promise<Row | null>;
  findMany(args?: Row): Promise<Row[]>;
  create(args: Row): Promise<Row>;
  update(args: Row): Promise<Row>;
  upsert(args: Row): Promise<Row>;
  createMany(args: Row): Promise<{ count: number }>;
  updateMany(args: Row): Promise<{ count: number }>;
  count(args?: Row): Promise<number>;
};

export type AdsAiPrisma = {
  brandWorkspace: Delegate;
  profileVersion: Delegate;
  contentItem: Delegate;
  postMetricSnapshot: Delegate;
  adCampaign: Delegate;
  adMetricDaily: Delegate;
  adAiSuggestion: Delegate;
  adAiWarning: Delegate;
  adAiInsight: Delegate;
  adCopyVariant: Delegate;
  listeningRule: Delegate;
  listeningHit: Delegate;
  listeningTrend: Delegate;
  listeningTopicCluster: Delegate;
  capabilityGrant: Delegate;
  membership: Delegate;
  notification: Delegate;
};

export function adsAiPrisma(): AdsAiPrisma {
  return getPrisma() as unknown as AdsAiPrisma;
}

const DAY_MS = 86_400_000;

function money(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function dateOnly(v: unknown): string {
  return new Date(v as string).toISOString().slice(0, 10);
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function median(values: number[]): number | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export type BrandVoice = {
  brandName: string;
  toneOfVoice: string;
  messaging: string;
  audiences: string;
  languages: Array<'en' | 'ar'>;
  keywords: string[];
};

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'your',
  'our',
  'are',
  'this',
  'that',
  'from',
  'في',
  'من',
  'إلى',
  'على',
  'أن',
  'ما',
  'لا',
  'هو',
  'هي',
  'مع',
  'عن',
]);

function keywordsFromText(text: string, limit = 30): string[] {
  const counts = new Map<string, number>();
  for (const token of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (token.length < 4 || STOPWORDS.has(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([word]) => word);
}

/** Approved brand profile voice/context for scoring + copy variants. */
export async function loadBrandVoice(
  prisma: AdsAiPrisma,
  tenantId: string,
  brandId: string,
): Promise<BrandVoice | null> {
  const brand = await prisma.brandWorkspace.findFirst({
    where: { id: brandId, tenantId, deletedAt: null },
  });
  if (!brand) return null;
  const profile = brand.currentApprovedProfileVersionId
    ? await prisma.profileVersion.findFirst({
        where: {
          id: brand.currentApprovedProfileVersionId,
          tenantId,
          brandId,
          status: 'APPROVED',
        },
      })
    : await prisma.profileVersion.findFirst({
        where: { tenantId, brandId, status: 'APPROVED' },
        orderBy: { approvedAt: 'desc' },
      });
  const context = buildBrandContext({
    tenantId,
    brandId,
    brandName: String(brand.name ?? 'Brand'),
    profile: profile
      ? {
          id: String(profile.id),
          tenantId,
          brandId,
          status: String(profile.status),
          sectionsJson: (profile.sectionsJson as string | null) ?? null,
        }
      : null,
    claims: [],
  });
  return {
    brandName: context.brandName,
    toneOfVoice: context.toneOfVoice,
    messaging: context.messaging,
    audiences: context.audiences,
    languages: context.languages,
    keywords: keywordsFromText(
      [context.overview, context.messaging, context.products, context.services, context.audiences]
        .filter(Boolean)
        .join(' '),
    ),
  };
}

export type ListeningContext = {
  brand_sentiment: SentimentSummary;
  competitor_sentiment: SentimentSummary;
  trends: Array<{
    term: string;
    kind: string;
    change_pct: number | null;
    recent: number | null;
    rising: string[];
  }>;
  clusters: Array<{
    label: string;
    kind: string;
    trend: string;
    trend_pct: number | null;
    mentions: number;
    positive: number;
    negative: number;
    engagement: number;
  }>;
  alerts: ListeningAlertDraft[];
};

export async function loadListeningContext(
  prisma: AdsAiPrisma,
  tenantId: string,
  brandId: string,
  now: Date = new Date(),
): Promise<ListeningContext> {
  const [rules, trends, clusters] = await Promise.all([
    prisma.listeningRule.findMany({ where: { tenantId } }),
    prisma.listeningTrend.findMany({ where: { tenantId, brandId } }),
    prisma.listeningTopicCluster.findMany({ where: { tenantId, brandId } }),
  ]);
  const brandRules = rules.filter((r) => r.brandId === brandId);
  const kindByRule = new Map(brandRules.map((r) => [String(r.id), String(r.kind ?? 'BRAND')]));
  const since = new Date(now.getTime() - 14 * DAY_MS);
  const hits = brandRules.length
    ? await prisma.listeningHit.findMany({
        where: { tenantId, capturedAt: { gte: since } },
      })
    : [];
  const brandCounts = { positive: 0, neutral: 0, negative: 0 };
  const competitorCounts = { positive: 0, neutral: 0, negative: 0 };
  for (const hit of hits) {
    const kind = hit.ruleId ? kindByRule.get(String(hit.ruleId)) : undefined;
    if (!kind || hit.isHidden || hit.isExcluded) continue;
    const counts = kind === 'COMPETITOR' ? competitorCounts : brandCounts;
    const sentiment = String(hit.sentiment ?? '');
    if (sentiment === 'POSITIVE') counts.positive += 1;
    else if (sentiment === 'NEGATIVE') counts.negative += 1;
    else if (sentiment === 'NEUTRAL') counts.neutral += 1;
    else if (typeof hit.sentimentScore === 'number') {
      if (hit.sentimentScore > 0.2) counts.positive += 1;
      else if (hit.sentimentScore < -0.2) counts.negative += 1;
      else counts.neutral += 1;
    }
  }
  const brandSentiment = summarizeSentiment(brandCounts);
  const competitorSentiment = summarizeSentiment(competitorCounts);

  const trendRows = trends.map((t) => {
    const rising = parseJson<Array<{ query?: string }>>(t.risingJson, [])
      .map((r) => String(r.query ?? ''))
      .filter(Boolean)
      .slice(0, 5);
    return {
      term: String(t.term ?? ''),
      kind: String(t.kind ?? 'KEYWORD'),
      change_pct: typeof t.changePct === 'number' ? t.changePct : null,
      recent: typeof t.recent === 'number' ? t.recent : null,
      rising,
    };
  });

  const latestWeek = clusters.reduce<string | null>((max, c) => {
    const week = c.weekStart ? dateOnly(c.weekStart) : null;
    return week && (!max || week > max) ? week : max;
  }, null);
  const clusterRows = clusters
    .filter((c) => !latestWeek || (c.weekStart && dateOnly(c.weekStart) === latestWeek))
    .map((c) => ({
      label: String(c.label ?? ''),
      kind: String(c.kind ?? 'TOPIC'),
      trend: String(c.trend ?? 'flat'),
      trend_pct: typeof c.trendPct === 'number' ? c.trendPct : null,
      mentions: Number(c.mentions ?? 0),
      positive: Number(c.positive ?? 0),
      negative: Number(c.negative ?? 0),
      engagement: Number(c.engagement ?? 0),
    }));

  const alerts = buildListeningAlerts({
    trends: trendRows.map((t) => ({
      term: t.term,
      changePct: t.change_pct,
      recent: t.recent,
      rising: t.rising,
    })),
    clusters: clusterRows.map((c) => ({
      label: c.label,
      kind: c.kind,
      trend: c.trend,
      trendPct: c.trend_pct,
      mentions: c.mentions,
      positive: c.positive,
      negative: c.negative,
      engagement: c.engagement,
    })),
    brandSentiment,
    competitorSentiment,
  });

  return {
    brand_sentiment: brandSentiment,
    competitor_sentiment: competitorSentiment,
    trends: trendRows,
    clusters: clusterRows,
    alerts,
  };
}

function toMetricRow(row: Row): AdMetricRow {
  return {
    date: dateOnly(row.date),
    impressions: Number(row.impressions ?? 0),
    reach: Number(row.reach ?? 0),
    clicks: Number(row.clicks ?? 0),
    spend: money(row.spend),
    conversions: Number(row.conversions ?? 0),
    revenue: money(row.revenue),
    source: String(row.source ?? 'demo'),
  };
}

function campaignForAnalysis(row: Row): CampaignForAnalysis {
  return {
    id: String(row.id),
    platform: (isAdPlatform(row.platform) ? row.platform : 'meta') as AdPlatform,
    objective: (isAdObjective(row.objective) ? row.objective : 'traffic') as AdObjective,
    status: String(row.status ?? 'draft'),
    mode: (row.mode as string | null) ?? null,
    budgetTotal: money(row.budgetTotal),
    budgetDaily: row.budgetDaily == null ? null : money(row.budgetDaily),
    currency: String(row.currency ?? 'USD'),
    startDate: dateOnly(row.startDate),
    endDate: dateOnly(row.endDate),
    audience: parseStoredAdAudience(String(row.audienceJson ?? '{}')),
    creative: parseStoredAdCreative(String(row.creativeJson ?? '{}')),
  };
}

async function adsManageHolderIds(prisma: AdsAiPrisma, tenantId: string): Promise<string[]> {
  const grants = await prisma.capabilityGrant
    .findMany({
      where: { tenantId, capabilityCode: 'ads.manage', revokedAt: null },
    })
    .catch(() => [] as Row[]);
  const membershipIds = [...new Set(grants.map((g) => String(g.membershipId)))];
  if (!membershipIds.length) return [];
  const memberships = await prisma.membership
    .findMany({ where: { tenantId, status: 'ACTIVE' } })
    .catch(() => [] as Row[]);
  return [
    ...new Set(
      memberships
        .filter((m) => membershipIds.includes(String(m.id)) && m.userId)
        .map((m) => String(m.userId)),
    ),
  ];
}

export type AdsAiRecomputeResult = {
  tenant_id: string;
  brands: number;
  suggestions: number;
  warnings: number;
  severe_warnings: number;
  notifications: number;
  insights: number;
  computed_at: string;
};

async function recomputeBrand(
  prisma: AdsAiPrisma,
  tenantId: string,
  brandId: string,
  now: Date,
): Promise<{ suggestions: number; warnings: number; severe: number; notifications: number }> {
  const voice = await loadBrandVoice(prisma, tenantId, brandId);
  if (!voice) return { suggestions: 0, warnings: 0, severe: 0, notifications: 0 };
  const listening = await loadListeningContext(prisma, tenantId, brandId, now);

  // --- Promote suggestions -------------------------------------------------
  const [contentRows, snapshotRows, campaignRows] = await Promise.all([
    prisma.contentItem.findMany({
      where: { tenantId, brandId },
      orderBy: { updatedAt: 'desc' },
      take: 300,
    }),
    prisma.postMetricSnapshot.findMany({ where: { tenantId, brandId } }),
    prisma.adCampaign.findMany({ where: { tenantId, brandId } }),
  ]);
  const candidates = contentRows.filter((c) => {
    if (c.archivedAt) return false;
    return (
      c.status === 'APPROVED' ||
      c.status === 'SCHEDULED' ||
      c.status === 'PUBLISHED_SAMPLE' ||
      c.approvalState === 'APPROVED' ||
      Boolean(c.publishedAt)
    );
  });
  const organicByContent = new Map<
    string,
    {
      impressions: number;
      reach: number;
      likes: number;
      comments: number;
      shares: number;
      views: number;
    }
  >();
  for (const snap of snapshotRows) {
    if (!snap.contentItemId || snap.excluded) continue;
    const agg = organicByContent.get(String(snap.contentItemId)) ?? {
      impressions: 0,
      reach: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      views: 0,
    };
    agg.impressions += Number(snap.impressions ?? 0);
    agg.reach += Number(snap.reach ?? 0);
    agg.likes += Number(snap.likes ?? 0);
    agg.comments += Number(snap.comments ?? 0);
    agg.shares += Number(snap.shares ?? 0);
    agg.views += Number(snap.views ?? 0);
    organicByContent.set(String(snap.contentItemId), agg);
  }
  const peerRates: number[] = [];
  const peerEngagements: number[] = [];
  for (const agg of organicByContent.values()) {
    const engagements = agg.likes + agg.comments + agg.shares;
    peerEngagements.push(engagements);
    if (agg.reach > 0) peerRates.push(engagements / agg.reach);
  }
  const promotedContentIds = new Set(
    campaignRows
      .map((c) => c.contentItemId)
      .filter(Boolean)
      .map(String),
  );
  const trendTerms = [
    ...listening.trends.map((t) => ({
      term: t.term,
      changePct: t.change_pct,
      mentions: 0,
    })),
    ...listening.clusters.map((c) => ({
      term: c.label,
      changePct: c.trend_pct,
      mentions: c.mentions,
    })),
  ].filter((t) => t.term);

  const existingSuggestions = await prisma.adAiSuggestion.findMany({
    where: { tenantId, brandId },
  });
  const existingByContent = new Map(existingSuggestions.map((s) => [String(s.contentItemId), s]));
  const qualifyingIds = new Set<string>();
  let suggestionCount = 0;
  for (const content of candidates) {
    const organicAgg = organicByContent.get(String(content.id)) ?? null;
    const scored = scorePromoteCandidate({
      contentItemId: String(content.id),
      channel: String(content.channel ?? ''),
      contentType: String(content.contentType ?? 'POST'),
      text: [content.titleEn, content.titleAr, content.captionEn, content.captionAr]
        .filter(Boolean)
        .join(' '),
      hasCreative: Boolean(content.previewAssetUrl || content.previewAssetId),
      hookType: (content.hookType as string | null) ?? null,
      ctaType: (content.ctaType as string | null) ?? null,
      labels: Array.isArray(content.labels) ? content.labels.map(String) : [],
      publishedAt: (content.publishedAt as Date | null) ?? null,
      updatedAt: (content.updatedAt as Date) ?? now,
      organic: organicAgg
        ? {
            ...organicAgg,
            engagementRate:
              organicAgg.reach > 0
                ? (organicAgg.likes + organicAgg.comments + organicAgg.shares) / organicAgg.reach
                : null,
          }
        : null,
      peerMedianEngagementRate: median(peerRates),
      peerMedianEngagements: median(peerEngagements),
      brandKeywords: voice.keywords,
      trendTerms,
      alreadyPromoted: promotedContentIds.has(String(content.id)),
      currency: 'USD',
      now,
    });
    if (scored.score < PROMOTE_SUGGESTION_MIN_SCORE) continue;
    qualifyingIds.add(String(content.id));
    suggestionCount += 1;
    const existing = existingByContent.get(String(content.id));
    let status = 'active';
    if (existing?.status === 'dismissed') status = 'dismissed';
    if (
      existing?.status === 'snoozed' &&
      existing.snoozedUntil &&
      new Date(existing.snoozedUntil as string).getTime() > now.getTime()
    ) {
      status = 'snoozed';
    }
    const data = {
      brandId,
      score: scored.score,
      status,
      dataSource: scored.data_source,
      signalsJson: JSON.stringify({
        components: scored.components,
        organic: scored.organic,
        content: {
          title_en: content.titleEn ?? null,
          title_ar: content.titleAr ?? null,
          channel: content.channel ?? null,
          content_type: content.contentType ?? null,
          preview_asset_url: content.previewAssetUrl ?? null,
          published_at: content.publishedAt
            ? new Date(content.publishedAt as string).toISOString()
            : null,
          status: content.status ?? null,
        },
      }),
      reasonsJson: JSON.stringify(scored.reasons),
      suggestedJson: JSON.stringify({
        platform: scored.suggested.platform,
        objective: scored.suggested.objective,
        audience: {
          locations: scored.suggested.audience.locations,
          age_min: scored.suggested.audience.ageMin,
          age_max: scored.suggested.audience.ageMax,
          genders: scored.suggested.audience.genders,
          interests: scored.suggested.audience.interests,
          languages: scored.suggested.audience.languages,
        },
        budget_total: scored.suggested.budget_total,
        budget_daily: scored.suggested.budget_daily,
        currency: scored.suggested.currency,
        duration_days: scored.suggested.duration_days,
      }),
      computedAt: now,
    };
    if (existing) {
      await prisma.adAiSuggestion.update({ where: { id: existing.id }, data });
    } else {
      await prisma.adAiSuggestion.create({
        data: {
          id: newId(),
          tenantId,
          contentItemId: String(content.id),
          snoozedUntil: null,
          dismissedBy: null,
          dismissedAt: null,
          ...data,
        },
      });
    }
  }
  // Expire active suggestions that no longer qualify (dismissed/snoozed stay).
  for (const existing of existingSuggestions) {
    if (existing.status === 'active' && !qualifyingIds.has(String(existing.contentItemId))) {
      await prisma.adAiSuggestion.update({
        where: { id: existing.id },
        data: { status: 'expired', computedAt: now },
      });
    }
  }

  // --- Campaign warnings + history ----------------------------------------
  const campaignIds = campaignRows.map((c) => String(c.id));
  const metricRows = campaignIds.length
    ? await prisma.adMetricDaily.findMany({ where: { tenantId } })
    : [];
  const metricsByCampaign = new Map<string, AdMetricRow[]>();
  for (const row of metricRows) {
    if (!campaignIds.includes(String(row.adCampaignId))) continue;
    const list = metricsByCampaign.get(String(row.adCampaignId)) ?? [];
    list.push(toMetricRow(row));
    metricsByCampaign.set(String(row.adCampaignId), list);
  }
  const contentById = new Map(contentRows.map((c) => [String(c.id), c]));
  const history: CampaignHistorySummary[] = campaignRows
    .filter((c) => c.status !== 'archived')
    .map((c) => {
      const metrics = metricsByCampaign.get(String(c.id)) ?? [];
      const totals = aggregateAdMetrics(metrics);
      const sources = new Set(metrics.map((m) => m.source));
      const linked = c.contentItemId ? contentById.get(String(c.contentItemId)) : undefined;
      return {
        campaignId: String(c.id),
        platform: (isAdPlatform(c.platform) ? c.platform : 'meta') as AdPlatform,
        objective: (isAdObjective(c.objective) ? c.objective : 'traffic') as AdObjective,
        status: String(c.status),
        mode: (c.mode as string | null) ?? null,
        source: sources.size === 0 ? 'none' : sources.size > 1 ? 'mixed' : [...sources][0]!,
        spend: totals.spend,
        impressions: totals.impressions,
        clicks: totals.clicks,
        conversions: totals.conversions,
        revenue: totals.revenue,
        interests: parseStoredAdAudience(String(c.audienceJson ?? '{}')).interests,
        hookType: (linked?.hookType as string | null) ?? null,
        ctaType: (linked?.ctaType as string | null) ?? null,
      };
    });

  const existingWarnings = await prisma.adAiWarning.findMany({
    where: { tenantId, brandId },
  });
  const existingWarningByKey = new Map(
    existingWarnings.map((w) => [`${String(w.adCampaignId)}:${String(w.code)}`, w]),
  );
  const currentWarningKeys = new Set<string>();
  let warningCount = 0;
  let severeCount = 0;
  let notifications = 0;
  const holderIds = await adsManageHolderIds(prisma, tenantId);

  for (const row of campaignRows) {
    const campaign = campaignForAnalysis(row);
    if (campaign.status !== 'active') continue;
    const metrics = metricsByCampaign.get(campaign.id) ?? [];
    const others = history.filter((h) => h.campaignId !== campaign.id && h.spend > 0);
    const otherTotals = others.reduce(
      (acc, h) => ({
        spend: acc.spend + h.spend,
        impressions: acc.impressions + h.impressions,
        clicks: acc.clicks + h.clicks,
        revenue: acc.revenue + h.revenue,
      }),
      { spend: 0, impressions: 0, clicks: 0, revenue: 0 },
    );
    const historySummary = others.length
      ? {
          ctr: otherTotals.impressions > 0 ? otherTotals.clicks / otherTotals.impressions : 0,
          cpc: otherTotals.clicks > 0 ? otherTotals.spend / otherTotals.clicks : 0,
          cpm:
            otherTotals.impressions > 0 ? (otherTotals.spend / otherTotals.impressions) * 1000 : 0,
          roas: otherTotals.spend > 0 ? otherTotals.revenue / otherTotals.spend : 0,
          campaigns: others.length,
        }
      : null;
    const drafts = evaluateCampaignWarnings({
      campaign,
      metrics,
      history: historySummary,
      now,
    });
    const summary = aggregateAdMetrics(metrics);
    for (const draft of drafts) {
      const key = `${campaign.id}:${draft.code}`;
      currentWarningKeys.add(key);
      warningCount += 1;
      if (draft.severity === 'severe') severeCount += 1;
      const existing = existingWarningByKey.get(key);
      const wasSevere = existing?.severity === 'severe';
      const reopened = existing?.status === 'resolved';
      const status = reopened
        ? 'open'
        : existing && ['acknowledged', 'applied'].includes(String(existing.status))
          ? String(existing.status)
          : 'open';
      const data = {
        brandId,
        severity: draft.severity,
        status,
        signalsJson: JSON.stringify(draft.signals),
        actionsJson: JSON.stringify(draft.actions),
        metricsJson: JSON.stringify({
          summary,
          campaign: {
            name: row.name ?? null,
            platform: campaign.platform,
            objective: campaign.objective,
            mode: campaign.mode,
            origin: row.origin ?? 'oma',
            budget_total: campaign.budgetTotal,
            budget_daily: campaign.budgetDaily,
            currency: campaign.currency,
            start_date: campaign.startDate,
            end_date: campaign.endDate,
          },
          analysis_en: draft.analysis_en,
          analysis_ar: draft.analysis_ar,
          benchmark_basis: 'objective_reference_and_brand_history',
        }),
        lastSeenAt: now,
        ...(reopened ? { notifiedAt: null } : {}),
      };
      let warningId: string;
      if (existing) {
        warningId = String(existing.id);
        await prisma.adAiWarning.update({ where: { id: existing.id }, data });
      } else {
        warningId = newId();
        await prisma.adAiWarning.create({
          data: {
            id: warningId,
            tenantId,
            adCampaignId: campaign.id,
            code: draft.code,
            firstSeenAt: now,
            acknowledgedBy: null,
            acknowledgedAt: null,
            appliedAction: null,
            appliedBy: null,
            appliedAt: null,
            appliedResultJson: null,
            notifiedAt: null,
            ...data,
          },
        });
      }
      const shouldNotify =
        draft.severity === 'severe' &&
        status === 'open' &&
        (!existing || !wasSevere || reopened) &&
        holderIds.length > 0;
      if (shouldNotify) {
        const day = now.toISOString().slice(0, 10);
        const res = await prisma.notification
          .createMany({
            data: holderIds.map((userId) => ({
              id: newId(),
              tenantId,
              recipientUserId: userId,
              type: 'ads.ai_warning_severe',
              objectType: 'AdAiWarning',
              objectId: warningId,
              deepLinkPath: `/app/ads?campaign=${encodeURIComponent(campaign.id)}&warning=${encodeURIComponent(warningId)}`,
              dedupeKey: `ads.ai_warning_severe:${warningId}:${userId}:${day}`,
            })),
            skipDuplicates: true,
          })
          .catch(() => ({ count: 0 }));
        notifications += res.count;
        if (res.count > 0) {
          await prisma.adAiWarning.update({
            where: { id: warningId },
            data: { notifiedAt: now },
          });
        }
      }
    }
  }
  // Resolve warnings whose trigger disappeared.
  for (const existing of existingWarnings) {
    const key = `${String(existing.adCampaignId)}:${String(existing.code)}`;
    if (
      ['open', 'acknowledged'].includes(String(existing.status)) &&
      !currentWarningKeys.has(key)
    ) {
      await prisma.adAiWarning.update({
        where: { id: existing.id },
        data: { status: 'resolved', lastSeenAt: now },
      });
    }
  }

  // --- Insights payload -----------------------------------------------------
  const activeCampaigns = campaignRows.filter((c) => c.status === 'active');
  const allMetrics = [...metricsByCampaign.values()].flat();
  const totals = aggregateAdMetrics(allMetrics);
  const patterns = crossCampaignPatterns(history);
  const forecastPlatform = patterns.best_platform?.platform ?? 'meta';
  const forecastObjective = patterns.best_objective?.objective ?? 'traffic';
  const activeBudget = activeCampaigns.reduce((t, c) => t + money(c.budgetTotal), 0);
  const forecastBudget =
    activeCampaigns.length > 0
      ? Math.max(50, Math.round(activeBudget / activeCampaigns.length))
      : 300;
  const forecast = forecastNextCampaign({
    history,
    platform: forecastPlatform,
    objective: forecastObjective,
    budgetTotal: forecastBudget,
    durationDays: 7,
  });
  const allocation = suggestBudgetAllocation({
    history,
    totalBudget: activeBudget > 0 ? activeBudget : forecastBudget,
  });
  const anomalies = activeCampaigns.flatMap((row) => {
    const campaign = campaignForAnalysis(row);
    return detectAdAnomalies({
      metrics: metricsByCampaign.get(campaign.id) ?? [],
      budgetTotal: campaign.budgetTotal,
      endDate: campaign.endDate,
      status: campaign.status,
      now,
    }).map((a) => ({ ...a, campaign_id: campaign.id, campaign_name: row.name ?? null }));
  });
  const dataSources = {
    demo: history.filter((h) => h.source === 'demo').length,
    platform: history.filter((h) => h.source === 'platform').length,
    mixed: history.filter((h) => h.source === 'mixed').length,
    none: history.filter((h) => h.source === 'none').length,
  };
  const narrative = buildInsightsNarrative({
    brandName: voice.brandName,
    activeCampaigns: activeCampaigns.length,
    totalCampaigns: history.length,
    spend: totals.spend,
    currency: String(activeCampaigns[0]?.currency ?? campaignRows[0]?.currency ?? 'USD'),
    ctr: totals.ctr,
    roas: totals.roas,
    severeWarnings: severeCount,
    warningCount,
    patterns,
    forecast,
    dataSources,
  });
  const payload: Record<string, unknown> = {
    brand_id: brandId,
    computed_at: now.toISOString(),
    generated_at: now.toISOString(),
    summary: { en: narrative.en, ar: narrative.ar },
    totals: {
      campaigns: history.length,
      active_campaigns: activeCampaigns.length,
      spend: totals.spend,
      impressions: totals.impressions,
      clicks: totals.clicks,
      conversions: totals.conversions,
      ctr: totals.ctr,
      cpc: totals.cpc,
      cpm: totals.cpm,
      roas: totals.roas,
      currency: String(activeCampaigns[0]?.currency ?? campaignRows[0]?.currency ?? 'USD'),
    },
    narrative: {
      en: narrative.en,
      ar: narrative.ar,
      bullets_en: narrative.bullets_en,
      bullets_ar: narrative.bullets_ar,
      ai_enriched: false,
      ai_error_code: null as string | null,
      narrative_ai: null as string | null,
    },
    patterns,
    forecast: {
      ...forecast,
      summary_en: `Next ${forecast.platform}/${forecast.objective} campaign at ${forecast.budget_total}: ~${forecast.predicted.impressions} impressions, ~${forecast.predicted.clicks} clicks, ~${forecast.predicted.conversions} conversions (confidence ${forecast.confidence}).`,
      summary_ar: `الحملة التالية ${forecast.platform}/${forecast.objective} بميزانية ${forecast.budget_total}: نحو ${forecast.predicted.impressions} ظهور و${forecast.predicted.clicks} نقرة و${forecast.predicted.conversions} تحويل (الثقة ${forecast.confidence}).`,
    },
    budget_allocation: allocation,
    anomalies,
    warnings: { open: warningCount, severe: severeCount },
    suggestions: { promote_worthy: suggestionCount },
    listening: {
      brand_sentiment: listening.brand_sentiment,
      competitor_sentiment: listening.competitor_sentiment,
      alerts: listening.alerts,
    },
    data_sources: dataSources,
    data_basis_label_en:
      dataSources.platform === 0 && dataSources.demo > 0
        ? 'Demo-simulated metrics; connect a live ad account for platform data.'
        : dataSources.platform > 0
          ? 'Includes live platform metrics.'
          : 'No campaign metrics yet.',
    data_basis_label_ar:
      dataSources.platform === 0 && dataSources.demo > 0
        ? 'مقاييس محاكاة تجريبية؛ اربط حسابًا إعلانيًا حيًا لبيانات المنصة.'
        : dataSources.platform > 0
          ? 'يشمل مقاييس حية من المنصة.'
          : 'لا مقاييس حملات بعد.',
  };
  const existingInsight = await prisma.adAiInsight.findFirst({
    where: { tenantId, brandId },
  });
  const insightData = {
    payloadJson: JSON.stringify(payload),
    aiEnriched: false,
    aiErrorCode: null,
    computedAt: now,
  };
  if (existingInsight) {
    await prisma.adAiInsight.update({ where: { id: existingInsight.id }, data: insightData });
  } else {
    await prisma.adAiInsight.create({
      data: { id: newId(), tenantId, brandId, ...insightData },
    });
  }

  return {
    suggestions: suggestionCount,
    warnings: warningCount,
    severe: severeCount,
    notifications,
  };
}

export async function recomputeAdsIntelligence(
  tenantId: string,
  opts: { brandId?: string; now?: Date; prisma?: AdsAiPrisma } = {},
): Promise<AdsAiRecomputeResult> {
  const prisma = opts.prisma ?? adsAiPrisma();
  const now = opts.now ?? new Date();
  const brands = opts.brandId
    ? await prisma.brandWorkspace.findMany({
        where: { tenantId, id: opts.brandId, deletedAt: null },
      })
    : await prisma.brandWorkspace.findMany({
        where: { tenantId, deletedAt: null },
        take: 100,
      });
  const totals = { suggestions: 0, warnings: 0, severe: 0, notifications: 0 };
  for (const brand of brands) {
    const res = await recomputeBrand(prisma, tenantId, String(brand.id), now);
    totals.suggestions += res.suggestions;
    totals.warnings += res.warnings;
    totals.severe += res.severe;
    totals.notifications += res.notifications;
  }
  return {
    tenant_id: tenantId,
    brands: brands.length,
    suggestions: totals.suggestions,
    warnings: totals.warnings,
    severe_warnings: totals.severe,
    notifications: totals.notifications,
    insights: brands.length,
    computed_at: now.toISOString(),
  };
}

/**
 * Worker tick: recompute brands with active campaigns whose insight is stale
 * (>6h). Bounded per tick; per-brand failures are counted, never fatal.
 * ADS_AI_JOB=false disables. Deterministic only — no AI provider calls.
 */
export async function runAdsAiTick(
  opts: {
    now?: Date;
    env?: NodeJS.ProcessEnv;
    prisma?: AdsAiPrisma;
    limit?: number;
    force?: boolean;
  } = {},
): Promise<{ skipped: boolean; computed: number; failed: number; notifications: number }> {
  const env = opts.env ?? process.env;
  if (env.ADS_AI_JOB === 'false') {
    return { skipped: true, computed: 0, failed: 0, notifications: 0 };
  }
  const prisma = opts.prisma ?? adsAiPrisma();
  const now = opts.now ?? new Date();
  const limit = Math.min(100, Math.max(1, opts.limit ?? 50));
  const active = await prisma.adCampaign.findMany({
    where: { status: 'active' },
    take: 500,
  });
  const keys = [
    ...new Map(
      active.map((c) => [
        `${String(c.tenantId)}:${String(c.brandId)}`,
        { tenantId: String(c.tenantId), brandId: String(c.brandId) },
      ]),
    ).values(),
  ].slice(0, limit);
  let computed = 0;
  let failed = 0;
  let notifications = 0;
  for (const key of keys) {
    try {
      if (!opts.force) {
        const insight = await prisma.adAiInsight.findFirst({
          where: { tenantId: key.tenantId, brandId: key.brandId },
        });
        if (
          insight?.computedAt &&
          now.getTime() - new Date(insight.computedAt as string).getTime() < 6 * 60 * 60 * 1000
        ) {
          continue;
        }
      }
      const res = await recomputeAdsIntelligence(key.tenantId, {
        brandId: key.brandId,
        now,
        prisma,
      });
      notifications += res.notifications;
      computed += 1;
    } catch {
      failed += 1;
    }
  }
  return { skipped: false, computed, failed, notifications };
}
