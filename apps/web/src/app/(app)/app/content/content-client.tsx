'use client';

import { runWithSignal } from '../../../../lib/api';
import { useReloadOnBrandChange } from '../../../../lib/active-brand';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ErrorState as ApiErrorState,
  errorKindOf,
  type ErrorKind,
} from '../../../../components/ui/error-state';
import { ContentShimmer } from '../../../../components/ui/screen-shimmer';
import { createPortal } from 'react-dom';
import { FloatingOverlay } from '../../../../components/ui/floating-overlay';
import { resolveContentWorkflow, type ApprovalPolicy, type DemoGraph } from '@oma/demo';
import { ContentFace, faceDisplay } from '../../../../components/content/content-card';
import { ApprovalWorkflowPanel } from '../../../../components/content/approval-workflow-panel';
import { PostPreview } from '../../../../components/content/post-preview';
import {
  ApprovalButton,
  FeedPost,
  FeedPostBoundary,
  type FeedApproval,
  type FeedComment,
} from '../../../../components/content/feed-post';
import { MediaSurface } from '../../../../components/content/media-surface';
import { ChannelChoiceCards } from '../../../../components/content/channel-choice-cards';
import { PublishTargetsPanel } from '../../../../components/content/publish-targets-panel';
import { NetworkMediaWarnings } from '../../../../components/content/network-media-warnings';
import { BestTimeSuggestions } from '../../../../components/content/best-time-suggestions';
import { listWorkspaceMembers, type WorkspaceMember } from '../../../../lib/team-api';
import { brandSettingsApi, type SocialPageRow } from '../../../../lib/brand-settings-api';
import { NetworkIcon } from '../../../../components/content/network-icon';
import {
  CalendarDisplaySettings,
  CalendarPostCard,
  GridTile,
  ModalNav,
  StatusIcons,
  StoriesRow,
  type PostStatus,
} from '../../../../components/content/planable-views';
import {
  CAL_DISPLAY_KEY,
  decideDrop,
  isoWeekNumber,
  isWeekendKey,
  neighbourId,
  parseContentUrl,
  previewStep,
  sanitizeCalendarDisplay,
  shiftDayKey,
  stepCalendar,
  writeContentUrl,
  type CalendarDisplay,
} from '../../../../lib/content-views';
import { Button, Input, OmaSelect, SurfaceButton, TextArea } from '@oma/ui/controls';
import { DatePicker } from '../../../../components/ui/lazy-date-picker';
import dayjs from 'dayjs';
import {
  AppstoreOutlined,
  BarsOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  CopyOutlined,
  DeleteOutlined,
  DesktopOutlined,
  DownOutlined,
  UpOutlined,
  EditOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FileTextOutlined,
  FilterOutlined,
  ArrowsUpDownOutlined,
  FlagOutlined,
  GlobalOutlined,
  MegaphoneOutlined,
  SearchOutlined,
  HistoryOutlined,
  BarChartOutlined,
  InboxOutlined,
  LinkOutlined,
  MessageOutlined,
  MobileOutlined,
  MoreOutlined,
  PictureOutlined,
  SettingOutlined,
  ShareAltOutlined,
  SendOutlined,
  TagOutlined,
  UnorderedListOutlined,
  UserOutlined,
  RetweetOutlined,
} from '../../../../components/ui/lucide-icons';

import { OmaIconAction } from '../../../../components/ui/oma-icon-action';
import { Dialog } from '../../../../components/ui/dialog';
import { ConfirmActionDialog } from '../../../../components/ui/confirm-action-dialog';
import { EmptyState, DeniedState } from '../../../../components/ui/empty-state';
import { useToast } from '../../../../components/ui/toast';
import { usePlanFeatures, viewAllowedByPlan } from '../../../../lib/use-plan-features';
import { MediaPickerDialog, MediaThumb } from '../../../../components/content/media-picker';
import {
  CalendarStickyNote,
  type CalendarNoteValue,
  type NoteVisibility,
} from '../../../../components/content/calendar-sticky-note';
import { ComposeMediaToolbar } from '../../../../components/content/compose-media-toolbar';
import { ComposeMetaPills } from '../../../../components/content/compose-meta-pills';
import { ContentEmojiPicker } from '../../../../components/content/content-emoji-picker';
import { SlotPostGenerator } from '../../../../components/content/slot-post-generator';
import { AbTestLauncher } from '../../../../components/content/ab-test-launcher';
import { PostAnalyticsPanel } from '../../../../components/content/post-analytics-panel';
import { RedditTargetOptions } from '../../../../components/content/reddit-target-options';
import { mediaApi, type MediaAsset } from '../../../../lib/workdrive-api';
import {
  hasContentViewPref,
  isContentViewMode,
  readContentViewPref,
  writeContentViewPref,
} from '../../../../lib/demo/demo-view-pref';
import {
  EMPTY_CONTENT_FILTERS,
  activeContentFilterCount,
  buildMonthCells,
  commentsForContent,
  dayKey,
  filterContent,
  groupContentByDay,
  linkedIdsForContent,
  monthLabel,
  reviewPresentation,
  sortContent,
  splitCellItems,
  statusLabel,
  type ContentFilters,
  type ContentRow,
  type ContentSortKey,
  type ContentViewMode,
  humanRef,
  isRawId,
  contentTypeLabel,
} from '../../../../lib/demo/stage3-content';
import { pickCopy } from '../../../../lib/demo/use-demo-api';
import { displayContentLabels, pillarChipText } from '../../../../lib/content-display-text';
import {
  aiRefusalReason,
  appendAiRunId,
  fallbackReasonText,
  proposeContentText,
  postProductionNotes,
  type ContentAiProposal,
  type GeneratedPostProposal,
  type GeneratedPostVariant,
} from '../../../../lib/content-ai';
import {
  loadContentWorkspace,
  loadContentWorkspaceRest,
  listContentMonth,
  prefetchContentMonth,
  resetContentWorkspaceLoadCoalescing,
  getContentPreferences,
  createContentProduction,
  duplicateContent,
  setContentPublishTarget,
  updateContentProduction,
  requestContentApproval,
  approveContent,
  scheduleContent,
  enqueueContent,
  unscheduleContent,
  archiveContent,
  toContentRow,
  type ContentRowExtra,
  contentApiError,
  listDayNotes,
  upsertDayNote,
  deleteDayNote,
  setClientVisible,
  setContentLabels,
  saveContentAsTemplate,
  getContentDetail,
  addContentComment,
  deleteContentComment,
  requestContentChanges,
  rejectContent,
  markContentPublished,
  listBrandLabels,
  createBrandLabel,
  listBrandTemplates,
  createBrandTemplate,
  useContentTemplate,
  workflowLabel,
  type ApiContent,
  type ApprovalEvent,
  type ContentCommentDto,
  publishContentNow,
  ungroupContent,
  detachContentChannel,
  copyContentTo,
  setPreferredAudience,
  updateContentComment,
  resolveContentComment,
  reactContentComment,
  contentMediaUrls,
} from '../../../../lib/content-api';
import {
  createRequest,
  convertRequestToTask,
  convertTaskToDeliverable,
  opsError,
} from '../../../../lib/ops-api';
import { useLocale, useT } from '../../../../lib/use-locale';
import { useCapabilities } from '../../../../lib/use-capabilities';
import { canUseAdsAi, type AiSuggestion } from '../../../../lib/ads-ai-api';
import { AdsAiPromoteBadge, useAiSuggestionMap } from '../../../../components/ads/ads-ai-badge';
import { suggestionToQuery } from '../../../../components/ads/ads-ai-shared';
import {
  canRequestApproval,
  canApprove,
  canRequestChanges,
  canScheduleItem,
  canMarkPublished,
  approvalProgressLabel,
  scheduleBlockReason,
  scheduleBlockedHint,
  canArchive,
  lifecycleHint,
  approvalPolicyOf,
  publishAccountBlocker as findPublishAccountBlocker,
  publishBlockerMessageKey,
  approvalDisplay,
} from '../../../../lib/content-workflow-ui';
import { openSettings } from '../../../../lib/settings-dialog';
import { setActiveBrandId, useActiveBrandId } from '../../../../lib/active-brand';
import { brandScheduleTimezone } from '../../../../lib/brand-schedule-timezone';
import { paintBreadcrumbViewSlot } from '../../../../lib/breadcrumb-view-slot';
import { buildPublishStatusView, resolveDirectPostPermalink } from '../../../../lib/publish-status';
import {
  FALLBACK_SCHEDULE_TZ,
  formatCommentTime,
  monthCursorFromKey,
  moveInstantToDayPreservingWallTime,
  todayKey,
  wallTimeToIso,
} from '../../../../lib/calendar-today';
import {
  HOLIDAY_CALENDAR_CATALOG,
  defaultHolidayCalendarsForTimezone,
  holidayMapForCalendars,
  type HolidayCalendarId,
} from '@oma/domain/browser';
import { getWorkspaceSettings, patchHolidayCalendars } from '../../../../lib/workspace-extras-api';

type Campaign = DemoGraph['campaigns'][number];
type Brand = DemoGraph['brands'][number];
type Task = DemoGraph['tasks'][number];
type Deliverable = DemoGraph['deliverables'][number];
type RequestRow = DemoGraph['requests'][number];

function holidayLabel(id: HolidayCalendarId, ar: boolean) {
  const row = HOLIDAY_CALENDAR_CATALOG.find((c) => c.id === id);
  if (!row) return id;
  return ar ? row.nameAr : row.nameEn;
}

type DraftFields = {
  caption: string;
  objective: string;
  cta: string;
  status: string;
  assignee: string;
  scheduledAt: string;
  channel: string;
  socialPageIds: string[];
};

function emptyDraft(): DraftFields {
  return {
    caption: '',
    objective: '',
    cta: '',
    status: 'DRAFT',
    assignee: '',
    scheduledAt: '',
    channel: '',
    socialPageIds: [],
  };
}

function draftFromItem(item: ContentRow, locale: string): DraftFields {
  const extra = item as ContentRowExtra;
  return {
    caption: item.caption ? pickCopy(item.caption, locale) : '',
    objective: item.objective ? pickCopy(item.objective, locale) : '',
    cta: item.cta ? pickCopy(item.cta, locale) : '',
    status: item.status,
    assignee: item.assignee,
    scheduledAt: item.scheduledAt ? item.scheduledAt.slice(0, 16) : '',
    channel: item.channel,
    socialPageIds: extra.socialPageIds ?? (extra.socialPageId ? [extra.socialPageId] : []),
  };
}

function mergeLocaleCopy(
  existing: { en: string; ar: string } | undefined,
  value: string,
  locale: string,
): { en: string; ar: string } {
  const ar = locale.toLowerCase().startsWith('ar');
  return {
    en: ar ? (existing?.en ?? value) : value,
    ar: ar ? value : (existing?.ar ?? value),
  };
}

function weekdayLabels(locale: string, weekStartsOn: 0 | 1 | 6): string[] {
  const fmt = new Intl.DateTimeFormat(locale.toLowerCase().startsWith('ar') ? 'ar' : 'en', {
    weekday: 'short',
    timeZone: 'UTC',
  });
  const sunday = Date.UTC(2026, 0, 4);
  const order =
    weekStartsOn === 6
      ? [6, 0, 1, 2, 3, 4, 5]
      : weekStartsOn === 1
        ? [1, 2, 3, 4, 5, 6, 0]
        : [0, 1, 2, 3, 4, 5, 6];
  return order.map((dow) => fmt.format(new Date(sunday + dow * 86400000)));
}

function weekdayForKey(key: string, locale: string): string {
  const d = new Date(`${key}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(locale.toLowerCase().startsWith('ar') ? 'ar' : 'en', {
    weekday: 'short',
    timeZone: 'UTC',
  }).format(d);
}

function IconMedia({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="9" cy="11" r="1.6" fill="currentColor" />
      <path
        d="M3 16.5 8.5 12l3.2 3.2L15 12.5l6 4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconCalendar({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="3.5" y="5" width="17" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M7.5 3v4M16.5 3v4M3.5 9.5h17"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M8 13h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconShare({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="18" cy="5" r="2.4" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="6" cy="12" r="2.4" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="18" cy="19" r="2.4" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

const LABEL_COLORS = [
  '#1677ff',
  '#52c41a',
  '#fa8c16',
  '#eb2f96',
  '#722ed1',
  '#13c2c2',
  '#f5222d',
  '#595959',
];

type BrandTemplateCard = {
  id: string;
  name?: { en?: string; ar?: string };
  name_en?: string;
  title?: { en?: string; ar?: string } | null;
  caption?: { en?: string; ar?: string } | null;
  channel?: string;
  content_type?: string;
  labels?: string[];
  preview_asset_url?: string | null;
};

function templateTitle(tpl: BrandTemplateCard, isAr: boolean): string {
  const localized = isAr ? tpl.name?.ar || tpl.name?.en : tpl.name?.en || tpl.name?.ar;
  const title =
    localized ||
    tpl.name_en ||
    (isAr ? tpl.title?.ar || tpl.title?.en : tpl.title?.en || tpl.title?.ar);
  return title && title.trim() ? title : '—';
}

function rowLabels(item: { labels?: string[] } | ContentRow, locale?: string): string[] {
  const labels = (item as { labels?: string[] }).labels;
  const shown = Array.isArray(labels) ? displayContentLabels(labels) : [];
  // Plan posts: one friendly pillar chip instead of the internal `pillar:` / slot labels.
  const pillar = locale
    ? pillarChipText(
        (item as { pillarName?: { en: string; ar: string } | null }).pillarName,
        locale,
      )
    : null;
  return pillar && !shown.includes(pillar) ? [pillar, ...shown] : shown;
}

function reviewFilterLabel(value: string, locale: string, allLabel: string): string {
  if (value === 'needs') return statusLabel('IN_REVIEW', locale);
  if (value === 'approved') return statusLabel('APPROVED', locale);
  return allLabel;
}

/* ── Planable-style compose card ─────────────────────────────── */

type ComposeForm = {
  title: string;
  campaignId: string;
  contentType: string;
  channel: string;
  socialPageIds: string[];
  /** Ordered WorkDrive media picked in compose; the first item is the preview. */
  media: MediaAsset[];
  owner: string;
  plannedDate: string;
  track: string;
  caption: string;
  brief: string;
  labels: string[];
  firstComment: string;
  /** AI runs whose text was applied in this compose session (DEC-024 human-review gate). */
  aiRunIds: string[];
};

type ComposeLabel = {
  id: string;
  color?: string | null;
  name?: { en?: string; ar?: string };
};

function PlanableComposeCard({
  open,
  creating,
  error,
  form,
  campaigns,
  locale,
  onChange,
  onClose,
  onSubmit,
  onEnqueue,
  onOpenLabels,
  onOpenTemplates,
  brandId,
  scheduleTimezone,
  canConnectStorage,
  labels = [],
  templates = [],
  onToggleLabel,
  onCreateLabel,
  onApplyTemplate,
  onCreateTemplate,
  brandName,
  onGenerateAi,
}: {
  brandId: string | null;
  scheduleTimezone: string;
  canConnectStorage: boolean;
  open: boolean;
  creating: boolean;
  error: string | null;
  form: ComposeForm;
  campaigns: Campaign[];
  locale: string;
  onChange: (patch: Partial<ComposeForm>) => void;
  onClose: () => void;
  onSubmit: () => void;
  onEnqueue?: () => void;
  onOpenLabels?: () => void;
  onOpenTemplates?: () => void;
  labels?: ComposeLabel[];
  templates?: BrandTemplateCard[];
  onToggleLabel?: (name: string) => void;
  onCreateLabel?: (name: string, color: string) => void;
  onApplyTemplate?: (tpl: BrandTemplateCard) => void;
  onCreateTemplate?: () => void;
  brandName?: string;
  onGenerateAi?: (kind: 'caption' | 'idea' | 'hashtags') => Promise<string | ContentAiProposal>;
}) {
  const t = useT();
  const toast = useToast();
  const isAr = locale.toLowerCase().startsWith('ar');
  const storyFileRef = useRef<HTMLInputElement>(null);
  const [dateMenu, setDateMenu] = useState(false);
  const [aiHint, setAiHint] = useState(true);
  const [customDate, setCustomDate] = useState(false);
  const [showFirstComment, setShowFirstComment] = useState(true);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProposal, setAiProposal] = useState<ContentAiProposal | null>(null);
  const [aiRefusal, setAiRefusal] = useState<string | null>(null);
  const [saveMenu, setSaveMenu] = useState(false);
  const saveMenuRef = useRef<HTMLDivElement | null>(null);
  const reportAiError = (err: unknown) => {
    const reason = aiRefusalReason(err, isAr ? 'ar' : 'en');
    setAiRefusal(reason);
    toast.push(reason ?? contentApiError(err, t('demo.content.aiNotConnected')), 'danger');
  };

  const applyAiProposal = (
    raw: string | ContentAiProposal,
    kind: 'caption' | 'idea' | 'hashtags',
  ) => {
    const proposal: ContentAiProposal =
      typeof raw === 'string'
        ? { text: raw, variants: [{ text: raw }], source: 'ai', banner: '' }
        : raw;
    setAiProposal(proposal);
    setAiRefusal(null);
    const aiRunIds = appendAiRunId(form.aiRunIds, proposal);
    if (kind === 'hashtags') {
      onChange({ firstComment: proposal.text, aiRunIds });
      setShowFirstComment(true);
    } else {
      onChange({
        caption: proposal.text,
        title: form.title || proposal.text.slice(0, 80),
        aiRunIds,
      });
    }
    if (proposal.banner) toast.push(proposal.banner, 'default');
    return proposal;
  };
  useEffect(() => {
    if (!saveMenu) return;
    const onDoc = (e: MouseEvent) => {
      if (saveMenuRef.current && !saveMenuRef.current.contains(e.target as Node)) {
        setSaveMenu(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [saveMenu]);

  if (!open) return null;
  const now = dayjs();
  const preferred = [1, 2, 3, 4].map((d) =>
    now
      .add(d, 'day')
      .hour(11 + d)
      .minute(15)
      .second(0),
  );
  return createPortal(
    <div className="oma-compose-overlay" onClick={creating ? undefined : onClose}>
      <div
        className="oma-compose-card oma-plx-compose-card"
        role="dialog"
        aria-modal="true"
        data-testid="demo-create-content-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="oma-compose-close"
          aria-label={t('content.dismiss')}
          disabled={creating}
          onClick={onClose}
        >
          <CloseOutlined />
        </button>

        <ComposeMetaPills
          locale={locale}
          templates={templates}
          campaigns={campaigns}
          labels={labels}
          selectedCampaignId={form.campaignId || null}
          selectedLabels={form.labels}
          brandName={brandName}
          onSelectCampaign={(campaignId, track) =>
            onChange({ campaignId: campaignId || '', track: track ?? form.track })
          }
          onToggleLabel={(name) => onToggleLabel?.(name)}
          onCreateLabel={(name, color) => onCreateLabel?.(name, color)}
          onApplyTemplate={(tpl) => onApplyTemplate?.(tpl as BrandTemplateCard)}
          onCreateTemplate={() => onCreateTemplate?.()}
          onOpenTemplates={onOpenTemplates}
          onOpenLabels={onOpenLabels}
          testIds={{
            templates: 'demo-compose-templates',
            templatesMenu: 'demo-content-templates',
            campaign: 'demo-create-content-campaign',
            labels: 'demo-compose-labels',
            labelsMenu: 'demo-content-labels',
          }}
        />
        <div
          className="oma-compose-channel-field"
          style={{ paddingInline: 20, paddingBlockStart: 4 }}
        >
          <ChannelChoiceCards
            brandId={brandId}
            value={form.channel}
            multiple
            variant="strip"
            onChange={(channel) => onChange({ channel })}
            onSelectPages={(socialPageIds) => onChange({ socialPageIds })}
            locale={locale}
            testId="demo-create-content-channels"
          />
          <div
            className="oma-compose-type-tabs"
            role="tablist"
            aria-label={t('demo.content.filter.type')}
          >
            {(() => {
              const ch = String(form.channel || '').toLowerCase();
              const tabs: Array<[string, string, string]> = ch.includes('tiktok')
                ? [
                    ['POST', isAr ? 'صورة' : 'Photo', 'POST'],
                    ['REEL', isAr ? 'فيديو' : 'Video', 'REEL'],
                  ]
                : ch.includes('youtube')
                  ? [
                      ['POST', isAr ? 'فيديو' : 'Video', 'POST'],
                      ['REEL', isAr ? 'قصير' : 'Short', 'REEL'],
                    ]
                  : ch.includes('linkedin') || ch.includes('twitter') || ch === 'x'
                    ? [['POST', isAr ? 'منشور' : 'Post', 'POST']]
                    : [
                        ['POST', isAr ? 'منشور' : 'Post', 'POST'],
                        ['STORY', isAr ? 'قصة' : 'Story', 'STORY'],
                        ['REEL', isAr ? 'ريلز' : 'Reels', 'REEL'],
                      ];
              return tabs.map(([ty, label]) => {
                const active =
                  form.contentType === ty ||
                  (ty === 'POST' && !tabs.some(([id]) => id === form.contentType));
                return (
                  <button
                    key={ty}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-active={active ? 'true' : 'false'}
                    data-testid={`compose-type-${ty}`}
                    onClick={() =>
                      onChange({
                        contentType: ty === 'POST' && form.media.length > 1 ? 'CAROUSEL' : ty,
                      })
                    }
                  >
                    {label}
                  </button>
                );
              });
            })()}
          </div>
          {form.contentType === 'STORY' ? (
            <div className="oma-compose-story-hint">
              <CheckOutlined />
              <span>{isAr ? 'النشر مباشرة (بدون ملصقات)' : 'Publish directly (no stickers)'}</span>
              <DownOutlined style={{ fontSize: 10, marginInlineStart: 'auto' }} />
            </div>
          ) : null}
        </div>

        {aiHint && form.contentType !== 'STORY' ? (
          <div className="oma-compose-ai-hint" data-testid="compose-ai-hint">
            <span className="oma-compose-ai-hint__spark" aria-hidden>
              ✦
            </span>
            <span>
              {isAr ? 'ولّد فكرة منشور بالذكاء الاصطناعي' : 'Generate a post idea with AI'}
            </span>
            <button
              type="button"
              className="oma-compose-ai-hint__dismiss"
              onClick={() => setAiHint(false)}
            >
              {isAr ? 'تجاهل' : 'Dismiss'}
            </button>
            <button
              type="button"
              className="oma-compose-ai-hint__show"
              disabled={aiBusy}
              onClick={() => {
                if (!onGenerateAi) {
                  toast.push(t('demo.content.aiNotConnected'), 'default');
                  return;
                }
                setAiBusy(true);
                void onGenerateAi('idea')
                  .then((result) => {
                    applyAiProposal(result, 'idea');
                    setAiHint(false);
                  })
                  .catch(reportAiError)
                  .finally(() => setAiBusy(false));
              }}
            >
              {isAr ? 'أرني' : 'Show me'}
            </button>
          </div>
        ) : null}

        <div className="oma-compose-body oma-compose-body--plx">
          <div className="oma-compose-main">
            {form.contentType === 'STORY' ? (
              <div
                className="oma-compose-story-drop"
                data-testid="compose-story-drop"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const files = e.dataTransfer.files;
                  const bid = brandId;
                  if (!files?.length || !bid) return;
                  void (async () => {
                    try {
                      for (const file of Array.from(files)) {
                        const asset = await mediaApi.upload(bid, 'posts', file);
                        onChange({
                          media: form.media.some((selected) => selected.id === asset.id)
                            ? form.media
                            : [...form.media, asset],
                        });
                      }
                    } catch (err) {
                      toast.push(contentApiError(err, t('errors.http')), 'danger');
                    }
                  })();
                }}
              >
                <button
                  type="button"
                  className="oma-compose-story-drop__side"
                  onClick={() => storyFileRef.current?.click()}
                >
                  +
                </button>
                <button
                  type="button"
                  className="oma-compose-story-drop__frame"
                  onClick={() => storyFileRef.current?.click()}
                >
                  {form.media[0] ? (
                    <MediaThumb asset={form.media[0]} t={t} />
                  ) : (
                    <span>
                      <PictureOutlined />
                      {isAr
                        ? 'أسقط وسائط من المكتبة أو من الجهاز'
                        : 'Drop media from your library or from computer'}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className="oma-compose-story-drop__side"
                  onClick={() => storyFileRef.current?.click()}
                >
                  +
                </button>
                <input
                  ref={storyFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
                  hidden
                  onChange={(e) => {
                    const files = e.target.files;
                    e.target.value = '';
                    const bid = brandId;
                    if (!files?.length || !bid) return;
                    void (async () => {
                      try {
                        for (const file of Array.from(files)) {
                          const asset = await mediaApi.upload(bid, 'posts', file);
                          onChange({
                            media: form.media.some((selected) => selected.id === asset.id)
                              ? form.media
                              : [...form.media, asset],
                          });
                        }
                      } catch (err) {
                        toast.push(contentApiError(err, t('errors.http')), 'danger');
                      }
                    })();
                  }}
                />
              </div>
            ) : (
              <>
                <TextArea
                  className="oma-compose-text oma-compose-text--primary"
                  rows={4}
                  placeholder={
                    isAr
                      ? 'اكتب شيئاً… أو اكتب :balloon: لإدراج 🎈'
                      : 'Write something… or type :balloon: to insert a 🎈'
                  }
                  value={form.caption}
                  data-testid="demo-create-content-caption"
                  onChange={(e) => {
                    const next = e.target.value.replaceAll(':balloon:', '🎈');
                    onChange({ caption: next, title: form.title || next.slice(0, 80) });
                  }}
                />
                <button
                  type="button"
                  className="oma-compose-ai-gen"
                  disabled={aiBusy}
                  onClick={() => {
                    if (!onGenerateAi) {
                      toast.push(t('demo.content.aiNotConnected'), 'default');
                      return;
                    }
                    setAiBusy(true);
                    void onGenerateAi('caption')
                      .then((result) => applyAiProposal(result, 'caption'))
                      .catch(reportAiError)
                      .finally(() => setAiBusy(false));
                  }}
                >
                  ✦{' '}
                  {aiBusy
                    ? isAr
                      ? 'جارٍ التوليد…'
                      : 'Generating…'
                    : isAr
                      ? 'توليد بالذكاء الاصطناعي'
                      : 'Generate with AI'}
                </button>
                {aiRefusal ? (
                  <div
                    className="oma-compose-ai-meta oma-plx-error"
                    role="alert"
                    data-testid="compose-ai-refusal"
                  >
                    {aiRefusal}
                  </div>
                ) : null}
                {aiProposal ? (
                  <div className="oma-compose-ai-meta" data-testid="compose-ai-meta">
                    {aiProposal.source === 'template' ? (
                      <span
                        className="oma-banner oma-banner-warning"
                        role="status"
                        data-testid="compose-ai-template-fallback"
                      >
                        {isAr
                          ? 'المصدر: قالب جاهز (ليس ذكاءً اصطناعياً حياً)'
                          : 'Source: local template (not live AI)'}
                        {aiProposal.fallbackReason
                          ? ' — ' + fallbackReasonText(aiProposal.fallbackReason, locale)
                          : ''}
                      </span>
                    ) : (
                      <span className="oma-muted">
                        {isAr
                          ? 'المصدر: ذكاء اصطناعي — يحتاج مراجعة'
                          : 'Source: AI proposal — review required'}
                        {aiProposal.productName
                          ? (isAr ? ' · المنتج: ' : ' · Product: ') + aiProposal.productName
                          : ''}
                      </span>
                    )}
                    {aiProposal.usedApprovedProfile && aiProposal.brandProfileVersionId ? (
                      <span className="oma-muted">
                        {isAr
                          ? `ملف البراند المعتمد: ${aiProposal.brandProfileVersionId.slice(0, 8)}`
                          : `Approved brand profile: ${aiProposal.brandProfileVersionId.slice(0, 8)}`}
                      </span>
                    ) : aiProposal.source === 'ai' ? (
                      <span className="oma-muted">
                        {isAr
                          ? 'لا يوجد ملف براند معتمد — تم استخدام اسم العلامة فقط'
                          : 'No approved brand profile — brand name only'}
                      </span>
                    ) : null}
                    {aiProposal.source === 'ai' ? (
                      <span
                        className="oma-chip"
                        data-testid="compose-ai-grounding"
                        data-grounded={aiProposal.grounded ? 'true' : 'false'}
                      >
                        {aiProposal.grounded
                          ? isAr
                            ? 'مستند إلى حقائق البراند'
                            : 'Grounded in brand facts'
                          : isAr
                            ? 'نص عام — غير مستند إلى حقائق'
                            : 'Generic copy — not grounded'}
                      </span>
                    ) : null}
                    {aiProposal.variants[0]?.groundingRefs?.length ? (
                      <div className="oma-chip-row" data-testid="compose-ai-refs">
                        {aiProposal.variants[0].groundingRefs.map((ref) => (
                          <span key={ref.ref} className="oma-chip" title={ref.label}>
                            {ref.ref}: {ref.label.slice(0, 40)}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {aiProposal.variants.length > 1 ? (
                      <div className="oma-chip-row" data-testid="compose-ai-variants">
                        {aiProposal.variants.map((variant, index) => (
                          <button
                            key={`${index}-${variant.text.slice(0, 12)}`}
                            type="button"
                            className="oma-chip"
                            onClick={() =>
                              onChange({
                                caption: variant.text,
                                title: form.title || variant.text.slice(0, 80),
                              })
                            }
                          >
                            {isAr ? `خيار ${index + 1}` : `Variant ${index + 1}`}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
            {form.media.length && form.contentType !== 'STORY' ? (
              <div className="oma-compose-media-strip" data-testid="compose-media-selected">
                {form.media.map((asset, index) => (
                  <div className="oma-compose-media-chip" key={asset.id}>
                    <MediaThumb asset={asset} t={t} />
                    <button
                      type="button"
                      className="oma-compose-media-chip__remove"
                      aria-label={`${t('media.remove')} ${index + 1}`}
                      onClick={() =>
                        onChange({
                          media: form.media.filter((selected) => selected.id !== asset.id),
                        })
                      }
                    >
                      <CloseOutlined />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            {form.contentType !== 'STORY' && showFirstComment ? (
              <div className="oma-compose-first-comment" data-testid="compose-first-comment">
                <span className="oma-compose-first-comment__avatar" aria-hidden>
                  {(brandName || 'O').slice(0, 1).toUpperCase()}
                </span>
                <div className="oma-compose-first-comment__box">
                  <header className="oma-compose-first-comment__head">
                    <span className="oma-compose-first-comment__who">{brandName || 'OMA'}</span>
                    <span className="oma-compose-first-comment__tag">
                      {isAr ? 'أول تعليق' : 'FIRST COMMENT'}
                    </span>
                    <button
                      type="button"
                      className="oma-compose-first-comment__close"
                      aria-label={t('common.close')}
                      onClick={() => {
                        onChange({ firstComment: '' });
                        setShowFirstComment(false);
                      }}
                    >
                      <CloseOutlined />
                    </button>
                  </header>
                  <TextArea
                    rows={2}
                    value={form.firstComment}
                    placeholder={
                      isAr
                        ? 'أضف #هاشتاغ أو اذكر حسابات…'
                        : 'Add #hashtags or tag relevant accounts…'
                    }
                    onChange={(e) => onChange({ firstComment: e.target.value })}
                  />
                  <button
                    type="button"
                    className="oma-compose-ai-gen"
                    disabled={aiBusy}
                    onClick={() => {
                      if (!onGenerateAi) return;
                      setAiBusy(true);
                      void onGenerateAi('hashtags')
                        .then((result) => applyAiProposal(result, 'hashtags'))
                        .catch((err) =>
                          toast.push(
                            contentApiError(err, t('demo.content.aiNotConnected')),
                            'danger',
                          ),
                        )
                        .finally(() => setAiBusy(false));
                    }}
                  >
                    {isAr ? 'اقتراح هاشتاغات' : 'Suggest hashtags'}
                  </button>
                </div>
              </div>
            ) : form.contentType !== 'STORY' ? (
              <button
                type="button"
                className="oma-compose-first-comment__toggle"
                onClick={() => setShowFirstComment(true)}
              >
                {isAr ? 'إضافة أول تعليق' : 'Add first comment'}
              </button>
            ) : null}
            <ComposeMediaToolbar
              brandId={brandId}
              locale={locale}
              t={t}
              canConnectStorage={canConnectStorage}
              disabled={creating}
              onAdd={(asset) =>
                onChange({
                  media: form.media.some((selected) => selected.id === asset.id)
                    ? form.media
                    : [...form.media, asset],
                })
              }
              linkUrl=""
              onLinkUrl={(url) =>
                onChange({
                  caption: form.caption ? `${form.caption}\n${url}` : url,
                })
              }
              onCaptionInsert={(text) =>
                onChange({
                  caption: `${form.caption}${form.caption && !form.caption.endsWith(' ') ? ' ' : ''}${text}`,
                })
              }
            />
            <Input
              className="oma-compose-title oma-compose-title--inline"
              placeholder={t('demo.create.title')}
              value={form.title}
              data-testid="demo-create-content-title"
              onChange={(e) => onChange({ title: e.target.value })}
            />
          </div>
        </div>

        {error ? (
          <p role="alert" className="oma-compose-error">
            {error}
          </p>
        ) : null}

        <NetworkMediaWarnings
          locale={locale}
          channel={form.channel}
          contentType={form.contentType}
          media={form.media.map((m) => ({ mime: m.mime, size: m.size }))}
        />

        <div className="oma-compose-footer">
          <div className="oma-compose-meta oma-compose-pill-wrap">
            <button
              type="button"
              className="oma-compose-datetime"
              data-testid="compose-datetime-toggle"
              onClick={() => {
                setDateMenu((v) => !v);
                setCustomDate(false);
              }}
            >
              <ClockCircleOutlined />
              <span>
                {form.plannedDate
                  ? dayjs(form.plannedDate).format('MMM DD, HH:mm')
                  : isAr
                    ? 'اختيار التاريخ والوقت'
                    : 'Select date & time'}
              </span>
              <DownOutlined style={{ fontSize: 10 }} />
            </button>
            {dateMenu ? (
              <div className="oma-compose-date-menu" role="dialog">
                {customDate ? (
                  <DatePicker
                    open
                    showTime={{ format: 'HH:mm' }}
                    format="MMM DD, HH:mm"
                    value={form.plannedDate ? dayjs(form.plannedDate) : null}
                    onChange={(value) => {
                      onChange({
                        plannedDate: value ? value.format('YYYY-MM-DDTHH:mm') : '',
                      });
                      setDateMenu(false);
                      setCustomDate(false);
                    }}
                  />
                ) : (
                  <>
                    <BestTimeSuggestions
                      socialPageIds={form.socialPageIds}
                      brandId={brandId}
                      date={form.plannedDate || now.format('YYYY-MM-DD')}
                      onPick={(value) => {
                        onChange({ plannedDate: value });
                        setDateMenu(false);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onChange({ plannedDate: now.format('YYYY-MM-DDTHH:mm') });
                        setDateMenu(false);
                      }}
                    >
                      {isAr ? 'اليوم' : 'Today'} at {now.format('HH:mm')}
                    </button>
                    <p className="oma-compose-date-menu__label">
                      {isAr ? 'أوقاتك المفضلة' : 'YOUR PREFERRED TIMES'}
                    </p>
                    {preferred.map((d) => (
                      <button
                        key={d.toISOString()}
                        type="button"
                        onClick={() => {
                          onChange({ plannedDate: d.format('YYYY-MM-DDTHH:mm') });
                          setDateMenu(false);
                        }}
                      >
                        {d.format('dddd')} at {d.format('HH:mm')}
                        <small>
                          {isAr
                            ? `خلال ${d.diff(now, 'day')} أيام`
                            : `in ${d.diff(now, 'day')} days`}
                        </small>
                      </button>
                    ))}
                    <button type="button" onClick={() => setCustomDate(true)}>
                      <CalendarOutlined />
                      {isAr ? 'اختيار تاريخ مخصص' : 'Select a custom date'}
                    </button>
                    <button type="button" className="oma-muted" disabled>
                      <SettingOutlined />
                      {isAr ? 'تعيين الأوقات المفضلة' : 'Set preferred times'}
                    </button>
                    <button type="button" className="oma-muted" disabled>
                      <RetweetOutlined />
                      {isAr ? 'منشور متكرر' : 'Set recurring post'}
                    </button>
                    <button type="button" className="oma-muted" disabled>
                      <GlobalOutlined />
                      {isAr ? 'تغيير المنطقة الزمنية' : 'Change workspace time zone'}
                    </button>
                    <p className="oma-compose-date-menu__muted">{scheduleTimezone}</p>
                  </>
                )}
              </div>
            ) : null}
          </div>
          <div className="oma-compose-actions">
            <button
              type="button"
              className="oma-compose-view"
              aria-label={t('demo.deliverable.preview')}
            >
              <EyeOutlined />
            </button>
            <div className="oma-compose-save-menu" ref={saveMenuRef}>
              <button
                type="button"
                className="oma-compose-save"
                disabled={creating}
                data-testid="demo-create-content-submit"
                aria-haspopup="menu"
                aria-expanded={saveMenu}
                onClick={() => setSaveMenu((v) => !v)}
              >
                <span>{creating ? t('demo.content.saving') : t('content.save_draft')}</span>
                <span className="oma-compose-save__caret" aria-hidden>
                  <DownOutlined style={{ fontSize: 10 }} />
                </span>
              </button>
              {saveMenu ? (
                <div className="oma-compose-save-flyout" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={creating}
                    data-testid="demo-create-content-save-draft"
                    onClick={() => {
                      setSaveMenu(false);
                      onSubmit();
                    }}
                  >
                    {t('content.save_draft')}
                  </button>
                  {onEnqueue ? (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={creating}
                      data-testid="compose-add-to-queue"
                      onClick={() => {
                        setSaveMenu(false);
                        onEnqueue();
                      }}
                    >
                      {t('content.bestTime.enqueue')}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ── Floating card action menu (Planable right-click hover menu) ── */

type CardMenuAction =
  | 'request'
  | 'approve'
  | 'published'
  | 'changes'
  | 'reject'
  | 'hide'
  | 'ops'
  | 'archive'
  | 'template'
  | 'repost'
  | 'labels'
  | 'schedule'
  | 'unschedule'
  | 'campaign'
  | 'copylink'
  | 'mark-as-published'
  | 'connect-account';

function CardFloatingMenu({
  open,
  pos,
  itemId,
  item,
  policy = 'OPTIONAL',
  locale: _locale,
  variant = 'full',
  campaigns = [],
  canEdit = true,
  onAction,
  onClose,
  onHoverKeep,
  onHoverLeave,
}: {
  open: boolean;
  pos: { top: number; left: number } | null;
  itemId: string | null;
  item: {
    approvalState?: string;
    scheduleState?: string;
    scheduleBlocked?: boolean;
    clientVisible?: boolean;
    campaignId?: string | null;
    status?: string;
    publishedAt?: string | null;
    scheduleReadiness?: { blockers?: Array<{ code: string }> } | null;
  } | null;
  policy?: 'NONE' | 'OPTIONAL' | 'REQUIRED';
  locale: string;
  variant?: 'full' | 'feed';
  canEdit?: boolean;
  campaigns?: Array<{ id: string; name: string }>;
  onAction: (action: CardMenuAction, id: string, arg?: string) => void;
  onClose: () => void;
  onHoverKeep?: () => void;
  onHoverLeave?: () => void;
}) {
  const t = useT();
  const isAr = String(_locale || '')
    .toLowerCase()
    .startsWith('ar');
  const ref = useRef<HTMLDivElement | null>(null);
  const [realPos, setRealPos] = useState(pos);
  const [campaignStep, setCampaignStep] = useState(false);
  useEffect(() => {
    setCampaignStep(false);
  }, [itemId, open]);

  useEffect(() => {
    setRealPos(pos);
  }, [pos]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !realPos || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const pad = 8;
    let nextLeft = realPos.left;
    let nextTop = realPos.top;
    if (nextLeft + rect.width > window.innerWidth - pad) {
      nextLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (nextTop + rect.height > window.innerHeight - pad) {
      nextTop = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    if (nextLeft !== realPos.left || nextTop !== realPos.top) {
      setRealPos({ left: nextLeft, top: nextTop });
    }
  }, [realPos, open]);

  if (!open || !realPos || !itemId) return null;

  const src = item || {};
  // Same readiness gating as the post panel (OMA-002): no connected
  // account → publish disabled with the specific reason + connect action.
  const accountBlocker = findPublishAccountBlocker(src.scheduleReadiness);
  const accountBlockerHint = accountBlocker
    ? `${t('approvalFlow.check.accounts')} — ${t(publishBlockerMessageKey(accountBlocker.code))}`
    : undefined;
  /* Planable calendar hover menu order (month + week). Extra actions live in the preview modal. */
  const items: Array<{
    action: CardMenuAction | '__sep__';
    label: string;
    icon: ReactNode;
    danger?: boolean;
    disabled?: boolean;
    hint?: string;
  }> = [
    {
      action: 'request',
      label: t('demo.content.requestApproval'),
      icon: <CheckCircleOutlined />,
      disabled: !canRequestApproval(src),
    },
    {
      action: 'approve',
      label: t('content.approve_post'),
      icon: <CheckOutlined />,
      disabled: !canApprove(src),
    },
    { action: '__sep__', label: '', icon: null },
    {
      action: 'unschedule',
      label: t('content.unschedule_post'),
      icon: <ClockCircleOutlined />,
      disabled: src.scheduleState !== 'SCHEDULED',
    },
    {
      action: 'published',
      label: t('content.publish_post_now'),
      icon: <SendOutlined />,
      disabled: !canMarkPublished(src, policy) || Boolean(accountBlocker),
      hint: accountBlockerHint,
    },
    ...(accountBlocker
      ? [
          {
            action: 'connect-account' as const,
            label: t('approvalFlow.connect_account'),
            icon: <SendOutlined />,
          },
        ]
      : []),
    {
      action: 'mark-as-published',
      label: isAr ? 'تعليم كمنشور' : 'Mark as published',
      icon: <CheckCircleOutlined />,
      disabled: String(src.status || '').startsWith('PUBLISHED') || Boolean(src.publishedAt),
    },
    {
      action: 'hide',
      label:
        src.clientVisible === false ? t('content.show_to_clients') : t('content.hide_from_clients'),
      icon: <EyeInvisibleOutlined />,
    },
    {
      action: 'archive',
      label: t('content.archive_post'),
      icon: <InboxOutlined />,
      disabled: !canArchive(src),
    },
    {
      action: 'repost',
      label: t('preview.repost'),
      icon: <RetweetOutlined />,
    },
  ];

  const feedItems: typeof items = [
    {
      action: 'labels',
      label: t('views.menu.manage_labels'),
      icon: <TagOutlined />,
      disabled: !canEdit,
    },
    {
      action: 'campaign',
      label: t('views.menu.add_to_campaign'),
      icon: <FlagOutlined />,
      disabled: !canEdit,
    },
    { action: 'copylink', label: t('views.menu.copy_link'), icon: <LinkOutlined /> },
    {
      action: 'archive',
      label: t('content.archive_post'),
      icon: <InboxOutlined />,
      disabled: !canArchive(src),
      danger: true,
    },
  ];
  const shown = variant === 'feed' ? feedItems : items;
  const current = (src as { campaignId?: string | null }).campaignId || '';

  return createPortal(
    <div
      ref={ref}
      className="oma-card-menu--float"
      role="menu"
      data-testid="demo-content-card-menu"
      style={{
        position: 'fixed',
        top: realPos.top,
        left: realPos.left,
        zIndex: 12000,
        width: 'min(220px, calc(100vw - 16px))',
        maxHeight: 'calc(100vh - 16px)',
        overflowY: 'auto',
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={() => onHoverKeep?.()}
      onMouseLeave={() => onHoverLeave?.()}
      onFocus={() => onHoverKeep?.()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onHoverLeave?.();
      }}
    >
      {campaignStep ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="oma-card-menu__item"
            onClick={() => setCampaignStep(false)}
          >
            <span className="oma-card-menu__item-ico oma-pv-flip">‹</span>
            <span>{t('views.menu.add_to_campaign')}</span>
          </button>
          {campaigns.length === 0 ? (
            <span className="oma-card-menu__item" data-disabled="true">
              {t('views.menu.no_campaigns')}
            </span>
          ) : (
            campaigns.map((c) => (
              <button
                key={c.id}
                type="button"
                role="menuitemradio"
                aria-checked={current === c.id}
                className="oma-card-menu__item"
                onClick={() => onAction('campaign', itemId, c.id)}
              >
                <span className="oma-card-menu__item-ico">{current === c.id ? '✓' : ''}</span>
                <span>{c.name}</span>
              </button>
            ))
          )}
        </>
      ) : null}
      {(campaignStep ? [] : shown).map((it, idx) =>
        it.action === '__sep__' ? (
          <div key={`sep-${idx}`} className="oma-card-menu__sep" role="separator" />
        ) : (
          <button
            key={it.action}
            type="button"
            role="menuitem"
            className={
              it.danger ? 'oma-card-menu__item oma-card-menu__item--danger' : 'oma-card-menu__item'
            }
            disabled={it.disabled}
            title={it.hint}
            data-testid={it.action === 'published' ? 'card-menu-publish-now' : undefined}
            data-disabled={it.disabled ? 'true' : undefined}
            onClick={() => {
              if (it.disabled) return;
              if (it.action === 'campaign') {
                setCampaignStep(true);
                return;
              }
              onAction(it.action as CardMenuAction, itemId);
            }}
          >
            <span className="oma-card-menu__item-ico">{it.icon}</span>
            <span>
              {it.label}
              {it.hint ? (
                <small
                  data-testid="card-menu-publish-blocked-reason"
                  style={{ display: 'block', fontSize: 11, opacity: 0.75, lineHeight: 1.35 }}
                >
                  {it.hint}
                </small>
              ) : null}
            </span>
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

function CardActionsButton({
  itemId,
  open,
  label,
  className,
  onOpen,
  onClose,
}: {
  itemId: string;
  open: boolean;
  label: string;
  className?: string;
  onOpen: (itemId: string, anchor: HTMLElement) => void;
  onClose: () => void;
}) {
  const btnClass = className ? `oma-card-actions-btn ${className}` : 'oma-card-actions-btn';
  return (
    <OmaIconAction
      type="button"
      className={btnClass}
      data-testid={`demo-content-actions-${itemId}`}
      data-open={open ? 'true' : 'false'}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (open) onClose();
        else onOpen(itemId, e.currentTarget);
      }}
    >
      <MoreOutlined aria-hidden />
    </OmaIconAction>
  );
}

const FEED_DETAIL_BATCH = 20;

/** Run `fn` over `items` with at most `limit` requests in flight. */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export default function ContentPage() {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const search = useSearchParams();
  const toast = useToast();
  const planFeatures = usePlanFeatures();
  const activeBrandId = useActiveBrandId();
  const caps = useCapabilities();
  const canManageWorkspace = caps.capabilities.includes('tenant.manage');
  const capsReady = !caps.loading;
  const mayApprove = capsReady && caps.can(['content.approve'], 'any');
  const mayRequestApproval = capsReady && caps.can(['content.request_approval'], 'any');
  const mayComment = capsReady && caps.can(['content.update'], 'any');
  const mayCreate = capsReady && caps.can(['content.create'], 'any');
  // AI "worth promoting" badge: ads.manage only (same gate as ads nav /
  // Promote menu), fetched non-blocking — failures just hide the badge.
  const mayUseAdsAi = capsReady && canUseAdsAi(caps.capabilities);
  const aiSuggestions = useAiSuggestionMap(mayUseAdsAi, activeBrandId);
  const promoteWithSuggestion = useCallback(
    (
      suggestion: AiSuggestion,
      item?: { brandId: string; title: Parameters<typeof pickCopy>[0] },
    ) => {
      const params = suggestionToQuery(suggestion, item ? pickCopy(item.title, locale) : undefined);
      if (!params.get('brand_id') && item?.brandId) params.set('brand_id', item.brandId);
      router.push(`/app/ads?${params.toString()}`);
    },
    [locale, router],
  );
  const [feedDetails, setFeedDetails] = useState<
    Record<string, { comments: ContentCommentDto[]; events: ApprovalEvent[] }>
  >({});
  const [members, setMembers] = useState<WorkspaceMember[]>([]);

  const [rows, setRows] = useState<ContentRow[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [menuVariant, setMenuVariant] = useState<'full' | 'feed'>('full');
  const [brands, setBrands] = useState<Brand[]>([]);
  const [allBrands, setAllBrands] = useState<Brand[]>([]);
  const [brandFilterQuery, setBrandFilterQuery] = useState('');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [deliverables, setDeliverables] = useState<Deliverable[]>([]);
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [filters, setFilters] = useState<ContentFilters>(EMPTY_CONTENT_FILTERS);
  const [view, setView] = useState<ContentViewMode>('calendar');
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [viewMenuPosition, setViewMenuPosition] = useState<CSSProperties | null>(null);
  const [sortKey, setSortKey] = useState<ContentSortKey>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [cursor, setCursor] = useState(() => monthCursorFromKey(todayKey(FALLBACK_SCHEDULE_TZ)));
  const [calSpan, setCalSpan] = useState<'month' | 'week'>('month');
  const [selectedDay, setSelectedDay] = useState<string | null>(() =>
    todayKey(FALLBACK_SCHEDULE_TZ),
  );
  const [loading, setLoading] = useState(true);
  const [errorKind, setErrorKind] = useState<ErrorKind>('generic');
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [filterSheet, setFilterSheet] = useState(false);
  const [filterSection, setFilterSection] = useState<string | null>(null);
  const [hideArchivedInView, setHideArchivedInView] = useState(false);
  const [hideTeamOnlyPosts, setHideTeamOnlyPosts] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const [dayNotes, setDayNotes] = useState<Record<string, CalendarNoteValue>>({});
  const [noteColorOpen, setNoteColorOpen] = useState(false);
  const [noteMenuOpen, setNoteMenuOpen] = useState(false);
  const [noteDay, setNoteDay] = useState<string | null>(null);
  const [approvalMode, setApprovalMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [cardMenuId, setCardMenuId] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const menuCloseTimerRef = useRef<number | null>(null);
  const [extCalOpen, setExtCalOpen] = useState(false);
  const [holidayIds, setHolidayIds] = useState<HolidayCalendarId[]>(() =>
    defaultHolidayCalendarsForTimezone('Asia/Jerusalem'),
  );
  const [holidayFollowTz, setHolidayFollowTz] = useState(true);
  const [workspaceTz, setWorkspaceTz] = useState('Asia/Jerusalem');
  // Saved column closed by default; user opens it manually (Osama 2026-12-19).
  const [savedOpen, setSavedOpen] = useState(false);
  const [policy, setPolicy] = useState<ApprovalPolicy>('OPTIONAL');

  const policyFor = useCallback((item?: object | null) => approvalPolicyOf(item, policy), [policy]);

  useEffect(() => {
    if (!activeBrandId) return;
    void getContentPreferences(activeBrandId)
      .then((res) => {
        const next = res.data.approval_policy;
        if (next === 'NONE' || next === 'OPTIONAL' || next === 'REQUIRED') setPolicy(next);
      })
      .catch(() => undefined);
  }, [activeBrandId]);

  const closingDrawerRef = useRef(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftFields>(emptyDraft());
  const [baseline, setBaseline] = useState<DraftFields>(emptyDraft());
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [unsavedOpen, setUnsavedOpen] = useState(false);
  const [archiveConfirmId, setArchiveConfirmId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'preview' | 'edit' | 'comments'>('preview');
  const [detailSidePanel, setDetailSidePanel] = useState<
    'none' | 'activity' | 'feedback' | 'analytics'
  >('none');
  const [approvalEvents, setApprovalEvents] = useState<ApprovalEvent[]>([]);
  const [prodComments, setProdComments] = useState<ContentCommentDto[]>([]);
  const [commentDraft, setCommentDraft] = useState('');
  const [labelPickerOpen, setLabelPickerOpen] = useState(false);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [brandLabels, setBrandLabels] = useState<
    { id: string; name: { en: string; ar: string }; color: string }[]
  >([]);
  const [brandTemplates, setBrandTemplates] = useState<BrandTemplateCard[]>([]);
  const [labelDraft, setLabelDraft] = useState('');
  const [labelColor, setLabelColor] = useState(LABEL_COLORS[0]!);
  const [labelQuery, setLabelQuery] = useState('');
  const [labelTarget, setLabelTarget] = useState<'item' | 'compose'>('item');
  const calendarSnapped = useRef(false);
  const [detailPreviewMode, setDetailPreviewMode] = useState<'desktop' | 'mobile' | 'edit'>(
    'desktop',
  );
  const [detailMoreOpen, setDetailMoreOpen] = useState(false);
  const detailMoreBtnRef = useRef<HTMLButtonElement>(null);
  const [detailCampaignMenu, setDetailCampaignMenu] = useState(false);
  const detailCampaignRef = useRef<HTMLDivElement | null>(null);
  /** Bumped after lifecycle actions so approval events of the open post are reloaded. */
  const [detailRev, setDetailRev] = useState(0);
  const [publishTipOpen, setPublishTipOpen] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [feedbackTab, setFeedbackTab] = useState<'comments' | 'suggestions'>('comments');
  const [previewSyncOn, setPreviewSyncOn] = useState(true);
  const [previewChannel, setPreviewChannel] = useState('');
  const [addChannelOpen, setAddChannelOpen] = useState(false);
  const [addChannelQuery, setAddChannelQuery] = useState('');
  const [feedbackInternal, setFeedbackInternal] = useState(false);
  const [feedbackReplyTo, setFeedbackReplyTo] = useState<string | null>(null);
  const [feedbackAttachOpen, setFeedbackAttachOpen] = useState(false);
  const [feedbackAttachmentIds, setFeedbackAttachmentIds] = useState<string[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [copyToOpen, setCopyToOpen] = useState(false);
  const [copyToBrandId, setCopyToBrandId] = useState<string | null>(null);
  const [copyToPages, setCopyToPages] = useState<SocialPageRow[]>([]);
  const [copyToLoading, setCopyToLoading] = useState(false);
  const [audienceOpen, setAudienceOpen] = useState(false);
  const [audienceDraft, setAudienceDraft] = useState('');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);

  const [overflowDay, setOverflowDay] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [mediaLibraryOpen, setMediaLibraryOpen] = useState(false);
  const [feedAttachId, setFeedAttachId] = useState<string | null>(null);
  const [feedLibraryOpen, setFeedLibraryOpen] = useState(false);
  const feedFileRef = useRef<HTMLInputElement>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createForm, setCreateForm] = useState({
    title: '',
    campaignId: '',
    brandId: '',
    channel: 'Instagram',
    socialPageIds: [] as string[],
    contentType: 'POST',
    owner: '',
    // No implicit date: "Save draft" must never schedule.
    plannedDate: '',
    brief: '',
    caption: '',
    track: 'ORGANIC',
    media: [] as MediaAsset[],
    labels: [] as string[],
    firstComment: '',
    aiRunIds: [] as string[],
  });

  const isAr = locale.toLowerCase().startsWith('ar');
  // EN Monday matches Planable LIVE_VERIFIED calendar; AR Saturday.
  const [calDisplay, setCalDisplayState] = useState<CalendarDisplay>(() => {
    try {
      return sanitizeCalendarDisplay(
        JSON.parse(window.localStorage.getItem(CAL_DISPLAY_KEY) || 'null'),
        locale,
      );
    } catch {
      return sanitizeCalendarDisplay(null, locale);
    }
  });
  const setCalDisplay = useCallback((next: CalendarDisplay) => {
    setCalDisplayState(next);
    try {
      window.localStorage.setItem(CAL_DISPLAY_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable: keep in memory */
    }
  }, []);
  const weekStartsOn: 0 | 1 | 6 = calDisplay.weekStartsOn;
  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(baseline),
    [draft, baseline],
  );

  const load = useCallback(async () => {
    resetContentWorkspaceLoadCoalescing();
    setLoading(true);
    try {
      // Fast path: primary brand only — paint calendar ASAP
      const ws = await loadContentWorkspace({ full: false });
      setRows(ws.content);
      setPolicy(ws.policy);
      setCampaigns(ws.campaigns as typeof campaigns);
      setBrands(ws.brands as typeof brands);
      setAllBrands(ws.allBrands as typeof brands);
      setTasks([]);
      setDeliverables([]);
      setRequests([]);
      setError(null);
      setUnavailable(false);
      if (!calendarSnapped.current) {
        calendarSnapped.current = true;
        const dated = ws.content
          .map((row) => dayKey(resolveContentWorkflow(row).plannedAt))
          .filter((key): key is string => Boolean(key));
        const monthPrefix = `${todayCursor.year}-${String(todayCursor.monthIndex + 1).padStart(2, '0')}`;
        if (dated.length > 0 && !dated.some((key) => key.startsWith(monthPrefix))) {
          const sorted = [...dated].sort();
          const pick =
            dated.find((key) => key === todayKeyVal) ??
            sorted.find((key) => key >= todayKeyVal) ??
            sorted[sorted.length - 1]!;
          setCursor(monthCursorFromKey(pick));
          setSelectedDay(pick);
        } else {
          setCursor(todayCursor);
          setSelectedDay(todayKeyVal);
        }
      }
      setCreateForm((f) => ({
        ...f,
        campaignId: f.campaignId || ws.campaigns[0]?.id || '',
        brandId: f.brandId || ws.brands[0]?.id || ws.campaigns[0]?.brandId || '',
        owner: f.owner || 'Owner',
        track: f.track || ws.campaigns[0]?.track || 'ORGANIC',
      }));
      const stored = readContentViewPref();
      const urlView =
        typeof window !== 'undefined'
          ? new URLSearchParams(window.location.search).get('view')
          : null;
      setView(() => {
        if (isContentViewMode(urlView)) return urlView;
        if (hasContentViewPref() && isContentViewMode(stored)) return stored;
        return 'calendar';
      });
      // End loading so UI paints before notes / extra brands
      setLoading(false);

      // Optional notes (do not block first paint)
      const primaryBrand = ws.brands[0]?.id;
      if (primaryBrand) {
        void mediaApi.list(primaryBrand, 'posts').catch(() => undefined);
        void mediaApi
          .browse(primaryBrand, 'posts', undefined, 'organization')
          .catch(() => undefined);
        void mediaApi.browse(primaryBrand, 'posts', undefined, 'brand').catch(() => undefined);
        void listDayNotes(primaryBrand)
          .then((notes) => {
            setDayNotes((prev) => {
              const map: Record<string, CalendarNoteValue> = { ...prev };
              for (const n of notes) {
                const visibility: NoteVisibility =
                  n.visibility === 'team' || n.visibility === 'all' ? n.visibility : 'only_me';
                map[n.day_key] = {
                  text: locale.toLowerCase().startsWith('ar') ? n.text.ar || n.text.en : n.text.en,
                  color: n.color || 'yellow',
                  visibility,
                };
              }
              return map;
            });
          })
          .catch(() => undefined);
      }
      void getWorkspaceSettings()
        .then((wsSettings) => {
          const tz = wsSettings.timezone || 'Asia/Jerusalem';
          setWorkspaceTz(tz);
          const ids = (wsSettings.holiday_calendars ??
            defaultHolidayCalendarsForTimezone(tz)) as HolidayCalendarId[];
          setHolidayIds(ids.length ? ids : defaultHolidayCalendarsForTimezone(tz));
          setHolidayFollowTz(Boolean(wsSettings.holiday_calendars_follow_timezone));
        })
        .catch(() => undefined);

      // Background hydrate other brands (idle / delayed so primary calendar stays responsive)
      if (ws.remainingBrandIds?.length) {
        const restIds = ws.remainingBrandIds;
        const hydrateRest = () => {
          void loadContentWorkspaceRest(restIds)
            .then((rest) => {
              setCampaigns((prev) => {
                const ids = new Set(prev.map((c) => c.id));
                return [...prev, ...rest.campaigns.filter((c) => !ids.has(c.id))];
              });
              setRows((prev) => {
                const ids = new Set(prev.map((r) => r.id));
                return [...prev, ...rest.content.filter((r) => !ids.has(r.id))];
              });
            })
            .catch(() => undefined);
        };
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(hydrateRest, { timeout: 2000 });
        } else {
          window.setTimeout(hydrateRest, 250);
        }
      }
    } catch (err) {
      setErrorKind(errorKindOf(err));
      setError(contentApiError(err, t('content.failed_to_load_content')));
      setRows([]);
      setLoading(false);
    }
  }, [isAr, locale]);

  /* Calendar month fetch: narrow range per visible month, cached; adjacent prefetched idle. */
  const brandIdsKey = brands.map((b) => b.id).join(',');
  useEffect(() => {
    if (!brandIdsKey || view !== 'calendar') return;
    const ids = brandIdsKey.split(',');
    let cancelled = false;
    void listContentMonth(ids, cursor.year, cursor.monthIndex)
      .then((items) => {
        if (cancelled || !items.length) return;
        setRows((prev) => {
          const byId = new Map(prev.map((r) => [r.id, r]));
          let changed = false;
          for (const item of items) {
            const row = toContentRow(item);
            if (!byId.has(row.id)) changed = true;
            byId.set(row.id, row);
          }
          return changed ? [...byId.values()] : prev;
        });
      })
      .catch(() => undefined);
    const prevMonth =
      cursor.monthIndex === 0
        ? { y: cursor.year - 1, m: 11 }
        : { y: cursor.year, m: cursor.monthIndex - 1 };
    const nextMonth =
      cursor.monthIndex === 11
        ? { y: cursor.year + 1, m: 0 }
        : { y: cursor.year, m: cursor.monthIndex + 1 };
    prefetchContentMonth(ids, nextMonth.y, nextMonth.m);
    prefetchContentMonth(ids, prevMonth.y, prevMonth.m);
    return () => {
      cancelled = true;
    };
  }, [brandIdsKey, cursor.year, cursor.monthIndex, view]);

  useEffect(() => {
    if (!cardMenuId && !viewMenuOpen && !extCalOpen) return;
    const onDoc = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          '.oma-card-menu--float, .oma-card-actions-btn, .oma-label-panel, .oma-template-panel',
        )
      )
        return;
      if (target?.closest('.oma-ext-cal-pop')) return;
      if (target?.closest('[data-testid="demo-content-ext-cal"]')) return;
      setCardMenuId(null);
      setMenuPos(null);
      setViewMenuOpen(false);
      setExtCalOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [cardMenuId, viewMenuOpen, extCalOpen]);

  useEffect(() => {
    setHeaderSlot(document.getElementById('oma-content-top-actions'));
  }, []);

  /* Path view slot in shell: click opens view switcher card */
  useEffect(() => {
    const el = document.getElementById('oma-content-view-slot');
    if (!el) return;
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.style.cursor = 'pointer';
    const open = (e: Event) => {
      e.stopPropagation();
      setViewMenuOpen((v) => !v);
    };
    el.addEventListener('click', open);
    return () => el.removeEventListener('click', open);
  }, []);

  /* Keep Planable path view label in shell breadcrumb in sync (icon + text, path style) */
  useEffect(() => {
    const el = document.getElementById('oma-content-view-slot');
    if (!el) return;
    paintBreadcrumbViewSlot(el, view, t(`demo.view.${view}`));
  }, [view, t]);

  useLayoutEffect(() => {
    if (!viewMenuOpen) return;

    const path = document.getElementById('oma-content-view-slot');
    const pathRect = path?.getBoundingClientRect();
    const pathVisible = Boolean(
      pathRect &&
      pathRect.width > 0 &&
      pathRect.height > 0 &&
      path &&
      getComputedStyle(path).visibility !== 'hidden',
    );
    const anchor = pathVisible
      ? path
      : (document.querySelector<HTMLElement>('[data-testid="demo-content-view-toggle"]') ?? null);
    const menu = document.querySelector<HTMLElement>('[data-testid="demo-content-view-menu"]');
    if (!anchor || !menu) return;

    const reposition = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      const gutter = 8;
      const menuWidth = menuRect.width || 220;
      const menuHeight = menuRect.height || 260;
      const below = anchorRect.bottom + 4;
      const top =
        below + menuHeight <= viewportHeight - gutter
          ? below
          : Math.max(gutter, anchorRect.top - menuHeight - 4);
      const direction = getComputedStyle(anchor).direction;
      const maxInlineOffset = Math.max(gutter, viewportWidth - menuWidth - gutter);
      const inlineOffset =
        direction === 'rtl'
          ? Math.min(maxInlineOffset, Math.max(gutter, viewportWidth - anchorRect.right))
          : Math.min(maxInlineOffset, Math.max(gutter, anchorRect.left));

      setViewMenuPosition({
        '--oma-view-menu-top': `${top}px`,
        '--oma-view-menu-left': direction === 'rtl' ? 'auto' : `${inlineOffset}px`,
        '--oma-view-menu-right': direction === 'rtl' ? `${inlineOffset}px` : 'auto',
        visibility: 'visible',
      } as CSSProperties);
    };

    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    window.visualViewport?.addEventListener('resize', reposition);

    const shell = anchor.closest('.oma-shell');
    const shellColumn = anchor.closest('.oma-shell-column');
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reposition);
    resizeObserver?.observe(anchor);
    if (shellColumn && shellColumn !== anchor) resizeObserver?.observe(shellColumn);
    const mutationObserver =
      shell && typeof MutationObserver !== 'undefined' ? new MutationObserver(reposition) : null;
    if (shell && mutationObserver) {
      mutationObserver.observe(shell, { attributes: true, attributeFilter: ['data-rail', 'dir'] });
    }

    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
      window.visualViewport?.removeEventListener('resize', reposition);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [viewMenuOpen]);

  // Refresh when the active brand changes in the header switcher.
  useReloadOnBrandChange(load);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedId) {
      setApprovalEvents([]);
      setProdComments([]);
      return;
    }
    let cancelled = false;
    // Switching rows quickly cancels the previous row's detail request instead of queueing it.
    const controller = new AbortController();
    (async () => {
      try {
        const detail = await runWithSignal(controller.signal, () => getContentDetail(selectedId));
        if (cancelled) return;
        setApprovalEvents(detail.approval_events ?? []);
        setProdComments(detail.comments ?? []);
        if (detail.data) {
          setRows((prev) =>
            prev.map((r) => (r.id === detail.data.id ? toContentRow(detail.data) : r)),
          );
        }
      } catch {
        if (!cancelled) {
          setApprovalEvents([]);
          setProdComments([]);
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedId, detailRev]);

  useEffect(() => {
    setDetailCampaignMenu(false);
  }, [selectedId]);

  useEffect(() => {
    if (!detailCampaignMenu) return;
    const close = (e: MouseEvent) => {
      if (detailCampaignRef.current && !detailCampaignRef.current.contains(e.target as Node))
        setDetailCampaignMenu(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setDetailCampaignMenu(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc, true);
    };
  }, [detailCampaignMenu]);

  const workspaceBrandId = brands[0]?.id || campaigns[0]?.brandId || '';
  const brandIdForWorkspaceOps = activeBrandId ?? workspaceBrandId;
  const holidayChips = useMemo(
    () => holidayMapForCalendars(holidayIds, locale),
    [holidayIds, locale],
  );

  async function persistHolidayCalendars(next: HolidayCalendarId[]) {
    const unique = [...new Set(next)];
    const fallback = defaultHolidayCalendarsForTimezone(workspaceTz);
    setHolidayIds(unique.length ? unique : fallback);
    setHolidayFollowTz(false);
    try {
      const saved = await patchHolidayCalendars(unique);
      const ids = (saved.holiday_calendars ?? unique) as HolidayCalendarId[];
      setHolidayIds(ids.length ? ids : fallback);
      setHolidayFollowTz(Boolean(saved.holiday_calendars_follow_timezone));
    } catch (err) {
      toast.push(contentApiError(err, t('content.failed_to_save_holidays')), 'danger');
    }
  }

  async function persistNote(
    dayKey: string,
    patch: {
      text?: string;
      color?: string;
      visibility?: NoteVisibility;
      remove?: boolean;
    },
  ) {
    if (!brandIdForWorkspaceOps || !dayKey) return;
    try {
      if (patch.remove) {
        await deleteDayNote(brandIdForWorkspaceOps, dayKey);
        setDayNotes((prev) => {
          const next = { ...prev };
          delete next[dayKey];
          return next;
        });
        setNoteDay(null);
        setNoteColorOpen(false);
        setNoteMenuOpen(false);
        return;
      }
      const current = dayNotes[dayKey];
      const text = patch.text !== undefined ? patch.text : (current?.text ?? '');
      const color = patch.color ?? current?.color ?? 'yellow';
      const visibility = patch.visibility ?? current?.visibility ?? 'only_me';
      await upsertDayNote(brandIdForWorkspaceOps, {
        dayKey,
        text,
        color,
        visibility,
        locked: visibility === 'only_me',
      });
      setDayNotes((prev) => ({
        ...prev,
        [dayKey]: { text, color, visibility },
      }));
    } catch (err) {
      toast.push(contentApiError(err, t('content.failed_to_save_note')), 'danger');
      if (brandIdForWorkspaceOps) {
        void listDayNotes(brandIdForWorkspaceOps)
          .then((notes) => {
            setDayNotes((prev) => {
              const map: Record<string, CalendarNoteValue> = { ...prev };
              for (const n of notes) {
                map[n.day_key] = {
                  text: locale.toLowerCase().startsWith('ar') ? n.text.ar || n.text.en : n.text.en,
                  color: n.color || 'yellow',
                  visibility:
                    n.visibility === 'team' || n.visibility === 'all' ? n.visibility : 'only_me',
                };
              }
              return map;
            });
          })
          .catch(() => undefined);
      }
    }
  }

  async function attachFeedMedia(contentId: string, asset: MediaAsset) {
    const row = rows.find((r) => r.id === contentId) as ContentRowExtra | undefined;
    const ids = [...(row?.mediaAssetIds ?? []).filter(Boolean), asset.id];
    try {
      const api = await updateContentProduction(contentId, {
        media_asset_ids: ids,
        preview_asset_id: row?.previewAsset ? undefined : asset.id,
      });
      setRows((prev) => prev.map((r) => (r.id === contentId ? toContentRow(api) : r)));
    } catch (err) {
      toast.push(contentApiError(err, t('errors.http')), 'danger');
    }
  }

  async function removeFeedMedia(contentId: string, src: string) {
    const row = rows.find((r) => r.id === contentId) as ContentRowExtra | undefined;
    const assetId = src.match(/\/media\/([^/?]+)\/view/)?.[1];
    const ids = (row?.mediaAssetIds ?? []).filter((id) => id && id !== assetId);
    try {
      const api = await updateContentProduction(contentId, {
        media_asset_ids: ids,
        preview_asset_id: ids[0] ?? null,
      });
      setRows((prev) => prev.map((r) => (r.id === contentId ? toContentRow(api) : r)));
    } catch (err) {
      toast.push(contentApiError(err, t('errors.http')), 'danger');
    }
  }

  function downloadFeedMedia(src: string) {
    const link = document.createElement('a');
    link.href = src;
    link.download = src.split('/').pop()?.split('?')[0] || 'media';
    link.target = '_blank';
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function saveFeedAlt(contentId: string, alt: string) {
    try {
      window.localStorage.setItem(`oma.content.alt.${contentId}`, alt);
    } catch {
      /* ignore */
    }
    toast.push(isAr ? 'تم حفظ النص البديل' : 'Alternative text saved', 'success');
  }

  async function toggleHideFromClients(contentId: string) {
    const row = rows.find((r) => r.id === contentId);
    const currentlyVisible = (row as { clientVisible?: boolean })?.clientVisible !== false;
    try {
      const updated = await setClientVisible(contentId, !currentlyVisible);
      setRows((prev) => prev.map((r) => (r.id === contentId ? toContentRow(updated) : r)));
      toast.push(
        !currentlyVisible ? t('content.visible_to_clients') : t('content.hidden_from_clients'),
        'success',
      );
    } catch (err) {
      toast.push(contentApiError(err, t('content.visibility_failed')), 'danger');
    }
  }

  async function saveAsTemplate(contentId: string) {
    if (!brandIdForWorkspaceOps) return;
    const row = rows.find((r) => r.id === contentId);
    const name = row ? (isAr ? row.title.ar : row.title.en) : t('content.template');
    try {
      const saved = await saveContentAsTemplate(brandIdForWorkspaceOps, {
        name: t('content.template_name').replace('{name}', name),
        fromContentId: contentId,
      });
      const tpl = (saved as { data?: BrandTemplateCard }).data ?? (saved as BrandTemplateCard);
      if (tpl?.id) {
        setBrandTemplates((prev) => [tpl, ...prev.filter((row) => row.id !== tpl.id)]);
      }
      toast.push(t('content.saved_as_template'), 'success');
    } catch (err) {
      toast.push(contentApiError(err, t('errors.http')), 'danger');
    }
  }

  useEffect(() => {
    const urlView = search.get('view');
    if (isContentViewMode(urlView)) {
      if (!viewAllowedByPlan(urlView, planFeatures)) {
        setView('feed');
      } else {
        setView((current) => (current === urlView ? current : urlView));
      }
    }
    const parsed = parseContentUrl(search.toString());
    setCalSpan(parsed.span);
    if (parsed.approvals)
      setFilters((f) => (f.approval === 'PENDING' ? f : { ...f, approval: 'PENDING' }));
  }, [search, planFeatures]);

  // Home deep links: ?brand=<id> filters the plan, ?date=YYYY-MM-DD opens that calendar day,
  // ?create=1 opens the composer once workspace data is loaded.
  useEffect(() => {
    const brand = search.get('brand');
    if (brand)
      setFilters((f) =>
        f.brandIds.length === 1 && f.brandIds[0] === brand ? f : { ...f, brandIds: [brand] },
      );
    const date = search.get('date');
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      calendarSnapped.current = true;
      setSelectedDay(date);
      setCursor(monthCursorFromKey(date));
    }
  }, [search]);
  // Keep the header brand selector and the brand filter in sync: one brand picked in the
  // filter becomes the active brand, and choosing a brand (or "All brands") in the header
  // updates the filter. Several brands in the filter leave the header untouched.
  const prevActiveBrand = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevActiveBrand.current;
    prevActiveBrand.current = activeBrandId;
    if (activeBrandId) {
      setFilters((f) =>
        f.brandIds.length === 1 && f.brandIds[0] === activeBrandId
          ? f
          : { ...f, brandIds: [activeBrandId] },
      );
    } else if (prev) {
      setFilters((f) => (f.brandIds.length ? { ...f, brandIds: [] } : f));
    }
  }, [activeBrandId]);
  useEffect(() => {
    if (filters.brandIds.length === 1 && filters.brandIds[0] !== activeBrandId) {
      setActiveBrandId(filters.brandIds[0]!);
    } else if (filters.brandIds.length === 0 && activeBrandId && prevActiveBrand.current) {
      setActiveBrandId(null);
    }
  }, [filters.brandIds]);
  const createFromUrl = useRef(false);
  useEffect(() => {
    if (loading || createFromUrl.current || search.get('create') !== '1') return;
    createFromUrl.current = true;
    // Listening "create content that answers": ?answer=<audience question> prefills the composer.
    const answer = (search.get('answer') ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (answer) {
      const brand = search.get('brand');
      setCreateForm((f) => ({
        ...f,
        title: f.title || answer.slice(0, 120),
        brief: f.brief || t('listening.topics.answerBrief').replace('{q}', answer),
        ...(brand && brands.some((b) => b.id === brand) ? { brandId: brand } : {}),
      }));
    }
    setCreateOpen(true);
  }, [search, loading]);

  useEffect(() => {
    const campaign = search.get('campaign');
    if (campaign) {
      setFilters((f) => (f.campaignId === campaign ? f : { ...f, campaignId: campaign }));
    }
  }, [search]);

  const campaignName = useCallback(
    (id: string) => {
      if (!id) return '—';
      const c = campaigns.find((x) => x.id === id);
      if (c) return pickCopy(c.name, locale);
      return '—';
    },
    [campaigns, locale],
  );
  const brandName = useCallback(
    (id: string) => {
      if (!id) return '—';
      const b = allBrands.find((x) => x.id === id) ?? brands.find((x) => x.id === id);
      if (b) return pickCopy(b.name, locale) || '—';
      return '—';
    },
    [allBrands, brands, locale],
  );
  const brandLogo = useCallback(
    (id: string) => {
      const b = brands.find((x) => x.id === id) as
        | ((typeof brands)[number] & {
            logoUrl?: string | null;
            previewStyle?: string | null;
            accentColor?: string | null;
          })
        | undefined;
      return b?.logoUrl || null;
    },
    [brands],
  );
  const brandChrome = useCallback(
    (id: string) => {
      const b = brands.find((x) => x.id === id) as
        | ((typeof brands)[number] & {
            previewStyle?: string | null;
            accentColor?: string | null;
          })
        | undefined;
      return { previewStyle: b?.previewStyle || 'default', accentColor: b?.accentColor ?? null };
    },
    [brands],
  );

  const filtered = useMemo(() => filterContent(rows, filters, locale), [rows, filters, locale]);

  // Calendar brand filter lists every workspace brand (rows stay scoped; picking a
  // single other brand re-scopes via the active-brand sync above), searchable by name.
  const brandFilterOptions = useMemo(() => {
    const q = brandFilterQuery.trim().toLowerCase();
    const source = allBrands.length ? allBrands : brands;
    if (!q) return source;
    return source.filter((b) => pickCopy(b.name, locale).toLowerCase().includes(q));
  }, [allBrands, brands, brandFilterQuery, locale]);

  const workspaceLabels = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) {
      for (const label of rowLabels(row)) set.add(label);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  useEffect(() => {
    try {
      setHideTeamOnlyPosts(window.localStorage.getItem('oma-content-hide-team-posts') === '1');
    } catch {
      /* ignore */
    }
  }, []);

  const contentSortLabel = useMemo(() => {
    if (sortKey === 'date') {
      return sortDir === 'desc' ? t('content.sort_last_created') : t('content.sort_oldest_created');
    }
    if (sortKey === 'updated') return t('content.last_updated');
    if (sortKey === 'title') return t('demo.create.title');
    if (sortKey === 'channel') return t('demo.filter.channel');
    if (sortKey === 'campaign') return t('demo.campaigns.col.campaign');
    if (sortKey === 'owner') return t('content.author');
    return t('strategy.list.col.status');
  }, [sortKey, sortDir, t]);

  // Feed comments/approval trail are only shown in Feed view: fetch them lazily there (was 60
  // detail requests on every open of the calendar, which delayed first paint and saturated the proxy).
  const feedIds = useMemo(
    () => (view === 'feed' ? filtered.slice(0, FEED_DETAIL_BATCH).map((r) => r.id) : []),
    [filtered, view],
  );
  useEffect(() => {
    if (feedIds.length === 0) return;
    let live = true;
    if (members.length === 0) {
      void listWorkspaceMembers()
        .then((m) => live && setMembers(m))
        .catch(() => undefined);
    }
    const missing = feedIds.filter((id) => !feedDetails[id]);
    if (missing.length === 0) return;
    void mapLimit(missing, 2, (id) =>
      getContentDetail(id)
        .then(
          (d) =>
            [
              id,
              {
                comments: Array.isArray(d.comments) ? d.comments : [],
                events: Array.isArray(d.approval_events) ? d.approval_events : [],
              },
            ] as const,
        )
        .catch(() => [id, { comments: [], events: [] }] as const),
    ).then((pairs) => {
      if (live) setFeedDetails((prev) => ({ ...prev, ...Object.fromEntries(pairs) }));
    });
    return () => {
      live = false;
    };
  }, [feedIds]);
  const savedItems = useMemo(
    () => filtered.filter((item) => !resolveContentWorkflow(item, policyFor(item)).plannedAt),
    [filtered, policy],
  );
  const feedPosts = useMemo(() => filtered.filter((i) => i.contentType !== 'STORY'), [filtered]);
  const sorted = useMemo(
    () => sortContent(filtered, sortKey, sortDir, locale, campaignName),
    [filtered, sortKey, sortDir, locale, campaignName],
  );
  const byDay = useMemo(() => groupContentByDay(filtered), [filtered]);
  const filterCount = activeContentFilterCount(filters);
  const channels = useMemo(() => [...new Set(rows.map((r) => r.channel))].sort(), [rows]);
  const types = useMemo(() => [...new Set(rows.map((r) => r.contentType))].sort(), [rows]);
  const statuses = useMemo(() => [...new Set(rows.map((r) => r.status))].sort(), [rows]);
  const assignees = useMemo(() => [...new Set(rows.map((r) => r.assignee))].sort(), [rows]);
  const monthCells = useMemo(
    () => buildMonthCells(cursor.year, cursor.monthIndex, weekStartsOn),
    [cursor.year, cursor.monthIndex, weekStartsOn],
  );
  const visibleCells = useMemo(() => {
    if (calSpan === 'month') return monthCells;
    const anchor = selectedDay ?? todayKeyVal;
    const idx = monthCells.findIndex((c) => c.key === anchor);
    const start = idx >= 0 ? idx - (idx % 7) : 0;
    return monthCells.slice(start, start + 7);
  }, [calSpan, monthCells, selectedDay]);
  const dows = useMemo(() => weekdayLabels(locale, weekStartsOn), [locale, weekStartsOn]);
  const selected = useMemo(
    () => (selectedId ? (rows.find((r) => r.id === selectedId) ?? null) : null),
    [rows, selectedId],
  );
  const selectedClientVisible =
    selected == null ? true : (selected as ContentRowExtra).clientVisible !== false;
  // Publish-now is disabled up front (with the reason) when no connected
  // account can receive the post, instead of failing after the click (OMA-002).
  const publishAccountBlocker =
    selected == null
      ? null
      : findPublishAccountBlocker((selected as ContentRowExtra).scheduleReadiness);
  const publishBlockedTitle = publishAccountBlocker
    ? t(publishBlockerMessageKey(publishAccountBlocker.code))
    : null;
  const clientVisibilityMenuLabel = selectedClientVisible
    ? t('content.hide_from_clients')
    : t('content.show_to_clients');
  const brandRowsForTz = useMemo(
    () =>
      brands.map((b) => ({
        id: b.id,
        timezone: (b as Brand & { timezone?: string }).timezone,
      })),
    [brands],
  );
  const calendarTz = useMemo(
    () =>
      brandScheduleTimezone(
        activeBrandId ?? selected?.brandId ?? createForm.brandId ?? brands[0]?.id,
        brandRowsForTz,
        (selected as ContentRow & { timezone?: string })?.timezone,
      ),
    [activeBrandId, brandRowsForTz, selected?.brandId, selected, createForm.brandId, brands],
  );
  const todayKeyVal = useMemo(() => todayKey(calendarTz), [calendarTz]);
  const todayCursor = useMemo(() => monthCursorFromKey(todayKeyVal), [todayKeyVal]);
  const overflowItems = overflowDay ? (byDay.get(overflowDay) ?? []) : [];
  const linked = selected
    ? linkedIdsForContent(tasks, deliverables, requests, selected.id)
    : { taskId: null, deliverableId: null, requestId: null };
  const review = selected ? reviewPresentation(selected.status, locale) : null;
  const detailMeta = { linked, review };
  void detailMeta;

  function replaceParams(mutate: (params: URLSearchParams) => void) {
    const current =
      typeof window !== 'undefined' ? window.location.search.replace(/^\?/, '') : search.toString();
    const params = new URLSearchParams(current);
    mutate(params);
    const qs = params.toString();
    const href = qs ? `/app/content?${qs}` : '/app/content';
    router.replace(href, { scroll: false });
  }

  function openItem(item: ContentRow, tab: 'preview' | 'edit' | 'comments' = 'preview') {
    setCardMenuId(null);
    setMenuPos(null);
    setDetailSidePanel('feedback');
    setDetailPreviewMode('desktop');
    setDetailMoreOpen(false);
    setDetailCampaignMenu(false);
    setPublishTipOpen(false);
    setEditTitle(pickCopy(item.title, locale));
    setCommentDraft('');
    const next = draftFromItem(item, locale);
    setSelectedId(item.id);
    setDraft(next);
    setBaseline(next);
    setSaveState('idle');
    setSaveError(null);
    setOverflowDay(null);
    setDetailTab(tab);
    replaceParams((params) => {
      params.set('item', item.id);
    });
  }

  function renderPostPreview(item: ContentRow, size: 'feed' | 'detail', withReview = true) {
    const caption = item.caption ? pickCopy(item.caption, locale) : '';
    const when = item.scheduledAt || item.plannedAt || null;
    const approval = item.approvalState || 'NOT_REQUESTED';
    return (
      <PostPreview
        channel={item.channel}
        contentType={item.contentType}
        brandName={brandName(item.brandId)}
        avatarUrl={brandLogo(item.brandId)}
        previewStyle={brandChrome(item.brandId).previewStyle}
        accentColor={brandChrome(item.brandId).accentColor}
        caption={caption}
        title={pickCopy(item.title, locale)}
        media={item.previewAsset}
        mediaItems={contentMediaUrls(item as ContentRowExtra)}
        when={when}
        whenKind={item.scheduledAt ? 'scheduled' : item.plannedAt ? 'planned' : null}
        locale={locale}
        size={size}
        onOpen={size === 'feed' ? () => openItem(item) : undefined}
        review={
          policy === 'NONE' || !withReview
            ? undefined
            : {
                state: approval,
                approved: item.approverApproved,
                required: item.approverRequired,
                canApprove: mayApprove && canApprove(item),
                canRequestChanges: mayApprove && canRequestChanges(item),
                canRequestApproval: mayRequestApproval && canRequestApproval(item),
                commentCount: commentsForContent(tasks, deliverables, item.id).length,
                busy: saving,
                onApprove: () => void runLifecycle('approve', item.id),
                onRequestChanges: () => void runLifecycle('request-changes', item.id),
                onRequestApproval: () => void runLifecycle('request-approval', item.id),
                onComment: () => {
                  if (size === 'feed') openItem(item, 'comments');
                  setDetailSidePanel('feedback');
                },
              }
        }
      />
    );
  }

  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const dir = document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
      const step = previewStep(e.key, dir);
      if (step !== 0) {
        e.preventDefault();
        stepModal(step);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function memberName(userId: string | null | undefined): string {
    if (!userId) return t('content.you');
    const m = members.find((x) => x.user?.id === userId);
    return m?.user?.name || m?.user?.email || t('preview.team_member');
  }

  function memberInitials(userId: string | null | undefined): string {
    const name = memberName(userId).trim();
    const parts = name.split(/\s+/).filter(Boolean);
    return (
      (parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : name.slice(0, 2)) || '?'
    ).toUpperCase();
  }

  function memberIsInternal(userId: string): boolean {
    const m = members.find((x) => x.user?.id === userId);
    const kind = String(m?.membership_kind || m?.membership || '').toLowerCase();
    return !/client|external|guest/.test(kind);
  }

  function commentCount(item: ContentRow): number {
    const d = feedDetails[item.id];
    return d ? d.comments.length : commentsForContent(tasks, deliverables, item.id).length;
  }

  function postStatus(item: ContentRow): PostStatus {
    const when = item.scheduledAt || item.plannedAt || null;
    const extra = item as ContentRowExtra;
    const published =
      String(item.status).startsWith('PUBLISHED') ||
      item.publishSample === 'PUBLISHED_SAMPLE' ||
      Boolean(extra.publishedAt) ||
      extra.publishRollupState === 'ALL_SUCCEEDED' ||
      extra.publishState === 'PUBLISHED';
    const scheduled = item.scheduleState === 'SCHEDULED';
    return {
      approval: item.approvalState || 'NOT_REQUESTED',
      scheduled,
      published,
      overdue: !published && !!when && String(when).slice(0, 10) < todayKeyVal,
      hidden: (item as ContentRow & { clientVisible?: boolean }).clientVisible === false,
      comments: commentCount(item),
    };
  }

  function postTime(item: ContentRow): string {
    const when = item.scheduledAt || item.plannedAt;
    if (!when) return '';
    const d = new Date(String(when));
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat(isAr ? 'ar' : 'en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      numberingSystem: 'latn',
    }).format(d);
  }

  function postDateText(item: ContentRow): string {
    const when = item.scheduledAt || item.plannedAt;
    if (!when) return t('preview.no_date');
    const d = new Date(String(when));
    // Same brand timezone as the schedule views (not the browser's), with the
    // zone named so the time cannot be misread (OMA-008).
    const tz = brandScheduleTimezone(
      item.brandId,
      brandRowsForTz,
      (item as ContentRow & { timezone?: string }).timezone,
    );
    return new Intl.DateTimeFormat(isAr ? 'ar' : 'en', {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: tz,
      timeZoneName: 'short',
    }).format(d);
  }

  function renderCalendarCard(item: ContentRow) {
    const st = postStatus(item);
    const channels = String(item.channel || '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    const extra = item as ContentRowExtra;
    const attention = !extra.clientVisible || st.approval === 'PENDING';
    const aiSuggestion = mayUseAdsAi ? aiSuggestions.get(item.id) : undefined;
    return (
      <>
        <CalendarPostCard
          channel={channels[0] || item.channel}
          channels={channels}
          accountName={brandName(item.brandId)}
          time={postTime(item)}
          timeTone={
            st.published
              ? 'published'
              : st.overdue
                ? 'overdue'
                : st.scheduled
                  ? 'scheduled'
                  : 'draft'
          }
          caption={item.caption ? pickCopy(item.caption, locale) : pickCopy(item.title, locale)}
          media={item.previewAsset || null}
          contentType={item.contentType}
          labels={rowLabels(item, locale)}
          campaign={item.campaignId ? campaignName(item.campaignId) : undefined}
          status={st}
          display={calDisplay}
          draft={!st.scheduled && !st.published}
          attention={attention}
        />
        {aiSuggestion ? <AdsAiPromoteBadge suggestion={aiSuggestion} variant="static" /> : null}
      </>
    );
  }

  function renderFeedPost(item: ContentRow) {
    const detail = feedDetails[item.id];
    const approvers = (detail?.events ?? [])
      .filter((e) => /^APPROVE/i.test(e.action))
      .map((e) => memberName(e.actor_user_id));
    const comments: FeedComment[] = detail
      ? detail.comments.map((c) => ({
          id: c.id,
          author: memberName(c.author_user_id),
          body: pickCopy(c.body, locale),
          at: c.at,
          internal: memberIsInternal(c.author_user_id),
        }))
      : commentsForContent(tasks, deliverables, item.id).map((c) => ({
          id: c.id,
          author: c.author,
          body: pickCopy(c.body, locale),
          at: c.at,
          internal: true,
        }));
    return (
      <FeedPost
        key={item.id}
        testId={`demo-content-card-${item.id}`}
        selected={selectedId === item.id}
        onOpen={() => openItem(item)}
        preview={{
          channel: item.channel,
          contentType: item.contentType,
          brandName: brandName(item.brandId),
          avatarUrl: brandLogo(item.brandId),
          caption: item.caption ? pickCopy(item.caption, locale) : '',
          title: pickCopy(item.title, locale),
          media: item.previewAsset,
          mediaItems: contentMediaUrls(item as ContentRowExtra),
          when: item.scheduledAt || item.plannedAt || null,
          whenKind: item.scheduledAt ? 'scheduled' : item.plannedAt ? 'planned' : null,
          locale,
          size: 'feed',
          headerActions: (
            <span
              className="oma-pv-feed-actions"
              data-open={cardMenuId === item.id ? 'true' : 'false'}
            >
              {mayUseAdsAi && aiSuggestions.get(item.id) ? (
                <AdsAiPromoteBadge
                  suggestion={aiSuggestions.get(item.id)!}
                  onPromote={(suggestion) => promoteWithSuggestion(suggestion, item)}
                />
              ) : null}
              <CardActionsButton
                itemId={item.id}
                open={cardMenuId === item.id}
                label={t('content.post_actions')}
                onOpen={placeFeedMenu}
                onClose={closeCardMenu}
              />
            </span>
          ),
        }}
        approval={approvalFor(item, approvers)}
        labels={rowLabels(item, locale)}
        channels={String(item.channel || '')
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean)}
        hidden={(item as ContentRowExtra).clientVisible === false}
        onHide={() => void toggleHideFromClients(item.id)}
        onReject={() => void runLifecycle('reject', item.id)}
        canEditMedia={mayCreate}
        onAddFromComputer={() => {
          setFeedAttachId(item.id);
          feedFileRef.current?.click();
        }}
        onAddFromLibrary={() => {
          setFeedAttachId(item.id);
          setFeedLibraryOpen(true);
        }}
        onRemoveMedia={(src) => void removeFeedMedia(item.id, src)}
        onDownloadMedia={downloadFeedMedia}
        onSaveAlt={(alt) => saveFeedAlt(item.id, alt)}
        onGenerateAlt={() =>
          proposeContentText({
            kind: 'alt',
            locale,
            brandName: brandName(item.brandId),
            channel: item.channel,
            caption: item.caption ? pickCopy(item.caption, locale) : '',
            title: pickCopy(item.title, locale),
            contentId: item.id,
            brandId: item.brandId,
          }).then((p) => {
            toast.push(p.banner, 'default');
            return p.text;
          })
        }
        comments={comments}
        canComment={mayComment}
        onAddComment={async (body) => {
          try {
            const c = await addContentComment(item.id, { en: body, ar: body });
            setFeedDetails((prev) => ({
              ...prev,
              [item.id]: {
                comments: [...(prev[item.id]?.comments ?? []), c],
                events: prev[item.id]?.events ?? [],
              },
            }));
            if (selectedId === item.id) setProdComments((prev) => [...prev, c]);
          } catch (err) {
            toast.push(contentApiError(err, t('errors.http')), 'danger');
            throw err;
          }
        }}
      />
    );
  }

  /** Real approval data + lifecycle actions for a post (feed rail and preview card). */
  function approvalFor(item: ContentRow, approvers: string[]): FeedApproval | undefined {
    if (policy === 'NONE') return undefined;
    const state = item.approvalState || 'NOT_REQUESTED';
    const required = Math.max(1, item.approverRequired ?? 1);
    const approvedCount =
      state === 'NOT_REQUESTED' ? 0 : Math.max(item.approverApproved ?? 0, approvers.length);
    return {
      state,
      approved: state === 'APPROVED' ? Math.max(approvedCount, required) : approvedCount,
      required,
      steps: Array.from({ length: required }, (_, i) => ({
        name: approvers[i] ?? null,
        done: i < approvedCount || state === 'APPROVED',
      })),
      canApprove: mayApprove && canApprove(item),
      canRequestChanges: mayApprove && canRequestChanges(item),
      canRequestApproval: mayRequestApproval && canRequestApproval(item),
      busy: saving,
      onApprove: () => void runLifecycle('approve', item.id),
      onRequestChanges: () => void runLifecycle('request-changes', item.id),
      onRequestApproval: () => void runLifecycle('request-approval', item.id),
    };
  }

  /** Assign (or clear) the campaign of the open post from the preview card header. */
  async function assignCampaign(contentId: string, campaignId: string | null) {
    setDetailCampaignMenu(false);
    const row = rows.find((r) => r.id === contentId);
    if ((row?.campaignId || null) === campaignId) return;
    try {
      const api = await updateContentProduction(contentId, { campaignId });
      const next = toContentRow(api);
      setRows((prev) => prev.map((r) => (r.id === next.id ? next : r)));
      toast.push(t('views.menu.campaign_updated'), 'success');
    } catch {
      toast.push(t('views.menu.campaign_failed'), 'danger');
    }
  }

  function modalApproverNames(): string[] {
    return approvalEvents
      .filter((e) => /^APPROVE/i.test(e.action))
      .map((e) => memberName(e.actor_user_id))
      .filter(Boolean);
  }

  useEffect(() => {
    if (!selected) return;
    const first =
      String(draft.channel || selected.channel || '')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)[0] || '';
    setPreviewChannel(first);
    setAddChannelOpen(false);
  }, [selected?.id]);

  function stepModal(step: number) {
    const ids = (view === 'list' ? sorted : filtered).map((r) => r.id);
    const next = neighbourId(ids, selectedId, step);
    const row = next ? rows.find((r) => r.id === next) : null;
    if (row) openItem(row);
  }

  function requestCloseDrawer() {
    if (dirty) {
      setUnsavedOpen(true);
      return;
    }
    closeDrawer();
  }

  function closeDrawer() {
    closingDrawerRef.current = true;
    setUnsavedOpen(false);
    setSaveState('idle');
    setSaveError(null);
    setSelectedId(null);
    setDraft(emptyDraft());
    setBaseline(emptyDraft());
    setDetailSidePanel('none');
    setDetailMoreOpen(false);
    replaceParams((params) => {
      params.delete('item');
    });
  }

  useEffect(() => {
    const item = search.get('item');
    if (closingDrawerRef.current) {
      if (!item) closingDrawerRef.current = false;
      return;
    }
    if (!item) {
      if (selectedId !== null) {
        setSelectedId(null);
        setDraft(emptyDraft());
        setBaseline(emptyDraft());
      }
      return;
    }
    if (rows.length === 0) return;
    const row = rows.find((r) => r.id === item);
    if (!row) return;
    if (selectedId === item) return;
    setSelectedId(row.id);
    // Deep link from the schedule card: /app/content?item=ID&panel=analytics
    if (search.get('panel') === 'analytics') setDetailSidePanel('analytics');
    const next = draftFromItem(row, locale);
    setDraft(next);
    setBaseline(next);
    setSaveState('idle');
    setSaveError(null);
    const day = dayKey(row.scheduledAt);
    if (day) {
      setSelectedDay(day);
      const [y, m] = day.split('-').map(Number);
      if (y && m) setCursor({ year: y, monthIndex: m - 1 });
    }
  }, [search, rows, locale, selectedId]);

  async function saveItem() {
    if (!selectedId || !selected) return;
    setSaving(true);
    setSaveState('saving');
    setSaveError(null);
    try {
      const apiRow = await updateContentProduction(selectedId, {
        caption: mergeLocaleCopy(selected.caption, draft.caption, locale),
        channel: draft.channel,
        plannedAt: draft.scheduledAt ? new Date(draft.scheduledAt).toISOString() : null,
      });
      let updated = toContentRow(apiRow);
      const baselineIds = baseline.socialPageIds ?? [];
      const draftIds = draft.socialPageIds ?? [];
      const targetsChanged =
        baselineIds.length !== draftIds.length ||
        [...baselineIds].sort().join() !== [...draftIds].sort().join();
      if (targetsChanged) {
        await setContentPublishTarget(selectedId, null, draftIds);
        const detail = await getContentDetail(selectedId);
        updated = toContentRow(detail.data);
      }
      setRows((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      const next = draftFromItem(updated, locale);
      setDraft(next);
      setBaseline(next);
      setSaveState('saved');
      toast.push(t('demo.content.saved'), 'success');
    } catch (err) {
      const msg = contentApiError(err, t('demo.create.validation'));
      setSaveError(msg);
      setSaveState('error');
      toast.push(msg, 'danger');
    } finally {
      setSaving(false);
    }
  }

  /** Content loop phase 2: apply a generated post (caption + AI run) and keep its production plan. */
  async function applyGeneratedPost(
    variant: GeneratedPostVariant,
    proposal: GeneratedPostProposal,
  ) {
    if (!selected) return;
    const contentId = selected.id;
    const aiRunIds = appendAiRunId([], proposal);
    const apiRow = await updateContentProduction(contentId, {
      caption: mergeLocaleCopy(selected.caption, variant.composedCaption, locale),
      ...(aiRunIds.length ? { ai_run_ids: aiRunIds } : {}),
    });
    const updated = toContentRow(apiRow);
    setRows((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    if (selectedId === contentId) {
      const next = draftFromItem(updated, locale);
      setDraft(next);
      setBaseline(next);
    }
    const notes = postProductionNotes(variant, proposal.contentType, locale);
    if (notes.includes('\n')) {
      try {
        const c = await addContentComment(contentId, { en: notes, ar: notes }, { internal: true });
        if (selectedId === contentId) setProdComments((prev) => [...prev, c]);
      } catch {
        // The caption is applied; a failed internal note must not undo it.
      }
    }
    toast.push(t('content.postGen.applySuccess'), 'success');
  }

  async function runLifecycle(
    command:
      | 'schedule'
      | 'unschedule'
      | 'request-approval'
      | 'approve'
      | 'request-changes'
      | 'reject'
      | 'mark-published'
      | 'archive',
    contentId?: string | null,
  ) {
    const id = contentId || selectedId;
    if (!id) return;
    const target = rows.find((r) => r.id === id);
    if (target) {
      const hint = lifecycleHint(
        command === 'request-approval'
          ? 'request'
          : command === 'request-changes'
            ? 'changes'
            : command === 'mark-published'
              ? 'published'
              : command,
        target,
        isAr,
        policyFor(target),
      );
      if (
        hint &&
        (command === 'approve' ||
          command === 'schedule' ||
          command === 'mark-published' ||
          command === 'request-approval')
      ) {
        toast.push(hint, 'danger');
        return;
      }
    }
    setSaving(true);
    setSaveError(null);
    try {
      let apiRow;
      if (command === 'request-approval') {
        apiRow = await requestContentApproval(id);
      } else if (command === 'approve') {
        apiRow = await approveContent(id);
      } else if (command === 'request-changes') {
        // Mandatory reason (OMA-009); cancelling or an empty reason aborts.
        const reason = window.prompt(t('approvals.request_changes_hint'))?.trim();
        if (!reason) {
          toast.push(t('approvals.request_changes_reason_required'), 'danger');
          return;
        }
        apiRow = await requestContentChanges(id, { en: reason, ar: reason });
      } else if (command === 'reject') {
        apiRow = await rejectContent(id);
      } else if (command === 'mark-published') {
        apiRow = await markContentPublished(id);
      } else if (command === 'archive') {
        apiRow = await archiveContent(id);
      } else if (command === 'schedule') {
        const row = rows.find((r) => r.id === id) || selected;
        const tz = brandScheduleTimezone(
          row?.brandId,
          brandRowsForTz,
          (row as ContentRow & { timezone?: string })?.timezone,
        );
        const draftIds = draft.socialPageIds ?? [];
        if (draftIds.length) {
          await setContentPublishTarget(id, null, draftIds);
        }
        const raw =
          draft.scheduledAt || row?.scheduledAt || row?.plannedAt || new Date().toISOString();
        const scheduledAt =
          wallTimeToIso(raw.length > 16 ? raw.slice(0, 16) : raw, tz) ||
          wallTimeToIso(raw, tz) ||
          raw;
        apiRow = await scheduleContent(id, { scheduledAt, timezone: tz });
      } else {
        apiRow = await unscheduleContent(id);
      }
      const updated = toContentRow(apiRow);
      setRows((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      if (selectedId === id) {
        const next = draftFromItem(updated, locale);
        setDraft(next);
        setBaseline(next);
      }
      toast.push(t('demo.content.saved'), 'success');
      setDetailRev((n) => n + 1);
      void load();
    } catch (err) {
      const msg = contentApiError(err, t('demo.unavailable'));
      setSaveError(msg);
      toast.push(msg, 'danger');
    } finally {
      setSaving(false);
    }
  }

  /**
   * Dropping a post on a day changes its planned date only. A post that is already scheduled
   * inside OMA keeps its schedule and moves to the new day (subject to the approval policy).
   */
  async function rescheduleContentToDay(
    contentId: string,
    dayKey: string,
    fromDay?: string | null,
  ) {
    const row = rows.find((r) => r.id === contentId);
    if (!row) return;
    const decision = decideDrop(row, fromDay ?? null, dayKey, policyFor(row));
    if (!decision.ok) {
      if (decision.reason === 'SAME_DAY') return;
      toast.push(
        decision.reason === 'PUBLISHED'
          ? t('views.drop.published')
          : (scheduleBlockedHint('APPROVAL_REQUIRED', isAr) ?? t('content.scheduling_unavailable')),
        'danger',
      );
      return;
    }
    const tz = brandScheduleTimezone(
      row.brandId,
      brandRowsForTz,
      (row as ContentRow & { timezone?: string }).timezone,
    );
    // Dragging changes the day only: keep the post's wall-clock time in the
    // brand timezone instead of resetting it to the 10:00 default (OMA-008).
    const when = moveInstantToDayPreservingWallTime(row.scheduledAt || row.plannedAt, dayKey, tz);
    if (!when) {
      toast.push(t('content.scheduling_unavailable'), 'danger');
      return;
    }
    const isScheduled = row.scheduleState === 'SCHEDULED';
    if (isScheduled && !canScheduleItem(row, policyFor(row))) {
      toast.push(
        scheduleBlockedHint(scheduleBlockReason(row, policyFor(row)), isAr) ??
          t('content.scheduling_unavailable'),
        'danger',
      );
      return;
    }
    setSaving(true);
    try {
      const updated = isScheduled
        ? await scheduleContent(contentId, { scheduledAt: when, timezone: tz })
        : await updateContentProduction(contentId, { plannedAt: when });
      const next = toContentRow(updated);
      setRows((prev) => prev.map((r) => (r.id === contentId ? next : r)));
      toast.push(
        isScheduled
          ? t('content.scheduled_time_moved')
          : t('content.planned_date_updated_not_scheduled'),
        'success',
      );
    } catch (err) {
      toast.push(contentApiError(err, t('demo.unavailable')), 'danger');
    } finally {
      setSaving(false);
    }
  }

  async function convertContentToOps(contentId: string) {
    const row = rows.find((r) => r.id === contentId);
    if (!row) return;
    try {
      const req = await createRequest(row.brandId, {
        title: row.title,
        description: row.caption || row.title,
        type: 'CONTENT',
        campaignId: row.campaignId || null,
        contentId: row.id,
        priority: 'MEDIUM',
        channels: row.channel ? [row.channel] : [],
        formats: [row.contentType],
      });
      const task = await convertRequestToTask(req.id);
      const deliv = await convertTaskToDeliverable(task.id);
      toast.push(t('content.created_request_task_deliverable'), 'success');
      return { requestId: req.id, taskId: task.id, deliverableId: deliv.id };
    } catch (err) {
      toast.push(opsError(err, t('content.ops_conversion_failed')), 'danger');
      return null;
    }
  }

  async function submitCreate(mode: 'draft' | 'queue' = 'draft') {
    setCreateError(null);
    const title = createForm.title.trim() || createForm.caption.trim().slice(0, 80);
    if (!title || !createForm.channel.trim()) {
      setCreateError(t('demo.create.validation'));
      return;
    }
    const isTikTokSelected = createForm.channel
      .split(',')
      .some((channel) => channel.trim().toLowerCase() === 'tiktok');
    const videoAssets = createForm.media.filter((asset) =>
      asset.mime.toLowerCase().startsWith('video/'),
    );
    const photoAssets = createForm.media.filter((asset) =>
      asset.mime.toLowerCase().startsWith('image/'),
    );
    if (isTikTokSelected && videoAssets.length > 0 && photoAssets.length > 0) {
      setCreateError(
        isAr
          ? 'لا يمكن جمع الصور والفيديو في منشور TikTok واحد. أنشئ منشورًا للصور أو للفيديو.'
          : 'TikTok cannot mix photos and video in one post. Create a photo post or a video post.',
      );
      return;
    }
    const splitTikTokVideos =
      isTikTokSelected && videoAssets.length > 1 && photoAssets.length === 0;
    const mediaBatches = splitTikTokVideos
      ? videoAssets.map((asset) => [asset])
      : [createForm.media];
    let createdCount = 0;
    setCreating(true);
    try {
      const campaign = campaigns.find((c) => c.id === createForm.campaignId);
      const brandId = createForm.brandId || campaign?.brandId || brands[0]?.id || '';
      if (!brandId) {
        throw new Error(t('content.select_a_brand'));
      }
      const createdItems: ApiContent[] = [];
      for (const [index, batch] of mediaBatches.entries()) {
        const suffix = splitTikTokVideos ? ` (${index + 1}/${mediaBatches.length})` : '';
        const apiCreated = await createContentProduction({
          brandId,
          title: {
            en: `${title}${suffix}`,
            ar: `${title}${suffix}`,
          },
          caption: (() => {
            const main = createForm.caption.trim();
            const fc = createForm.firstComment.trim();
            if (!main && !fc) return undefined;
            const text = fc
              ? main
                ? `${main}\n\n— ${isAr ? 'أول تعليق' : 'First comment'} —\n${fc}`
                : fc
              : main;
            return { en: text, ar: text };
          })(),
          campaignId: createForm.campaignId || null,
          contentType: createForm.contentType as ContentRow['contentType'],
          channel: createForm.channel.trim(),
          track: (createForm.track || campaign?.track || 'ORGANIC') as ContentRow['track'],
          // Planned date is a planning hint only; the item stays an unscheduled DRAFT.
          // Scheduling happens solely through the explicit Schedule action.
          plannedAt: createForm.plannedDate
            ? wallTimeToIso(createForm.plannedDate, brandScheduleTimezone(brandId, brandRowsForTz))
            : null,
          labels: createForm.labels,
          media_asset_ids: batch.map((asset) => asset.id),
          ...(createForm.aiRunIds.length ? { ai_run_ids: createForm.aiRunIds } : {}),
        });
        createdItems.push(apiCreated);
        createdCount++;
        if (createForm.socialPageIds.length) {
          try {
            await setContentPublishTarget(apiCreated.id, null, createForm.socialPageIds);
          } catch {
            toast.push(
              isAr
                ? 'تم حفظ المسودة، لكن تعذر ربط حساب النشر. يمكنك إعادة ربطه من تفاصيل المنشور.'
                : 'Draft saved, but the publishing account could not be linked. You can retry from the post details.',
              'danger',
            );
          }
        }
        if (mode === 'queue') {
          try {
            await enqueueContent(apiCreated.id);
          } catch (err) {
            toast.push(contentApiError(err, t('content.bestTime.enqueueFailed')), 'danger');
          }
        }
      }
      const createdRows = createdItems.map((item) => toContentRow(item));
      toast.push(
        splitTikTokVideos
          ? isAr
            ? `تم إنشاء ${createdRows.length} مسودات TikTok منفصلة للفيديوهات.`
            : `Created ${createdRows.length} separate TikTok video drafts.`
          : t('demo.create.successContent'),
        'success',
      );
      setCreateOpen(false);
      if (createForm.plannedDate) {
        const day = createForm.plannedDate.slice(0, 10);
        const [year, month] = day.split('-');
        if (year && month) {
          setCursor({ year: Number(year), monthIndex: Number(month) - 1 });
          setSelectedDay(day);
        }
      }
      setCreateForm((f) => ({
        ...f,
        title: '',
        brief: '',
        caption: '',
        labels: [],
        firstComment: '',
        media: [],
        socialPageIds: [],
        aiRunIds: [],
      }));
      openItem(createdRows[0]!, 'edit');
      setRows((prev) => [
        ...createdRows.filter((row) => !prev.some((existing) => existing.id === row.id)),
        ...prev,
      ]);
      void load();
    } catch (err) {
      if (splitTikTokVideos && createdCount > 0) {
        setCreateForm((form) => ({
          ...form,
          title: '',
          caption: '',
          media: [],
          socialPageIds: [],
        }));
        void load();
        const partialMessage = isAr
          ? `تم إنشاء ${createdCount} من ${mediaBatches.length} مسودات TikTok. أزلنا الوسائط من النموذج لتجنب تكرارها؛ راجع المسودات قبل المتابعة.`
          : `Created ${createdCount} of ${mediaBatches.length} TikTok drafts. The media was cleared to prevent duplicates; review the drafts before continuing.`;
        setCreateError(partialMessage);
        toast.push(partialMessage, 'danger');
        return;
      }
      const msg = contentApiError(err, t('demo.create.validation'));
      setCreateError(msg);
      toast.push(msg, 'danger');
    } finally {
      setCreating(false);
    }
  }

  function startStory() {
    setCreateForm((f) => ({ ...f, contentType: 'STORY' }));
    setCreateOpen(true);
  }

  function goToDay(key: string) {
    setSelectedDay(key);
    const [y, m] = key.split('-').map(Number);
    if (y && m) setCursor({ year: y, monthIndex: m - 1 });
    replaceParams((params) => writeContentUrl(params, { date: key }));
  }

  function stepCal(delta: number) {
    const anchor =
      calSpan === 'week'
        ? (selectedDay ?? todayKeyVal)
        : `${cursor.year}-${String(cursor.monthIndex + 1).padStart(2, '0')}-01`;
    const next = stepCalendar(anchor, calSpan, delta);
    if (calSpan === 'week') goToDay(next);
    else {
      const [y, m] = next.split('-').map(Number);
      setCursor({ year: y!, monthIndex: m! - 1 });
      replaceParams((params) => writeContentUrl(params, { date: next }));
    }
  }

  function showApprovalQueue() {
    if (approvalMode) {
      clearSelection();
      return;
    }
    setApprovalMode(true);
    setSelectedIds([]);
  }

  function toggleSelectId(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function clearSelection() {
    setSelectedIds([]);
    setApprovalMode(false);
  }

  async function sendForApproval() {
    if (!selectedIds.length) return;
    for (const id of selectedIds) {
      try {
        await requestContentApproval(id);
      } catch {
        /* continue remaining */
      }
    }
    setSelectedIds([]);
    setApprovalMode(false);
    toast.push(t('content.approval_request_sent'), 'success');
    void load();
  }

  function toggleSort(key: ContentSortKey) {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  }

  async function shareContentWorkspace() {
    const url = typeof window !== 'undefined' ? window.location.href : '';
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
      else throw new Error('Clipboard unavailable');
      toast.push(t('content.content_link_copied'), 'success');
    } catch {
      toast.push(t('content.this_browser_could_not_copy'), 'danger');
    }
  }

  /* ── Card menu action handler (used by hover floating menu) ── */
  function handleCardMenuAction(action: CardMenuAction, id: string, arg?: string) {
    setCardMenuId(null);
    setMenuPos(null);
    if (action === 'copylink') {
      const url = new URL(window.location.href);
      url.searchParams.set('item', id);
      void (
        navigator.clipboard?.writeText
          ? navigator.clipboard.writeText(url.toString())
          : Promise.reject(new Error('clipboard'))
      ).then(
        () => toast.push(t('content.content_link_copied'), 'success'),
        () => toast.push(t('content.this_browser_could_not_copy'), 'danger'),
      );
      return;
    }
    if (action === 'campaign' && arg) {
      void updateContentProduction(id, { campaignId: arg })
        .then((api) => {
          const row = toContentRow(api);
          setRows((prev) => prev.map((r) => (r.id === row.id ? row : r)));
          toast.push(t('views.menu.campaign_updated'), 'success');
        })
        .catch(() => toast.push(t('views.menu.campaign_failed'), 'danger'));
      return;
    }
    if (action === 'connect-account') openSettings('integrations');
    else if (action === 'request') void runLifecycle('request-approval', id);
    else if (action === 'approve') void runLifecycle('approve', id);
    else if (action === 'published') {
      const rowBlocker = findPublishAccountBlocker(
        (rows.find((r) => r.id === id) as ContentRowExtra | undefined)?.scheduleReadiness,
      );
      if (rowBlocker) {
        toast.push(t(publishBlockerMessageKey(rowBlocker.code)), 'danger');
        openSettings('integrations');
        return;
      }
      void publishContentNow(id)
        .then((res) => {
          setRows((prev) => prev.map((r) => (r.id === id ? toContentRow(res.data) : r)));
          toast.push(
            isAr ? 'تمت إضافة المنشور إلى قائمة النشر' : 'Post queued for publishing',
            'success',
          );
        })
        .catch((e) => toast.push(contentApiError(e, t('errors.http')), 'danger'));
    } else if (action === 'mark-as-published') {
      void markContentPublished(id)
        .then((api) => {
          setRows((prev) => prev.map((r) => (r.id === id ? toContentRow(api) : r)));
          toast.push(isAr ? 'تم تعليم المنشور كمنشور' : 'Post marked as published', 'success');
        })
        .catch((e) => toast.push(contentApiError(e, t('errors.http')), 'danger'));
    } else if (action === 'changes') void runLifecycle('request-changes', id);
    else if (action === 'reject') void runLifecycle('reject', id);
    else if (action === 'hide') void toggleHideFromClients(id);
    else if (action === 'archive') setArchiveConfirmId(id);
    else if (action === 'schedule') void runLifecycle('schedule', id);
    else if (action === 'unschedule') void runLifecycle('unschedule', id);
    else if (action === 'template') void saveAsTemplate(id);
    else if (action === 'ops') {
      void convertContentToOps(id).then((ids) => {
        if (ids?.requestId) window.location.href = `/app/requests/${ids.requestId}`;
      });
    } else if (action === 'repost') {
      void (async () => {
        try {
          const api = await duplicateContent(id);
          const row = toContentRow(api);
          setRows((prev) => [row, ...prev]);
          toast.push(t('content.post_duplicated'), 'success');
          openItem(row, 'edit');
        } catch (err) {
          toast.push(contentApiError(err, t('errors.http')), 'danger');
        }
      })();
    } else if (action === 'labels') {
      setLabelTarget('item');
      setSelectedId(id);
      const brandId = rows.find((r) => r.id === id)?.brandId || brands[0]?.id;
      if (brandId) {
        void listBrandLabels(brandId)
          .then((labs) => setBrandLabels(labs as typeof brandLabels))
          .catch(() => setBrandLabels([]));
      }
      setLabelPickerOpen(true);
    }
  }

  function closeCardMenu() {
    setCardMenuId(null);
    setMenuPos(null);
  }

  function placeFeedMenu(itemId: string, target: HTMLElement) {
    setMenuVariant('feed');
    placeCardMenu(itemId, target, true);
  }

  function placeCardMenu(itemId: string, target: HTMLElement, keepVariant = false) {
    if (!keepVariant) setMenuVariant('full');
    const rect = target.getBoundingClientRect();
    const pad = 8;
    const menuW = Math.min(220, Math.max(168, window.innerWidth - pad * 2));
    const menuH = Math.min(320, window.innerHeight - pad * 2);
    const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
    let left = rtl ? rect.left - menuW - pad : rect.right + pad;
    if (left + menuW > window.innerWidth - pad) {
      left = rect.left - menuW - pad;
    }
    if (left < pad) left = pad;
    left = Math.max(pad, Math.min(left, window.innerWidth - menuW - pad));
    let top = rect.top;
    if (top + menuH > window.innerHeight - pad) {
      top = Math.max(pad, rect.bottom - menuH);
    }
    if (top + menuH > window.innerHeight - pad) {
      top = Math.max(pad, window.innerHeight - menuH - pad);
    }
    setCardMenuId(itemId);
    setMenuPos({ top, left });
  }

  /* ── Card hover with delay (calendar). Click on the actions button opens immediately. ── */
  function scheduleCardMenu(itemId: string, target: HTMLElement) {
    if (menuCloseTimerRef.current) {
      window.clearTimeout(menuCloseTimerRef.current);
      menuCloseTimerRef.current = null;
    }
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      if (!target.matches(':hover')) return;
      placeCardMenu(itemId, target);
    }, 260);
  }

  function cancelCardMenu() {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    // Hide the open menu when the cursor leaves the card, with a short grace
    // period so the cursor can travel onto the floating menu itself.
    if (menuCloseTimerRef.current) window.clearTimeout(menuCloseTimerRef.current);
    menuCloseTimerRef.current = window.setTimeout(() => {
      setCardMenuId((current) => {
        if (current) setMenuPos(null);
        return null;
      });
    }, 180);
  }

  function keepCardMenu() {
    if (menuCloseTimerRef.current) {
      window.clearTimeout(menuCloseTimerRef.current);
      menuCloseTimerRef.current = null;
    }
  }

  function activeLabelNames(): string[] {
    if (labelTarget === 'compose') return createForm.labels;
    const current = rows.find((r) => r.id === selectedId);
    return (current as { labels?: string[] } | undefined)?.labels ?? [];
  }

  function toggleWorkspaceLabel(name: string) {
    const existing = activeLabelNames();
    const next = existing.includes(name) ? existing.filter((x) => x !== name) : [...existing, name];
    if (labelTarget === 'compose') {
      setCreateForm((f) => ({ ...f, labels: next }));
      return;
    }
    if (!selectedId) {
      toast.push(t('content.open_a_post_to_apply'), 'danger');
      return;
    }
    void setContentLabels(selectedId, next)
      .then((updated) => {
        setRows((prev) => prev.map((r) => (r.id === selectedId ? toContentRow(updated) : r)));
        toast.push(t('content.labels_updated'), 'success');
      })
      .catch((err) => toast.push(contentApiError(err, t('errors.http')), 'danger'));
  }

  async function applyTemplateFields(tpl: BrandTemplateCard) {
    if (!selectedId || !selected) {
      await applyTemplate(tpl);
      return;
    }
    const caption = isAr
      ? tpl.caption?.ar || tpl.caption?.en || ''
      : tpl.caption?.en || tpl.caption?.ar || '';
    const title = templateTitle(tpl, isAr);
    try {
      const apiRow = await updateContentProduction(selectedId, {
        title: mergeLocaleCopy(selected.title, title, locale),
        caption: mergeLocaleCopy(selected.caption, caption || draft.caption, locale),
        channel: tpl.channel || draft.channel,
      });
      const next = toContentRow(apiRow);
      setRows((prev) => prev.map((r) => (r.id === next.id ? next : r)));
      setDraft((d) => ({
        ...d,
        caption: caption || d.caption,
        channel: tpl.channel || d.channel,
      }));
      setEditTitle(title || editTitle);
      if (tpl.labels?.length) {
        await setContentLabels(selectedId, tpl.labels);
      }
      toast.push(t('content.created_from_template'), 'success');
    } catch (err) {
      toast.push(contentApiError(err, t('errors.http')), 'danger');
    }
  }

  async function applyTemplate(tpl: BrandTemplateCard) {
    const brandId =
      (labelTarget === 'compose' ? createForm.brandId : selected?.brandId) || brands[0]?.id;
    if (!brandId) return;
    try {
      const fromCompose = labelTarget === 'compose';
      const created = await useContentTemplate(brandId, tpl.id, {
        campaignId: fromCompose ? createForm.campaignId || null : selected?.campaignId || null,
        plannedAt:
          fromCompose && createForm.plannedDate
            ? wallTimeToIso(createForm.plannedDate, brandScheduleTimezone(brandId, brandRowsForTz))
            : null,
      });
      const row = toContentRow(created);
      setRows((prev) => [row, ...prev.filter((item) => item.id !== row.id)]);
      const placed = dayKey(row.scheduledAt || row.plannedAt);
      if (placed) {
        const [year, month] = placed.split('-');
        setCursor({ year: Number(year), monthIndex: Number(month) - 1 });
        setSelectedDay(placed);
        setView('calendar');
        writeContentViewPref('calendar');
      }
      setTemplatePickerOpen(false);
      setCreateOpen(false);
      toast.push(t('content.created_from_template'), 'success');
      openItem(row, 'edit');
    } catch (err) {
      toast.push(contentApiError(err, t('errors.http')), 'danger');
    }
  }

  const agendaDays = useMemo(() => {
    const keys = monthCells.filter((c) => c.inMonth).map((c) => c.key);
    return keys
      .map((key) => ({ key, items: byDay.get(key) ?? [] }))
      .filter((d) => d.items.length > 0 || d.key === todayKeyVal || d.key === selectedDay);
  }, [monthCells, byDay, selectedDay]);

  const searchField = (
    <label className="oma-stage3-search">
      {t('demo.content.search')}
      <Input
        value={filters.query}
        onChange={(e) => setFilters((f) => ({ ...f, query: e.target.value }))}
        data-testid="demo-content-search"
      />
    </label>
  );

  const toggleFilterSection = (id: string) => {
    setFilterSection((s) => (s === id ? null : id));
  };
  const advancedFilterFields = (
    <>
      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'approval' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('approval')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <CheckCircleOutlined />
          </span>
          <span>{t('content.approval_status')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'approval' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'approval' ? (
          <div className="oma-filter-accordion__body">
            {(
              [
                { value: 'all', label: t('demo.filter.all') },
                { value: 'NOT_REQUESTED', label: t('demo.content.approval.notRequested') },
                { value: 'PENDING', label: t('demo.content.approval.pending') },
                { value: 'PARTIALLY_APPROVED', label: t('demo.content.approval.partial') },
                { value: 'APPROVED', label: t('demo.content.approval.approved') },
              ] as const
            ).map((opt) => (
              <label key={opt.value} className="oma-filter-check">
                <input
                  type="checkbox"
                  checked={(filters.approval || 'all') === opt.value}
                  onChange={() => setFilters((f) => ({ ...f, approval: opt.value }))}
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'status' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('status')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <ClockCircleOutlined />
          </span>
          <span>{t('content.post_status')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'status' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'status' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="checkbox"
                checked={!filters.status || filters.status === 'all'}
                onChange={() => setFilters((f) => ({ ...f, status: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {statuses.map((s) => (
              <label key={s} className="oma-filter-check">
                <input
                  type="checkbox"
                  checked={filters.status === s}
                  onChange={() => setFilters((f) => ({ ...f, status: f.status === s ? 'all' : s }))}
                />
                <span>{statusLabel(s, locale)}</span>
                <span className="oma-filter-check__count">
                  {rows.filter((r) => r.status === s).length}
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'campaign' ? 'true' : 'false'}
          data-testid="demo-content-filter-campaign-section"
          onClick={() => toggleFilterSection('campaign')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <MegaphoneOutlined />
          </span>
          <span>{t('demo.campaigns.col.campaign')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'campaign' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'campaign' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="checkbox"
                checked={!filters.campaignId || filters.campaignId === 'all'}
                onChange={() => {
                  setFilters((f) => ({ ...f, campaignId: 'all' }));
                  replaceParams((params) => {
                    params.delete('campaign');
                  });
                }}
              />
              <span>{t('content.no_campaign_all')}</span>
              <span className="oma-filter-check__count">
                {rows.filter((r) => !r.campaignId).length}
              </span>
            </label>
            {campaigns.map((c) => (
              <label key={c.id} className="oma-filter-check">
                <input
                  type="checkbox"
                  checked={filters.campaignId === c.id}
                  onChange={() => {
                    const next = filters.campaignId === c.id ? 'all' : c.id;
                    setFilters((f) => ({ ...f, campaignId: next }));
                    replaceParams((params) => {
                      if (next === 'all') params.delete('campaign');
                      else params.set('campaign', next);
                    });
                  }}
                />
                <span>{pickCopy(c.name, locale)}</span>
                <span className="oma-filter-check__count">
                  {rows.filter((r) => r.campaignId === c.id).length}
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'labels' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('labels')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <TagOutlined />
          </span>
          <span>{t('content.labels_filter')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'labels' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'labels' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="checkbox"
                checked={!filters.label || filters.label === 'all'}
                onChange={() => setFilters((f) => ({ ...f, label: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {workspaceLabels.map((label) => (
              <label key={label} className="oma-filter-check">
                <input
                  type="checkbox"
                  checked={filters.label === label}
                  onChange={() =>
                    setFilters((f) => ({ ...f, label: f.label === label ? 'all' : label }))
                  }
                />
                <span className="oma-plx-content-filter-label-pill">{label}</span>
                <span className="oma-filter-check__count">
                  {rows.filter((r) => rowLabels(r).includes(label)).length}
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'postType' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('postType')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <PictureOutlined />
          </span>
          <span>{t('content.post_type')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'postType' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'postType' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="checkbox"
                checked={!filters.contentType || filters.contentType === 'all'}
                onChange={() => setFilters((f) => ({ ...f, contentType: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {types.map((ty) => (
              <label key={ty} className="oma-filter-check">
                <input
                  type="checkbox"
                  checked={filters.contentType === ty}
                  onChange={() =>
                    setFilters((f) => ({
                      ...f,
                      contentType: f.contentType === ty ? 'all' : ty,
                    }))
                  }
                />
                <span>
                  {ty === 'POST'
                    ? t('analytics.content')
                    : ty === 'STORY'
                      ? t('content.stories')
                      : ty === 'REEL'
                        ? t('content.reels')
                        : contentTypeLabel(ty, locale)}
                </span>
                <span className="oma-filter-check__count">
                  {rows.filter((r) => r.contentType === ty).length}
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'channel' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('channel')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <GlobalOutlined />
          </span>
          <span>{t('content.channel_brand')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'channel' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'channel' ? (
          <div className="oma-filter-accordion__body">
            <p className="oma-content-filter-eyebrow">{t('demo.filter.channel')}</p>
            <label className="oma-filter-check">
              <input
                type="checkbox"
                checked={!filters.channel || filters.channel === 'all'}
                onChange={() => setFilters((f) => ({ ...f, channel: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {channels.map((ch) => (
              <label key={ch} className="oma-filter-check">
                <input
                  type="checkbox"
                  checked={filters.channel === ch}
                  onChange={() =>
                    setFilters((f) => ({ ...f, channel: f.channel === ch ? 'all' : ch }))
                  }
                />
                <span>{ch}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'brand' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('brand')}
          data-testid="demo-content-filter-brand"
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <AppstoreOutlined />
          </span>
          <span>{t('shell.brand')}</span>
          {filters.brandIds.length ? (
            <span className="oma-filter-accordion__count oma-ltr">{filters.brandIds.length}</span>
          ) : null}
          <span className="oma-filter-accordion__caret">
            {filterSection === 'brand' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'brand' ? (
          <div className="oma-filter-accordion__body">
            <Input
              value={brandFilterQuery}
              onChange={(e) => setBrandFilterQuery(e.target.value)}
              placeholder={t('brand.list.searchLabel')}
              aria-label={t('brand.list.searchLabel')}
              data-testid="demo-content-filter-brand-search"
            />
            <label className="oma-filter-check">
              <input
                type="checkbox"
                checked={filters.brandIds.length === 0}
                onChange={() => setFilters((f) => ({ ...f, brandIds: [] }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {brandFilterOptions.length === 0 ? (
              <p className="oma-muted">{t('brand.list.noResults')}</p>
            ) : null}
            {brandFilterOptions.map((b) => {
              const name = pickCopy(b.name, locale) || '—';
              const on = filters.brandIds.includes(b.id);
              const initial = (name.trim()[0] || '?').toUpperCase();
              return (
                <label key={b.id} className="oma-filter-check oma-filter-check--brand">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() =>
                      setFilters((f) => ({
                        ...f,
                        brandIds: on
                          ? f.brandIds.filter((id) => id !== b.id)
                          : [...f.brandIds, b.id],
                      }))
                    }
                  />
                  <span className="oma-filter-brand-avatar" aria-hidden>
                    {initial}
                  </span>
                  <span>{name}</span>
                </label>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'review' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('review')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <MessageOutlined />
          </span>
          <span>{t('content.feedback_activity')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'review' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'review' ? (
          <div className="oma-filter-accordion__body">
            {(
              [
                { value: 'all', label: t('demo.filter.all') },
                { value: 'needs', label: reviewFilterLabel('needs', locale, t('demo.filter.all')) },
                {
                  value: 'approved',
                  label: reviewFilterLabel('approved', locale, t('demo.filter.all')),
                },
              ] as const
            ).map((opt) => (
              <label key={opt.value} className="oma-filter-check">
                <input
                  type="checkbox"
                  checked={(filters.review || 'all') === opt.value}
                  onChange={() => setFilters((f) => ({ ...f, review: opt.value }))}
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'author' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('author')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <UserOutlined />
          </span>
          <span>{t('content.author')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'author' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'author' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="checkbox"
                checked={!filters.assignee || filters.assignee === 'all'}
                onChange={() => setFilters((f) => ({ ...f, assignee: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {assignees
              .filter((a) => a && a !== '—' && !isRawId(a))
              .map((a) => (
                <label key={a} className="oma-filter-check">
                  <input
                    type="checkbox"
                    checked={filters.assignee === a}
                    onChange={() =>
                      setFilters((f) => ({ ...f, assignee: f.assignee === a ? 'all' : a }))
                    }
                  />
                  <span>{humanRef(a)}</span>
                </label>
              ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'period' ? 'true' : 'false'}
          onClick={() => toggleFilterSection('period')}
        >
          <span
            className="oma-filter-accordion__ico oma-plx-deliv-filter-accordion__ico"
            aria-hidden
          >
            <CalendarOutlined />
          </span>
          <span>{t('analytics.period')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'period' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'period' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-sidepanel__row">
              <span>{t('content.start_date')}</span>
              <DatePicker
                value={filters.dateFrom ? dayjs(filters.dateFrom) : null}
                onChange={(_, dateString) =>
                  setFilters((f) => ({
                    ...f,
                    dateFrom: Array.isArray(dateString) ? (dateString[0] ?? '') : dateString,
                  }))
                }
                allowClear
              />
            </label>
            <label className="oma-filter-sidepanel__row">
              <span>{t('content.end_date')}</span>
              <DatePicker
                value={filters.dateTo ? dayjs(filters.dateTo) : null}
                onChange={(_, dateString) =>
                  setFilters((f) => ({
                    ...f,
                    dateTo: Array.isArray(dateString) ? (dateString[0] ?? '') : dateString,
                  }))
                }
                allowClear
              />
            </label>
          </div>
        ) : null}
      </div>
    </>
  );

  const modalApproval = selected ? approvalFor(selected, modalApproverNames()) : undefined;
  const brandCampaigns = selected?.brandId
    ? campaigns.filter((c) => c.brandId === selected.brandId)
    : [];
  /** Campaigns of the post's brand (falls back to every campaign when none match). */
  const modalCampaigns = brandCampaigns.length > 0 ? brandCampaigns : campaigns;
  return (
    <div
      className="oma-plx-listening oma-plx-content oma-stack oma-content-plan oma-content-plan--tight"
      data-testid="demo-content"
      data-filter-open={filterSheet ? 'true' : 'false'}
    >
      <p className="oma-honesty-inline" data-testid="content-calendar-role">
        {t('demo.content.subtitle')}
      </p>
      {/* Portal: Filter / Media / Share / Compose into shell header */}
      {headerSlot &&
        createPortal(
          <div className="oma-plx-content-header-actions oma-workspace-header-actions">
            <OmaIconAction
              type="button"
              className="oma-plx-content-header-view-toggle"
              aria-label={`${t('content.switch_view')}: ${t(`demo.view.${view}`)}`}
              data-testid="demo-content-view-toggle"
              data-active={viewMenuOpen ? 'true' : 'false'}
              aria-haspopup="menu"
              aria-expanded={viewMenuOpen}
              onClick={(e) => {
                e.stopPropagation();
                setViewMenuOpen((v) => !v);
              }}
            >
              {view === 'feed' ? (
                <BarsOutlined aria-hidden />
              ) : view === 'list' ? (
                <UnorderedListOutlined aria-hidden />
              ) : view === 'grid' ? (
                <AppstoreOutlined aria-hidden />
              ) : (
                <IconCalendar />
              )}
            </OmaIconAction>
            <OmaIconAction
              type="button"
              aria-label={
                filterCount > 0 ? `${t('content.filtered')} (${filterCount})` : t('content.filter')
              }
              data-testid="demo-content-open-filters"
              data-active={filterSheet ? 'true' : 'false'}
              badge={filterCount}
              onClick={() => setFilterSheet((open) => !open)}
            >
              <FilterOutlined aria-hidden />
            </OmaIconAction>
            <OmaIconAction
              type="button"
              aria-label={t('demo.content.media')}
              data-testid="demo-content-open-media"
              data-active={mediaLibraryOpen ? 'true' : 'false'}
              onClick={() => setMediaLibraryOpen((open) => !open)}
            >
              <IconMedia />
            </OmaIconAction>
            <OmaIconAction
              type="button"
              aria-label={t('content.share')}
              data-testid="demo-content-share"
              onClick={() => void shareContentWorkspace()}
            >
              <IconShare />
            </OmaIconAction>
            <OmaIconAction
              type="button"
              className="oma-icon-action--compose"
              aria-label={t('content.compose')}
              data-testid="demo-create-content"
              onClick={() => setCreateOpen(true)}
            >
              <EditOutlined aria-hidden />
            </OmaIconAction>
          </div>,
          headerSlot,
        )}

      {/* View switcher card under path */}
      {viewMenuOpen && typeof document !== 'undefined'
        ? createPortal(
            <ul
              className="oma-view-menu__list oma-view-menu__list--path"
              role="menu"
              data-testid="demo-content-view-menu"
              style={viewMenuPosition ?? { visibility: 'hidden' }}
            >
              {(
                [
                  {
                    id: 'calendar' as const,
                    icon: <CalendarOutlined />,
                    label: t('demo.view.calendar'),
                  },
                  { id: 'feed' as const, icon: <BarsOutlined />, label: t('demo.view.feed') },
                  {
                    id: 'list' as const,
                    icon: <UnorderedListOutlined />,
                    label: t('demo.view.list'),
                  },
                  { id: 'grid' as const, icon: <AppstoreOutlined />, label: t('demo.view.grid') },
                ] as const
              ).map(({ id, icon, label }) => (
                <li key={id} role="none">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={view === id}
                    data-selected={view === id ? 'true' : 'false'}
                    data-testid={`demo-content-view-${id}`}
                    className="oma-view-menu__item"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!viewAllowedByPlan(id, planFeatures)) {
                        toast.push(t('errors.plan_feature_required'), 'danger');
                        return;
                      }
                      setView(id);
                      writeContentViewPref(id);
                      replaceParams((params) => {
                        params.set('view', id);
                      });
                      setViewMenuOpen(false);
                    }}
                  >
                    <span className="oma-view-menu__item-icon" aria-hidden>
                      {icon}
                    </span>
                    <span>{label}</span>
                    <span className="oma-view-menu__check" aria-hidden>
                      {view === id ? <CheckOutlined /> : null}
                    </span>
                  </button>
                </li>
              ))}
              <li role="separator" className="oma-view-menu__sep" />
              <li role="none">
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={filters.approval === 'PENDING'}
                  data-selected={filters.approval === 'PENDING' ? 'true' : 'false'}
                  data-testid="demo-content-view-approvals"
                  className="oma-view-menu__item"
                  onClick={(e) => {
                    e.stopPropagation();
                    const on = filters.approval !== 'PENDING';
                    setFilters((f) => ({ ...f, approval: on ? 'PENDING' : 'all' }));
                    replaceParams((params) => writeContentUrl(params, { approvals: on }));
                    setViewMenuOpen(false);
                  }}
                >
                  <span className="oma-view-menu__item-icon" aria-hidden>
                    <CheckCircleOutlined />
                  </span>
                  <span>{t('views.my_approvals')}</span>
                  <span className="oma-view-menu__check" aria-hidden>
                    {filters.approval === 'PENDING' ? <CheckOutlined /> : null}
                  </span>
                </button>
              </li>
            </ul>,
            document.body,
          )
        : null}

      {/* Filter chips removed — brand/other filters live in the side panel only. */}

      <div className="oma-plx-ml-split" data-open={mediaLibraryOpen ? 'true' : 'false'}>
        <div className="oma-plx-ml-split__main">
          {/* The same screen shimmer as the route gate / chunk fallback — one continuous loader. */}
          {loading ? <ContentShimmer embedded /> : null}
          {unavailable ? (
            <DeniedState title={t('demo.unavailable')} body={t('demo.disclosure')} />
          ) : null}
          {error ? (
            <ApiErrorState
              compact
              kind={errorKind}
              code={errorKind === 'server' ? '500' : errorKind === 'notFound' ? '404' : undefined}
              detail={errorKind === 'generic' || errorKind === 'server' ? error : null}
              onRetry={() => void load()}
            />
          ) : null}

          {!loading && !unavailable && !error && filtered.length === 0 && view !== 'calendar' ? (
            <EmptyState
              title={t('demo.empty')}
              action={
                <Button type="primary" onClick={() => setCreateOpen(true)}>
                  {t('demo.content.create')}
                </Button>
              }
            />
          ) : null}

          {/* ── CALENDAR VIEW ── */}
          {!loading && !unavailable && !error && view === 'calendar' ? (
            <section
              data-testid="demo-content-calendar"
              className="oma-cal-with-saved"
              data-cal-span={calSpan}
              data-saved-open={savedOpen ? 'true' : 'false'}
            >
              <div className="oma-cal-main">
                <div className="oma-cal-toolbar">
                  <div className="oma-cal-toolbar__start">
                    <div className="oma-cal-span" role="group" aria-label={t('demo.view.calendar')}>
                      <Button
                        type="text"
                        className="oma-cal-span__btn"
                        data-active={calSpan === 'month' ? 'true' : 'false'}
                        aria-pressed={calSpan === 'month'}
                        data-testid="demo-content-cal-month"
                        onClick={() => {
                          setCalSpan('month');
                          replaceParams((params) => writeContentUrl(params, { span: 'month' }));
                        }}
                      >
                        {t('demo.content.calMonth')}
                      </Button>
                      <Button
                        type="text"
                        className="oma-cal-span__btn"
                        data-active={calSpan === 'week' ? 'true' : 'false'}
                        aria-pressed={calSpan === 'week'}
                        data-testid="demo-content-cal-week"
                        onClick={() => {
                          setCalSpan('week');
                          replaceParams((params) => writeContentUrl(params, { span: 'week' }));
                        }}
                      >
                        {t('demo.content.calWeek')}
                      </Button>
                    </div>
                    <div className="oma-cal-nav">
                      <OmaIconAction
                        type="button"
                        className="oma-cal-nav__btn"
                        aria-label={t('demo.content.prev')}
                        data-testid="demo-content-cal-prev"
                        onClick={() => stepCal(-1)}
                      >
                        ‹
                      </OmaIconAction>
                      <OmaIconAction
                        type="button"
                        className="oma-cal-nav__btn oma-cal-nav__today"
                        aria-label={t('views.today')}
                        title={t('views.today')}
                        data-testid="content-cal-today"
                        onClick={() => goToDay(todayKeyVal)}
                      >
                        <CalendarOutlined aria-hidden />
                      </OmaIconAction>
                      <OmaIconAction
                        type="button"
                        className="oma-cal-nav__btn"
                        aria-label={t('demo.content.next')}
                        data-testid="demo-content-cal-next"
                        onClick={() => stepCal(1)}
                      >
                        ›
                      </OmaIconAction>
                      <strong className="oma-cal-month-label">
                        {monthLabel(cursor.year, cursor.monthIndex, locale)}
                      </strong>
                      <span
                        className="oma-muted oma-cal-timezone"
                        data-testid="content-calendar-timezone"
                      >
                        {t('content.calendar_timezone').replace('{zone}', calendarTz)}
                      </span>
                      {calSpan === 'week' ? (
                        <span className="oma-pv-week-chip oma-ltr" data-testid="content-week-chip">
                          {t('views.week_short').replace(
                            '{n}',
                            String(isoWeekNumber(selectedDay ?? todayKeyVal)),
                          )}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="oma-cal-toolbar__end">
                    <button
                      type="button"
                      className="oma-cal-request-approvals"
                      data-testid="demo-content-request-approvals"
                      data-active={approvalMode ? 'true' : 'false'}
                      data-tooltip={t('content.request_approvals')}
                      aria-label={
                        approvalMode
                          ? t('content.close_requesting_approvals')
                          : t('content.request_approvals')
                      }
                      onClick={showApprovalQueue}
                    >
                      <CheckCircleOutlined />
                      <span className="oma-cal-request-approvals__label">
                        {approvalMode
                          ? t('content.close_requesting_approvals')
                          : t('content.request_approvals')}
                      </span>
                    </button>
                    <CalendarDisplaySettings value={calDisplay} onChange={setCalDisplay} />
                    <span className="oma-cal-ext-wrap">
                      <button
                        type="button"
                        className="oma-cal-ext-indicator"
                        data-tooltip={t('content.external_calendars')}
                        onClick={(e) => {
                          e.stopPropagation();
                          setExtCalOpen((v) => !v);
                        }}
                        data-testid="demo-content-ext-cal"
                        aria-label={t('content.external_calendars')}
                      >
                        <span className="oma-cal-ext-dot" aria-hidden />
                        <span className="oma-cal-ext-count oma-ltr">{holidayIds.length}</span>
                        <span className="oma-cal-ext-label">{t('content.calendar_word')}</span>
                      </button>
                      {extCalOpen ? (
                        <div
                          className="oma-ext-cal-pop"
                          data-testid="demo-content-ext-cal-pop"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="oma-ext-cal-pop__head">
                            <strong>{t('content.holiday_calendars')}</strong>
                            <span className="oma-ext-cal-pop__sync">
                              {holidayFollowTz
                                ? t('content.holiday_from_timezone')
                                : t('content.workspace_markers')}
                            </span>
                          </div>
                          <div
                            className="oma-ext-cal-card"
                            data-testid="content-holiday-region"
                            role="listbox"
                            aria-label={t('content.holiday_region')}
                          >
                            {HOLIDAY_CALENDAR_CATALOG.map((cal) => {
                              const on = holidayIds.includes(cal.id);
                              return (
                                <button
                                  key={cal.id}
                                  type="button"
                                  role="option"
                                  aria-selected={on}
                                  className="oma-ext-cal-tile"
                                  data-on={on ? 'true' : 'false'}
                                  data-cal={cal.id}
                                  data-testid={`content-holiday-cal-${cal.id}`}
                                  onClick={() => {
                                    const next = on
                                      ? holidayIds.filter((id) => id !== cal.id)
                                      : [...holidayIds, cal.id];
                                    void persistHolidayCalendars(next);
                                  }}
                                >
                                  <span
                                    className="oma-ext-cal-tile__swatch"
                                    data-cal={cal.id}
                                    aria-hidden
                                  />
                                  <span className="oma-ext-cal-tile__copy">
                                    <strong>{holidayLabel(cal.id, isAr)}</strong>
                                    <em>{cal.id.toUpperCase()}</em>
                                  </span>
                                  {on ? <CheckOutlined /> : null}
                                </button>
                              );
                            })}
                          </div>
                          <p className="oma-ext-cal-pop__add">
                            {t('content.holidays_appear_as_chips_on')}
                          </p>
                        </div>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className="oma-cal-saved-toggle"
                      aria-label={t('strategy.saved')}
                      data-active={savedOpen ? 'true' : 'false'}
                      data-testid="demo-content-saved-toggle"
                      onClick={() => setSavedOpen((v) => !v)}
                    >
                      <FileTextOutlined />
                      <span className="oma-cal-saved-toggle__label">{t('strategy.saved')}</span>
                    </button>
                  </div>
                </div>

                <div className="oma-cal-hscroll" data-testid="demo-content-cal-scroll">
                  <div
                    className="oma-cal-grid"
                    role="grid"
                    aria-label={t('demo.view.calendar')}
                    data-testid="demo-content-cal-grid"
                    data-columns={calDisplay.showWeekends ? '7' : '5'}
                    data-hide-weekends={calDisplay.showWeekends ? 'false' : 'true'}
                    data-post-size={calDisplay.postSize}
                    data-span={calSpan}
                  >
                    <div className="oma-cal-dow-row" data-testid="demo-content-weekdays">
                      {dows.map((dow, di) => (
                        <div
                          key={dow}
                          className="oma-cal-dow"
                          role="columnheader"
                          data-weekend={
                            isWeekendKey(shiftDayKey(visibleCells[0]?.key ?? todayKeyVal, di))
                              ? 'true'
                              : 'false'
                          }
                        >
                          {dow}
                        </div>
                      ))}
                    </div>
                    {Array.from({ length: Math.ceil(visibleCells.length / 7) }, (_, wi) => {
                      const week = visibleCells.slice(wi * 7, wi * 7 + 7);
                      if (!week.length) return null;
                      const weekStart = week[0]!.key;
                      return (
                        <div
                          key={`week-${weekStart}`}
                          className="oma-cal-week"
                          style={{ display: 'contents' }}
                        >
                          {week.map((cell) => {
                            const items = byDay.get(cell.key) ?? [];
                            const { visible: visibleCellItems, extra } = splitCellItems(items, 2);
                            const note = dayNotes[cell.key];
                            const holiday = holidayChips[cell.key];
                            const noteOpen = noteDay === cell.key;
                            return (
                              <div
                                key={cell.key}
                                className="oma-cal-cell"
                                role="gridcell"
                                aria-selected={cell.key === selectedDay}
                                data-out={cell.inMonth ? 'false' : 'true'}
                                data-today={cell.key === todayKeyVal ? 'true' : 'false'}
                                data-weekend={isWeekendKey(cell.key) ? 'true' : 'false'}
                                data-selected={cell.key === selectedDay ? 'true' : 'false'}
                                data-note-open={noteOpen ? 'true' : 'false'}
                                onClick={() => setSelectedDay(cell.key)}
                                onDragOver={(e) => {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = 'move';
                                }}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  const id = e.dataTransfer.getData('text/oma-content-id');
                                  const from = e.dataTransfer.getData('text/oma-from-day') || null;
                                  if (id) void rescheduleContentToDay(id, cell.key, from);
                                }}
                              >
                                <span className="oma-cal-daynum oma-ltr">
                                  {cell.date.getUTCDate()}
                                </span>

                                <div
                                  className="oma-cal-cell-actions oma-cal-cell-actions--icon-row"
                                  role="group"
                                  aria-label={`${t('content.post')} / ${t('content.note')}`}
                                >
                                  <button
                                    type="button"
                                    className="oma-cal-cell-actions__btn"
                                    data-testid={`demo-cal-post-${cell.key}`}
                                    aria-label={t('content.post')}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedDay(cell.key);
                                      setCreateForm((f) => ({ ...f, plannedDate: cell.key }));
                                      setCreateOpen(true);
                                    }}
                                  >
                                    <EditOutlined aria-hidden width={12} height={12} />
                                    <span className="oma-cal-cell-actions__label">
                                      {t('content.post')}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    className="oma-cal-cell-actions__btn"
                                    data-testid={`demo-cal-note-${cell.key}`}
                                    aria-label={t('content.note')}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedDay(cell.key);
                                      if (!calDisplay.showNotes) {
                                        setCalDisplay({ ...calDisplay, showNotes: true });
                                      }
                                      setDayNotes((prev) =>
                                        prev[cell.key]
                                          ? prev
                                          : {
                                              ...prev,
                                              [cell.key]: {
                                                text: '',
                                                color: 'yellow',
                                                visibility: 'only_me',
                                              },
                                            },
                                      );
                                      setNoteDay(cell.key);
                                      setNoteColorOpen(false);
                                      setNoteMenuOpen(false);
                                      if (!dayNotes[cell.key]) {
                                        void persistNote(cell.key, {
                                          text: '',
                                          color: 'yellow',
                                          visibility: 'only_me',
                                        });
                                      }
                                    }}
                                  >
                                    <FileTextOutlined aria-hidden width={12} height={12} />
                                    <span className="oma-cal-cell-actions__label">
                                      {t('content.note')}
                                    </span>
                                  </button>
                                </div>

                                {(calDisplay.showNotes && note) || noteOpen ? (
                                  <CalendarStickyNote
                                    dayKey={cell.key}
                                    note={
                                      dayNotes[cell.key] ?? {
                                        text: '',
                                        color: 'yellow',
                                        visibility: 'only_me',
                                      }
                                    }
                                    active={noteDay === cell.key}
                                    colorOpen={noteDay === cell.key && noteColorOpen}
                                    menuOpen={noteDay === cell.key && noteMenuOpen}
                                    t={t}
                                    onActivate={() => {
                                      setNoteDay(cell.key);
                                    }}
                                    onClosePopovers={() => {
                                      setNoteColorOpen(false);
                                      setNoteMenuOpen(false);
                                    }}
                                    onToggleColor={() => {
                                      setNoteDay(cell.key);
                                      setNoteColorOpen((v) => !v);
                                      setNoteMenuOpen(false);
                                    }}
                                    onToggleMenu={() => {
                                      setNoteDay(cell.key);
                                      setNoteMenuOpen((v) => !v);
                                      setNoteColorOpen(false);
                                    }}
                                    onChangeText={(text) => {
                                      setDayNotes((prev) => ({
                                        ...prev,
                                        [cell.key]: {
                                          text,
                                          color: prev[cell.key]?.color ?? 'yellow',
                                          visibility: prev[cell.key]?.visibility ?? 'only_me',
                                        },
                                      }));
                                    }}
                                    onCommitText={(text) => void persistNote(cell.key, { text })}
                                    onColor={(c) => {
                                      void persistNote(cell.key, { color: c });
                                      setNoteColorOpen(false);
                                    }}
                                    onVisibility={(visibility) => {
                                      void persistNote(cell.key, { visibility });
                                      setNoteMenuOpen(false);
                                    }}
                                    onDelete={() => {
                                      void persistNote(cell.key, { remove: true });
                                    }}
                                    onCreatePost={() => {
                                      setSelectedDay(cell.key);
                                      setCreateForm((f) => ({ ...f, plannedDate: cell.key }));
                                      setCreateOpen(true);
                                      setNoteMenuOpen(false);
                                    }}
                                  />
                                ) : null}

                                {holiday ? (
                                  <div
                                    className="oma-cal-holiday-chip"
                                    title={holiday}
                                    data-testid={`demo-cal-holiday-${cell.key}`}
                                  >
                                    {holiday}
                                  </div>
                                ) : null}

                                <div className="oma-cal-cell__scroll">
                                  {/* Post cards (max 2 per cell; rest via +N more) */}
                                  {visibleCellItems.map((item) => (
                                    <div
                                      key={item.id}
                                      className="oma-cal-item-wrap"
                                      data-selected={selectedId === item.id ? 'true' : 'false'}
                                      draggable
                                      onDragStart={(e) => {
                                        e.dataTransfer.setData('text/oma-content-id', item.id);
                                        e.dataTransfer.setData('text/oma-from-day', cell.key);
                                        e.dataTransfer.effectAllowed = 'move';
                                      }}
                                      onMouseEnter={(e) =>
                                        scheduleCardMenu(item.id, e.currentTarget)
                                      }
                                      onMouseLeave={() => cancelCardMenu()}
                                      onFocus={(e) => scheduleCardMenu(item.id, e.currentTarget)}
                                      onBlur={(e) => {
                                        if (
                                          !e.currentTarget.contains(e.relatedTarget as Node | null)
                                        )
                                          cancelCardMenu();
                                      }}
                                    >
                                      {approvalMode ? (
                                        <label
                                          className="oma-cal-select"
                                          onClick={(e) => e.stopPropagation()}
                                        >
                                          <input
                                            type="checkbox"
                                            checked={selectedIds.includes(item.id)}
                                            onChange={() => toggleSelectId(item.id)}
                                          />
                                        </label>
                                      ) : null}
                                      <SurfaceButton
                                        data-status={item.status}
                                        data-testid={`demo-cal-item-${item.id}`}
                                        data-selected={selectedId === item.id ? 'true' : 'false'}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (approvalMode) {
                                            toggleSelectId(item.id);
                                            return;
                                          }
                                          openItem(item);
                                        }}
                                        onContextMenu={(e) => {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          placeCardMenu(item.id, e.currentTarget);
                                        }}
                                        className="oma-cal-item oma-cal-item--has-menu"
                                      >
                                        <span className="oma-cal-item__inner">
                                          {renderCalendarCard(item)}
                                          {!approvalMode ? (
                                            <CardActionsButton
                                              itemId={item.id}
                                              open={cardMenuId === item.id}
                                              label={t('content.post_actions')}
                                              className="oma-card-actions-btn--cal oma-card-actions-btn--in-card"
                                              onOpen={placeCardMenu}
                                              onClose={closeCardMenu}
                                            />
                                          ) : null}
                                        </span>
                                      </SurfaceButton>
                                    </div>
                                  ))}
                                  {extra > 0 ? (
                                    <Button
                                      type="default"
                                      data-testid="demo-day-overflow"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedDay(cell.key);
                                        setOverflowDay(cell.key);
                                      }}
                                      className="oma-cal-more"
                                      aria-label={t('demo.content.openDay')}
                                    >
                                      +{extra} {isAr ? 'المزيد' : 'more'}
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>

                  {/* Mobile agenda (hidden on desktop) */}
                  <div
                    className="oma-cal-agenda"
                    data-testid="demo-content-agenda"
                    hidden
                    aria-hidden="true"
                  >
                    {agendaDays.map((day) => (
                      <div key={day.key} className="oma-cal-agenda-day">
                        <strong className="oma-cal-agenda-day__label">
                          <span>{weekdayForKey(day.key, locale)}</span>
                          <span className="oma-ltr">{day.key}</span>
                        </strong>
                        {day.items.length === 0 ? (
                          <p className="oma-muted" style={{ margin: '8px 0 0' }}>
                            {t('demo.empty')}
                          </p>
                        ) : (
                          <div className="oma-stack" style={{ marginTop: 8, gap: 6 }}>
                            {day.items.map((item) => (
                              <div key={item.id} className="oma-cal-agenda-item">
                                <SurfaceButton
                                  data-status={item.status}
                                  data-testid={`demo-cal-item-${item.id}`}
                                  onClick={() => openItem(item)}
                                  className="oma-cal-item"
                                >
                                  <MediaSurface
                                    className="oma-cal-thumb"
                                    src={item.previewAsset}
                                    alt=""
                                  />
                                  <span>
                                    {pickCopy(item.title, locale)} · {item.channel} ·{' '}
                                    {statusLabel(item.status, locale)}
                                  </span>
                                </SurfaceButton>
                                <CardActionsButton
                                  itemId={item.id}
                                  open={cardMenuId === item.id}
                                  label={t('content.post_actions')}
                                  onOpen={placeCardMenu}
                                  onClose={closeCardMenu}
                                />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {savedOpen ? (
                <>
                  <div
                    className="oma-cal-saved-backdrop"
                    aria-hidden="true"
                    onClick={() => setSavedOpen(false)}
                  />
                  <aside
                    className="oma-cal-saved"
                    data-testid="demo-content-saved"
                    aria-label={t('demo.content.savedColumn')}
                  >
                    <header className="oma-cal-saved-head">
                      <strong>{t('demo.content.savedColumn')}</strong>
                      <div className="oma-cal-saved-head__meta">
                        {savedItems.length > 0 ? (
                          <span className="oma-muted oma-ltr">{savedItems.length}</span>
                        ) : null}
                        <button
                          type="button"
                          className="oma-cal-saved-close"
                          aria-label={t('brand.evidence.close')}
                          data-tooltip={t('brand.evidence.close')}
                          onClick={() => setSavedOpen(false)}
                        >
                          <CloseOutlined />
                        </button>
                      </div>
                    </header>
                    {savedItems.length > 0 ? (
                      <p className="oma-cal-saved-place-hint oma-muted">
                        {t('content.pick_a_day_to_place_draft').replace(
                          '{date}',
                          selectedDay ?? todayKeyVal,
                        )}
                      </p>
                    ) : null}
                    {savedItems.length === 0 ? (
                      <div className="oma-cal-saved-empty" data-testid="demo-content-saved-empty">
                        <div className="oma-cal-saved-empty__art" aria-hidden />
                        <strong>{t('demo.content.savedEmpty')}</strong>
                        <p className="oma-muted">{t('demo.content.savedEmptyHint')}</p>
                        <Button type="default" onClick={() => setCreateOpen(true)}>
                          {t('demo.content.create')}
                        </Button>
                      </div>
                    ) : (
                      <div className="oma-cal-saved-list">
                        {savedItems.map((item) => (
                          <div
                            key={item.id}
                            className="oma-cal-saved-card"
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.setData('text/oma-content-id', item.id);
                              e.dataTransfer.effectAllowed = 'move';
                            }}
                          >
                            <SurfaceButton
                              data-testid={`demo-saved-item-${item.id}`}
                              data-selected={selectedId === item.id ? 'true' : 'false'}
                              onClick={() => openItem(item)}
                              className="oma-cal-item"
                            >
                              <ContentFace
                                variant="saved"
                                title={pickCopy(item.title, locale)}
                                caption={item.caption ? pickCopy(item.caption, locale) : ''}
                                channel={item.channel}
                                when="—"
                                asset={item.previewAsset}
                                display={faceDisplay(item, policyFor(item))}
                                locale={locale}
                                selected={selectedId === item.id}
                              />
                            </SurfaceButton>
                            <CardActionsButton
                              itemId={item.id}
                              open={cardMenuId === item.id}
                              label={t('content.post_actions')}
                              className="oma-card-actions-btn--saved"
                              onOpen={placeCardMenu}
                              onClose={closeCardMenu}
                            />
                            <button
                              type="button"
                              className="oma-cal-saved-place"
                              data-testid={`demo-saved-place-${item.id}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void rescheduleContentToDay(
                                  item.id,
                                  selectedDay ?? todayKeyVal,
                                  null,
                                );
                              }}
                            >
                              {t('content.add_draft_to_selected_day').replace(
                                '{date}',
                                selectedDay ?? todayKeyVal,
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </aside>
                </>
              ) : null}
            </section>
          ) : null}

          {/* ── FEED VIEW ── */}
          {!loading && !unavailable && !error && filtered.length > 0 && view === 'feed' ? (
            <div
              className="oma-content-feed oma-content-feed--preview oma-plx-content-feed"
              data-testid="demo-content-feed"
            >
              <div className="oma-pv-feed-stories">
                <StoriesRow
                  stories={filtered
                    .filter((i) => i.contentType === 'STORY')
                    .map((i) => ({
                      id: i.id,
                      media: i.previewAsset || null,
                      title: pickCopy(i.title, locale),
                    }))}
                  canCreate={mayCreate}
                  onNew={startStory}
                  onOpen={(id) => {
                    const row = rows.find((r) => r.id === id);
                    if (row) openItem(row);
                  }}
                />
              </div>
              {feedPosts.map((item) => (
                <FeedPostBoundary
                  key={item.id}
                  testId={`demo-content-card-${item.id}`}
                  fallbackLabel={t('content.failed_to_load_content')}
                >
                  {renderFeedPost(item)}
                </FeedPostBoundary>
              ))}
            </div>
          ) : null}

          {/* ── LIST VIEW ── */}
          {!loading && !unavailable && !error && filtered.length > 0 && view === 'list' ? (
            <div className="oma-plan-list oma-plx-content-list" data-testid="demo-content-list">
              <div className="oma-plan-list__head">
                <label className="oma-plan-list__select-all">
                  <input
                    type="checkbox"
                    checked={selectedIds.length > 0 && selectedIds.length === sorted.length}
                    onChange={(e) => {
                      if (e.target.checked) setSelectedIds(sorted.map((r) => r.id));
                      else setSelectedIds([]);
                    }}
                  />
                  <span>{t('content.select_all').replace('{n}', String(sorted.length))}</span>
                </label>
                <button
                  type="button"
                  className="oma-plan-list__sort"
                  onClick={() => toggleSort('date')}
                >
                  {t('content.last_created')} {sortDir === 'asc' ? '↑' : '↓'}
                </button>
              </div>
              <div className="oma-plan-list__scroll">
                <div className="oma-plan-list__body">
                  {sorted.map((item) => {
                    const selected = selectedIds.includes(item.id);
                    return (
                      <div
                        key={item.id}
                        className="oma-plan-list__row"
                        data-testid={`demo-content-card-${item.id}`}
                        data-selected={selected ? 'true' : 'false'}
                        onClick={() => openItem(item)}
                      >
                        <label
                          className="oma-plan-list__check"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleSelectId(item.id)}
                          />
                        </label>
                        <div className="oma-plan-list__thumb" aria-hidden>
                          {item.previewAsset ? (
                            <MediaSurface
                              src={item.previewAsset}
                              contentType={item.contentType}
                              alt={pickCopy(item.title, locale)}
                              autoPlay
                              loop
                            />
                          ) : (
                            <span className="oma-plan-list__thumb-ph">▣</span>
                          )}
                        </div>
                        <div className="oma-plan-list__main">
                          <div className="oma-plan-list__page">
                            <span className="oma-plan-list__page-ico" aria-hidden>
                              <NetworkIcon channel={item.channel} size={14} />
                            </span>
                            <span className="oma-plan-list__page-name">
                              {brandName(item.brandId)}
                            </span>
                          </div>
                          <div className="oma-plan-list__title" dir="auto">
                            {item.caption
                              ? pickCopy(item.caption, locale)
                              : pickCopy(item.title, locale)}
                          </div>
                        </div>
                        <div className="oma-plan-list__labels">
                          {mayUseAdsAi && aiSuggestions.get(item.id) ? (
                            <AdsAiPromoteBadge
                              suggestion={aiSuggestions.get(item.id)!}
                              onPromote={(suggestion) => promoteWithSuggestion(suggestion, item)}
                            />
                          ) : null}
                          {rowLabels(item).length > 2 ? (
                            <span className="oma-plx-label-pill oma-plx-label-pill--muted">
                              {t('views.labels_count').replace(
                                '{n}',
                                String(rowLabels(item).length),
                              )}
                            </span>
                          ) : (
                            rowLabels(item).map((lab) => (
                              <span key={lab} className="oma-plx-label-pill" data-label={lab}>
                                {lab}
                              </span>
                            ))
                          )}
                        </div>
                        <div className="oma-plan-list__mid">
                          <StatusIcons s={postStatus(item)} t={t} />
                        </div>
                        <div className="oma-plan-list__hover">
                          <button
                            type="button"
                            className="oma-plan-list__ico-btn"
                            data-tooltip={t('demo.deliverable.approve')}
                            onClick={(e) => {
                              e.stopPropagation();
                              void runLifecycle('approve', item.id);
                            }}
                          >
                            <CheckOutlined />
                          </button>
                          <button
                            type="button"
                            className="oma-plan-list__ico-btn"
                            data-tooltip={
                              (item as ContentRowExtra).clientVisible !== false
                                ? t('content.hide_from_clients')
                                : t('content.show_to_clients')
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              void toggleHideFromClients(item.id);
                            }}
                          >
                            <EyeInvisibleOutlined />
                          </button>
                          <button
                            type="button"
                            className="oma-plan-list__ico-btn"
                            data-tooltip={t('demo.tasks.copyLink')}
                            onClick={(e) => {
                              e.stopPropagation();
                              void navigator.clipboard?.writeText(window.location.href);
                              toast.push(t('content.link_copied'), 'success');
                            }}
                          >
                            <LinkOutlined />
                          </button>
                        </div>
                        <CardActionsButton
                          itemId={item.id}
                          open={cardMenuId === item.id}
                          label={t('content.post_actions')}
                          className="oma-card-actions-btn--list"
                          onOpen={placeCardMenu}
                          onClose={closeCardMenu}
                        />
                        <div
                          className="oma-plan-list__when"
                          data-overdue={postStatus(item).overdue ? 'true' : 'false'}
                        >
                          {item.scheduledAt || item.plannedAt
                            ? postDateText(item)
                            : t('preview.no_date')}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}

          {/* ── GRID VIEW (Planable: stories row + 3-column gapless tiles) ── */}
          {!loading && !unavailable && !error && filtered.length > 0 && view === 'grid' ? (
            <div className="oma-pv-grid-wrap" data-testid="demo-content-grid">
              <StoriesRow
                stories={filtered
                  .filter((i) => i.contentType === 'STORY')
                  .map((i) => ({
                    id: i.id,
                    media: i.previewAsset || null,
                    title: pickCopy(i.title, locale),
                  }))}
                canCreate={mayCreate}
                onNew={startStory}
                onOpen={(id) => {
                  const row = rows.find((r) => r.id === id);
                  if (row) openItem(row);
                }}
              />
              <div className="oma-pv-grid">
                {filtered
                  .filter((i) => i.contentType !== 'STORY')
                  .map((item) => (
                    <span key={item.id} className="oma-ads-ai-tile-wrap">
                      <GridTile
                        testId={`demo-content-card-${item.id}`}
                        caption={
                          item.caption
                            ? pickCopy(item.caption, locale)
                            : pickCopy(item.title, locale)
                        }
                        media={item.previewAsset || null}
                        contentType={item.contentType}
                        dateText={postDateText(item)}
                        status={postStatus(item)}
                        onOpen={() => openItem(item)}
                      />
                      {mayUseAdsAi && aiSuggestions.get(item.id) ? (
                        <AdsAiPromoteBadge
                          suggestion={aiSuggestions.get(item.id)!}
                          onPromote={(suggestion) => promoteWithSuggestion(suggestion, item)}
                        />
                      ) : null}
                    </span>
                  ))}
              </div>
            </div>
          ) : null}
        </div>
        <MediaPickerDialog
          open={mediaLibraryOpen}
          variant="panel"
          brandId={createForm.brandId || brands[0]?.id || null}
          kind="posts"
          t={t}
          locale={locale}
          canConnect={canManageWorkspace}
          onClose={() => setMediaLibraryOpen(false)}
          onPick={(asset) => {
            setCreateForm((f) => ({
              ...f,
              media: f.media.some((selected) => selected.id === asset.id)
                ? f.media
                : [...f.media, asset],
            }));
            setCreateOpen(true);
          }}
        />
      </div>

      {/* ── Post detail modal (drawer) ── */}
      <Dialog
        open={Boolean(selected)}
        onClose={requestCloseDrawer}
        title=""
        size="xl"
        className="oma-plan-post-modal"
        hideClose
      >
        {selected ? (
          <div
            className="oma-plan-post"
            data-testid="demo-content-drawer"
            data-detail-tab={detailTab}
            data-review={review?.state ?? ''}
          >
            <ModalNav
              onPrev={
                neighbourId(
                  (view === 'list' ? sorted : filtered).map((r) => r.id),
                  selectedId,
                  -1,
                )
                  ? () => stepModal(-1)
                  : null
              }
              onNext={
                neighbourId(
                  (view === 'list' ? sorted : filtered).map((r) => r.id),
                  selectedId,
                  1,
                )
                  ? () => stepModal(1)
                  : null
              }
            />
            <aside className="oma-plan-post__rail" aria-label={t('demo.filter.channel')}>
              <div className="oma-plan-post__rail-sync">
                <button
                  type="button"
                  data-on={previewSyncOn ? 'true' : 'false'}
                  aria-pressed={previewSyncOn}
                  aria-label="Sync"
                  onClick={() => setPreviewSyncOn((v) => !v)}
                />
                <span>Sync</span>
              </div>
              {(draft.channel || selected.channel)
                .split(',')
                .map((c) => c.trim())
                .filter(Boolean)
                .map((ch) => (
                  <div
                    key={ch}
                    className="oma-plan-post__rail-ch"
                    data-active={
                      (previewChannel || selected.channel.split(',')[0]?.trim()) === ch
                        ? 'true'
                        : 'false'
                    }
                    data-channel={ch.toLowerCase()}
                  >
                    <button
                      type="button"
                      className="oma-plan-post__rail-av oma-fp__net"
                      aria-label={ch}
                      onClick={() => setPreviewChannel(ch)}
                      data-testid={`preview-rail-channel-${ch.toLowerCase()}`}
                    >
                      <NetworkIcon channel={ch} size={16} />
                    </button>
                    <div className="oma-plan-post__rail-actions" role="menu">
                      <button
                        type="button"
                        title={
                          selected.scheduledAt
                            ? isAr
                              ? `المجموعة مجدولة`
                              : `Group is scheduled`
                            : t('content.select_date_time') ||
                              (isAr ? 'اختيار التاريخ والوقت' : 'Select date & time')
                        }
                        onClick={() => {
                          if (selectedId) setDetailPreviewMode('edit');
                        }}
                      >
                        <ClockCircleOutlined />
                      </button>
                      <button
                        type="button"
                        title={clientVisibilityMenuLabel}
                        aria-label={clientVisibilityMenuLabel}
                        onClick={() => selectedId && void toggleHideFromClients(selectedId)}
                      >
                        <EyeInvisibleOutlined />
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(publishAccountBlocker)}
                        data-testid="publish-now-rail"
                        title={
                          publishBlockedTitle ??
                          t('content.publish_post_now') ??
                          (isAr ? 'نشر الآن' : 'Publish now')
                        }
                        onClick={() => {
                          if (!selectedId) return;
                          void publishContentNow(selectedId)
                            .then((res) => {
                              setRows((prev) =>
                                prev.map((r) => (r.id === selectedId ? toContentRow(res.data) : r)),
                              );
                              toast.push(
                                isAr
                                  ? 'تمت إضافة المنشور إلى قائمة النشر'
                                  : 'Post queued for publishing',
                                'success',
                              );
                            })
                            .catch((e) =>
                              toast.push(contentApiError(e, t('errors.http')), 'danger'),
                            );
                        }}
                      >
                        <CheckOutlined />
                      </button>
                      <button
                        type="button"
                        title={t('demo.content.requestApproval')}
                        onClick={() =>
                          selectedId && void runLifecycle('request-approval', selectedId)
                        }
                      >
                        <FlagOutlined />
                      </button>
                      <button
                        type="button"
                        title={t('wsPanel.delete')}
                        onClick={() => selectedId && setArchiveConfirmId(selectedId)}
                      >
                        <DeleteOutlined />
                      </button>
                    </div>
                  </div>
                ))}
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  className="oma-plan-post__rail-add"
                  aria-label={isAr ? 'إضافة قناة' : 'Add channel'}
                  onClick={() => setAddChannelOpen((v) => !v)}
                >
                  +
                </button>
                {addChannelOpen ? (
                  <div className="oma-plan-post__add-pop" role="dialog">
                    <input
                      value={addChannelQuery}
                      onChange={(e) => setAddChannelQuery(e.target.value)}
                      placeholder={isAr ? 'بحث عن حساب…' : 'Search accounts…'}
                      aria-label={isAr ? 'بحث' : 'Search'}
                    />
                    <ChannelChoiceCards
                      brandId={selected.brandId}
                      value={draft.channel}
                      multiple
                      variant="accounts"
                      filterQuery={addChannelQuery}
                      onChange={(channel) => {
                        setDraft((d) => ({ ...d, channel }));
                        const parts = channel
                          .split(',')
                          .map((c) => c.trim())
                          .filter(Boolean);
                        setPreviewChannel(parts[parts.length - 1] || channel);
                        if (selectedId) {
                          void updateContentProduction(selectedId, { channel })
                            .then((apiRow) => {
                              setRows((prev) =>
                                prev.map((r) => (r.id === selectedId ? toContentRow(apiRow) : r)),
                              );
                            })
                            .catch((err) =>
                              toast.push(contentApiError(err, t('errors.http')), 'danger'),
                            );
                        }
                      }}
                      onSelectPages={(socialPageIds) => {
                        setDraft((d) => ({ ...d, socialPageIds }));
                        if (!selectedId) return;
                        void setContentPublishTarget(selectedId, null, socialPageIds)
                          .then(() => getContentDetail(selectedId))
                          .then((detail) => {
                            setRows((prev) =>
                              prev.map((r) =>
                                r.id === selectedId ? toContentRow(detail.data) : r,
                              ),
                            );
                          })
                          .catch((err) =>
                            toast.push(contentApiError(err, t('errors.http')), 'danger'),
                          );
                      }}
                      locale={locale}
                      testId="preview-add-channel"
                    />
                  </div>
                ) : null}
              </div>
            </aside>

            <div className="oma-plan-post__main">
              <header className="oma-plan-post__top">
                <div className="oma-plan-post__top-start">
                  <ComposeMetaPills
                    variant="icon"
                    locale={locale}
                    templates={brandTemplates}
                    campaigns={modalCampaigns}
                    labels={brandLabels}
                    selectedCampaignId={selected.campaignId}
                    selectedLabels={rowLabels(selected)}
                    brandName={brandName(selected.brandId)}
                    onSelectCampaign={(campaignId) =>
                      void assignCampaign(selected.id, campaignId ?? null)
                    }
                    onToggleLabel={(name) => {
                      setLabelTarget('item');
                      toggleWorkspaceLabel(name);
                    }}
                    onCreateLabel={(name, color) => {
                      const brandId = selected.brandId || brands[0]?.id;
                      if (!brandId) return;
                      void createBrandLabel(brandId, { en: name, ar: name }, color)
                        .then((lab) => {
                          setBrandLabels((prev) => [...prev, lab as (typeof brandLabels)[0]]);
                          setLabelTarget('item');
                          toggleWorkspaceLabel(lab.name?.en || name);
                        })
                        .catch((err) =>
                          toast.push(contentApiError(err, t('errors.http')), 'danger'),
                        );
                    }}
                    onApplyTemplate={(tpl) => void applyTemplateFields(tpl as BrandTemplateCard)}
                    onCreateTemplate={() => {
                      if (selectedId) void saveAsTemplate(selectedId);
                    }}
                    onOpenTemplates={() => {
                      const brandId = selected.brandId || brands[0]?.id;
                      if (!brandId) return;
                      void listBrandTemplates(brandId)
                        .then((tpls) => setBrandTemplates(tpls as typeof brandTemplates))
                        .catch(() => setBrandTemplates([]));
                    }}
                    onOpenLabels={() => {
                      setLabelTarget('item');
                      const brandId = selected.brandId || brands[0]?.id;
                      if (!brandId) return;
                      void listBrandLabels(brandId)
                        .then((labs) => setBrandLabels(labs as typeof brandLabels))
                        .catch(() => setBrandLabels([]));
                    }}
                    testIds={{
                      templates: 'content-modal-templates',
                      campaign: 'content-modal-campaign',
                      campaignMenu: 'content-modal-campaign-menu',
                      labels: 'content-modal-labels',
                    }}
                  />
                </div>
                <div className="oma-plan-post__top-end">
                  {modalApproval ? (
                    <ApprovalButton
                      a={modalApproval}
                      variant="chip"
                      testId="content-modal-approvals"
                    />
                  ) : null}
                  <OmaIconAction
                    type="button"
                    className="oma-plan-post__icon-btn"
                    aria-label={t('content.share')}
                    data-testid="content-modal-share"
                    onClick={() => void shareContentWorkspace()}
                  >
                    <ShareAltOutlined width={16} height={16} aria-hidden />
                  </OmaIconAction>
                  <OmaIconAction
                    type="button"
                    className="oma-plan-post__icon-btn"
                    aria-label={t('content.feedback')}
                    data-active={detailSidePanel === 'feedback' ? 'true' : 'false'}
                    data-testid="content-modal-feedback"
                    badge={prodComments.length > 0 ? prodComments.length : undefined}
                    onClick={() =>
                      setDetailSidePanel((p) => (p === 'feedback' ? 'none' : 'feedback'))
                    }
                  >
                    <MessageOutlined width={16} height={16} aria-hidden />
                  </OmaIconAction>
                  <button
                    type="button"
                    className="oma-plan-post__analytics-btn"
                    aria-label={t('content.analytics.title')}
                    aria-pressed={detailSidePanel === 'analytics'}
                    data-active={detailSidePanel === 'analytics' ? 'true' : 'false'}
                    data-testid="content-modal-analytics"
                    onClick={() =>
                      setDetailSidePanel((p) => (p === 'analytics' ? 'none' : 'analytics'))
                    }
                  >
                    <BarChartOutlined width={16} height={16} aria-hidden />
                    <span>{t('content.analytics.title')}</span>
                  </button>
                  <OmaIconAction
                    type="button"
                    className="oma-plan-post__icon-btn"
                    aria-label={t('nav.activity')}
                    data-active={detailSidePanel === 'activity' ? 'true' : 'false'}
                    data-testid="content-modal-activity"
                    onClick={() =>
                      setDetailSidePanel((p) => (p === 'activity' ? 'none' : 'activity'))
                    }
                  >
                    <HistoryOutlined width={16} height={16} aria-hidden />
                  </OmaIconAction>
                  <OmaIconAction
                    type="button"
                    className="oma-plan-post__icon-btn"
                    aria-label={clientVisibilityMenuLabel}
                    onClick={() => {
                      if (selectedId) void toggleHideFromClients(selectedId);
                    }}
                  >
                    <EyeInvisibleOutlined width={16} height={16} aria-hidden />
                  </OmaIconAction>
                  <OmaIconAction
                    type="button"
                    className="oma-plan-post__icon-btn oma-plan-post__icon-btn--danger"
                    aria-label={t('wsPanel.delete')}
                    onClick={() => {
                      if (selectedId) setArchiveConfirmId(selectedId);
                    }}
                  >
                    <DeleteOutlined width={16} height={16} aria-hidden />
                  </OmaIconAction>
                  <OmaIconAction
                    ref={detailMoreBtnRef}
                    type="button"
                    className="oma-plan-post__icon-btn oma-plan-post__more-btn"
                    aria-label={t('content.more_actions')}
                    aria-haspopup="menu"
                    data-active={detailMoreOpen ? 'true' : 'false'}
                    data-testid="content-modal-more"
                    onClick={() => setDetailMoreOpen((v) => !v)}
                  >
                    <MoreOutlined width={16} height={16} aria-hidden />
                  </OmaIconAction>
                  <FloatingOverlay
                    open={detailMoreOpen}
                    anchorRef={detailMoreBtnRef}
                    onClose={() => setDetailMoreOpen(false)}
                    className="oma-plan-post__more-menu"
                    role="menu"
                    width={260}
                    align="end"
                  >
                    <ul
                      className="oma-plan-post__more-menu-list"
                      role="menu"
                      onClick={() => setDetailMoreOpen(false)}
                    >
                      {/* Mobile: the secondary top-bar actions collapse into this menu. */}
                      <li className="oma-plan-post__more-mobile">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void shareContentWorkspace()}
                        >
                          <ShareAltOutlined /> {t('content.share')}
                        </button>
                      </li>
                      <li className="oma-plan-post__more-mobile">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() =>
                            setDetailSidePanel((p) => (p === 'activity' ? 'none' : 'activity'))
                          }
                        >
                          <HistoryOutlined /> {t('nav.activity')}
                        </button>
                      </li>
                      <li className="oma-plan-post__more-mobile">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (selectedId) void toggleHideFromClients(selectedId);
                          }}
                        >
                          <EyeInvisibleOutlined /> {clientVisibilityMenuLabel}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => setDetailSidePanel('analytics')}
                        >
                          <BarChartOutlined /> {t('content.analytics.title')}
                        </button>
                      </li>
                      <li className="oma-plan-post__more-section" aria-hidden>
                        {isAr ? 'إجراءات المنشور' : 'Post actions'}
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (selectedId) {
                              void duplicateContent(selectedId).then((apiRow) => {
                                const row = toContentRow(apiRow);
                                setRows((prev) => [row, ...prev]);
                                toast.push(t('content.post_duplicated'), 'success');
                                openItem(row);
                              });
                            }
                          }}
                        >
                          <FileTextOutlined /> {isAr ? 'إعادة نشر' : 'Repost'}
                        </button>
                      </li>
                      {caps.capabilities.includes('ads.manage') ||
                      caps.capabilities.includes('tenant.manage') ? (
                        <li>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="promote-post-menu"
                            onClick={() => {
                              if (!selected) return;
                              const params = new URLSearchParams({
                                create: '1',
                                brand_id: selected.brandId,
                                content_item_id: selected.id,
                                title: pickCopy(selected.title, locale),
                              });
                              router.push(`/app/ads?${params.toString()}`);
                            }}
                          >
                            <MegaphoneOutlined /> {t('ads.promote')}
                          </button>
                        </li>
                      ) : null}
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void runLifecycle('request-approval', selectedId)}
                        >
                          <FlagOutlined /> {t('demo.content.requestApproval')}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void runLifecycle('request-changes', selectedId)}
                        >
                          <EditOutlined /> {t('strategy.review.requestChanges')}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void runLifecycle('reject', selectedId)}
                        >
                          <CloseOutlined /> {t('strategy.review.reject')}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={Boolean(publishAccountBlocker)}
                          data-testid="publish-now-menu"
                          title={publishBlockedTitle ?? undefined}
                          onClick={() => {
                            if (!selectedId) return;
                            void publishContentNow(selectedId)
                              .then((res) => {
                                setRows((prev) =>
                                  prev.map((r) =>
                                    r.id === selectedId ? toContentRow(res.data) : r,
                                  ),
                                );
                                toast.push(
                                  isAr
                                    ? 'تمت إضافة المنشور إلى قائمة النشر'
                                    : 'Post queued for publishing',
                                  'success',
                                );
                              })
                              .catch((e) =>
                                toast.push(contentApiError(e, t('errors.http')), 'danger'),
                              );
                          }}
                        >
                          <CheckOutlined />{' '}
                          {t('content.publish_post_now') || (isAr ? 'نشر الآن' : 'Publish now')}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (!selectedId) return;
                            const extra = selected as ContentRowExtra;
                            const pageId = extra.socialPageIds?.[0] || extra.socialPageId;
                            if (!pageId) {
                              toast.push(
                                isAr ? 'لا توجد قناة لفصلها' : 'No channel to detach',
                                'danger',
                              );
                              return;
                            }
                            void detachContentChannel(selectedId, pageId)
                              .then((res) => {
                                const row = toContentRow(res.data);
                                setRows((prev) => [row, ...prev]);
                                toast.push(isAr ? 'تم فصل القناة' : 'Channel detached', 'success');
                                openItem(row);
                              })
                              .catch((e) =>
                                toast.push(contentApiError(e, t('errors.http')), 'danger'),
                              );
                          }}
                        >
                          <EditOutlined /> {isAr ? 'فصل عن المجموعة' : 'Detach from group'}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (!selectedId) return;
                            const first =
                              allBrands.find((b) => b.id !== selected.brandId) ||
                              allBrands[0] ||
                              brands[0] ||
                              null;
                            setCopyToBrandId(first?.id || null);
                            setCopyToOpen(true);
                            setDetailMoreOpen(false);
                            if (first?.id) {
                              setCopyToLoading(true);
                              void brandSettingsApi
                                .social(first.id)
                                .then((r) =>
                                  setCopyToPages(
                                    r.data.pages.filter((pg) => pg.status !== 'DISCONNECTED'),
                                  ),
                                )
                                .catch(() => setCopyToPages([]))
                                .finally(() => setCopyToLoading(false));
                            } else {
                              setCopyToPages([]);
                            }
                          }}
                        >
                          <CopyOutlined />{' '}
                          {t('content.copy_to') || (isAr ? 'نسخ إلى…' : 'Copy to…')}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (!selectedId) return;
                            setAudienceDraft((selected as ContentRowExtra).preferredAudience || '');
                            setAudienceOpen(true);
                            setDetailMoreOpen(false);
                          }}
                        >
                          <UserOutlined /> {isAr ? 'الجمهور المفضل' : 'Preferred audience'}
                        </button>
                      </li>
                      <li className="oma-plan-post__more-section" aria-hidden>
                        {isAr ? 'إجراءات المجموعة' : 'Group actions'}
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (!selectedId) return;
                            void ungroupContent(selectedId)
                              .then((rows) => {
                                const mapped = rows.map((r) => toContentRow(r));
                                setRows((prev) => {
                                  const ids = new Set(mapped.map((r) => r.id));
                                  return [...mapped, ...prev.filter((r) => !ids.has(r.id))];
                                });
                                toast.push(
                                  isAr ? 'تم فك تجميع المنشورات' : 'Posts ungrouped',
                                  'success',
                                );
                              })
                              .catch((e) =>
                                toast.push(contentApiError(e, t('errors.http')), 'danger'),
                              );
                          }}
                        >
                          <FlagOutlined /> {isAr ? 'فك تجميع المنشورات' : 'Ungroup posts'}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (selectedId) void toggleHideFromClients(selectedId);
                          }}
                        >
                          <EyeInvisibleOutlined /> {clientVisibilityMenuLabel}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (selectedId) void saveAsTemplate(selectedId);
                            setDetailMoreOpen(false);
                          }}
                        >
                          <FileTextOutlined /> {t('content.save_as_template')}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (selectedId) setArchiveConfirmId(selectedId);
                            setDetailMoreOpen(false);
                          }}
                        >
                          <DeleteOutlined /> {t('content.archive_post')}
                        </button>
                      </li>
                      <li>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            if (selectedId) {
                              void convertContentToOps(selectedId).then((ids) => {
                                if (ids?.requestId) {
                                  window.location.href = `/app/requests/${ids.requestId}`;
                                }
                              });
                            }
                            setDetailMoreOpen(false);
                          }}
                        >
                          <FlagOutlined /> {t('content.convert_to_request_task_deliverable')}
                        </button>
                      </li>
                    </ul>
                  </FloatingOverlay>
                  <OmaIconAction
                    type="button"
                    className="oma-plan-post__icon-btn oma-plan-post__close"
                    onClick={requestCloseDrawer}
                    aria-label={t('brand.evidence.close')}
                    data-testid="content-modal-close"
                  >
                    <CloseOutlined width={16} height={16} aria-hidden />
                  </OmaIconAction>
                </div>
              </header>

              <div className="oma-plan-post__body">
                <div className="oma-plan-post__canvas">
                  <div className="oma-plan-post__preview-toggle">
                    <button
                      type="button"
                      data-active={detailPreviewMode === 'desktop' ? 'true' : 'false'}
                      onClick={() => setDetailPreviewMode('desktop')}
                      aria-label={t('content.desktop')}
                    >
                      <DesktopOutlined />
                    </button>
                    <button
                      type="button"
                      data-active={detailPreviewMode === 'mobile' ? 'true' : 'false'}
                      onClick={() => setDetailPreviewMode('mobile')}
                      aria-label={t('content.mobile')}
                    >
                      <MobileOutlined />
                    </button>
                    <button
                      type="button"
                      data-active={detailPreviewMode === 'edit' ? 'true' : 'false'}
                      onClick={() => setDetailPreviewMode('edit')}
                      aria-label={t('views.edit_post')}
                      data-tooltip={t('views.edit_post')}
                      data-testid="content-modal-edit"
                    >
                      <EditOutlined />
                    </button>
                  </div>

                  {(selected as ContentRowExtra).pillarKey ||
                  (selected as ContentRowExtra).targetKeyword ? (
                    <p className="oma-muted" data-testid="content-strategy-context">
                      {t('content.strategyContext')}
                      {(selected as ContentRowExtra).pillarKey
                        ? ` · ${t('content.strategyPillar')}: ${
                            pillarChipText((selected as ContentRowExtra).pillarName, locale) ??
                            (selected as ContentRowExtra).pillarKey
                          }`
                        : ''}
                      {(selected as ContentRowExtra).targetKeyword
                        ? ` · ${t('content.strategyKeyword')}: ${(selected as ContentRowExtra).targetKeyword}`
                        : ''}
                    </p>
                  ) : null}
                  {mayCreate && selected.status !== 'PUBLISHED_DEMO' ? (
                    <SlotPostGenerator
                      key={selected.id}
                      contentId={selected.id}
                      contentType={selected.contentType}
                      channel={selected.channel}
                      locale={locale}
                      brandName={brandName(selected.brandId)}
                      pillarName={pillarChipText((selected as ContentRowExtra).pillarName, locale)}
                      onApply={applyGeneratedPost}
                    />
                  ) : null}
                  {mayCreate &&
                  selected.status === 'DRAFT' &&
                  !(selected as ContentRowExtra).variantGroupId ? (
                    <AbTestLauncher
                      key={'ab-' + selected.id}
                      contentId={selected.id}
                      channel={selected.channel}
                      onCreated={() => void load()}
                    />
                  ) : null}
                  {detailPreviewMode !== 'edit' ? (
                    <div
                      className="oma-pv-modal-stage"
                      data-mode={detailPreviewMode}
                      data-testid="content-detail-preview"
                    >
                      {(() => {
                        const activeCh = (
                          previewChannel ||
                          selected.channel.split(',')[0]?.trim() ||
                          'instagram'
                        ).trim();
                        const chLower = activeCh.toLowerCase();
                        const extra = selected as ContentRowExtra;
                        const targetList = extra.publishTargets ?? [];
                        const matchingTarget = targetList.find((pt) => {
                          const net = String(pt.network ?? '').toLowerCase();
                          const urlNet = String(pt.externalPostUrl ?? '').toLowerCase();
                          if (net) {
                            return (
                              net === chLower ||
                              chLower.includes(net) ||
                              net.includes(chLower) ||
                              (chLower.includes('facebook') && net.includes('facebook')) ||
                              (chLower.includes('instagram') && net.includes('instagram')) ||
                              (chLower.includes('tiktok') && net.includes('tiktok')) ||
                              (chLower.includes('linkedin') && net.includes('linkedin')) ||
                              ((chLower === 'x' || chLower.includes('twitter')) && net === 'x')
                            );
                          }
                          if (urlNet) {
                            return (
                              (chLower.includes('facebook') && urlNet.includes('facebook.com')) ||
                              (chLower.includes('instagram') && urlNet.includes('instagram.com')) ||
                              (chLower.includes('tiktok') && urlNet.includes('tiktok.com')) ||
                              (chLower.includes('linkedin') && urlNet.includes('linkedin.com')) ||
                              ((chLower === 'x' || chLower.includes('twitter')) &&
                                (urlNet.includes('x.com') || urlNet.includes('twitter.com'))) ||
                              (chLower.includes('youtube') && urlNet.includes('youtube.com'))
                            );
                          }
                          return false;
                        });
                        const resolvedTargetUrl = matchingTarget
                          ? resolveDirectPostPermalink(matchingTarget.externalPostUrl, {
                              externalPostId: matchingTarget.externalPostId,
                              network: matchingTarget.network ?? chLower,
                              contentType: selected.contentType,
                            })
                          : null;
                        const primaryUrlMatchesActiveChannel = (() => {
                          const u = String(extra.externalPostUrl ?? '').toLowerCase();
                          if (!u) return false;
                          if (chLower.includes('facebook')) return u.includes('facebook.com');
                          if (chLower.includes('instagram')) return u.includes('instagram.com');
                          if (chLower.includes('tiktok')) return u.includes('tiktok.com');
                          if (chLower.includes('linkedin')) return u.includes('linkedin.com');
                          if (chLower === 'x' || chLower.includes('twitter'))
                            return u.includes('x.com') || u.includes('twitter.com');
                          if (chLower.includes('youtube')) return u.includes('youtube.com');
                          return true;
                        })();
                        const rawExternalUrl =
                          resolvedTargetUrl ||
                          (primaryUrlMatchesActiveChannel ? extra.externalPostUrl : null) ||
                          null;
                        const openPlatformUrl = () => {
                          if (rawExternalUrl) {
                            window.open(rawExternalUrl, '_blank', 'noopener,noreferrer');
                            return;
                          }
                          const slug = encodeURIComponent(selected.id.slice(-8));
                          const fallback = chLower.includes('facebook')
                            ? `https://www.facebook.com/posts/${slug}`
                            : chLower.includes('youtube')
                              ? `https://www.youtube.com/watch?v=${slug}`
                              : chLower === 'x' || chLower.includes('twitter')
                                ? `https://x.com/i/web/status/${slug}`
                                : chLower.includes('linkedin')
                                  ? `https://www.linkedin.com/feed/update/urn:li:share:${slug}/`
                                  : chLower.includes('tiktok')
                                    ? `https://www.tiktok.com/@oma/video/${slug}`
                                    : `https://www.instagram.com/p/${slug}/`;
                          window.open(fallback, '_blank', 'noopener,noreferrer');
                        };
                        const pubIso =
                          extra.publishedAt || selected.scheduledAt || selected.plannedAt;
                        const daysAgo = pubIso
                          ? Math.max(
                              1,
                              Math.round(
                                Math.abs(Date.now() - new Date(pubIso).getTime()) / (24 * 3600_000),
                              ),
                            )
                          : 7;

                        return (
                          <div className="oma-pv-modal-approval oma-pv-modal-status-stack">
                            <div className="oma-pv-modal-status-row">
                              <span className="oma-pv-modal-approval__label">
                                {approvalDisplay(selected, modalApproverNames()) === 'approved-by'
                                  ? t('views.approved_by').replace(
                                      '{name}',
                                      modalApproverNames().join(', '),
                                    )
                                  : approvalDisplay(selected, modalApproverNames()) === 'approved'
                                    ? t('demo.content.approval.approved')
                                    : t('content.not_approved_yet')}
                              </span>
                              {modalApproval ? (
                                <ApprovalButton a={modalApproval} />
                              ) : (
                                <span
                                  className="oma-pv-modal-status-circle oma-pv-modal-status-circle--approval"
                                  aria-hidden="true"
                                >
                                  ✓
                                </span>
                              )}
                            </div>

                            <div className="oma-pv-modal-status-row">
                              <span className="oma-pv-modal-approval__label">
                                {extra.publishedAt || selected.status === 'PUBLISHED_DEMO'
                                  ? isAr
                                    ? `تم نشر المجموعة قبل ${daysAgo} أيام`
                                    : `Group has been published ${daysAgo} days ago`
                                  : selected.scheduledAt
                                    ? isAr
                                      ? `مجدولة للنشر`
                                      : `Group is scheduled`
                                    : t('content.post_is_not_published_yet')}
                              </span>
                              <button
                                type="button"
                                className="oma-pv-modal-status-circle oma-pv-modal-status-circle--net oma-fp__net"
                                data-channel={chLower}
                                onClick={openPlatformUrl}
                                title={isAr ? 'افتح المنشور على المنصة' : 'Open post on platform'}
                                aria-label={
                                  isAr ? 'افتح المنشور على المنصة' : 'Open post on platform'
                                }
                                data-testid="content-preview-open-platform"
                              >
                                <NetworkIcon channel={activeCh} size={16} />
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                      {selected.approvalState !== 'APPROVED' ||
                      !(selected as ContentRowExtra).previewAsset ? (
                        <div className="oma-pv-req" role="status">
                          <strong>
                            {isAr
                              ? 'أكمل الإجراءات التالية للنشر أو جدولة هذه المجموعة'
                              : 'Complete the following actions to publish or schedule this group'}
                          </strong>
                          <ul>
                            {selected.approvalState !== 'APPROVED' ? (
                              <li>
                                {isAr
                                  ? 'الموافقة مطلوبة قبل النشر'
                                  : 'Approval is required before publishing'}
                              </li>
                            ) : null}
                            {!(selected as ContentRowExtra).previewAsset &&
                            ['REEL', 'STORY', 'VIDEO', 'CAROUSEL'].includes(
                              selected.contentType,
                            ) ? (
                              <li>
                                {isAr
                                  ? 'يجب أن يحتوي المنشور على ملف وسائط واحد على الأقل'
                                  : 'Post should have at least 1 media file'}
                              </li>
                            ) : null}
                            {String(previewChannel || selected.channel)
                              .toLowerCase()
                              .includes('tiktok') ? (
                              <li>
                                {isAr
                                  ? 'تيك توك: قد يتطلب التطبيق على الجوال'
                                  : 'TikTok: Mobile app required'}
                              </li>
                            ) : null}
                          </ul>
                        </div>
                      ) : null}
                      <div className="oma-pv-modal-post">
                        {renderPostPreview(
                          {
                            ...selected,
                            channel: previewChannel || selected.channel,
                            caption: { en: draft.caption, ar: draft.caption },
                            title: editTitle ? { en: editTitle, ar: editTitle } : selected.title,
                          },
                          'detail',
                          false,
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="oma-plan-post__editor">
                      <div className="oma-plan-post__status-col">
                        <div className="oma-plan-post__status-item">
                          {modalApproval ? <ApprovalButton a={modalApproval} /> : null}
                          <span className="oma-plan-post__status-label">
                            {approvalDisplay(selected, modalApproverNames()) === 'approved-by'
                              ? t('views.approved_by').replace(
                                  '{name}',
                                  modalApproverNames().join(', '),
                                )
                              : approvalDisplay(selected, modalApproverNames()) === 'approved'
                                ? t('demo.content.approval.approved')
                                : t('content.not_approved_yet')}
                          </span>
                        </div>
                        <div className="oma-plan-post__status-item">
                          <button
                            type="button"
                            className="oma-plan-post__status-btn"
                            data-tooltip={t('content.post_is_not_published_yet')}
                            onClick={() => setPublishTipOpen((v) => !v)}
                          >
                            <EditOutlined />
                          </button>
                          {publishTipOpen ? (
                            <div className="oma-plan-post__tip-card oma-plan-post__tip-card--sm">
                              {t('content.post_is_not_published_yet')}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="oma-plan-post__fields">
                        <div className="oma-plan-post__meta-line">
                          <span className="oma-plan-post__page">
                            {selected.channel || 'Osama page'}
                          </span>
                          <span className="oma-plan-post__dot">·</span>
                          <button type="button" className="oma-plan-post__date-btn">
                            <span className="oma-ltr">
                              {selected.scheduledAt
                                ? selected.scheduledAt.slice(0, 16).replace('T', ', ')
                                : draft.scheduledAt
                                  ? draft.scheduledAt.slice(0, 16).replace('T', ', ')
                                  : '—'}
                            </span>
                            <DownOutlined />
                          </button>
                        </div>
                        <input
                          className="oma-plan-post__title-input"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder={t('demo.create.title')}
                          data-testid="demo-content-detail-title"
                        />
                        <textarea
                          className="oma-plan-post__body-input"
                          value={draft.caption}
                          onChange={(e) => setDraft((d) => ({ ...d, caption: e.target.value }))}
                          placeholder={t('content.type_to_add_headlines_media')}
                          rows={8}
                          data-testid="demo-content-caption"
                        />
                        <div className="oma-plan-post__count">
                          {draft.caption.length} {t('content.characters')} ·{' '}
                          {draft.caption.trim() ? draft.caption.trim().split(/\s+/).length : 0}{' '}
                          {t('content.word')}
                          {draft.caption.trim().split(/\s+/).filter(Boolean).length === 1
                            ? ''
                            : draft.caption.trim()
                              ? 's'
                              : ''}
                        </div>
                        <div className="oma-compose-channel-field">
                          <span className="oma-compose-field-label">
                            {t('demo.filter.channel')}
                          </span>
                          <ChannelChoiceCards
                            brandId={selected.brandId}
                            value={draft.channel}
                            multiple
                            variant="strip"
                            onChange={(channel) => setDraft((d) => ({ ...d, channel }))}
                            onSelectPages={(socialPageIds) =>
                              setDraft((d) => ({ ...d, socialPageIds }))
                            }
                            locale={locale}
                            testId="demo-content-detail-channels"
                          />
                        </div>
                        <RedditTargetOptions
                          contentId={selectedId}
                          brandId={selected.brandId}
                          socialPageIds={draft.socialPageIds}
                          caption={draft.caption}
                          hasImage={Boolean(
                            (selected as ContentRowExtra).previewAsset ||
                            ((selected as { mediaAssetIds?: string[] }).mediaAssetIds ?? []).length,
                          )}
                        />
                        {(() => {
                          const extra = selected as ContentRowExtra;
                          const targets = extra.publishTargets ?? [];
                          const status = buildPublishStatusView(
                            {
                              scheduleState: selected.scheduleState,
                              scheduledAt: selected.scheduledAt,
                              plannedAt: selected.plannedAt,
                              publishState: extra.publishState,
                              publishRollupState: extra.publishRollupState,
                              publishError: extra.publishError,
                              workerPickedAt: extra.workerPickedAt,
                              publishSkipReason: extra.publishSkipReason,
                              nextPublishAt: extra.nextPublishAt,
                              publishedAt: extra.publishedAt,
                              externalPostUrl: extra.externalPostUrl,
                              socialPageId: extra.socialPageId,
                              socialPageIds: extra.socialPageIds,
                            },
                            isAr ? 'ar' : 'en',
                          );
                          if (!status && !targets.length) return null;
                          return (
                            <div className="oma-stack" data-testid="demo-content-publish-status">
                              {status ? (
                                <>
                                  <p data-testid="demo-content-publish-state">
                                    {t(status.stateLabelKey)}
                                  </p>
                                  {status?.staleQueued ? (
                                    <p
                                      role="status"
                                      data-testid="demo-content-queued-stale"
                                      className="oma-muted"
                                    >
                                      {t('demo.schedule.queuedStaleHint')}
                                    </p>
                                  ) : null}
                                  <ol
                                    className="oma-readiness-list"
                                    data-testid="demo-content-publish-timeline"
                                  >
                                    {status.steps.map((step) => (
                                      <li
                                        key={step.key}
                                        data-ok={step.done ? 'true' : 'false'}
                                        data-current={step.current ? 'true' : 'false'}
                                      >
                                        {step.done ? '✓' : step.current ? '●' : '○'}{' '}
                                        {t(`demo.schedule.timeline.${step.key}`)}
                                      </li>
                                    ))}
                                  </ol>
                                </>
                              ) : null}
                              {targets.length ? (
                                <>
                                  <p className="oma-muted">{t('demo.schedule.publishStatus')}</p>
                                  <PublishTargetsPanel targets={targets} locale={locale} />
                                </>
                              ) : null}
                            </div>
                          );
                        })()}
                        <div className="oma-plan-post__save-row">
                          <span className="oma-plan-post__save-state" data-state={saveState}>
                            {saveState === 'saved'
                              ? t('demo.content.saved')
                              : saveState === 'saving'
                                ? t('demo.content.saving')
                                : saveState === 'error'
                                  ? saveError
                                  : dirty
                                    ? t('content.unsaved_changes')
                                    : null}
                          </span>
                          {dirty ? (
                            <Button
                              type="primary"
                              loading={saving}
                              onClick={() => void saveItem()}
                              data-testid="demo-content-save"
                            >
                              {t('content.save_draft')}
                            </Button>
                          ) : null}
                          <span
                            className="oma-plan-post__approval-meta"
                            data-testid="content-approval-meta"
                          >
                            {approvalProgressLabel(selected, policyFor(selected), isAr) ? (
                              <span data-testid="content-approval-progress">
                                {approvalProgressLabel(selected, policyFor(selected), isAr)}
                              </span>
                            ) : null}
                            {scheduleBlockedHint(
                              scheduleBlockReason(selected, policyFor(selected)),
                              isAr,
                            ) ? (
                              <span data-testid="content-schedule-blocked">
                                {scheduleBlockedHint(
                                  scheduleBlockReason(selected, policyFor(selected)),
                                  isAr,
                                )}
                              </span>
                            ) : null}
                            <span data-testid="content-publishing-not-connected">
                              {t('content.scheduled_inside_oma_only_external')}
                            </span>
                          </span>
                          <ApprovalWorkflowPanel
                            row={selected as ContentRowExtra}
                            onUpdated={(apiRow) => {
                              const updated = toContentRow(apiRow);
                              setRows((prev) =>
                                prev.map((r) => (r.id === updated.id ? updated : r)),
                              );
                              if (selectedId === updated.id) {
                                const next = draftFromItem(updated, locale);
                                setDraft(next);
                                setBaseline(next);
                              }
                              setDetailRev((n) => n + 1);
                            }}
                          />
                          <DatePicker
                            placeholder={t('demo.content.publish.PLANNED_DATE')}
                            showTime={{ format: t('content.hhmm') }}
                            format="MMM DD, HH:mm"
                            value={draft.scheduledAt ? dayjs(draft.scheduledAt) : null}
                            onChange={(value) => {
                              const next = value ? value.format('YYYY-MM-DDTHH:mm') : '';
                              setDraft((current) => ({ ...current, scheduledAt: next }));
                            }}
                            aria-label={t('demo.content.publish.PLANNED_DATE')}
                          />
                          <BestTimeSuggestions
                            compact
                            socialPageIds={draft.socialPageIds}
                            brandId={selected.brandId}
                            date={draft.scheduledAt || undefined}
                            onPick={(value) =>
                              setDraft((current) => ({ ...current, scheduledAt: value }))
                            }
                          />
                          <Button
                            type="default"
                            disabled={saving || !canScheduleItem(selected, policyFor(selected))}
                            title={
                              scheduleBlockedHint(
                                scheduleBlockReason(selected, policyFor(selected)),
                                isAr,
                              ) ?? undefined
                            }
                            onClick={() => void runLifecycle('schedule', selectedId)}
                            data-testid="demo-content-schedule"
                          >
                            {t('demo.content.schedule')}
                          </Button>
                          <Button
                            type="default"
                            disabled={saving || !canScheduleItem(selected, policyFor(selected))}
                            data-testid="demo-content-enqueue"
                            onClick={() => {
                              if (!selectedId) return;
                              void (async () => {
                                setSaving(true);
                                try {
                                  const draftIds = draft.socialPageIds ?? [];
                                  if (draftIds.length) {
                                    await setContentPublishTarget(selectedId, null, draftIds);
                                  }
                                  const apiRow = await enqueueContent(selectedId);
                                  const updated = toContentRow(apiRow);
                                  setRows((prev) =>
                                    prev.map((r) => (r.id === updated.id ? updated : r)),
                                  );
                                  toast.push(
                                    t('content.bestTime.enqueued').replace(
                                      '{time}',
                                      updated.scheduledAt || '',
                                    ),
                                    'success',
                                  );
                                  void load();
                                } catch (err) {
                                  toast.push(
                                    contentApiError(err, t('content.bestTime.enqueueFailed')),
                                    'danger',
                                  );
                                } finally {
                                  setSaving(false);
                                }
                              })();
                            }}
                          >
                            {t('content.bestTime.enqueue')}
                          </Button>
                          {selected.scheduleState === 'SCHEDULED' ? (
                            <Button
                              type="default"
                              disabled={saving}
                              onClick={() => void runLifecycle('unschedule', selectedId)}
                              data-testid="demo-content-unschedule"
                            >
                              {t('demo.content.unschedule')}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {detailSidePanel !== 'none' ? (
                  <aside className="oma-plan-post__side" data-testid="demo-content-side-panel">
                    <header className="oma-plan-post__side-head">
                      <strong>
                        {detailSidePanel === 'activity'
                          ? t('nav.activity')
                          : detailSidePanel === 'analytics'
                            ? t('content.analytics.title')
                            : t('content.feedback')}
                      </strong>
                      <button
                        type="button"
                        className="oma-plan-post__icon-btn"
                        onClick={() => setDetailSidePanel('none')}
                        aria-label={t('brand.evidence.close')}
                      >
                        <CloseOutlined />
                      </button>
                    </header>

                    {detailSidePanel === 'analytics' && selectedId ? (
                      <PostAnalyticsPanel
                        contentId={selectedId}
                        brandId={selected.brandId}
                        detailRev={detailRev}
                      />
                    ) : detailSidePanel === 'activity' ? (
                      <div className="oma-plan-post__activity">
                        <div className="oma-plan-post__workflow-chip" style={{ marginBottom: 12 }}>
                          <strong>{t('demo.settings.section.workflow')}</strong>
                          <span>
                            {workflowLabel(
                              {
                                status: selected.status,
                                approvalState: selected.approvalState,
                                scheduleState: selected.scheduleState,
                              },
                              isAr,
                            )}
                          </span>
                          <span className="oma-muted">
                            {selected.approverApproved}/{selected.approverRequired}{' '}
                            {t('content.approvals')}
                          </span>
                        </div>
                        {approvalEvents.length === 0 ? (
                          <p className="oma-muted">{t('content.no_approval_events_yet')}</p>
                        ) : (
                          approvalEvents.map((ev) => (
                            <div key={ev.id} className="oma-plan-post__activity-row">
                              <span className="oma-plan-post__avatar">{ev.action.slice(0, 1)}</span>
                              <div>
                                <p>
                                  <strong>{ev.action}</strong>
                                  {ev.note
                                    ? ` — ${isAr ? ev.note.ar || ev.note.en : ev.note.en || ev.note.ar}`
                                    : ''}
                                </p>
                                <span className="oma-plan-post__activity-meta">
                                  <span className="oma-ltr">
                                    {ev.at.slice(0, 19).replace('T', ' ')}
                                  </span>
                                </span>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    ) : (
                      <div className="oma-plan-post__feedback">
                        <div className="oma-plan-post__feedback-tabs">
                          <button
                            type="button"
                            data-active={feedbackTab === 'comments' ? 'true' : 'false'}
                            onClick={() => setFeedbackTab('comments')}
                          >
                            {t('demo.content.comments')}
                          </button>
                          <button
                            type="button"
                            data-active={feedbackTab === 'suggestions' ? 'true' : 'false'}
                            onClick={() => setFeedbackTab('suggestions')}
                          >
                            {t('content.suggestions')}
                          </button>
                        </div>
                        {feedbackTab === 'comments' ? (
                          <div className="oma-plan-post__comments">
                            <div className="oma-plan-post__comment-box oma-fb-composer">
                              <div className="oma-plan-post__comment-input-row">
                                <span className="oma-plan-post__avatar">U</span>
                                <textarea
                                  className="oma-plan-post__comment-input"
                                  rows={feedbackInternal || feedbackReplyTo ? 3 : 2}
                                  value={commentDraft}
                                  placeholder={
                                    feedbackReplyTo
                                      ? isAr
                                        ? 'رد داخلي…'
                                        : 'Internal reply…'
                                      : t('content.say_something')
                                  }
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    setCommentDraft(v);
                                    if (!mayComment) {
                                      setMentionOpen(false);
                                      return;
                                    }
                                    const at = v.lastIndexOf('@');
                                    if (at >= 0 && (at === 0 || /\s/.test(v[at - 1] || ' '))) {
                                      const q = v.slice(at + 1);
                                      if (!q.includes(' ') && !q.includes('\n')) {
                                        setMentionQuery(q);
                                        setMentionOpen(true);
                                        return;
                                      }
                                    }
                                    setMentionOpen(false);
                                    setMentionQuery('');
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape' && mentionOpen) {
                                      e.preventDefault();
                                      setMentionOpen(false);
                                      return;
                                    }
                                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                      e.preventDefault();
                                      (
                                        e.currentTarget
                                          .closest('.oma-plan-post__comment-box')
                                          ?.querySelector(
                                            '.oma-plan-post__comment-send',
                                          ) as HTMLButtonElement | null
                                      )?.click();
                                    }
                                  }}
                                />
                                {mentionOpen ? (
                                  <div
                                    className="oma-fb-mentions"
                                    role="listbox"
                                    data-testid="feedback-mentions"
                                  >
                                    {members
                                      .filter((m) => m.user?.id)
                                      .filter((m) => {
                                        const q = mentionQuery.trim().toLowerCase();
                                        if (!q) return true;
                                        const hay =
                                          `${m.user?.name || ''} ${m.user?.email || ''}`.toLowerCase();
                                        return hay.includes(q);
                                      })
                                      .slice(0, 8)
                                      .map((m) => {
                                        const label = m.user?.name || m.user?.email || '';
                                        const handle =
                                          (m.user?.name || m.user?.email || 'user')
                                            .trim()
                                            .split(/\s+/)[0]
                                            ?.replace(/[^\w\u0600-\u06FF.-]/g, '') || 'user';
                                        return (
                                          <button
                                            key={m.id}
                                            type="button"
                                            role="option"
                                            className="oma-fb-mentions__item"
                                            onClick={() => {
                                              const at = commentDraft.lastIndexOf('@');
                                              const next =
                                                at >= 0
                                                  ? `${commentDraft.slice(0, at)}@${handle} `
                                                  : `${commentDraft}@${handle} `;
                                              setCommentDraft(next);
                                              setMentionOpen(false);
                                              setMentionQuery('');
                                            }}
                                          >
                                            <span className="oma-plan-post__avatar" aria-hidden>
                                              {memberInitials(m.user?.id)}
                                            </span>
                                            <span>
                                              <strong>{label}</strong>
                                              <span className="oma-muted oma-ltr"> @{handle}</span>
                                            </span>
                                          </button>
                                        );
                                      })}
                                    {!members.some((m) => m.user?.id) ? (
                                      <p className="oma-muted" style={{ margin: 8 }}>
                                        {isAr ? 'لا أعضاء في مساحة العمل' : 'No workspace members'}
                                      </p>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                              <div className="oma-fb-composer__tools">
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={feedbackInternal}
                                    onChange={(e) => setFeedbackInternal(e.target.checked)}
                                  />
                                  {isAr ? 'داخلي' : 'Internal'}
                                </label>
                                <button
                                  type="button"
                                  className="oma-fb-tool"
                                  data-testid="content-preview-mention"
                                  title={
                                    mayComment
                                      ? isAr
                                        ? 'منشن'
                                        : 'Mention'
                                      : t('errors.permission')
                                  }
                                  aria-label={isAr ? 'منشن' : 'Mention'}
                                  disabled={!mayComment}
                                  onClick={() => {
                                    if (!mayComment) return;
                                    setCommentDraft((d) => {
                                      const base =
                                        d.endsWith('@') || d.endsWith('@ ')
                                          ? d
                                          : `${d}${d && !/\s$/.test(d) ? ' ' : ''}@`;
                                      return base;
                                    });
                                    setMentionQuery('');
                                    setMentionOpen(true);
                                  }}
                                >
                                  <svg
                                    viewBox="0 0 24 24"
                                    width="16"
                                    height="16"
                                    aria-hidden="true"
                                  >
                                    <circle
                                      cx="12"
                                      cy="12"
                                      r="4"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.8"
                                    />
                                    <path
                                      d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.8"
                                      strokeLinecap="round"
                                    />
                                  </svg>
                                </button>
                                <ContentEmojiPicker
                                  ariaLabel={isAr ? 'إيموجي' : 'Emoji'}
                                  testId="content-feedback-emoji"
                                  disabled={!mayComment}
                                  onPick={(emo) => setCommentDraft((d) => `${d}${emo}`)}
                                />
                                <button
                                  type="button"
                                  className="oma-fb-tool"
                                  data-testid="content-preview-media"
                                  title={
                                    mayComment && mayCreate
                                      ? t('media.add')
                                      : t('errors.permission')
                                  }
                                  aria-label={t('media.add')}
                                  disabled={!mayComment || !mayCreate}
                                  onClick={() => {
                                    if (!mayComment || !mayCreate) return;
                                    setFeedbackAttachOpen(true);
                                  }}
                                >
                                  <svg
                                    viewBox="0 0 24 24"
                                    width="16"
                                    height="16"
                                    aria-hidden="true"
                                  >
                                    <rect
                                      x="3.5"
                                      y="5"
                                      width="17"
                                      height="14"
                                      rx="2"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.8"
                                    />
                                    <circle cx="9" cy="10" r="1.4" fill="currentColor" />
                                    <path
                                      d="m4 16 4.2-3.4a1 1 0 0 1 1.3 0L14 16l1.6-1.3a1 1 0 0 1 1.3 0L20 16.5"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.8"
                                      strokeLinecap="round"
                                    />
                                  </svg>
                                  {feedbackAttachmentIds.length ? (
                                    <span className="oma-fb-tool__count">
                                      {feedbackAttachmentIds.length}
                                    </span>
                                  ) : null}
                                </button>
                                {feedbackReplyTo ? (
                                  <button type="button" onClick={() => setFeedbackReplyTo(null)}>
                                    {t('common.cancel')}
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  className="oma-plan-post__comment-send"
                                  disabled={!mayComment || !commentDraft.trim() || !selectedId}
                                  onClick={() => {
                                    void (async () => {
                                      if (!selectedId || !commentDraft.trim()) return;
                                      try {
                                        if (editingCommentId) {
                                          const c = await updateContentComment(
                                            selectedId,
                                            editingCommentId,
                                            {
                                              en: commentDraft.trim(),
                                              ar: commentDraft.trim(),
                                            },
                                          );
                                          setProdComments((prev) =>
                                            prev.map((row) => (row.id === c.id ? c : row)),
                                          );
                                          setEditingCommentId(null);
                                        } else {
                                          const c = await addContentComment(
                                            selectedId,
                                            {
                                              en: commentDraft.trim(),
                                              ar: commentDraft.trim(),
                                            },
                                            {
                                              internal: feedbackInternal,
                                              parentId: feedbackReplyTo,
                                              attachmentMediaIds: feedbackAttachmentIds,
                                            },
                                          );
                                          setProdComments((prev) => [...prev, c]);
                                          setFeedbackAttachmentIds([]);
                                        }
                                        setCommentDraft('');
                                        setFeedbackReplyTo(null);
                                        toast.push(t('demo.tasks.commentAdded'), 'success');
                                      } catch (err) {
                                        toast.push(
                                          contentApiError(err, t('errors.http')),
                                          'danger',
                                        );
                                      }
                                    })();
                                  }}
                                >
                                  {t('content.send') || (isAr ? 'نشر' : 'Post')}
                                </button>
                              </div>
                            </div>
                            {prodComments.length === 0 ? (
                              <div className="oma-plan-post__empty">
                                <strong>{t('content.no_comments_yet')}</strong>
                                <p>{t('content.start_the_conversation_by_leaving')}</p>
                              </div>
                            ) : (
                              <div className="oma-comment-thread">
                                {prodComments.map((c) => (
                                  <article
                                    key={c.id}
                                    className="oma-comment oma-fb-comment"
                                    data-internal={c.internal ? 'true' : 'false'}
                                    data-resolved={c.resolved_at ? 'true' : 'false'}
                                    style={c.parent_id ? { marginInlineStart: 18 } : undefined}
                                  >
                                    <span className="oma-plan-post__avatar">
                                      {memberInitials(c.author_user_id)}
                                    </span>
                                    <div className="oma-comment__body">
                                      <div className="oma-comment-meta">
                                        <strong>{memberName(c.author_user_id)}</strong>
                                        <span className="oma-ltr">
                                          {formatCommentTime(c.at, locale, calendarTz)}
                                        </span>
                                        {c.internal ? (
                                          <span className="oma-muted">
                                            {isAr ? 'داخلي' : 'Internal'}
                                          </span>
                                        ) : null}
                                      </div>
                                      <p className="oma-comment-body">
                                        {isAr ? c.body.ar || c.body.en : c.body.en || c.body.ar}
                                      </p>
                                      {c.attachment_media_ids && c.attachment_media_ids.length ? (
                                        <div
                                          className="oma-fb-attach"
                                          data-testid="feedback-attachments"
                                        >
                                          {c.attachment_media_ids.map((id) => (
                                            <a
                                              key={id}
                                              className="oma-fb-attach__thumb"
                                              href={`/api/v1/media/${id}/view`}
                                              target="_blank"
                                              rel="noreferrer"
                                              title={isAr ? 'مرفق' : 'Attachment'}
                                            >
                                              <img
                                                loading="lazy"
                                                decoding="async"
                                                src={`/api/v1/media/${id}/view`}
                                                alt=""
                                              />
                                            </a>
                                          ))}
                                        </div>
                                      ) : null}
                                      {c.reactions && Object.keys(c.reactions).length ? (
                                        <div className="oma-fb-reactions">
                                          {Object.entries(c.reactions).map(([emoji, users]) => (
                                            <span key={emoji} className="oma-ltr">
                                              {emoji} {users.length}
                                            </span>
                                          ))}
                                        </div>
                                      ) : null}
                                      <div className="oma-fb-comment__actions">
                                        <ContentEmojiPicker
                                          ariaLabel={isAr ? 'تفاعل' : 'React'}
                                          testId={`content-comment-react-${c.id}`}
                                          onPick={(emo) => {
                                            if (!selectedId) return;
                                            void reactContentComment(selectedId, c.id, emo)
                                              .then((updated) =>
                                                setProdComments((prev) =>
                                                  prev.map((row) =>
                                                    row.id === updated.id ? updated : row,
                                                  ),
                                                ),
                                              )
                                              .catch((err) =>
                                                toast.push(
                                                  contentApiError(err, t('errors.http')),
                                                  'danger',
                                                ),
                                              );
                                          }}
                                        />
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (!selectedId) return;
                                            void reactContentComment(selectedId, c.id, '👍')
                                              .then((updated) =>
                                                setProdComments((prev) =>
                                                  prev.map((row) =>
                                                    row.id === updated.id ? updated : row,
                                                  ),
                                                ),
                                              )
                                              .catch((err) =>
                                                toast.push(
                                                  contentApiError(err, t('errors.http')),
                                                  'danger',
                                                ),
                                              );
                                          }}
                                        >
                                          👍
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (!selectedId) return;
                                            void resolveContentComment(
                                              selectedId,
                                              c.id,
                                              !c.resolved_at,
                                            )
                                              .then((updated) =>
                                                setProdComments((prev) =>
                                                  prev.map((row) =>
                                                    row.id === updated.id ? updated : row,
                                                  ),
                                                ),
                                              )
                                              .catch((err) =>
                                                toast.push(
                                                  contentApiError(err, t('errors.http')),
                                                  'danger',
                                                ),
                                              );
                                          }}
                                        >
                                          {c.resolved_at
                                            ? t('comments.reopen')
                                            : t('comments.resolve')}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setFeedbackReplyTo(c.id);
                                            setFeedbackInternal(true);
                                          }}
                                        >
                                          {isAr ? 'رد' : 'Reply'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setEditingCommentId(c.id);
                                            setCommentDraft(
                                              isAr
                                                ? c.body.ar || c.body.en
                                                : c.body.en || c.body.ar,
                                            );
                                          }}
                                        >
                                          {isAr ? 'تعديل' : 'Edit'}
                                        </button>
                                        <button
                                          type="button"
                                          className="oma-comment-delete"
                                          onClick={() => {
                                            if (!selectedId) return;
                                            void deleteContentComment(selectedId, c.id)
                                              .then(() => {
                                                setProdComments((prev) =>
                                                  prev.filter((row) => row.id !== c.id),
                                                );
                                              })
                                              .catch((err) => {
                                                toast.push(
                                                  contentApiError(err, t('errors.http')),
                                                  'danger',
                                                );
                                              });
                                          }}
                                        >
                                          {t('wsPanel.delete')}
                                        </button>
                                      </div>
                                    </div>
                                  </article>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="oma-plan-post__empty">
                            <strong>{t('content.no_suggestions_yet')}</strong>
                            <p>{t('content.select_some_text_to_suggest')}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </aside>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </Dialog>

      {/* Overflow day popover — grid of calendar post cards */}
      <Dialog
        open={Boolean(overflowDay)}
        title={
          overflowDay ? `${t('demo.content.openDay')} · ${overflowDay}` : t('demo.content.openDay')
        }
        onClose={() => setOverflowDay(null)}
        size="lg"
        className="oma-cal-overflow-dialog"
      >
        <div className="oma-cal-overflow-grid" data-testid="demo-day-overflow-grid">
          {overflowItems.map((item) => (
            <SurfaceButton
              key={item.id}
              data-status={item.status}
              data-testid={`demo-cal-item-${item.id}`}
              onClick={() => {
                openItem(item);
                setOverflowDay(null);
              }}
              className="oma-cal-item oma-cal-overflow-card"
            >
              {renderCalendarCard(item)}
            </SurfaceButton>
          ))}
        </div>
      </Dialog>

      {/* Filter side panel */}
      {filterSheet ? (
        <>
          <button
            type="button"
            className="oma-filter-backdrop"
            aria-label={t('content.close_filters')}
            onClick={() => setFilterSheet(false)}
          />
          <aside
            className="oma-filter-sidepanel oma-plx-content-filter-drawer"
            data-testid="demo-content-filter-sheet"
            role="dialog"
            aria-label={t('content.filter_sort')}
          >
            <header className="oma-filter-sidepanel__head">
              <strong>{t('content.filter_sort')}</strong>
              <button
                type="button"
                className="oma-filter-sidepanel__close"
                onClick={() => setFilterSheet(false)}
                aria-label={t('brand.evidence.close')}
              >
                <CloseOutlined />
              </button>
            </header>
            <div className="oma-filter-sidepanel__body">
              <p className="oma-content-filter-eyebrow">{t('content.sort_by')}</p>
              <button
                type="button"
                className="oma-plx-content-filter-sort-row"
                onClick={() => toggleFilterSection('sort')}
              >
                <ArrowsUpDownOutlined />
                <span>{contentSortLabel}</span>
              </button>
              {filterSection === 'sort' ? (
                <div className="oma-filter-accordion__body oma-plx-content-filter-sort-menu">
                  {(
                    [
                      {
                        key: 'date' as const,
                        label: t('content.sort_last_created'),
                        dir: 'desc' as const,
                      },
                      {
                        key: 'date' as const,
                        label: t('content.sort_oldest_created'),
                        dir: 'asc' as const,
                      },
                      {
                        key: 'updated' as const,
                        label: t('content.last_updated'),
                        dir: 'desc' as const,
                      },
                      { key: 'title' as const, label: t('demo.create.title'), dir: 'asc' as const },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={`${opt.key}-${opt.dir}`}
                      type="button"
                      className="oma-filter-check oma-plx-content-filter-sort-opt"
                      data-active={sortKey === opt.key && sortDir === opt.dir ? 'true' : 'false'}
                      onClick={() => {
                        setSortKey(opt.key);
                        setSortDir(opt.dir);
                        setFilterSection(null);
                      }}
                    >
                      <CheckOutlined />
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="oma-plx-content-filter-match">
                <p className="oma-plx-content-filter-match__line">
                  {t('content.filter_match_prefix')}{' '}
                  <span className="oma-plx-content-filter-match__mode">
                    {t('content.filter_match_all')}
                  </span>
                </p>
                {!hideArchivedInView ? (
                  <div className="oma-plx-content-filter-archived">
                    <InboxOutlined />
                    <span>{t('content.archived_posts_shown')}</span>
                    <button
                      type="button"
                      aria-label={t('wsPanel.delete')}
                      onClick={() => setHideArchivedInView(true)}
                    >
                      <CloseOutlined />
                    </button>
                  </div>
                ) : null}
                <button type="button" className="oma-plx-content-filter-save-view">
                  + {t('content.save_custom_view')}
                </button>
              </div>
              <p className="oma-content-filter-eyebrow">{t('content.filter_by')}</p>
              <div
                className="oma-filter-accordion-list oma-plx-deliv-filter-accordion-list"
                data-testid="demo-content-filter-sheet-fields"
              >
                {advancedFilterFields}
              </div>
              {filterSection === 'search' ? (
                <div className="oma-plx-content-filter-search oma-filter-accordion__body">
                  {searchField}
                </div>
              ) : null}
              <div className="oma-plx-content-filter-drawer__links">
                <button
                  type="button"
                  className="oma-plx-content-filter-drawer__link"
                  onClick={() => toggleFilterSection('search')}
                >
                  <SearchOutlined />
                  <span>{t('content.search_in_posts')}</span>
                </button>
                <button
                  type="button"
                  className="oma-plx-content-filter-drawer__link"
                  data-active={hideTeamOnlyPosts ? 'true' : 'false'}
                  onClick={() => {
                    setHideTeamOnlyPosts((on) => {
                      const next = !on;
                      try {
                        window.localStorage.setItem(
                          'oma-content-hide-team-posts',
                          next ? '1' : '0',
                        );
                      } catch {
                        /* ignore */
                      }
                      return next;
                    });
                  }}
                >
                  <EyeInvisibleOutlined />
                  <span>{t('content.hide_team_only_posts')}</span>
                </button>
              </div>
            </div>
            <footer className="oma-filter-sidepanel__foot oma-plx-content-filter-drawer__foot">
              <Button
                type="default"
                onClick={() => {
                  setFilters(EMPTY_CONTENT_FILTERS);
                  setHideArchivedInView(false);
                }}
                data-testid="demo-content-filter-clear"
              >
                {t('demo.content.clearFilters')}
              </Button>
              <Button
                type="primary"
                onClick={() => setFilterSheet(false)}
                data-testid="demo-content-filter-apply"
              >
                {t('demo.filters.apply')}
              </Button>
            </footer>
          </aside>
        </>
      ) : null}

      {copyToOpen ? (
        <div className="oma-plx-overlay" role="presentation" onClick={() => setCopyToOpen(false)}>
          <div
            className="oma-plx-popover"
            role="dialog"
            aria-label={isAr ? 'نسخ إلى' : 'Copy to'}
            data-testid="copy-to-popover"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="oma-plx-popover__head">
              <strong>{isAr ? 'نسخ إلى…' : 'Copy to…'}</strong>
              <button
                type="button"
                aria-label={t('common.close') || 'Close'}
                onClick={() => setCopyToOpen(false)}
              >
                ×
              </button>
            </header>
            <label className="oma-plx-popover__field">
              <span>{isAr ? 'العلامة التجارية' : 'Brand'}</span>
              <OmaSelect
                value={copyToBrandId || ''}
                testId="copy-to-brand"
                searchPlaceholder={t('brand.list.searchLabel')}
                notFoundContent={t('brand.list.noResults')}
                onChange={(id) => {
                  setCopyToBrandId(id || null);
                  setCopyToPages([]);
                  if (!id) return;
                  setCopyToLoading(true);
                  void brandSettingsApi
                    .social(id)
                    .then((r) =>
                      setCopyToPages(r.data.pages.filter((pg) => pg.status !== 'DISCONNECTED')),
                    )
                    .catch(() => setCopyToPages([]))
                    .finally(() => setCopyToLoading(false));
                }}
                options={(allBrands.length ? allBrands : brands).map((b) => ({
                  value: b.id,
                  label: pickCopy(b.name, locale) || '—',
                }))}
              />
            </label>
            <div className="oma-plx-popover__list">
              <p className="oma-muted">
                {isAr ? 'اختر قناة (اختياري)' : 'Choose a channel (optional)'}
              </p>
              {copyToLoading ? (
                <p className="oma-muted">{isAr ? 'جارٍ التحميل…' : 'Loading…'}</p>
              ) : null}
              <button
                type="button"
                className="oma-plx-popover__row"
                onClick={() => {
                  if (!selectedId || !copyToBrandId) return;
                  void copyContentTo(selectedId, { brandId: copyToBrandId })
                    .then((apiRow) => {
                      const row = toContentRow(apiRow);
                      setRows((prev) => [row, ...prev]);
                      setCopyToOpen(false);
                      toast.push(isAr ? 'تم النسخ' : 'Copied', 'success');
                      openItem(row);
                    })
                    .catch((e) => toast.push(contentApiError(e, t('errors.http')), 'danger'));
                }}
              >
                <strong>{isAr ? 'بدون قناة' : 'Brand only'}</strong>
              </button>
              {copyToPages.map((pg) => (
                <button
                  key={pg.id}
                  type="button"
                  className="oma-plx-popover__row"
                  onClick={() => {
                    if (!selectedId || !copyToBrandId) return;
                    void copyContentTo(selectedId, {
                      brandId: copyToBrandId,
                      socialPageId: pg.id,
                    })
                      .then((apiRow) => {
                        const row = toContentRow(apiRow);
                        setRows((prev) => [row, ...prev]);
                        setCopyToOpen(false);
                        toast.push(isAr ? 'تم النسخ' : 'Copied', 'success');
                        openItem(row);
                      })
                      .catch((e) => toast.push(contentApiError(e, t('errors.http')), 'danger'));
                  }}
                >
                  <span className="oma-channel-accounts__av" aria-hidden>
                    {pg.avatar_url ? (
                      <img loading="lazy" decoding="async" src={pg.avatar_url} alt="" />
                    ) : (
                      <span>{(pg.name || '?').slice(0, 1).toUpperCase()}</span>
                    )}
                  </span>
                  <span>
                    <strong>{pg.name}</strong>
                    <span className="oma-muted oma-ltr">
                      {' '}
                      {pg.external_id ? `@${pg.external_id}` : pg.network}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {audienceOpen ? (
        <div className="oma-plx-overlay" role="presentation" onClick={() => setAudienceOpen(false)}>
          <div
            className="oma-plx-popover"
            role="dialog"
            aria-label={isAr ? 'الجمهور المفضل' : 'Preferred audience'}
            data-testid="preferred-audience-popover"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="oma-plx-popover__head">
              <strong>{isAr ? 'الجمهور المفضل' : 'Preferred audience'}</strong>
              <button
                type="button"
                aria-label={t('common.close') || 'Close'}
                onClick={() => setAudienceOpen(false)}
              >
                ×
              </button>
            </header>
            <div className="oma-plx-popover__list">
              {(isAr
                ? [
                    ['', 'افتراضي / عام'],
                    ['followers', 'المتابعون'],
                    ['public', 'عام'],
                    ['custom', 'مخصص…'],
                  ]
                : [
                    ['', 'Default / Public'],
                    ['followers', 'Followers'],
                    ['public', 'Public'],
                    ['custom', 'Custom…'],
                  ]
              ).map(([value, label]) => (
                <button
                  key={label}
                  type="button"
                  className="oma-plx-popover__row"
                  data-active={
                    (value === 'custom'
                      ? audienceDraft && !['followers', 'public', ''].includes(audienceDraft)
                      : audienceDraft === value) ||
                    (!audienceDraft && value === '')
                      ? 'true'
                      : 'false'
                  }
                  onClick={() => {
                    if (value === 'custom') {
                      setAudienceDraft((d) => (d && !['followers', 'public'].includes(d) ? d : ''));
                      return;
                    }
                    if (!selectedId) return;
                    void setPreferredAudience(selectedId, value || null)
                      .then((apiRow) => {
                        setRows((prev) =>
                          prev.map((r) => (r.id === selectedId ? toContentRow(apiRow) : r)),
                        );
                        setAudienceOpen(false);
                        toast.push(
                          isAr ? 'تم حفظ الجمهور المفضل' : 'Preferred audience saved',
                          'success',
                        );
                      })
                      .catch((e) => toast.push(contentApiError(e, t('errors.http')), 'danger'));
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="oma-plx-popover__field">
              <span>{isAr ? 'قيمة مخصصة' : 'Custom value'}</span>
              <input
                value={
                  audienceDraft && !['followers', 'public'].includes(audienceDraft)
                    ? audienceDraft
                    : ''
                }
                placeholder={isAr ? 'مثلاً: منطقة الخليج' : 'e.g. GCC region'}
                onChange={(e) => setAudienceDraft(e.target.value)}
              />
            </label>
            <div className="oma-plx-popover__foot">
              <button type="button" onClick={() => setAudienceOpen(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="oma-plx-popover__primary"
                onClick={() => {
                  if (!selectedId) return;
                  const custom =
                    audienceDraft && !['followers', 'public'].includes(audienceDraft)
                      ? audienceDraft.trim()
                      : audienceDraft.trim();
                  void setPreferredAudience(selectedId, custom || null)
                    .then((apiRow) => {
                      setRows((prev) =>
                        prev.map((r) => (r.id === selectedId ? toContentRow(apiRow) : r)),
                      );
                      setAudienceOpen(false);
                      toast.push(
                        isAr ? 'تم حفظ الجمهور المفضل' : 'Preferred audience saved',
                        'success',
                      );
                    })
                    .catch((e) => toast.push(contentApiError(e, t('errors.http')), 'danger'));
                }}
              >
                {isAr ? 'حفظ' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <input
        ref={feedFileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          const id = feedAttachId;
          const brandId = rows.find((r) => r.id === id)?.brandId || brands[0]?.id;
          e.target.value = '';
          if (!file || !id || !brandId) return;
          void mediaApi
            .upload(brandId, 'posts', file)
            .then((asset) => attachFeedMedia(id, asset))
            .catch((err) => toast.push(contentApiError(err, t('errors.http')), 'danger'));
        }}
      />
      <MediaPickerDialog
        open={feedLibraryOpen}
        brandId={rows.find((r) => r.id === feedAttachId)?.brandId || brands[0]?.id || null}
        kind="posts"
        t={t}
        locale={locale}
        canConnect={canManageWorkspace}
        onClose={() => setFeedLibraryOpen(false)}
        onPick={(asset) => {
          if (feedAttachId) void attachFeedMedia(feedAttachId, asset);
          setFeedLibraryOpen(false);
        }}
      />

      <MediaPickerDialog
        open={feedbackAttachOpen}
        brandId={selected?.brandId || brands[0]?.id || null}
        kind="posts"
        t={t}
        locale={locale}
        canConnect={canManageWorkspace}
        onClose={() => setFeedbackAttachOpen(false)}
        onPick={(asset) => {
          setFeedbackAttachmentIds((ids) => (ids.includes(asset.id) ? ids : [...ids, asset.id]));
          setFeedbackAttachOpen(false);
          toast.push(isAr ? 'تم إرفاق الوسائط بالتعليق' : 'Attachment added to comment', 'success');
        }}
      />

      {/* Approval selection bar */}
      {selectedIds.length > 0 ? (
        <div className="oma-plan-selbar" data-testid="demo-content-approval-bar">
          <div className="oma-plan-selbar__top">
            <button
              type="button"
              className="oma-plan-selbar__close"
              onClick={clearSelection}
              aria-label={t('brand.evidence.close')}
            >
              <CloseOutlined />
            </button>
            <span className="oma-plan-selbar__badge">{selectedIds.length}</span>
            <span className="oma-plan-selbar__label">
              {selectedIds.length === 1 ? t('content.post_selected') : t('content.posts_selected')}
            </span>
            <button
              type="button"
              className="oma-plan-selbar__link"
              onClick={() => setSelectedIds(sorted.map((r) => r.id))}
            >
              {t('content.select_all')}
            </button>
          </div>
          <div className="oma-plan-selbar__actions">
            <button
              type="button"
              className="oma-plan-selbar__btn"
              disabled={saving}
              onClick={() => void runLifecycle('request-approval', selectedId)}
            >
              <CheckOutlined /> {t('demo.deliverable.approve')}
            </button>
            <button
              type="button"
              className="oma-plan-selbar__btn"
              disabled={saving || selectedIds.length === 0}
              onClick={() => void sendForApproval()}
            >
              <FlagOutlined /> {t('demo.content.requestApproval')}
            </button>
            <button type="button" className="oma-plan-selbar__btn" onClick={() => undefined}>
              <CopyOutlined /> {t('content.copy_to')}
            </button>
            <button type="button" className="oma-plan-selbar__icon" onClick={() => undefined}>
              <InboxOutlined />
            </button>
            <button type="button" className="oma-plan-selbar__icon" onClick={clearSelection}>
              <DeleteOutlined />
            </button>
          </div>
        </div>
      ) : null}

      {/* Floating card hover menu (portal) */}
      <CardFloatingMenu
        open={!!cardMenuId && !!menuPos}
        pos={menuPos}
        item={rows.find((r) => r.id === cardMenuId) || null}
        itemId={cardMenuId}
        policy={policyFor(rows.find((r) => r.id === cardMenuId) || null)}
        locale={locale}
        variant={menuVariant}
        canEdit={mayComment}
        campaigns={(() => {
          const row = rows.find((r) => r.id === cardMenuId);
          return campaigns
            .filter((c) => !row || !c.brandId || c.brandId === row.brandId)
            .map((c) => ({ id: c.id, name: pickCopy(c.name, locale) }));
        })()}
        onAction={handleCardMenuAction}
        onClose={() => {
          setCardMenuId(null);
          setMenuPos(null);
        }}
        onHoverKeep={keepCardMenu}
        onHoverLeave={cancelCardMenu}
      />

      <PlanableComposeCard
        onOpenLabels={() => {
          setLabelTarget('compose');
          const campaign = campaigns.find((c) => c.id === createForm.campaignId);
          const bid = campaign?.brandId || brands[0]?.id;
          if (bid) {
            void listBrandLabels(bid)
              .then((labs) => setBrandLabels(labs as typeof brandLabels))
              .catch(() => setBrandLabels([]));
          }
        }}
        onOpenTemplates={() => {
          const bid = brands[0]?.id;
          if (bid) {
            void listBrandTemplates(bid)
              .then((tpls) => setBrandTemplates(tpls as typeof brandTemplates))
              .catch(() => setBrandTemplates([]));
          } else {
            setBrandTemplates([]);
          }
        }}
        labels={brandLabels}
        templates={brandTemplates}
        onToggleLabel={toggleWorkspaceLabel}
        onCreateLabel={(name, color) => {
          const brandId =
            createForm.brandId ||
            campaigns.find((c) => c.id === createForm.campaignId)?.brandId ||
            brands[0]?.id;
          if (!brandId) return;
          void createBrandLabel(brandId, { en: name, ar: name }, color)
            .then((lab) => {
              setBrandLabels((prev) => [...prev, lab as (typeof brandLabels)[0]]);
              toggleWorkspaceLabel(lab.name?.en || name);
            })
            .catch((err) => toast.push(contentApiError(err, t('errors.http')), 'danger'));
        }}
        onApplyTemplate={(tpl) => {
          const caption = isAr
            ? tpl.caption?.ar || tpl.caption?.en || tpl.title?.ar || tpl.title?.en || ''
            : tpl.caption?.en || tpl.caption?.ar || tpl.title?.en || tpl.title?.ar || '';
          setCreateForm((f) => ({
            ...f,
            title: templateTitle(tpl, isAr),
            caption,
            channel: tpl.channel || f.channel,
            contentType: tpl.content_type || f.contentType,
            labels: tpl.labels?.length ? tpl.labels : f.labels,
          }));
        }}
        onCreateTemplate={() => {
          const brandId =
            createForm.brandId ||
            campaigns.find((c) => c.id === createForm.campaignId)?.brandId ||
            brands[0]?.id;
          if (!brandId) {
            toast.push(t('content.select_a_brand'), 'danger');
            return;
          }
          const name =
            createForm.title.trim() ||
            createForm.caption.trim().slice(0, 48) ||
            (isAr ? 'قالب جديد' : 'New template');
          void createBrandTemplate(brandId, {
            name,
            title: createForm.title.trim() || name,
            caption: createForm.caption.trim(),
            contentType: createForm.contentType,
            channel: createForm.channel,
            labels: createForm.labels,
          })
            .then((row) => {
              const tpl = row as BrandTemplateCard;
              if (tpl?.id) {
                setBrandTemplates((prev) => [tpl, ...prev.filter((item) => item.id !== tpl.id)]);
              }
              toast.push(t('content.saved_as_template'), 'success');
            })
            .catch((err) => toast.push(contentApiError(err, t('errors.http')), 'danger'));
        }}
        brandName={pickCopy(brands[0]?.name, locale)}
        onGenerateAi={async (kind) => {
          return proposeContentText({
            kind,
            locale,
            brandName: pickCopy(brands[0]?.name, locale),
            channel: createForm.channel,
            caption: createForm.caption,
            title: createForm.title,
            // No saved post yet: send the chosen format (the old code sent a brand id here).
            contentType: createForm.contentType,
            brandId:
              createForm.brandId ||
              campaigns.find((c) => c.id === createForm.campaignId)?.brandId ||
              brands[0]?.id,
          });
        }}
        open={createOpen}
        creating={creating}
        error={createError}
        form={createForm}
        campaigns={campaigns}
        locale={locale}
        brandId={
          createForm.brandId ||
          campaigns.find((c) => c.id === createForm.campaignId)?.brandId ||
          brands[0]?.id ||
          null
        }
        canConnectStorage={canManageWorkspace}
        scheduleTimezone={brandScheduleTimezone(
          createForm.brandId ||
            campaigns.find((c) => c.id === createForm.campaignId)?.brandId ||
            brands[0]?.id,
          brandRowsForTz,
        )}
        onChange={(patch) => setCreateForm((f) => ({ ...f, ...patch }))}
        onClose={() => setCreateOpen(false)}
        onSubmit={() => void submitCreate()}
        onEnqueue={() => void submitCreate('queue')}
      />

      <Dialog
        open={unsavedOpen}
        title={t('demo.create.cancel')}
        onClose={() => setUnsavedOpen(false)}
      >
        <p>{t('demo.content.unsaved')}</p>
        <div className="oma-chip-row">
          <Button type="default" onClick={() => setUnsavedOpen(false)}>
            {t('demo.create.cancel')}
          </Button>
          <Button type="primary" onClick={closeDrawer}>
            OK
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={labelPickerOpen}
        title={t('wsPanel.labels')}
        size="lg"
        className="oma-label-dialog"
        zIndex={1200}
        onClose={() => setLabelPickerOpen(false)}
      >
        <div className="oma-label-panel" data-testid="demo-content-labels">
          <p className="oma-label-panel__lead">
            {labelTarget === 'compose'
              ? t('content.choose_labels_for_this_draft')
              : t('content.labels_are_saved_on_the')}
          </p>
          <Input
            value={labelQuery}
            data-testid="demo-content-label-search"
            placeholder={t('content.search_labels')}
            onChange={(e) => setLabelQuery(e.target.value)}
          />
          <div className="oma-label-panel__list">
            {brandLabels.filter((lab) => {
              const q = labelQuery.trim().toLowerCase();
              if (!q) return true;
              return `${lab.name?.en ?? ''} ${lab.name?.ar ?? ''}`.toLowerCase().includes(q);
            }).length === 0 ? (
              <div className="oma-label-panel__empty">
                <TagOutlined />
                <strong>{t('content.no_labels_yet')}</strong>
                <span>{t('content.add_one_with_a_name')}</span>
              </div>
            ) : (
              brandLabels
                .filter((lab) => {
                  const q = labelQuery.trim().toLowerCase();
                  if (!q) return true;
                  return `${lab.name?.en ?? ''} ${lab.name?.ar ?? ''}`.toLowerCase().includes(q);
                })
                .map((lab) => {
                  const name = lab.name?.en || lab.id;
                  const shown = isAr
                    ? lab.name?.ar || lab.name?.en || lab.id
                    : lab.name?.en || lab.name?.ar || lab.id;
                  const on = activeLabelNames().includes(name);
                  return (
                    <button
                      key={lab.id}
                      type="button"
                      className="oma-label-card oma-plx-label-card"
                      data-selected={on ? 'true' : 'false'}
                      style={
                        {
                          '--oma-label-color': lab.color || '#1677ff',
                        } as CSSProperties
                      }
                      onClick={() => toggleWorkspaceLabel(name)}
                    >
                      <span className="oma-label-card__swatch" aria-hidden />
                      <span className="oma-label-card__name">{shown}</span>
                      <span className="oma-label-card__check">{on ? '✓' : ''}</span>
                    </button>
                  );
                })
            )}
          </div>
          <div className="oma-label-panel__create">
            <strong>{t('wsPanel.new_label')}</strong>
            <div className="oma-label-panel__create-row">
              <Input
                value={labelDraft}
                data-testid="demo-content-label-name"
                placeholder={t('content.label_name')}
                onChange={(e) => setLabelDraft(e.target.value)}
              />
              <Button
                type="primary"
                data-testid="demo-content-label-add"
                onClick={() => {
                  const brandId =
                    (labelTarget === 'compose' ? createForm.brandId : selected?.brandId) ||
                    brands[0]?.id;
                  if (!brandId || !labelDraft.trim()) return;
                  void createBrandLabel(
                    brandId,
                    { en: labelDraft.trim(), ar: labelDraft.trim() },
                    labelColor,
                  )
                    .then((lab) => {
                      setBrandLabels((prev) => [...prev, lab as (typeof brandLabels)[0]]);
                      setLabelDraft('');
                      toggleWorkspaceLabel(lab.name?.en || labelDraft.trim());
                    })
                    .catch((err) => toast.push(contentApiError(err, t('errors.http')), 'danger'));
                }}
              >
                {t('content.add')}
              </Button>
            </div>
            <div
              className="oma-label-panel__colors"
              role="listbox"
              aria-label={t('content.label_color')}
            >
              {LABEL_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className="oma-label-panel__color"
                  style={{ background: color }}
                  data-active={labelColor === color ? 'true' : 'false'}
                  aria-label={color}
                  onClick={() => setLabelColor(color)}
                />
              ))}
            </div>
          </div>
        </div>
      </Dialog>

      <Dialog
        zIndex={1200}
        open={templatePickerOpen}
        title={t('wsPanel.templates')}
        size="lg"
        className="oma-template-dialog"
        onClose={() => setTemplatePickerOpen(false)}
      >
        <div className="oma-template-panel" data-testid="demo-content-templates">
          <p className="oma-template-panel__lead">{t('content.use_a_template_to_create')}</p>
          {brandTemplates.length === 0 ? (
            <div className="oma-template-panel__empty">
              <FileTextOutlined />
              <strong>{t('content.no_workspace_templates_yet')}</strong>
              <span>{t('content.open_any_post_and_choose')}</span>
            </div>
          ) : (
            <div className="oma-template-panel__grid">
              {brandTemplates.map((tpl) => {
                const title = templateTitle(tpl, isAr);
                const caption = isAr
                  ? tpl.caption?.ar || tpl.caption?.en || tpl.title?.ar || tpl.title?.en
                  : tpl.caption?.en || tpl.caption?.ar || tpl.title?.en || tpl.title?.ar;
                return (
                  <article
                    key={tpl.id}
                    className="oma-template-card oma-plx-template-card"
                    data-testid={`demo-template-${tpl.id}`}
                  >
                    <div className="oma-template-card__media" aria-hidden>
                      {tpl.preview_asset_url ? (
                        <MediaSurface src={tpl.preview_asset_url} alt="" />
                      ) : (
                        <FileTextOutlined />
                      )}
                    </div>
                    <div className="oma-template-card__body">
                      <strong>{title}</strong>
                      <span className="oma-template-card__meta">
                        {tpl.channel || t('content.no_channel')}
                        {tpl.content_type ? ` · ${contentTypeLabel(tpl.content_type, locale)}` : ''}
                      </span>
                      {caption ? <p>{caption}</p> : null}
                      {tpl.labels && tpl.labels.length > 0 ? (
                        <div className="oma-template-card__labels">
                          {tpl.labels.slice(0, 3).map((lab) => (
                            <span key={lab}>{lab}</span>
                          ))}
                        </div>
                      ) : null}
                      <Button type="primary" onClick={() => void applyTemplate(tpl)}>
                        {t('content.use_template')}
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </Dialog>

      <ConfirmActionDialog
        open={Boolean(archiveConfirmId)}
        title={t('content.archive_post') || (isAr ? 'أرشفة المنشور' : 'Archive post')}
        description={
          isAr
            ? 'هل أنت متأكد من أرشفة هذا المنشور؟ سيُنقل إلى المؤرشفة ولن يُنشر.'
            : 'Are you sure you want to archive this post? It will be moved to archived and will not be published.'
        }
        confirmLabel={t('content.archive_post') || (isAr ? 'أرشفة المنشور' : 'Archive post')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        busy={saving}
        onConfirm={() => {
          const targetId = archiveConfirmId;
          setArchiveConfirmId(null);
          if (targetId) void runLifecycle('archive', targetId);
        }}
        onCancel={() => setArchiveConfirmId(null)}
        testId="confirm-archive-post-dialog"
      />
    </div>
  );
}
