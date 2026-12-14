import { humanizePublishError } from './publish-errors';

export type PublishTimelineStep = {
  key: 'scheduled' | 'queued' | 'picked' | 'published' | 'failed' | 'retrying' | 'skipped';
  done: boolean;
  current: boolean;
  at?: string | null;
  detail?: string | null;
};

export type PublishStatusView = {
  stateLabelKey: string;
  steps: PublishTimelineStep[];
  errorHuman?: string | null;
  externalUrl?: string | null;
  /** True when QUEUED longer than expected without worker pick-up. */
  staleQueued?: boolean;
};

export type PublishTargetStatusRow = {
  id: string;
  socialPageId: string;
  state: string;
  externalPostId?: string | null;
  externalPostUrl?: string | null;
  lastError?: string | null;
  /** Display name when social pages are loaded in the UI. */
  accountLabel?: string | null;
  network?: string | null;
};

/** Resolve human-readable publisher names; never surface raw social page ids in UI. */
export function enrichPublishTargets(
  targets: PublishTargetStatusRow[],
  pages: readonly { id: string; name: string; network?: string }[],
): PublishTargetStatusRow[] {
  if (!targets.length) return targets;
  const byId = new Map(pages.map((p) => [p.id, p]));
  return targets.map((target) => {
    const page = byId.get(target.socialPageId);
    const name = page?.name?.trim();
    const network = target.network ?? page?.network?.trim() ?? null;
    const accountLabel =
      target.accountLabel?.trim() ||
      name ||
      (network ? network.replace(/^./, (c) => c.toUpperCase()) : null);
    const resolvedUrl = resolveDirectPostPermalink(target.externalPostUrl, {
      externalPostId: target.externalPostId,
      network,
    });
    return {
      ...target,
      ...(accountLabel ? { accountLabel } : {}),
      ...(network ? { network } : {}),
      externalPostUrl: resolvedUrl,
    };
  });
}

/**
 * Upgrade a profile-only fallback URL (`https://www.tiktok.com/@handle`) to a direct post permalink
 * whenever an external post ID is available.
 */
export function resolveDirectPostPermalink(
  rawUrl: string | null | undefined,
  opts?: {
    externalPostId?: string | null;
    network?: string | null;
    contentType?: string | null;
  },
): string | null {
  const url = rawUrl?.trim() || null;
  const postId = opts?.externalPostId?.trim() || null;
  if (url && isProfileOnlyPostUrl(url) && postId && !/^[pv]_/i.test(postId)) {
    const clean = url.replace(/\/+$/, '');
    const kind =
      opts?.contentType === 'STATIC' || opts?.contentType === 'CAROUSEL' ? 'photo' : 'video';
    return `${clean}/${kind}/${encodeURIComponent(postId)}`;
  }
  if (!url && postId) {
    const net = (opts?.network ?? '').toLowerCase();
    if (net.includes('facebook') || net === 'fb') {
      return `https://www.facebook.com/${encodeURIComponent(postId)}`;
    }
    if (net.includes('linkedin')) {
      return `https://www.linkedin.com/feed/update/${encodeURIComponent(postId)}/`;
    }
    if (net.includes('youtube') || net === 'yt') {
      return `https://www.youtube.com/watch?v=${encodeURIComponent(postId)}`;
    }
    if (net === 'x' || net.includes('twitter')) {
      return `https://x.com/i/web/status/${encodeURIComponent(postId)}`;
    }
  }
  return url;
}

export function publishTargetStateLabelKey(state: string): string {
  const s = (state || 'NONE').toUpperCase();
  if (s === 'PUBLISHED') return 'demo.schedule.publishState.published';
  if (s === 'FAILED') return 'demo.schedule.publishState.failed';
  if (s === 'PUBLISHING') return 'demo.schedule.publishState.publishing';
  if (s === 'QUEUED') return 'demo.schedule.publishState.queued';
  return 'demo.schedule.publishState.scheduled';
}

type Source = {
  scheduleState?: string;
  scheduledAt?: string | null;
  plannedAt?: string | null;
  publishState?: string | null;
  publishRollupState?: string | null;
  publishError?: string | null;
  workerPickedAt?: string | null;
  publishSkipReason?: string | null;
  nextPublishAt?: string | null;
  publishedAt?: string | null;
  externalPostUrl?: string | null;
  socialPageId?: string | null;
  socialPageIds?: string[];
};

export function buildPublishStatusView(
  item: Source,
  locale: 'en' | 'ar',
): PublishStatusView | null {
  const scheduled = item.scheduleState === 'SCHEDULED';
  const rawState = (item.publishRollupState || item.publishState || 'NONE').toUpperCase();
  const state =
    rawState === 'ALL_SUCCEEDED' ? 'PUBLISHED' : rawState === 'IN_PROGRESS' ? 'QUEUED' : rawState;
  if (!scheduled && state !== 'PUBLISHED' && state !== 'FAILED' && rawState !== 'PARTIAL') {
    return null;
  }
  const when = item.scheduledAt || item.plannedAt || null;
  const humanErr = item.publishError
    ? humanizePublishError(item.publishError, locale)
    : item.publishSkipReason
      ? humanizePublishError(item.publishSkipReason, locale)
      : null;

  const steps: PublishTimelineStep[] = [
    {
      key: 'scheduled',
      done:
        scheduled ||
        state === 'PUBLISHED' ||
        state === 'FAILED' ||
        state === 'QUEUED' ||
        state === 'PUBLISHING',
      current: scheduled && state === 'NONE' && !item.publishSkipReason,
      at: when,
    },
    {
      key: 'queued',
      done: ['QUEUED', 'PUBLISHING', 'PUBLISHED', 'FAILED'].includes(state),
      current: state === 'QUEUED' && !item.nextPublishAt,
      at: state === 'QUEUED' ? when : null,
    },
    {
      key: 'picked',
      done:
        Boolean(item.workerPickedAt) ||
        state === 'PUBLISHING' ||
        state === 'PUBLISHED' ||
        state === 'FAILED',
      current: state === 'PUBLISHING',
      at: item.workerPickedAt,
    },
  ];

  if (state === 'QUEUED' && item.nextPublishAt) {
    steps.push({
      key: 'retrying',
      done: false,
      current: true,
      at: item.nextPublishAt,
      detail: humanErr,
    });
  } else if (state === 'PUBLISHED') {
    steps.push({
      key: 'published',
      done: true,
      current: true,
      at: item.publishedAt,
      detail: item.externalPostUrl,
    });
  } else if (state === 'FAILED' || item.publishSkipReason) {
    steps.push({
      key: item.publishSkipReason && state !== 'FAILED' ? 'skipped' : 'failed',
      done: true,
      current: true,
      at: item.workerPickedAt || when,
      detail: humanErr,
    });
  }

  let stateLabelKey = 'demo.schedule.publishState.scheduled';
  if (state === 'PUBLISHED') stateLabelKey = 'demo.schedule.publishState.published';
  else if (rawState === 'PARTIAL') stateLabelKey = 'demo.schedule.publishState.partial';
  else if (state === 'FAILED') stateLabelKey = 'demo.schedule.publishState.failed';
  else if (state === 'PUBLISHING') stateLabelKey = 'demo.schedule.publishState.publishing';
  else if (state === 'QUEUED' && item.nextPublishAt)
    stateLabelKey = 'demo.schedule.publishState.retrying';
  else if (state === 'QUEUED') stateLabelKey = 'demo.schedule.publishState.queued';
  else if (item.publishSkipReason) stateLabelKey = 'demo.schedule.publishState.waitingApproval';
  else if (!(item.socialPageIds?.length || item.socialPageId))
    stateLabelKey = 'demo.schedule.publishState.noAccount';

  // Publish-now leaves items QUEUED until the worker claims them. Surface a calm
  // hint when nothing has been picked up for several minutes (worker asleep / crash).
  const queuedAt = when ? Date.parse(when) : NaN;
  const staleQueued =
    state === 'QUEUED' &&
    !item.workerPickedAt &&
    !item.nextPublishAt &&
    Number.isFinite(queuedAt) &&
    Date.now() - queuedAt > 3 * 60_000;

  if (staleQueued) {
    stateLabelKey = 'demo.schedule.publishState.queuedStale';
  }

  return {
    stateLabelKey,
    steps,
    errorHuman: humanErr,
    externalUrl: item.externalPostUrl ?? null,
    staleQueued,
  };
}

/** Format an ISO timestamp in a given IANA timezone for display. */
export function formatScheduleWhen(
  iso: string | null | undefined,
  timeZone: string,
  locale: string,
): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    const formatted = new Intl.DateTimeFormat(locale.startsWith('ar') ? 'ar' : 'en', {
      timeZone: timeZone || 'UTC',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(d);
    // Name the zone so calendar/schedule times cannot be misread (OMA-008).
    return `${formatted} · ${timeZone || 'UTC'}`;
  } catch {
    return iso;
  }
}

/** True when a TikTok (or similar) URL is the profile page, not a per-post permalink. */
export function isProfileOnlyPostUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const path = new URL(url).pathname.replace(/\/+$/, '');
    return /^\/@[^/]+$/.test(path);
  } catch {
    return false;
  }
}
