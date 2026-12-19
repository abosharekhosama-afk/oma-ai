/**
 * Production Content API client + adapter to stage3 ContentRow shape.
 */
import { api, invalidateApiCache } from './api';
import { mapLimit } from './map-limit';
import type { ContentRow } from './demo/stage3-campaigns';
import type { ApiLocale } from './campaign-api';
import {
  listBrandsProduction,
  listAllCampaigns,
  listCampaignsForBrand,
  toCampaignRow,
} from './campaign-api';
import { scopeBrands } from './active-brand';
import type { CampaignRow } from './demo/stage3-campaigns';

export type ApiContentWorkflow = {
  plannedAt: string | null;
  scheduleState: 'UNSCHEDULED' | 'SCHEDULED';
  approvalState: string;
  policy: 'NONE' | 'OPTIONAL' | 'REQUIRED';
  approverApproved: number;
  approverRequired: number;
  scheduleBlocked: boolean;
  publishDisplay: string;
  publishingConnected: boolean;
};

export type ApiPublishTarget = {
  id: string;
  social_page_id: string;
  network?: string | null;
  state: string;
  external_post_id?: string | null;
  external_post_url?: string | null;
  last_error?: string | null;
};

export type ApiContentPublishing = {
  social_page_id: string | null;
  social_page_ids?: string[];
  rollup_state?: string;
  publish_targets?: ApiPublishTarget[];
  state: string;
  attempts: number;
  last_error: string | null;
  worker_picked_at: string | null;
  skip_reason: string | null;
  next_publish_at: string | null;
  external_post_url: string | null;
  published_at: string | null;
};

export type ApiContent = {
  id: string;
  tenant_id: string;
  brand_id: string;
  campaign_id: string | null;
  title: ApiLocale;
  caption: ApiLocale | null;
  content_type: ContentRow['contentType'];
  channel: string;
  track: ContentRow['track'];
  status: ContentRow['status'];
  approval_state: string;
  schedule_state: string;
  planned_at: string | null;
  scheduled_at: string | null;
  timezone: string;
  approver_required: number;
  approver_approved: number;
  preview_asset_url: string | null;
  labels: string[];
  assignee_user_id: string | null;
  assignee_name?: string | null;
  client_visible: boolean;
  archived_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  media_asset_ids?: string[];
  workflow: ApiContentWorkflow;
  publishing?: ApiContentPublishing;
  /** Schedule checklist (DEC-023/024). */
  schedule_readiness?: ApiScheduleReadiness | null;
  /** Planned vs Scheduled placement (DEC-023). */
  calendar?: { state: string; at: string | null };
  /** AI provenance + human-review gate (DEC-024). */
  ai?: ApiContentAi;
  /** Multi-level approval summary (DEC-026); null in counter mode. */
  approval_levels?: ApiApprovalLevelsSummary | null;
};

export type ApiScheduleBlocker = {
  code:
    | 'ARCHIVED'
    | 'REJECTED'
    | 'APPROVAL_REQUIRED'
    | 'AI_REVIEW_REQUIRED'
    | 'NO_CONNECTED_ACCOUNT'
    | 'ACCOUNT_NOT_CONNECTED'
    | 'CHANNEL_NOT_CONNECTED'
    | string;
  social_page_id?: string;
  network?: string;
  account_status?: string;
  issue_code?: string;
};

export type ApiScheduleReadiness = { ready: boolean; blockers: ApiScheduleBlocker[] };

export type ApiContentAi = {
  assisted: boolean;
  run_ids: string[];
  reviewed_at: string | null;
  reviewed_by: string | null;
  review_required: boolean;
};

export type ApiApprovalLevelsSummary = {
  total: number;
  completed: number;
  current: { position: number; name: ApiLocale } | null;
};

/** Returned when an edit reset an approval instead of being blocked (DEC-025). */
export type ApiApprovalReset = { from: string; fields: string[]; unscheduled: boolean };

export const APPROVAL_RESET_EVENT = 'oma:approval-reset';

/** Tell the editor that an edit reset the approval so it can explain why (DEC-025). */
function notifyApprovalReset(contentId: string, reset: ApiApprovalReset | undefined) {
  if (!reset || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(APPROVAL_RESET_EVENT, { detail: { contentId, ...reset } }));
}

export type ContentPublishTargetRow = {
  id: string;
  socialPageId: string;
  network?: string | null;
  state: string;
  externalPostId?: string | null;
  externalPostUrl?: string | null;
  lastError?: string | null;
};

export type ContentRowExtra = ContentRow & {
  approvalPolicy?: 'NONE' | 'OPTIONAL' | 'REQUIRED';
  scheduleBlocked?: boolean;
  labels?: string[];
  clientVisible?: boolean;
  requestId?: string | null;
  taskId?: string | null;
  socialPageId?: string | null;
  socialPageIds?: string[];
  publishTargets?: ContentPublishTargetRow[];
  publishRollupState?: string;
  publishState?: string;
  publishError?: string | null;
  workerPickedAt?: string | null;
  publishSkipReason?: string | null;
  nextPublishAt?: string | null;
  publishedAt?: string | null;
  externalPostUrl?: string | null;
  timezone?: string;
  syncGroupId?: string | null;
  /** A/B caption test this post belongs to (variantLabel A or B). */
  variantGroupId?: string | null;
  variantLabel?: string | null;
  hookType?: string | null;
  ctaType?: string | null;
  preferredAudience?: string | null;
  /** DEC-029 4.4: strategy context of plan posts. */
  strategyVersionId?: string | null;
  pillarKey?: string | null;
  /** Pillar display name (en/ar) resolved by the API for plan posts. */
  pillarName?: { en: string; ar: string } | null;
  targetKeyword?: string | null;
  mediaAssetIds?: string[];
  scheduleReadiness?: ApiScheduleReadiness | null;
  calendarState?: string | null;
  ai?: ApiContentAi | null;
  approvalLevels?: ApiApprovalLevelsSummary | null;
};

const asString = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const asStringArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x)) : [];
const asCount = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
/** Locale copy from the API; legacy/malformed rows may carry a bare string or nulls. */
function asLocaleCopy(v: unknown): { en: string; ar: string } {
  if (typeof v === 'string') return { en: v, ar: v };
  if (v && typeof v === 'object') {
    const o = v as { en?: unknown; ar?: unknown };
    return { en: asString(o.en), ar: asString(o.ar) };
  }
  return { en: '', ar: '' };
}

export function toContentRow(c: ApiContent): ContentRowExtra {
  return {
    id: c.id,
    campaignId: asString(c.campaign_id),
    brandId: asString(c.brand_id),
    title: asLocaleCopy(c.title),
    track: (asString(c.track, 'ORGANIC') || 'ORGANIC') as ContentRow['track'],
    channel: asString(c.channel),
    contentType: (asString(c.content_type, 'POST') || 'POST') as ContentRow['contentType'],
    status: (asString(c.status, 'DRAFT') || 'DRAFT') as ContentRow['status'],
    scheduledAt: typeof c.scheduled_at === 'string' ? c.scheduled_at : null,
    plannedAt: typeof c.planned_at === 'string' ? c.planned_at : undefined,
    scheduleState: (asString(c.schedule_state, 'UNSCHEDULED') ||
      'UNSCHEDULED') as ContentRow['scheduleState'],
    approvalState: (asString(c.approval_state, 'NOT_REQUESTED') ||
      'NOT_REQUESTED') as ContentRow['approvalState'],
    approverApproved: asCount(c.approver_approved, 0),
    approverRequired: asCount(c.approver_required, 1),
    assignee: typeof c.assignee_name === 'string' ? c.assignee_name.trim() : '',
    previewAsset: asString(c.preview_asset_url),
    deliverableId: null,
    caption: c.caption == null ? undefined : asLocaleCopy(c.caption),
    labels: asStringArray(c.labels),
    clientVisible: c.client_visible !== false,
    socialPageId: c.publishing?.social_page_id ?? null,
    socialPageIds: asStringArray(c.publishing?.social_page_ids).length
      ? asStringArray(c.publishing?.social_page_ids)
      : c.publishing?.social_page_id
        ? [c.publishing.social_page_id]
        : [],
    publishTargets: (Array.isArray(c.publishing?.publish_targets)
      ? c.publishing.publish_targets
      : []
    ).map((t) => ({
      id: t.id,
      socialPageId: t.social_page_id,
      network: t.network ?? null,
      state: t.state,
      externalPostId: t.external_post_id ?? null,
      externalPostUrl: t.external_post_url ?? null,
      lastError: t.last_error ?? null,
    })),
    publishRollupState: c.publishing?.rollup_state ?? 'NONE',
    publishState: c.publishing?.state ?? 'NONE',
    publishError: c.publishing?.last_error ?? null,
    workerPickedAt: c.publishing?.worker_picked_at ?? null,
    publishSkipReason: c.publishing?.skip_reason ?? null,
    nextPublishAt: c.publishing?.next_publish_at ?? null,
    publishedAt: c.publishing?.published_at ?? null,
    externalPostUrl: c.publishing?.external_post_url ?? null,
    timezone: asString(c.timezone) || undefined,
    syncGroupId: (c as { sync_group_id?: string | null }).sync_group_id ?? null,
    variantGroupId: (c as { variant_group_id?: string | null }).variant_group_id ?? null,
    variantLabel: (c as { variant_label?: string | null }).variant_label ?? null,
    hookType: (c as { hook_type?: string | null }).hook_type ?? null,
    ctaType: (c as { cta_type?: string | null }).cta_type ?? null,
    preferredAudience: (c as { preferred_audience?: string | null }).preferred_audience ?? null,
    strategyVersionId: (c as { strategy_version_id?: string | null }).strategy_version_id ?? null,
    pillarKey: (c as { pillar_key?: string | null }).pillar_key ?? null,
    pillarName: (c as { pillar_name?: unknown }).pillar_name
      ? asLocaleCopy((c as { pillar_name?: unknown }).pillar_name)
      : null,
    targetKeyword: (c as { target_keyword?: string | null }).target_keyword ?? null,
    mediaAssetIds: asStringArray(c.media_asset_ids),
    approvalPolicy: c.workflow?.policy,
    scheduleBlocked: c.workflow?.scheduleBlocked,
    scheduleReadiness: c.schedule_readiness ?? null,
    calendarState: c.calendar?.state ?? null,
    ai: c.ai ?? null,
    approvalLevels: c.approval_levels ?? null,
  };
}

/** Stable view URLs for each attached media asset (carousel). */
export function contentMediaUrls(row: {
  previewAsset?: string | null;
  mediaAssetIds?: string[] | null;
}): string[] {
  const ids = Array.isArray(row.mediaAssetIds)
    ? row.mediaAssetIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
    : [];
  if (ids.length) return ids.map((id) => `/api/v1/media/${id}/view`);
  return row.previewAsset ? [row.previewAsset] : [];
}

export async function listContentForBrand(
  brandId: string,
  query?: {
    campaignId?: string;
    status?: string;
    track?: string;
    q?: string;
    /** Calendar month range [from,to) ISO; includeUndated keeps saved column. */
    from?: string;
    to?: string;
    includeUndated?: boolean;
  },
): Promise<ApiContent[]> {
  const params = new URLSearchParams();
  if (query?.campaignId) params.set('campaignId', query.campaignId);
  if (query?.status) params.set('status', query.status);
  if (query?.track) params.set('track', query.track);
  if (query?.q) params.set('q', query.q);
  if (query?.from) params.set('from', query.from);
  if (query?.to) params.set('to', query.to);
  if (query?.includeUndated) params.set('include_undated', 'true');
  params.set('limit', '200');
  const qs = params.toString();
  const res = await api<{ data: ApiContent[] }>(
    `/api/v1/brands/${brandId}/content${qs ? `?${qs}` : ''}`,
  );
  return res.data ?? [];
}

const BRAND_FETCH_CONCURRENCY = 4;

export async function listAllContent(brandIds: string[]): Promise<ApiContent[]> {
  const batches = await mapLimit(brandIds, BRAND_FETCH_CONCURRENCY, (id) =>
    listContentForBrand(id).catch(() => [] as ApiContent[]),
  );
  return batches.flat();
}

/* ── Calendar month cache: visited months reopen instantly; adjacent prefetched idle ── */
const monthRangeCache = new Map<string, Promise<ApiContent[]>>();
export function calendarMonthRange(year: number, monthIndex: number): { from: string; to: string } {
  // Pad a week each side so spill-over grid days are covered.
  const from = new Date(Date.UTC(year, monthIndex, 1 - 7)).toISOString();
  const to = new Date(Date.UTC(year, monthIndex + 1, 1 + 7)).toISOString();
  return { from, to };
}
export function listContentMonth(
  brandIds: string[],
  year: number,
  monthIndex: number,
): Promise<ApiContent[]> {
  const { from, to } = calendarMonthRange(year, monthIndex);
  const key = `${brandIds.slice().sort().join(',')}|${from}|${to}`;
  const hit = monthRangeCache.get(key);
  if (hit) return hit;
  const run = mapLimit(brandIds, BRAND_FETCH_CONCURRENCY, (id) =>
    listContentForBrand(id, { from, to, includeUndated: true }).catch(() => [] as ApiContent[]),
  ).then((batches) => batches.flat());
  monthRangeCache.set(key, run);
  // Keep cache small: current ± neighbours are what matter.
  if (monthRangeCache.size > 12) {
    const oldest = monthRangeCache.keys().next().value;
    if (oldest && oldest !== key) monthRangeCache.delete(oldest);
  }
  void run.catch(() => monthRangeCache.delete(key));
  return run;
}
export function prefetchContentMonth(brandIds: string[], year: number, monthIndex: number) {
  const run = () => void listContentMonth(brandIds, year, monthIndex).catch(() => undefined);
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 3000 });
  else if (typeof window !== 'undefined') window.setTimeout(run, 400);
}

export async function getContentProduction(contentId: string): Promise<{
  data: ApiContent;
  approval_events: unknown[];
}> {
  return api(`/api/v1/content/${contentId}`);
}

export async function createContentProduction(input: {
  brandId: string;
  title: ApiLocale | string;
  caption?: ApiLocale | string;
  campaignId?: string | null;
  contentType: ContentRow['contentType'];
  channel: string;
  track?: ContentRow['track'];
  plannedAt?: string | null;
  labels?: string[];
  /** WorkDrive MediaAsset (kind posts) shown as the post media. */
  preview_asset_id?: string | null;
  /** Ordered WorkDrive MediaAsset ids attached to the post. */
  media_asset_ids?: string[] | null;
  /** AI runs whose output is in the post (DEC-024). */
  ai_run_ids?: string[];
}): Promise<ApiContent> {
  const { brandId, ...body } = input;
  const res = await api<{ data: ApiContent }>(`/api/v1/brands/${brandId}/content`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return res.data;
}

export async function setContentPublishTarget(
  contentId: string,
  socialPageId: string | null,
  socialPageIds?: string[],
) {
  const body = socialPageIds !== undefined ? { socialPageIds } : { socialPageId };
  const res = await api<{
    data: {
      approval_reset?: ApiApprovalReset;
      id: string;
      social_page_id: string | null;
      social_page_ids?: string[];
      publish_state: string;
      publish_targets?: Array<{
        id: string;
        social_page_id: string;
        state: string;
        external_post_url?: string | null;
        last_error?: string | null;
      }>;
    };
  }>(`/api/v1/content/${contentId}/publish-target`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  notifyApprovalReset(contentId, res.data.approval_reset);
  return res;
}

export async function updateContentProduction(
  contentId: string,
  patch: Record<string, unknown>,
): Promise<ApiContent> {
  const res = await api<{ data: ApiContent; approval_reset?: ApiApprovalReset }>(
    `/api/v1/content/${contentId}`,
    { method: 'PATCH', body: JSON.stringify(patch) },
  );
  notifyApprovalReset(contentId, res.approval_reset);
  return res.data;
}

export async function requestContentApproval(contentId: string, note?: ApiLocale | string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/request-approval`, {
    method: 'POST',
    body: JSON.stringify({ note }),
  });
  return res.data;
}

export async function approveContent(contentId: string, note?: ApiLocale | string, level?: number) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/approve`, {
    method: 'POST',
    body: JSON.stringify({ note, ...(level ? { level } : {}) }),
  });
  return res.data;
}

/** Explicit unlock of approved content; a reason is required (DEC-025). */
export async function reopenContent(contentId: string, reason: string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/reopen`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
  return res.data;
}

/** Human confirmation that AI-generated copy was reviewed (DEC-024). */
export async function confirmAiReview(contentId: string, note?: string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/ai-review`, {
    method: 'POST',
    body: JSON.stringify(note ? { note } : {}),
  });
  return res.data;
}

export type ApiApprovalDecision = {
  user_id: string;
  user_name: string | null;
  decision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REJECTED' | string;
  note: ApiLocale | null;
  at: string;
};

export type ApiApprovalLevel = {
  position: number;
  name: ApiLocale;
  min_approvals: number;
  approver_user_ids: string[];
  approvers: Array<{ id: string; name: string | null; email: string | null }>;
};

export type ApiApprovalProgress = {
  mode: 'levels' | 'counter';
  approval_state: string;
  round_started_at: string | null;
  approver_required: number;
  approver_approved: number;
  levels: Array<
    ApiApprovalLevel & {
      status: 'done' | 'current' | 'waiting' | 'changes_requested' | 'rejected';
      approvals: number;
      decisions: ApiApprovalDecision[];
    }
  >;
  decisions: ApiApprovalDecision[];
};

export async function getApprovalProgress(contentId: string) {
  const path = `/api/v1/content/${contentId}/approval`;
  invalidateApiCache(path);
  const res = await api<{ data: ApiApprovalProgress }>(path);
  return res.data;
}

export type ApprovalLevelInput = {
  name: ApiLocale;
  min_approvals: number;
  approver_user_ids: string[];
};

export async function getWorkspaceApprovalLevels() {
  invalidateApiCache('/api/v1/workspace/approval-levels');
  const res = await api<{ data: { levels: ApiApprovalLevel[] } }>(
    '/api/v1/workspace/approval-levels',
  );
  return res.data.levels;
}

export async function saveWorkspaceApprovalLevels(levels: ApprovalLevelInput[]) {
  const res = await api<{ data: { levels: ApiApprovalLevel[] } }>(
    '/api/v1/workspace/approval-levels',
    { method: 'PUT', body: JSON.stringify({ levels }) },
  );
  return res.data.levels;
}

export async function enqueueContent(contentId: string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/enqueue`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return res.data;
}

export async function scheduleContent(
  contentId: string,
  input: { scheduledAt: string; timezone?: string },
) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/schedule`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.data;
}

export async function unscheduleContent(contentId: string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/unschedule`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return res.data;
}

export async function archiveContent(contentId: string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/archive`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return res.data;
}

export async function duplicateContent(contentId: string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/duplicate`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return res.data;
}

export async function getContentPreferences(brandId: string) {
  return api<{
    data: {
      brand_id: string;
      approval_policy: string;
      approval_mode?: string;
      approval_policy_source?: 'brand' | 'workspace';
      required_approvers?: number;
      schedule_on_approval?: boolean;
      lock_after_approval?: boolean;
      reminder_pending_approvals?: boolean;
      default_timezone: string;
      preview_style?: string;
      accent_color?: string | null;
    };
  }>(`/api/v1/brands/${brandId}/content-preferences`);
}

export async function updateContentPreferences(
  brandId: string,
  patch: { defaultTimezone?: string; previewStyle?: string; accentColor?: string | null },
) {
  return api(`/api/v1/brands/${brandId}/content-preferences`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

type ContentWorkspaceBrand = {
  id: string;
  name: { en: string; ar: string };
  state: string;
  profileStatus: string;
  strategyId: null;
  timezone?: string;
  logoUrl?: string | null;
  previewStyle?: string;
  accentColor?: string | null;
};

type ContentWorkspacePayload = {
  /** Brands in the active-brand scope; content/campaign rows are loaded for these only. */
  brands: ContentWorkspaceBrand[];
  /** Every workspace brand, for in-context selectors (calendar filter, copy-to). */
  allBrands: ContentWorkspaceBrand[];
  campaigns: CampaignRow[];
  content: ContentRow[];
  policy: 'NONE' | 'OPTIONAL' | 'REQUIRED';
  remainingBrandIds: string[];
};

let fastWorkspaceInflight: Promise<ContentWorkspacePayload> | null = null;

/** Clear coalesced fast-path loader (e.g. after brand switch). */
export function resetContentWorkspaceLoadCoalescing() {
  fastWorkspaceInflight = null;
}

/** Load brands + campaigns + content for Content Plan screen (production).
 *  Fast path: primary brand first so the calendar can paint quickly.
 *  Pass `{ full: true }` or call `loadContentWorkspaceRest` for remaining brands.
 */
export async function loadContentWorkspace(opts?: {
  full?: boolean;
}): Promise<ContentWorkspacePayload> {
  const full = opts?.full ?? false;
  if (!full && fastWorkspaceInflight) return fastWorkspaceInflight;

  const run = (async (): Promise<ContentWorkspacePayload> => {
    const allBrandRows = await listBrandsProduction();
    const brandRows = scopeBrands(allBrandRows);
    const brandIds = brandRows.map((b) => b.id);
    const primary = brandIds[0];
    const rest = brandIds.slice(1);

    // Content, campaigns and prefs depend only on the brand ids: fetch them in
    // parallel instead of content first, then campaigns+prefs (a full extra
    // round-trip of skeleton time on the main content page).
    const [contentItems, campaigns, prefs] = await Promise.all([
      primary
        ? opts?.full
          ? listAllContent(brandIds)
          : listContentForBrand(primary).catch(() => [] as ApiContent[])
        : Promise.resolve([] as ApiContent[]),
      primary
        ? opts?.full
          ? listAllCampaigns(brandIds).catch(
              () => [] as Awaited<ReturnType<typeof listAllCampaigns>>,
            )
          : listCampaignsForBrand(primary).catch(
              () => [] as Awaited<ReturnType<typeof listCampaignsForBrand>>,
            )
        : Promise.resolve([]),
      primary
        ? getContentPreferences(primary)
            .then((p) => p.data)
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    const policy =
      (prefs?.approval_policy as 'NONE' | 'OPTIONAL' | 'REQUIRED' | undefined) || 'OPTIONAL';

    const toBrand = (b: (typeof allBrandRows)[number]): ContentWorkspaceBrand => ({
      id: b.id,
      name: { en: b.name, ar: b.name },
      state: b.status === 'ARCHIVED' ? 'draft' : 'healthy',
      profileStatus: b.status,
      strategyId: null,
      timezone: b.timezone,
      logoUrl: b.logo_url ?? null,
      previewStyle: b.id === primary ? prefs?.preview_style || 'default' : 'default',
      accentColor: b.id === primary ? (prefs?.accent_color ?? null) : null,
    });
    return {
      brands: brandRows.map(toBrand),
      allBrands: allBrandRows.map(toBrand),
      campaigns: (Array.isArray(campaigns) ? campaigns : []).map((c) => toCampaignRow(c)),
      content: contentItems.map((c) => toContentRow(c)),
      policy,
      remainingBrandIds: opts?.full ? [] : rest,
    };
  })();

  if (!full) {
    fastWorkspaceInflight = run;
    void run.finally(() => {
      if (fastWorkspaceInflight === run) fastWorkspaceInflight = null;
    });
  }
  return run;
}

/** Background hydrate remaining brands after first paint. */
/** All brands — for Schedule / cross-workspace planning surfaces. */
export async function loadScheduleWorkspace(): Promise<{
  brands: Awaited<ReturnType<typeof loadContentWorkspace>>['brands'];
  campaigns: CampaignRow[];
  content: ContentRow[];
  policy: 'NONE' | 'OPTIONAL' | 'REQUIRED';
}> {
  const ws = await loadContentWorkspace({ full: true });
  return {
    brands: ws.brands,
    campaigns: ws.campaigns,
    content: ws.content,
    policy: ws.policy,
  };
}

export async function loadContentWorkspaceRest(brandIds: string[]): Promise<{
  campaigns: CampaignRow[];
  content: ContentRow[];
}> {
  if (!brandIds.length) return { campaigns: [], content: [] };
  const contentItems = await listAllContent(brandIds);
  const campaigns = await listAllCampaigns(brandIds).catch(() => []);
  return {
    campaigns: campaigns.map((c) => toCampaignRow(c)),
    content: contentItems.map((c) => toContentRow(c)),
  };
}

/** User-facing message for a failed content request (already localized by `api`). */
export function contentApiError(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const e = err as { message?: string; status?: number };
    if (typeof e.status === 'number' && e.message) return e.message;
  }
  return fallback;
}

export type ApiDayNote = {
  id: string;
  brand_id: string;
  day_key: string;
  text: { en: string; ar: string };
  color: string;
  locked: boolean;
  visibility?: 'only_me' | 'team' | 'all';
  created_by?: string;
};

export async function listDayNotes(brandId: string, from?: string, to?: string) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  const res = await api<{ data: ApiDayNote[] }>(
    `/api/v1/brands/${brandId}/day-notes${qs ? `?${qs}` : ''}`,
  );
  return res.data ?? [];
}

export async function upsertDayNote(
  brandId: string,
  input: {
    dayKey: string;
    text?: string;
    color?: string;
    locked?: boolean;
    visibility?: 'only_me' | 'team' | 'all';
  },
) {
  const res = await api<{ data: ApiDayNote }>(`/api/v1/brands/${brandId}/day-notes`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.data;
}

export async function deleteDayNote(brandId: string, dayKey: string) {
  return api(`/api/v1/brands/${brandId}/day-notes/${dayKey}`, {
    method: 'DELETE',
    body: JSON.stringify({}),
  });
}

export async function setClientVisible(contentId: string, clientVisible: boolean) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/visibility`, {
    method: 'POST',
    body: JSON.stringify({ clientVisible }),
  });
  return res.data;
}

export async function setContentLabels(contentId: string, labels: string[]) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/labels`, {
    method: 'POST',
    body: JSON.stringify({ labels }),
  });
  return res.data;
}

export async function listContentLabels(brandId: string) {
  const res = await api<{
    data: Array<{ id: string; name: { en: string; ar: string }; color: string }>;
  }>(`/api/v1/brands/${brandId}/content-labels`);
  return res.data ?? [];
}

export async function createContentLabel(brandId: string, name: string, color?: string) {
  const res = await api<{ data: { id: string; name: { en: string; ar: string }; color: string } }>(
    `/api/v1/brands/${brandId}/content-labels`,
    { method: 'POST', body: JSON.stringify({ name, color }) },
  );
  return res.data;
}

export async function saveContentAsTemplate(
  brandId: string,
  input: { name: string; fromContentId: string },
) {
  return api(`/api/v1/brands/${brandId}/content-templates`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function listContentTemplates(brandId: string) {
  const res = await api<{ data: Array<{ id: string; name: { en: string; ar: string } }> }>(
    `/api/v1/brands/${brandId}/content-templates`,
  );
  return res.data ?? [];
}

export async function useContentTemplate(
  brandId: string,
  templateId: string,
  overrides?: { campaignId?: string | null; plannedAt?: string | null },
) {
  const res = await api<{ data: ApiContent }>(
    `/api/v1/brands/${brandId}/content-templates/${templateId}/use`,
    { method: 'POST', body: JSON.stringify(overrides ?? {}) },
  );
  return res.data;
}

export type ApprovalEvent = {
  id: string;
  action: string;
  actor_user_id: string;
  note: { en: string; ar: string } | null;
  at: string;
};

export type ContentCommentDto = {
  id: string;
  author_user_id: string;
  body: { en: string; ar: string };
  at: string;
  internal?: boolean;
  parent_id?: string | null;
  resolved_at?: string | null;
  reactions?: Record<string, string[]>;
  attachment_media_ids?: string[];
};

export async function getContentDetail(contentId: string): Promise<{
  data: ApiContent;
  approval_events: ApprovalEvent[];
  comments: ContentCommentDto[];
}> {
  return api(`/api/v1/content/${contentId}`);
}

export async function addContentComment(
  contentId: string,
  body: ApiLocale | string,
  extra?: { internal?: boolean; parentId?: string | null; attachmentMediaIds?: string[] },
) {
  const res = await api<{ data: ContentCommentDto }>(`/api/v1/content/${contentId}/comments`, {
    method: 'POST',
    body: JSON.stringify({
      body,
      internal: extra?.internal,
      parent_id: extra?.parentId,
      attachment_media_ids: extra?.attachmentMediaIds,
    }),
  });
  return res.data;
}

export async function deleteContentComment(contentId: string, commentId: string) {
  return api(`/api/v1/content/${contentId}/comments/${commentId}`, { method: 'DELETE' });
}

export async function updateContentComment(
  contentId: string,
  commentId: string,
  body: ApiLocale | string,
) {
  const res = await api<{ data: ContentCommentDto }>(
    `/api/v1/content/${contentId}/comments/${commentId}`,
    { method: 'PATCH', body: JSON.stringify({ body }) },
  );
  return res.data;
}

export async function resolveContentComment(contentId: string, commentId: string, resolved = true) {
  const res = await api<{ data: ContentCommentDto }>(
    `/api/v1/content/${contentId}/comments/${commentId}/resolve`,
    { method: 'POST', body: JSON.stringify({ resolved }) },
  );
  return res.data;
}

export type ContentChannelAnalytics = {
  channel: string;
  published: boolean;
  published_at: string | null;
  source: 'oma_local' | 'platform' | 'demo';
  platform_connected: boolean;
  note: string;
  insights_at?: string | null;
  external_post_id?: string | null;
  status?:
    | 'not_published'
    | 'not_connected'
    | 'no_external_id'
    | 'no_data_yet'
    | 'unsupported'
    | 'needs_reconnect'
    | 'fetch_failed'
    | 'ready';
  /** Insights scheduler health for this post on this channel. */
  insights_status?: string | null;
  insights_error?: string | null;
  next_insights_at?: string | null;
  insights_failures?: number;
  insights_attention?: boolean;
  insights_reconnect?: boolean;
  kpis: { views: number; engagements: number; reach: number };
  organic_views: {
    reach: number;
    impressions: number;
    avg_view_duration_s: number;
    watch_time_m?: number;
  };
  organic_engagement: {
    likes: number;
    comments: number;
    shares: number;
    reposts?: number;
    replies?: number;
    profile_clicks?: number;
    link_clicks?: number;
    other_clicks?: number;
  };
  plays: { views: number; three_second: number; one_minute: number; avg_seconds: number };
  reactions: { like: number; love: number; haha: number; wow: number; sad: number; angry: number };
  approvals: number;
  comments: number;
};

export async function getContentChannelAnalytics(contentId: string, channel?: string) {
  const q = new URLSearchParams({ refresh: '1' });
  if (channel) q.set('channel', channel);
  const res = await api<{ data: ContentChannelAnalytics }>(
    `/api/v1/content/${contentId}/channel-analytics?${q.toString()}`,
  );
  return res.data;
}

export type PostMetricKey =
  | 'impressions'
  | 'reach'
  | 'views'
  | 'likes'
  | 'comments'
  | 'shares'
  | 'saves'
  | 'clicks'
  | 'engagement_rate';
export type PostMetrics = Record<PostMetricKey, number | null>;
export type PostAnalyticsStatus =
  | 'not_published'
  | 'not_connected'
  | 'no_external_id'
  | 'no_data_yet'
  | 'unsupported'
  | 'needs_reconnect'
  | 'fetch_failed'
  | 'ready';
export type ComparisonVerdict = 'above' | 'on_par' | 'below' | 'insufficient';
export type PostAnalyticsRefreshReason =
  'queued' | 'recent' | 'rate_limited' | 'needs_reconnect' | 'not_trackable';

export type PostAnalyticsTarget = {
  target_id: string;
  social_page_id: string;
  network: string;
  account_name: string | null;
  account_status: string | null;
  publish_state: string;
  published_at: string | null;
  external_post_url: string | null;
  status: PostAnalyticsStatus;
  metrics: PostMetrics | null;
  /** YouTube Analytics extras (watch time, retention, subscribers); absent for other networks. */
  video_metrics?: {
    watch_time_minutes: number | null;
    avg_view_duration_sec: number | null;
    avg_view_percentage: number | null;
    subscribers_gained: number | null;
    impressions_ctr: number | null;
  } | null;
  metrics_at: string | null;
  windows: Record<'H24' | 'D7' | 'D30', { captured_at: string; metrics: PostMetrics } | null>;
  series: Array<{ at: string; label: 'H24' | 'D7' | 'D30' | 'latest'; metrics: PostMetrics }>;
  tracking: {
    insights_status: string | null;
    insights_error: string | null;
    next_insights_at: string | null;
    insights_failures: number;
    insights_attention: boolean;
    insights_reconnect: boolean;
    last_fetched_at: string | null;
    next_fetch_at: string | null;
    complete: boolean;
    refresh_queued: boolean;
  };
  refresh: { allowed: boolean; reason: PostAnalyticsRefreshReason | null; retry_at: string | null };
  comparison: {
    scope: 'platform_format' | 'platform' | 'none';
    sample_size: number;
    content_type: string | null;
    metrics: Partial<
      Record<
        PostMetricKey,
        {
          value: number | null;
          average: number | null;
          delta_pct: number | null;
          verdict: ComparisonVerdict;
        }
      >
    >;
  };
};

export type PostAnalytics = {
  content_id: string;
  brand_id: string;
  content_type: string | null;
  published: boolean;
  published_at: string | null;
  has_targets: boolean;
  totals: PostMetrics | null;
  targets: PostAnalyticsTarget[];
  generated_at: string;
};

/** Per-post Analytics & Engagement (post card tab). Reads stored data; never calls a network. */
export async function getPostAnalytics(contentId: string) {
  const res = await api<{ data: PostAnalytics }>(`/api/v1/content/${contentId}/analytics`, {
    cache: 'no-store',
  });
  return res.data;
}

/** Queue an immediate insights fetch (worker queue) for the post, or one platform target. */
export async function refreshPostAnalytics(contentId: string, targetId?: string) {
  const res = await api<{
    data: {
      queued: string[];
      skipped: Array<{
        target_id: string;
        reason: PostAnalyticsRefreshReason;
        retry_at: string | null;
      }>;
      min_interval_ms: number;
    };
  }>(`/api/v1/content/${contentId}/analytics/refresh`, {
    method: 'POST',
    body: JSON.stringify(targetId ? { target_id: targetId } : {}),
  });
  return res.data;
}

export async function reactContentComment(contentId: string, commentId: string, emoji: string) {
  const res = await api<{ data: ContentCommentDto }>(
    `/api/v1/content/${contentId}/comments/${commentId}/react`,
    { method: 'POST', body: JSON.stringify({ emoji }) },
  );
  return res.data;
}

export async function publishContentNow(contentId: string) {
  const res = await api<{ data: ApiContent; enqueued?: number }>(
    `/api/v1/content/${contentId}/publish-now`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  return res;
}

export async function ungroupContent(contentId: string) {
  const res = await api<{ data: ApiContent[] }>(`/api/v1/content/${contentId}/ungroup`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return res.data;
}

export async function detachContentChannel(contentId: string, socialPageId: string) {
  const res = await api<{ data: ApiContent; source_id: string }>(
    `/api/v1/content/${contentId}/detach`,
    { method: 'POST', body: JSON.stringify({ socialPageId }) },
  );
  return res;
}

export async function copyContentTo(
  contentId: string,
  input: { brandId: string; socialPageId?: string | null },
) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/copy-to`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.data;
}

export async function setPreferredAudience(contentId: string, audience: string | null) {
  const res = await api<{ data: ApiContent; approval_reset?: ApiApprovalReset }>(
    `/api/v1/content/${contentId}/preferred-audience`,
    { method: 'POST', body: JSON.stringify({ audience }) },
  );
  notifyApprovalReset(contentId, res.approval_reset);
  return res.data;
}

/** Request changes with a mandatory reason; returns content to draft (OMA-009). */
export async function requestContentChanges(contentId: string, note: ApiLocale | string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/request-changes`, {
    method: 'POST',
    body: JSON.stringify({ note }),
  });
  return res.data;
}

export async function rejectContent(contentId: string, note?: ApiLocale | string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/reject`, {
    method: 'POST',
    body: JSON.stringify({ note }),
  });
  return res.data;
}

export async function markContentPublished(contentId: string) {
  const res = await api<{ data: ApiContent }>(`/api/v1/content/${contentId}/mark-published`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return res.data;
}

export async function listBrandLabels(brandId: string) {
  const res = await api<{ data: { id: string; name: ApiLocale; color: string }[] }>(
    `/api/v1/brands/${brandId}/content-labels`,
  );
  return res.data ?? [];
}

export async function createBrandLabel(brandId: string, name: ApiLocale | string, color?: string) {
  const res = await api<{ data: { id: string; name: ApiLocale; color: string } }>(
    `/api/v1/brands/${brandId}/content-labels`,
    { method: 'POST', body: JSON.stringify({ name, color }) },
  );
  return res.data;
}

export async function listBrandTemplates(brandId: string) {
  const res = await api<{ data: unknown[] }>(`/api/v1/brands/${brandId}/content-templates`);
  return res.data ?? [];
}

export async function createBrandTemplate(
  brandId: string,
  input: {
    name: string;
    title?: string;
    caption?: string;
    contentType?: string;
    channel?: string;
    labels?: string[];
  },
) {
  const res = await api<{ data: unknown }>(`/api/v1/brands/${brandId}/content-templates`, {
    method: 'POST',
    body: JSON.stringify({
      name: { en: input.name, ar: input.name },
      titleEn: input.title,
      captionEn: input.caption,
      contentType: input.contentType,
      channel: input.channel,
      labels: input.labels,
    }),
  });
  return res.data;
}

export function workflowLabel(
  item: { status: string; approvalState?: string; scheduleState?: string },
  isAr: boolean,
): string {
  if (item.status === 'PUBLISHED_SAMPLE') return isAr ? 'منشور (تجريبي)' : 'Published (sample)';
  if (item.approvalState === 'PENDING') return isAr ? 'بانتظار الموافقة' : 'Pending approval';
  if (item.approvalState === 'CHANGES_REQUESTED')
    return isAr ? 'تعديلات مطلوبة' : 'Changes requested';
  if (item.approvalState === 'REJECTED') return isAr ? 'مرفوض' : 'Rejected';
  if (item.approvalState === 'APPROVED' && item.scheduleState === 'SCHEDULED') {
    return isAr ? 'مجدول' : 'Scheduled';
  }
  if (item.approvalState === 'APPROVED') return isAr ? 'معتمد' : 'Approved';
  if (item.status === 'IN_REVIEW') return isAr ? 'قيد المراجعة' : 'In review';
  return isAr ? 'مسودة' : 'Draft';
}
