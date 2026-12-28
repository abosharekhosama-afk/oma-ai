import { isValidIanaTimezone, validateMediaForNetwork } from '@oma/domain/browser';
import { resolveContentWorkflow, type ApprovalPolicy } from '@oma/demo';
import type { ContentRow } from './demo/stage3-campaigns';
import type { ScheduleRow } from './demo/stage6-schedule';
import type { ContentRowExtra } from './content-api';
import { approvalPolicyOf, type Policy } from './content-workflow-ui';

export type ScheduleRowExtras = {
  publishState?: string;
  publishRollupState?: string;
  socialPageIds?: string[];
  publishTargets?: ContentRowExtra['publishTargets'];
  publishError?: string | null;
  workerPickedAt?: string | null;
  publishSkipReason?: string | null;
  nextPublishAt?: string | null;
  publishedAt?: string | null;
  externalPostUrl?: string | null;
  campaignTitle?: { en: string; ar: string } | null;
};

export function contentToScheduleRow(
  item: ContentRow,
  policy: ApprovalPolicy,
  opts?: { timezone?: string; campaignTitle?: { en: string; ar: string } | null },
): ScheduleRow & ScheduleRowExtras {
  const publishing = item as ContentRowExtra;
  const workflow = resolveContentWorkflow(
    item,
    approvalPolicyOf(item as { approvalPolicy?: Policy }, policy),
  );
  const plannedAt = workflow.plannedAt || item.scheduledAt || '';
  const pageIds =
    publishing.socialPageIds ?? (publishing.socialPageId ? [publishing.socialPageId] : []);
  const externalPublishingConnected = pageIds.length > 0;
  let state: ScheduleRow['state'] = 'PLANNED';
  if (
    item.status === 'PUBLISHED_DEMO' ||
    publishing.publishState === 'PUBLISHED' ||
    publishing.publishRollupState === 'ALL_SUCCEEDED' ||
    publishing.publishState === 'ALL_SUCCEEDED'
  )
    state = 'PUBLISHED_SAMPLE';
  else if (workflow.scheduleState === 'SCHEDULED') state = 'SCHEDULED_PREVIEW';
  else if (workflow.scheduleBlocked) state = 'BLOCKED';
  else if (workflow.approvalState === 'APPROVED') state = 'READY';

  // No invented timezone: a post without one stays '' so the schedule page
  // clock (selected brand → user/workspace setting) applies instead of a
  // hard-coded default masquerading as the post's timezone.
  const tz = isValidIanaTimezone(publishing.timezone)
    ? publishing.timezone.trim()
    : isValidIanaTimezone(opts?.timezone)
      ? opts.timezone.trim()
      : '';

  const preview =
    (item as { previewAsset?: string }).previewAsset ??
    (publishing as { previewAsset?: string }).previewAsset;
  const hasMedia =
    Boolean(preview) ||
    Boolean(publishing.mediaAssetIds?.length) ||
    Boolean((publishing as { preview_asset_id?: string | null }).preview_asset_id);
  const previewMime = (publishing as { previewMime?: string | null }).previewMime ?? 'image/jpeg';
  const mediaAssets = hasMedia ? [{ mime: previewMime }] : [];
  const mediaErrors = item.channel
    ? validateMediaForNetwork(item.channel, mediaAssets, { contentType: item.contentType }).filter(
        (i) => i.severity === 'error',
      )
    : [];

  return {
    id: item.id,
    contentId: item.id,
    brandId: item.brandId,
    campaignId: item.campaignId || null,
    deliverableId: item.deliverableId,
    title: item.title,
    channels: item.channel ? [item.channel] : [],
    plannedAt,
    timezone: tz,
    caption: item.caption ?? { en: '', ar: '' },
    owner: item.assignee || '',
    track: item.track,
    readiness: [
      {
        check: { en: 'Caption ready', ar: 'التعليق جاهز' },
        ok: Boolean(item.caption?.en || item.caption?.ar),
        kind: 'content',
      },
      {
        check: { en: 'Approved for schedule', ar: 'معتمد للجدولة' },
        ok: !workflow.scheduleBlocked,
        kind: 'approval',
      },
      {
        check: { en: 'Channel selected', ar: 'تم اختيار القناة' },
        ok: Boolean(item.channel),
        kind: 'channel',
      },
      {
        check: {
          en: mediaErrors[0]?.message.en ?? 'Media meets publishing rules for the selected channel',
          ar: mediaErrors[0]?.message.ar ?? 'الوسائط تلبي قواعد النشر للقناة المحددة',
        },
        ok: mediaErrors.length === 0,
        kind: 'content',
      },
      {
        check: { en: 'Publishing account connected', ar: 'حساب النشر متصل' },
        ok: externalPublishingConnected,
        kind: 'integration',
      },
    ],
    state,
    blockingReason: workflow.scheduleBlocked
      ? {
          en: 'Scheduling is blocked until content is fully approved',
          ar: 'الجدولة محظورة حتى اعتماد المنشور بالكامل',
        }
      : null,
    externalPublishingConnected,
    publishState: publishing.publishState ?? 'NONE',
    publishRollupState: publishing.publishRollupState ?? publishing.publishState ?? 'NONE',
    socialPageIds: pageIds,
    publishTargets: publishing.publishTargets ?? [],
    publishError: publishing.publishError ?? null,
    workerPickedAt: publishing.workerPickedAt ?? null,
    publishSkipReason: publishing.publishSkipReason ?? null,
    nextPublishAt: publishing.nextPublishAt ?? null,
    publishedAt: publishing.publishedAt ?? null,
    externalPostUrl: publishing.externalPostUrl ?? null,
    campaignTitle: opts?.campaignTitle ?? null,
  };
}
