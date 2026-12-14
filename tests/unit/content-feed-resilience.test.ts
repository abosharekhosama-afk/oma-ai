import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  contentMediaUrls,
  toContentRow,
  type ApiContent,
} from '../../apps/web/src/lib/content-api';
import { displayContentLabels } from '../../apps/web/src/lib/content-display-text';
import { brandNetworks } from '../../apps/web/src/lib/home-view-model';
import {
  EMPTY_CONTENT_FILTERS,
  filterContent,
  sortContent,
} from '../../apps/web/src/lib/demo/stage3-content';

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8');

/** A plan-generated Lina-style row as a legacy/malformed API payload might carry it. */
const malformed = {
  id: 'post-1',
  tenant_id: 't1',
  brand_id: 'lina',
  campaign_id: null,
  title: null,
  caption: 'نص المنشور',
  content_type: null,
  channel: null,
  track: null,
  status: null,
  approval_state: null,
  schedule_state: null,
  planned_at: null,
  scheduled_at: null,
  timezone: null,
  approver_required: null,
  approver_approved: 'x',
  preview_asset_url: null,
  labels: ['strategy-plan', null, 42, { key: 'pillar' }, 'عرض خاص'],
  assignee_user_id: null,
  assignee_name: null,
  client_visible: true,
  archived_at: null,
  created_by: 'u1',
  created_at: '2026-12-14T00:00:00.000Z',
  updated_at: '2026-12-14T00:00:00.000Z',
  media_asset_ids: 'not-an-array',
  workflow: undefined,
  publishing: { social_page_id: null, social_page_ids: 'nope', publish_targets: 'nope' },
  pillar_name: { en: null, ar: 'محور المحتوى' },
} as unknown as ApiContent;

describe('content feed resilience (brand deep link must not 500)', () => {
  it('normalizes a malformed/legacy row instead of throwing during feed render', () => {
    const row = toContentRow(malformed);
    expect(row.title).toEqual({ en: '', ar: '' });
    expect(row.caption).toEqual({ en: 'نص المنشور', ar: 'نص المنشور' });
    expect(row.channel).toBe('');
    expect(row.contentType).toBe('POST');
    expect(row.status).toBe('DRAFT');
    expect(row.approvalState).toBe('NOT_REQUESTED');
    expect(row.approverRequired).toBe(1);
    expect(row.approverApproved).toBe(0);
    expect(row.labels).toEqual(['strategy-plan', 'عرض خاص']);
    expect(row.mediaAssetIds).toEqual([]);
    expect(row.socialPageIds).toEqual([]);
    expect(row.publishTargets).toEqual([]);
    expect(row.pillarName).toEqual({ en: '', ar: 'محور المحتوى' });
    expect(contentMediaUrls(row)).toEqual([]);
  });

  it('keeps well-formed rows untouched', () => {
    const row = toContentRow({
      ...malformed,
      title: { en: 'Hello', ar: 'مرحبا' },
      caption: null,
      content_type: 'REEL',
      channel: 'instagram',
      status: 'APPROVED',
      approval_state: 'APPROVED',
      schedule_state: 'SCHEDULED',
      approver_required: 2,
      approver_approved: 1,
      labels: ['launch'],
      media_asset_ids: ['m1', 'm2'],
    } as unknown as ApiContent);
    expect(row.title).toEqual({ en: 'Hello', ar: 'مرحبا' });
    expect(row.caption).toBeUndefined();
    expect(row.contentType).toBe('REEL');
    expect(row.labels).toEqual(['launch']);
    expect(contentMediaUrls(row)).toEqual(['/api/v1/media/m1/view', '/api/v1/media/m2/view']);
  });

  it('label display drops non-string and internal labels without throwing', () => {
    expect(
      displayContentLabels(['strategy-plan', null, 7, 'عرض خاص'] as unknown as string[]),
    ).toEqual(['عرض خاص']);
    expect(displayContentLabels(undefined)).toEqual([]);
    expect(displayContentLabels('nope' as unknown as string[])).toEqual([]);
  });

  it('filter/sort survive rows with missing titles (brand-filtered feed)', () => {
    const row = toContentRow(malformed);
    const filtered = filterContent(
      [row],
      { ...EMPTY_CONTENT_FILTERS, brandIds: ['lina'], query: 'x' },
      'ar',
    );
    expect(filtered).toEqual([]);
    expect(sortContent([row], 'title', 'asc', 'ar', () => '')).toEqual([row]);
    expect(filterContent([row], { ...EMPTY_CONTENT_FILTERS, brandIds: ['lina'] }, 'ar')).toEqual([
      row,
    ]);
  });

  it('brand network icons survive a summary without channels/social_pages', () => {
    expect(brandNetworks({ channels: undefined, social_pages: undefined } as never)).toEqual([]);
    expect(
      brandNetworks({
        channels: ['instagram'],
        social_pages: [{ network: 'facebook', status: 'CONNECTED' }],
      } as never),
    ).toEqual(['facebook']);
  });

  it('feed wraps each post in an error boundary with an honest inline fallback', () => {
    const client = read('apps/web/src/app/(app)/app/content/content-client.tsx');
    expect(client).toContain('<FeedPostBoundary');
    expect(client).toContain("fallbackLabel={t('content.failed_to_load_content')}");
    const feedPost = read('apps/web/src/components/content/feed-post.tsx');
    expect(feedPost).toContain('getDerivedStateFromError');
  });
});
