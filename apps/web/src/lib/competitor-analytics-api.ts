import { api, invalidateApiCache } from './api';

export type CompetitorAccount = {
  id: string;
  platform: string;
  handle: string | null;
  profileUrl: string | null;
  platformAccountId: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  syncStatus: 'IDLE' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  lastSyncAt: string | null;
  lastSyncError: string | null;
  isActive: boolean;
};
export type Competitor = {
  brandId: string | null;
  id: string;
  name: string;
  description: string | null;
  tags: string[];
  accounts: CompetitorAccount[];
};
export type Overview = {
  from: string;
  to: string;
  brand: Record<string, unknown>;
  competitors: Array<Record<string, unknown>>;
  connectedAccounts: Array<{ id: string; name: string; platform: string; brandId: string }>;
  generatedAt: string;
};

export async function listCompetitors(brandId?: string) {
  const qs = brandId ? `?brandId=${encodeURIComponent(brandId)}` : '';
  return (await api<{ items: Competitor[] }>(`/api/v1/analytics/competitors${qs}`)).items;
}
export async function getCompetitorOverview(
  from?: string,
  to?: string,
  platform?: string,
  brandId?: string,
) {
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  if (platform) qs.set('platform', platform);
  if (brandId) qs.set('brandId', brandId);
  return api<Overview>(`/api/v1/analytics/competitors/overview?${qs}`);
}
export async function getCompetitorTimeseries(
  metric: string,
  from?: string,
  to?: string,
  platform?: string,
  brandId?: string,
) {
  const qs = new URLSearchParams({ metric });
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  if (platform) qs.set('platform', platform);
  if (brandId) qs.set('brandId', brandId);
  return api<{
    metric: string;
    series: Array<{
      accountId: string;
      competitorName: string;
      platform: string;
      points: Array<{ capturedAt: string; value: number | null }>;
    }>;
  }>(`/api/v1/analytics/competitors/timeseries?${qs}`);
}
export async function createCompetitor(body: {
  brandId: string;
  name: string;
  description?: string;
  accounts: Array<{
    platform: string;
    handle?: string;
    profileUrl?: string;
    platformAccountId?: string;
  }>;
}) {
  const result = await api('/api/v1/analytics/competitors', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  invalidateApiCache('/api/v1/analytics/competitors');
  return result;
}
export async function syncCompetitors(competitorId?: string, brandId?: string) {
  const result = await api('/api/v1/analytics/competitors/sync', {
    method: 'POST',
    body: JSON.stringify({
      ...(competitorId ? { competitorId } : {}),
      ...(brandId ? { brandId } : {}),
    }),
  });
  invalidateApiCache('/api/v1/analytics/competitors');
  return result;
}
