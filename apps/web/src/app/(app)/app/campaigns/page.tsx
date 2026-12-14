'use client';
import { scopeBrands, useReloadOnBrandChange } from '../../../../lib/active-brand';
import { createPortal } from 'react-dom';
import { Button, DateField, Input, OmaSelect, SelectField, TextArea } from '@oma/ui/controls';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FilterOutlined,
  LayoutGridOutlined,
  TableGridOutlined,
  SearchOutlined,
  DownOutlined,
  UpOutlined,
  PlusOutlined,
  UnorderedListOutlined,
  CircleCheckSoftOutlined,
  ClockCircleOutlined,
  PlayCircleOutlined,
} from '../../../../components/ui/lucide-icons';
import { OmaIconAction } from '../../../../components/ui/oma-icon-action';
import type { DemoGraph } from '@oma/demo';
import { TrackPill } from '../../../../components/demo/track-pill';
import { EmptyState, ErrorState, DeniedState } from '../../../../components/ui/empty-state';
import { StatusChip } from '../../../../components/ui/status-chip';
import { useToast } from '../../../../components/ui/toast';
import { Dialog } from '../../../../components/ui/dialog';
import { ConfirmActionDialog } from '../../../../components/ui/confirm-action-dialog';
import { pickCopy } from '../../../../lib/demo/use-demo-api';
import {
  listBrandsProduction,
  listAllCampaigns,
  createCampaignProduction,
  updateCampaignProduction,
  archiveCampaignProduction,
  toCampaignRow,
  apiErrorMessage,
  isForbidden as isApiForbidden,
} from '../../../../lib/campaign-api';
import { listAllContent, toContentRow } from '../../../../lib/content-api';
import { addDays, todayKey } from '../../../../lib/calendar-today';
import {
  EMPTY_CAMPAIGN_FILTERS,
  activeFilterCount,
  campaignFilterChips,
  campaignNextAction,
  campaignReviewState,
  clearCampaignChip,
  filterCampaigns,
  groupCampaignsByStatus,
  strategyHref,
  type CampaignFilters,
  type CampaignRow,
  type ContentRow,
} from '../../../../lib/demo/stage3-campaigns';
import { statusLabel } from '../../../../lib/demo/stage3-labels';
import {
  readCampaignLayoutPref,
  writeCampaignLayoutPref,
  type CampaignLayout,
} from '../../../../lib/demo/demo-view-pref';
import { useLocale, useT } from '../../../../lib/use-locale';
import { getPreferences, updatePreferences } from '../../../../lib/account-api';
import { listWorkspaceMembers, type WorkspaceMember } from '../../../../lib/team-api';
import { listStrategiesForBrands } from '../../../../lib/strategy-api';

type Brand = DemoGraph['brands'][number];
type Strategy = DemoGraph['strategies'][number];
type CampaignTab = 'all' | 'active' | 'planning' | 'completed';

function memberDisplayName(m: WorkspaceMember): string | null {
  if (!m.user?.id) return null;
  const name = m.user.name?.trim();
  if (name) return name;
  const email = m.user.email?.split('@')[0]?.trim();
  return email || null;
}

function ownerLabelForUserId(
  ownerUserId: string | null | undefined,
  ownerByUserId: Map<string, string>,
  isAr: boolean,
): string {
  if (!ownerUserId) return '—';
  return ownerByUserId.get(ownerUserId) ?? (isAr ? 'عضو الفريق' : 'Team member');
}

export default function CampaignsPage() {
  const t = useT();
  const locale = useLocale();
  const isAr = locale.toLowerCase().startsWith('ar');
  const router = useRouter();
  const toast = useToast();
  const [rows, setRows] = useState<CampaignRow[]>([]);
  const [content, setContent] = useState<ContentRow[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [allBrands, setAllBrands] = useState<Brand[]>([]);
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [allStrategies, setAllStrategies] = useState<Strategy[]>([]);
  const [filters, setFilters] = useState<CampaignFilters>(EMPTY_CAMPAIGN_FILTERS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [layout, setLayout] = useState<CampaignLayout>('portfolio');
  const [campaignTab, setCampaignTab] = useState<CampaignTab>('all');
  const [menuId, setMenuId] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const campaignMenuRef = useRef<HTMLDivElement | null>(null);
  const loadSeqRef = useRef(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<string | null>(null);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [linkEditorOpen, setLinkEditorOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [filterSheet, setFilterSheet] = useState(false);
  const [filterSection, setFilterSection] = useState<string | null>('search');
  const [actionsHost, setActionsHost] = useState<HTMLElement | null>(null);
  const [tabsHost, setTabsHost] = useState<HTMLElement | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '',
    goal: '',
    brandId: '',
    strategyId: '',
    track: 'ORGANIC',
    owner: '',
    start: todayKey(),
    end: addDays(todayKey(), 41),
    channels: 'Instagram, LinkedIn',
    status: 'DRAFT',
    links: [] as string[],
  });

  useEffect(() => {
    setLayout(readCampaignLayoutPref());
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUnavailable(false);
    try {
      const allBrandRows = await listBrandsProduction();
      const brandRows = scopeBrands(allBrandRows);
      const brandIds = brandRows.map((b) => b.id);
      const allBrandIds = allBrandRows.map((b) => b.id);
      // Content (up to 200 rows/brand) only fills row thumbnails/counts: it must
      // not hold the campaigns list behind a skeleton. Load it in the background
      // and ignore the result if a newer load (brand switch) superseded this one.
      const seq = ++loadSeqRef.current;
      if (brandIds.length) {
        void listAllContent(brandIds)
          .catch(() => [])
          .then((items) => {
            if (loadSeqRef.current === seq) setContent(items.map((c) => toContentRow(c)));
          });
      } else {
        setContent([]);
      }
      const [campaigns, members, prefs, strategyRows] = await Promise.all([
        brandIds.length ? listAllCampaigns(brandIds) : Promise.resolve([]),
        listWorkspaceMembers().catch(() => [] as WorkspaceMember[]),
        getPreferences().catch(() => null),
        // Strategies for every brand: the create form can pick any workspace brand,
        // so its strategy options must follow that pick (rows/filter stay scoped).
        allBrandIds.length ? listStrategiesForBrands(allBrandIds) : Promise.resolve([]),
      ]);
      const ownerByUserId = new Map<string, string>();
      for (const m of members) {
        const label = memberDisplayName(m);
        if (m.user?.id && label) ownerByUserId.set(m.user.id, label);
      }
      const toBrand = (b: (typeof allBrandRows)[number]) =>
        ({
          id: b.id,
          name: { en: b.name, ar: b.name },
          state: b.status === 'ARCHIVED' ? ('draft' as const) : ('healthy' as const),
          profileStatus: b.status,
          strategyId: null,
        }) as Brand;
      setBrands(brandRows.map(toBrand));
      setAllBrands(allBrandRows.map(toBrand));
      setRows(
        campaigns.map((c) =>
          toCampaignRow(c, ownerLabelForUserId(c.owner_user_id, ownerByUserId, isAr)),
        ),
      );
      const mappedStrategies = strategyRows.map((s) => ({
        id: s.id,
        brandId: s.brandId,
        name: { en: s.name, ar: s.name },
        status: s.status,
        isCurrent: false,
      })) as Strategy[];
      setAllStrategies(mappedStrategies);
      setStrategies(mappedStrategies.filter((s) => brandIds.includes(s.brandId)));
      setFavoriteIds(Array.isArray(prefs?.campaignFavoriteIds) ? prefs.campaignFavoriteIds : []);
      setForm((f) => ({
        ...f,
        brandId: f.brandId || brandIds[0] || '',
        owner: f.owner || 'Owner',
      }));
    } catch (err) {
      if (isApiForbidden(err)) {
        setUnavailable(true);
        setError(
          isAr
            ? 'لا توجد صلاحية لعرض الحملات (campaign.read). أعد تشغيل seed أو امنح الصلاحية.'
            : 'Missing campaign.read capability. Re-run seed or grant the capability.',
        );
      } else {
        setError(apiErrorMessage(err, isAr ? 'تعذّر تحميل الحملات' : 'Failed to load campaigns'));
      }
      setRows([]);
      setBrands([]);
      setAllBrands([]);
      setStrategies([]);
      setAllStrategies([]);
    } finally {
      setLoading(false);
    }
  }, [isAr]);

  useEffect(() => {
    const actions = document.getElementById('oma-workspace-top-actions');
    const tabs = document.getElementById('oma-campaign-tabs-slot');
    setActionsHost(actions);
    setTabsHost(tabs);
  }, []);

  // Refresh when the active brand changes in the header switcher.
  useReloadOnBrandChange(load);

  useEffect(() => {
    void load();
  }, [load]);

  const brandName = useCallback(
    (brandId: string) => {
      const b = allBrands.find((x) => x.id === brandId) ?? brands.find((x) => x.id === brandId);
      return b ? pickCopy(b.name, locale) : '—';
    },
    [allBrands, brands, locale],
  );

  const strategyName = useCallback(
    (strategyId: string) => {
      if (!strategyId?.trim()) return '—';
      const s = strategies.find((x) => x.id === strategyId);
      return s ? pickCopy(s.name, locale) : '—';
    },
    [strategies, locale],
  );

  const menuCampaign = useMemo(
    () => (menuId ? (rows.find((r) => r.id === menuId) ?? null) : null),
    [menuId, rows],
  );

  useEffect(() => {
    if (!menuId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuId(null);
        setMenuPos(null);
      }
    };
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (campaignMenuRef.current?.contains(target)) return;
      setMenuId(null);
      setMenuPos(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [menuId]);

  async function toggleFavorite(campaignId: string) {
    const prev = favoriteIds;
    const next = prev.includes(campaignId)
      ? prev.filter((id) => id !== campaignId)
      : [...prev, campaignId];
    setFavoriteIds(next);
    try {
      await updatePreferences({ campaignFavoriteIds: next });
    } catch {
      setFavoriteIds(prev);
      toast.push(isAr ? 'تعذّر حفظ المفضلة' : 'Could not save favorite', 'danger');
    }
  }

  function openCampaignMenu(campaignId: string, anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    const menuWidth = 168;
    const pad = 8;
    let left = rect.right - menuWidth;
    if (left < pad) left = pad;
    if (left + menuWidth > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - menuWidth - pad);
    }
    const top = rect.bottom + 4;
    setMenuPos({ top, left });
    setMenuId(campaignId);
  }

  const filtered = useMemo(() => {
    const matchesFilters = filterCampaigns(rows, filters, locale);
    if (campaignTab === 'active') {
      return matchesFilters.filter((campaign) =>
        ['ACTIVE', 'NEEDS_ATTENTION', 'IN_REVIEW'].includes(campaign.status),
      );
    }
    if (campaignTab === 'planning') {
      return matchesFilters.filter((campaign) => ['DRAFT', 'UPCOMING'].includes(campaign.status));
    }
    if (campaignTab === 'completed') {
      return matchesFilters.filter((campaign) =>
        ['COMPLETED', 'ARCHIVED'].includes(campaign.status),
      );
    }
    return matchesFilters;
  }, [rows, filters, locale, campaignTab]);
  const groups = useMemo(() => groupCampaignsByStatus(filtered), [filtered]);
  const filterCount = activeFilterCount(filters);
  const chips = useMemo(
    () =>
      campaignFilterChips(filters, {
        brand: brandName,
        status: (id) => statusLabel(id, locale),
        track: (id) => (id === 'ORGANIC' ? t('demo.organic') : t('demo.paid')),
        strategy: strategyName,
      }),
    [filters, brandName, locale, strategyName, t],
  );
  const strategiesForBrand = useMemo(
    () => (form.brandId ? allStrategies.filter((s) => s.brandId === form.brandId) : allStrategies),
    [form.brandId, allStrategies],
  );

  const contentFor = (id: string) => content.filter((c) => c.campaignId === id);

  function setLayoutPref(next: CampaignLayout) {
    setLayout(next);
    writeCampaignLayoutPref(next);
  }

  async function submitCreate() {
    setCreateError(null);
    if (!form.name.trim() || !form.brandId || !form.start || !form.end) {
      setCreateError(t('demo.create.validation'));
      return;
    }
    setCreating(true);
    try {
      const strategy = allStrategies.find((s) => s.id === form.strategyId);
      const payload = {
        name: { en: form.name.trim(), ar: form.name.trim() },
        goal: form.goal.trim() ? { en: form.goal.trim(), ar: form.goal.trim() } : undefined,
        strategyId: form.strategyId,
        brandId: form.brandId || strategy?.brandId || '',
        track: form.track,
        owner: form.owner.trim(),
        timeline: { start: form.start, end: form.end },
        channels: form.channels
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean),
        status: form.status,
        links: form.links,
      };
      if (!payload.brandId) {
        setCreateError(isAr ? 'اختر البراند' : 'Select a brand');
        setCreating(false);
        return;
      }
      let saved: CampaignRow;
      if (editingId) {
        const updated = await updateCampaignProduction(editingId, {
          name: payload.name,
          description: payload.goal,
          track: payload.track,
          timelineStart: payload.timeline.start,
          timelineEnd: payload.timeline.end,
          links: payload.links,
          status: payload.status,
        });
        saved = toCampaignRow(updated);
      } else {
        const created = await createCampaignProduction({
          brandId: payload.brandId,
          name: payload.name,
          description: payload.goal,
          objective: payload.goal,
          channels: payload.channels,
          track: payload.track === 'PAID' ? 'PAID' : 'ORGANIC',
          timelineStart: payload.timeline.start,
          timelineEnd: payload.timeline.end,
          links: payload.links,
          status: payload.status,
        });
        saved = toCampaignRow(created);
      }
      toast.push(
        editingId
          ? isAr
            ? 'تم تحديث الحملة'
            : 'Campaign updated'
          : t('demo.create.successCampaign'),
        'success',
      );
      setCreateOpen(false);
      setEditingId(null);
      setForm((f) => ({ ...f, name: '', goal: '' }));
      await load();
      if (!editingId) router.push(`/app/campaigns/${saved.id}`);
    } catch (err) {
      const msg = apiErrorMessage(err, t('demo.create.validation'));
      setCreateError(msg);
      toast.push(msg, 'danger');
    } finally {
      setCreating(false);
    }
  }

  function openEdit(campaign: CampaignRow) {
    setEditingId(campaign.id);
    setMenuId(null);
    setMenuPos(null);
    setForm({
      name: pickCopy(campaign.name, locale),
      goal: pickCopy(campaign.objective, locale),
      brandId: campaign.brandId,
      strategyId: campaign.strategyId,
      track: campaign.track,
      owner: campaign.owner,
      start: campaign.timeline.start,
      end: campaign.timeline.end,
      channels: campaign.channels.join(', '),
      status: campaign.status,
      links: campaign.links ?? [],
    });
    setCreateError(null);
    setCreateOpen(true);
  }

  async function duplicateCampaign(campaign: CampaignRow) {
    setMenuId(null);
    setMenuPos(null);
    const copy = locale.toLowerCase().startsWith('ar') ? 'نسخة' : 'copy';
    try {
      if (!campaign.brandId) {
        toast.push(isAr ? 'الحملة بلا براند' : 'Campaign has no brand', 'danger');
        return;
      }
      const created = await createCampaignProduction({
        brandId: campaign.brandId,
        name: {
          en: `${campaign.name.en} (${copy})`,
          ar: `${campaign.name.ar} (${copy})`,
        },
        description: campaign.objective,
        track: campaign.track,
        timelineStart: campaign.timeline.start,
        timelineEnd: campaign.timeline.end,
        links: campaign.links ?? [],
      });
      const duplicated = toCampaignRow(created);
      toast.push(isAr ? 'تم نسخ الحملة' : 'Campaign duplicated', 'success');
      await load();
      router.push(`/app/campaigns/${duplicated.id}`);
    } catch (err) {
      toast.push(apiErrorMessage(err, t('demo.create.validation')), 'danger');
    }
  }

  async function copyCampaignLink(campaign: CampaignRow) {
    setMenuId(null);
    setMenuPos(null);
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/app/campaigns/${campaign.id}`);
      toast.push(isAr ? 'تم نسخ رابط الحملة' : 'Campaign link copied', 'success');
    } catch {
      toast.push(isAr ? 'تعذّر نسخ الرابط' : 'Could not copy the campaign link', 'danger');
    }
  }

  async function archiveCampaign() {
    if (!archiveTarget) return;
    try {
      await archiveCampaignProduction(archiveTarget);
      setArchiveTarget(null);
      setMenuId(null);
      await load();
      toast.push(isAr ? 'تمت أرشفة الحملة' : 'Campaign archived', 'success');
    } catch (err) {
      toast.push(apiErrorMessage(err, t('demo.create.validation')), 'danger');
    }
  }

  const statusOptions = [...new Set(rows.map((r) => r.status))];
  const ownerOptions = [...new Set(rows.map((r) => r.owner).filter(Boolean))];

  const filterPanelBody = (
    <div className="oma-filter-accordion-list">
      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'search' ? 'true' : 'false'}
          onClick={() => setFilterSection((s) => (s === 'search' ? null : 'search'))}
        >
          <span className="oma-filter-accordion__ico">
            <SearchOutlined />
          </span>
          <span>{t('demo.campaigns.search')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'search' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'search' ? (
          <div className="oma-filter-accordion__body">
            <Input
              value={filters.query}
              onChange={(e) => setFilters((f) => ({ ...f, query: e.target.value }))}
              data-testid="demo-campaign-search"
              placeholder={t('demo.campaigns.search')}
            />
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'brand' ? 'true' : 'false'}
          onClick={() => setFilterSection((s) => (s === 'brand' ? null : 'brand'))}
        >
          <span className="oma-filter-accordion__ico">▣</span>
          <span>{t('demo.campaigns.filter.brand')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'brand' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'brand' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="radio"
                name="campaign-brand"
                checked={filters.brandId === 'all'}
                onChange={() => setFilters((f) => ({ ...f, brandId: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {brands.map((b) => (
              <label key={b.id} className="oma-filter-check">
                <input
                  type="radio"
                  name="campaign-brand"
                  checked={filters.brandId === b.id}
                  onChange={() => setFilters((f) => ({ ...f, brandId: b.id }))}
                />
                <span>{pickCopy(b.name, locale)}</span>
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
          onClick={() => setFilterSection((s) => (s === 'status' ? null : 'status'))}
        >
          <span className="oma-filter-accordion__ico">
            <UnorderedListOutlined />
          </span>
          <span>{t('demo.filter.status')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'status' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'status' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="radio"
                name="campaign-status"
                data-testid="demo-campaign-filter-status"
                checked={filters.status === 'all'}
                onChange={() => setFilters((f) => ({ ...f, status: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {statusOptions.map((s) => (
              <label key={s} className="oma-filter-check">
                <input
                  type="radio"
                  name="campaign-status"
                  checked={filters.status === s}
                  onChange={() => setFilters((f) => ({ ...f, status: s }))}
                />
                <span>{statusLabel(s, locale)}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'track' ? 'true' : 'false'}
          onClick={() => setFilterSection((s) => (s === 'track' ? null : 'track'))}
        >
          <span className="oma-filter-accordion__ico">◎</span>
          <span>{t('demo.filter.track')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'track' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'track' ? (
          <div className="oma-filter-accordion__body">
            {[
              ['all', t('demo.filter.all')],
              ['ORGANIC', t('demo.organic')],
              ['PAID', t('demo.paid')],
            ].map(([val, label]) => (
              <label key={val} className="oma-filter-check">
                <input
                  type="radio"
                  name="campaign-track"
                  checked={filters.track === val}
                  onChange={() => setFilters((f) => ({ ...f, track: val }))}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'strategy' ? 'true' : 'false'}
          onClick={() => setFilterSection((s) => (s === 'strategy' ? null : 'strategy'))}
        >
          <span className="oma-filter-accordion__ico">◇</span>
          <span>{t('demo.campaigns.filter.strategy')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'strategy' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'strategy' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="radio"
                name="campaign-strategy"
                checked={filters.strategyId === 'all'}
                onChange={() => setFilters((f) => ({ ...f, strategyId: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {strategies.map((s) => (
              <label key={s.id} className="oma-filter-check">
                <input
                  type="radio"
                  name="campaign-strategy"
                  checked={filters.strategyId === s.id}
                  onChange={() => setFilters((f) => ({ ...f, strategyId: s.id }))}
                />
                <span>{pickCopy(s.name, locale)}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <div className="oma-filter-accordion">
        <button
          type="button"
          className="oma-filter-accordion__row"
          data-open={filterSection === 'owner' ? 'true' : 'false'}
          onClick={() => setFilterSection((s) => (s === 'owner' ? null : 'owner'))}
        >
          <span className="oma-filter-accordion__ico">👤</span>
          <span>{t('demo.campaigns.filter.owner')}</span>
          <span className="oma-filter-accordion__caret">
            {filterSection === 'owner' ? <UpOutlined /> : <DownOutlined />}
          </span>
        </button>
        {filterSection === 'owner' ? (
          <div className="oma-filter-accordion__body">
            <label className="oma-filter-check">
              <input
                type="radio"
                name="campaign-owner"
                checked={filters.owner === 'all'}
                onChange={() => setFilters((f) => ({ ...f, owner: 'all' }))}
              />
              <span>{t('demo.filter.all')}</span>
            </label>
            {ownerOptions.map((o) => (
              <label key={String(o)} className="oma-filter-check">
                <input
                  type="radio"
                  name="campaign-owner"
                  checked={filters.owner === o}
                  onChange={() => setFilters((f) => ({ ...f, owner: String(o) }))}
                />
                <span>{String(o)}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="oma-stack oma-campaigns-page" data-testid="demo-campaigns">
      {actionsHost
        ? createPortal(
            <div className="oma-workspace-top-actions-inner oma-workspace-top-actions-inner--icon-strip">
              <div
                className="oma-campaign-layout-switch oma-campaign-layout-switch--icons"
                role="group"
                aria-label={t('demo.campaigns.layouts')}
              >
                <OmaIconAction
                  type="button"
                  className="oma-icon-action--bare"
                  aria-pressed={layout === 'portfolio'}
                  data-active={layout === 'portfolio' ? 'true' : 'false'}
                  data-testid="demo-campaigns-view-portfolio"
                  onClick={() => setLayoutPref('portfolio')}
                  aria-label={isAr ? 'عرض البطاقات' : 'Card view'}
                >
                  <LayoutGridOutlined
                    className="oma-lucide oma-lucide--soft"
                    aria-hidden
                    width={18}
                    height={18}
                  />
                </OmaIconAction>
                <OmaIconAction
                  type="button"
                  className="oma-icon-action--bare"
                  aria-pressed={layout === 'list'}
                  data-active={layout === 'list' ? 'true' : 'false'}
                  data-testid="demo-campaigns-view-table"
                  onClick={() => setLayoutPref('list')}
                  aria-label={isAr ? 'عرض القائمة' : 'List view'}
                >
                  <TableGridOutlined
                    className="oma-lucide oma-lucide--soft"
                    aria-hidden
                    width={18}
                    height={18}
                  />
                </OmaIconAction>
              </div>
              <OmaIconAction
                type="button"
                className="oma-icon-action--bare"
                data-testid="demo-campaign-open-filters"
                aria-label={t('demo.campaigns.openFilters')}
                badge={filterCount > 0 ? filterCount : undefined}
                onClick={() => setFilterSheet(true)}
              >
                <FilterOutlined
                  className="oma-lucide oma-lucide--soft"
                  aria-hidden
                  width={18}
                  height={18}
                />
              </OmaIconAction>
              <OmaIconAction
                type="button"
                className="oma-icon-action--compose oma-icon-action--bare"
                data-testid="demo-create-campaign"
                aria-label={isAr ? 'حملة جديدة' : 'New campaign'}
                onClick={() => {
                  setEditingId(null);
                  setCreateError(null);
                  setCreateOpen(true);
                }}
              >
                <PlusOutlined
                  className="oma-lucide oma-lucide--soft"
                  aria-hidden
                  width={18}
                  height={18}
                />
              </OmaIconAction>
            </div>,
            actionsHost,
          )
        : null}

      {tabsHost
        ? createPortal(
            <div
              className="oma-campaign-status-tabs oma-campaign-status-tabs--header"
              role="tablist"
              aria-label={t('demo.campaigns.title')}
            >
              {(
                [
                  ['all', isAr ? 'الكل' : 'All', LayoutGridOutlined],
                  ['active', isAr ? 'نشطة' : 'Active', PlayCircleOutlined],
                  ['planning', isAr ? 'قيد التخطيط' : 'Planning', ClockCircleOutlined],
                  ['completed', isAr ? 'مكتملة' : 'Completed', CircleCheckSoftOutlined],
                ] as const
              ).map(([key, label, Icon]) => (
                <OmaIconAction
                  key={key}
                  type="button"
                  role="tab"
                  className="oma-campaign-tab-btn oma-campaign-tab-btn--icon oma-icon-action--bare"
                  aria-selected={campaignTab === key}
                  data-active={campaignTab === key ? 'true' : 'false'}
                  data-testid={`demo-campaign-tab-${key}`}
                  aria-label={label}
                  onClick={() => setCampaignTab(key)}
                >
                  <Icon
                    className="oma-lucide oma-lucide--soft"
                    aria-hidden
                    width={18}
                    height={18}
                  />
                </OmaIconAction>
              ))}
            </div>,
            tabsHost,
          )
        : null}
      {filterCount > 0 ? (
        <div className="oma-filter-chips" data-testid="demo-campaign-filter-chips">
          {chips.map((chip) => (
            <span key={chip.id} className="oma-filter-chip">
              {chip.label}
              <Button
                type="default"
                aria-label={`${t('demo.campaigns.clearFilters')}: ${chip.label}`}
                onClick={() => setFilters((f) => clearCampaignChip(f, chip.id))}
              >
                ×
              </Button>
            </span>
          ))}
          <Button type="default" onClick={() => setFilters(EMPTY_CAMPAIGN_FILTERS)}>
            {t('demo.campaigns.clearFilters')}
          </Button>
        </div>
      ) : null}

      {/* Mobile-only in-page create: the header icon can be covered by header
          chrome at phone widths, so creation must also be reachable in flow. */}
      <Button
        type="primary"
        className="oma-campaign-create-mobile"
        data-testid="demo-create-campaign-mobile"
        onClick={() => {
          setEditingId(null);
          setCreateError(null);
          setCreateOpen(true);
        }}
      >
        <PlusOutlined aria-hidden width={16} height={16} />
        {t('demo.campaigns.create')}
      </Button>

      {loading ? (
        <div className="oma-skeleton-block" aria-busy="true" data-testid="demo-campaigns-loading">
          <div className="oma-skeleton" style={{ height: 28, width: '40%' }} />
          <div className="oma-skeleton" style={{ height: 120, marginTop: 12 }} />
        </div>
      ) : null}
      {unavailable ? (
        <DeniedState title={t('demo.unavailable')} body={t('demo.disclosure')} />
      ) : null}
      {error ? (
        <ErrorState
          title={error}
          action={
            <Button type="default" onClick={() => void load()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : null}
      {!loading && !unavailable && !error && filtered.length === 0 ? (
        <EmptyState
          title={rows.length === 0 ? t('demo.empty') : t('demo.campaigns.emptyFiltered')}
          action={
            rows.length === 0 ? (
              <Button type="primary" onClick={() => setCreateOpen(true)}>
                {t('demo.campaigns.create')}
              </Button>
            ) : (
              <Button type="default" onClick={() => setFilters(EMPTY_CAMPAIGN_FILTERS)}>
                {t('demo.campaigns.clearFilters')}
              </Button>
            )
          }
        />
      ) : null}

      {!loading && !unavailable && !error && filtered.length > 0 && layout === 'portfolio' ? (
        <div className="oma-campaign-portfolio" data-testid="demo-campaign-portfolio">
          {filtered.map((c) => {
            return (
              <article
                key={c.id}
                className="oma-campaign-card"
                data-testid={`demo-campaign-card-${c.id}`}
              >
                <Link
                  href={`/app/campaigns/${c.id}`}
                  className="oma-campaign-card-main"
                  data-selected={selectedId === c.id ? 'true' : 'false'}
                  onClick={() => setSelectedId(c.id)}
                >
                  <span className="oma-campaign-mark" aria-hidden>
                    ▣
                  </span>
                  <div className="oma-campaign-card-body">
                    <strong>{pickCopy(c.name, locale)}</strong>
                    <span className="oma-campaign-card-dates oma-ltr">
                      {c.timeline.start} – {c.timeline.end}
                    </span>
                    <span className="oma-campaign-card-status">
                      <span className="oma-campaign-status-dot" data-status={c.status} />
                      {statusLabel(c.status, locale)}
                    </span>
                  </div>
                </Link>
                <div className="oma-campaign-card-actions">
                  <Button
                    type="text"
                    aria-label={
                      favoriteIds.includes(c.id)
                        ? isAr
                          ? 'إزالة من المفضلة'
                          : 'Remove from favorites'
                        : isAr
                          ? 'إضافة إلى المفضلة'
                          : 'Add to favorites'
                    }
                    aria-pressed={favoriteIds.includes(c.id)}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      void toggleFavorite(c.id);
                    }}
                  >
                    {favoriteIds.includes(c.id) ? '★' : '☆'}
                  </Button>
                  <div className="oma-campaign-menu-wrap">
                    <Button
                      type="text"
                      aria-label={isAr ? 'إجراءات الحملة' : 'Campaign actions'}
                      aria-haspopup="menu"
                      aria-expanded={menuId === c.id}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (menuId === c.id) {
                          setMenuId(null);
                          setMenuPos(null);
                        } else {
                          openCampaignMenu(c.id, e.currentTarget);
                        }
                      }}
                    >
                      ⋯
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}

          <button
            type="button"
            className="oma-campaign-create-card"
            data-testid="demo-campaign-create-card"
            onClick={() => {
              setEditingId(null);
              setCreateError(null);
              setCreateOpen(true);
            }}
          >
            <span aria-hidden>+</span>
            {isAr ? 'إنشاء حملة' : 'Create campaign'}
          </button>
        </div>
      ) : null}

      {!loading && !unavailable && !error && layout === 'list'
        ? groups.map((group) => (
            <section key={group.status} className="oma-campaign-group">
              <h2 className="oma-campaign-group-title">
                {statusLabel(group.status, locale)} · {group.rows.length}
              </h2>
              <div
                className="oma-req-table-wrap oma-campaign-list-table"
                data-testid="demo-campaign-table"
              >
                <table className="oma-req-table oma-campaign-req-table">
                  <thead>
                    <tr>
                      <th>{t('demo.campaigns.col.campaign')}</th>
                      <th>{t('demo.campaigns.col.brand')}</th>
                      <th>{t('demo.campaigns.col.strategy')}</th>
                      <th>{t('demo.campaigns.col.track')}</th>
                      <th>{t('demo.campaigns.col.owner')}</th>
                      <th>{t('demo.campaigns.col.content')}</th>
                      <th>{t('demo.campaigns.col.review')}</th>
                      <th>{t('demo.campaigns.col.next')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((c) => {
                      const items = contentFor(c.id);
                      const review = campaignReviewState(items);
                      const hasStrategy =
                        Boolean(c.strategyId?.trim()) &&
                        strategies.some((s) => s.id === c.strategyId);
                      return (
                        <tr
                          key={c.id}
                          data-selected={selectedId === c.id ? 'true' : undefined}
                          data-testid={`demo-campaign-row-${c.id}`}
                          className="oma-campaign-req-row"
                          tabIndex={0}
                          onClick={() => {
                            setSelectedId(c.id);
                            router.push(`/app/campaigns/${c.id}`);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedId(c.id);
                              router.push(`/app/campaigns/${c.id}`);
                            }
                          }}
                        >
                          <td>
                            <div className="oma-campaign-table-name-cell">
                              <Link
                                href={`/app/campaigns/${c.id}`}
                                className="oma-text-link oma-campaign-table-name"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {pickCopy(c.name, locale)}
                              </Link>
                              <StatusChip status={c.status} label={statusLabel(c.status, locale)} />
                            </div>
                          </td>
                          <td>{brandName(c.brandId)}</td>
                          <td>
                            {hasStrategy ? (
                              <Link
                                href={strategyHref(c.brandId, c.strategyId)}
                                className="oma-text-link"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {strategyName(c.strategyId)}
                              </Link>
                            ) : (
                              <span className="oma-muted">—</span>
                            )}
                          </td>
                          <td>
                            <TrackPill
                              track={c.track}
                              organicLabel={t('demo.organic')}
                              paidLabel={t('demo.paid')}
                            />
                          </td>
                          <td>{c.owner}</td>
                          <td>{items.length}</td>
                          <td>
                            <StatusChip
                              status={review === 'CLEAR' ? 'APPROVED' : review}
                              label={statusLabel(review, locale)}
                            />
                          </td>
                          <td className="oma-campaign-next-cell">
                            {campaignNextAction(c, items, locale)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="oma-campaign-mobile-list">
                {group.rows.map((c) => {
                  const items = contentFor(c.id);
                  return (
                    <Link
                      key={c.id}
                      href={`/app/campaigns/${c.id}`}
                      className="oma-campaign-mobile-card"
                    >
                      <strong>{pickCopy(c.name, locale)}</strong>
                      <div className="oma-chip-row">
                        <TrackPill
                          track={c.track}
                          organicLabel={t('demo.organic')}
                          paidLabel={t('demo.paid')}
                        />
                        <StatusChip status={c.status} label={statusLabel(c.status, locale)} />
                      </div>
                      <span className="oma-muted">
                        {c.owner} · {items.length} · {campaignNextAction(c, items, locale)}
                      </span>
                    </Link>
                  );
                })}
              </div>
            </section>
          ))
        : null}

      {filterSheet ? (
        <aside className="oma-req-filter-panel" data-testid="demo-campaign-filter-sheet">
          <header className="oma-req-filter-panel__head">
            <strong>{t('demo.campaigns.filters')}</strong>
            <button
              type="button"
              className="oma-req-filter-panel__close"
              aria-label={isAr ? 'إغلاق' : 'Close'}
              onClick={() => setFilterSheet(false)}
            >
              ×
            </button>
          </header>
          {filterPanelBody}
          <footer className="oma-req-filter-panel__foot">
            <Button
              type="default"
              onClick={() => setFilters(EMPTY_CAMPAIGN_FILTERS)}
              data-testid="demo-campaign-filter-clear"
            >
              {t('demo.campaigns.clearFilters')}
            </Button>
            <Button
              type="primary"
              onClick={() => setFilterSheet(false)}
              data-testid="demo-campaign-filter-apply"
            >
              {t('demo.filters.apply')}
            </Button>
          </footer>
        </aside>
      ) : null}

      <Dialog
        open={createOpen}
        title={
          editingId
            ? isAr
              ? 'تعديل الحملة'
              : 'Edit campaign'
            : isAr
              ? 'إنشاء حملة جديدة'
              : 'Create new campaign'
        }
        onClose={() => {
          if (!creating) {
            setCreateOpen(false);
            setEditingId(null);
          }
        }}
        size="lg"
        className="oma-campaign-compose-modal"
      >
        <div className="oma-campaign-compose" data-testid="demo-create-campaign-dialog">
          <label className="oma-campaign-compose-title">
            <span className="oma-sr-only">{t('demo.create.name')}</span>
            <Input
              value={form.name}
              placeholder={isAr ? 'اسم الحملة' : 'Campaign name'}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              data-testid="demo-create-campaign-name"
            />
          </label>
          <div className="oma-campaign-properties">
            <label>
              <span>{isAr ? 'الحالة' : 'Status'}</span>
              <SelectField
                value={form.status}
                onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
              >
                {['DRAFT', 'UPCOMING', 'ACTIVE', 'COMPLETED'].map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(s, locale)}
                  </option>
                ))}
              </SelectField>
            </label>
            <label>
              <span>{isAr ? 'تاريخ البداية' : 'Start date'}</span>
              <DateField
                value={form.start}
                onChange={(e) => setForm((f) => ({ ...f, start: e.target.value }))}
              />
            </label>
            <label>
              <span>{isAr ? 'تاريخ الانتهاء' : 'End date'}</span>
              <DateField
                value={form.end}
                onChange={(e) => setForm((f) => ({ ...f, end: e.target.value }))}
              />
            </label>
          </div>
          <section className="oma-campaign-links">
            <div className="oma-campaign-compose-label">{isAr ? 'الروابط' : 'Links'}</div>
            {form.links.length ? (
              <ul>
                {form.links.map((link) => (
                  <li key={link}>
                    <a href={link} target="_blank" rel="noreferrer">
                      {link}
                    </a>
                    <Button
                      type="text"
                      aria-label={isAr ? 'إزالة الرابط' : 'Remove link'}
                      onClick={() =>
                        setForm((f) => ({ ...f, links: f.links.filter((item) => item !== link) }))
                      }
                    >
                      ×
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <Button
              type="text"
              className="oma-campaign-add-link"
              onClick={() => {
                setLinkDraft('');
                setLinkError(null);
                setLinkEditorOpen(true);
              }}
            >
              + {isAr ? 'إضافة رابط' : 'Add link'}
            </Button>
          </section>
          <label className="oma-campaign-description">
            <span>{isAr ? 'الوصف' : 'Description'}</span>
            <TextArea
              rows={4}
              value={form.goal}
              placeholder={
                isAr
                  ? 'أضف وصفًا للحملة أو اكتب / للأوامر...'
                  : 'Add a description, a campaign brief, or type / for commands...'
              }
              onChange={(e) => setForm((f) => ({ ...f, goal: e.target.value }))}
            />
          </label>
          <details className="oma-campaign-extra-fields">
            <summary>{isAr ? 'تفاصيل التخطيط' : 'Planning details'}</summary>
            <div className="oma-campaign-extra-grid">
              <label>
                {t('demo.create.brand')}
                <OmaSelect
                  value={form.brandId}
                  testId="demo-create-campaign-brand"
                  searchPlaceholder={t('brand.list.searchLabel')}
                  notFoundContent={t('brand.list.noResults')}
                  onChange={(brandId) => {
                    const nextStrategy =
                      allStrategies.find((s) => s.brandId === brandId && s.isCurrent)?.id ??
                      allStrategies.find((s) => s.brandId === brandId)?.id ??
                      '';
                    setForm((f) => ({ ...f, brandId, strategyId: nextStrategy }));
                  }}
                  options={allBrands.map((b) => ({
                    value: b.id,
                    label: pickCopy(b.name, locale) || '—',
                  }))}
                />
              </label>
              <label>
                {t('demo.create.strategy')}
                <SelectField
                  value={form.strategyId}
                  onChange={(e) => setForm((f) => ({ ...f, strategyId: e.target.value }))}
                >
                  {strategiesForBrand.map((s) => (
                    <option key={s.id} value={s.id}>
                      {pickCopy(s.name, locale) || '—'}
                    </option>
                  ))}
                </SelectField>
              </label>
              <label>
                {t('demo.create.track')}
                <SelectField
                  value={form.track}
                  onChange={(e) => setForm((f) => ({ ...f, track: e.target.value }))}
                >
                  <option value="ORGANIC">{t('demo.organic')}</option>
                  <option value="PAID">{t('demo.paid')}</option>
                </SelectField>
              </label>
              <label>
                {t('demo.create.owner')}
                <Input
                  value={form.owner}
                  onChange={(e) => setForm((f) => ({ ...f, owner: e.target.value }))}
                />
              </label>
              <label>
                {t('demo.create.channels')}
                <Input
                  value={form.channels}
                  onChange={(e) => setForm((f) => ({ ...f, channels: e.target.value }))}
                />
              </label>
            </div>
          </details>
          {createError ? (
            <p role="alert" style={{ color: 'var(--status-danger)', margin: 0 }}>
              {createError}
            </p>
          ) : null}
          <div className="oma-dialog-footer">
            <Button type="default" disabled={creating} onClick={() => setCreateOpen(false)}>
              {t('demo.create.cancel')}
            </Button>
            <Button
              type="primary"
              disabled={creating}
              data-testid="demo-create-campaign-submit"
              onClick={() => void submitCreate()}
            >
              {creating
                ? t('demo.create.creating')
                : editingId
                  ? isAr
                    ? 'حفظ التغييرات'
                    : 'Save changes'
                  : isAr
                    ? 'إنشاء الحملة'
                    : 'Create campaign'}
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={linkEditorOpen}
        title={isAr ? 'إضافة رابط إلى الحملة' : 'Add link to this campaign'}
        onClose={() => setLinkEditorOpen(false)}
      >
        <div className="oma-campaign-link-editor">
          <label>
            URL
            <Input
              type="url"
              value={linkDraft}
              placeholder="https://"
              onChange={(e) => setLinkDraft(e.target.value)}
              autoFocus
            />
          </label>
          {linkError ? <p role="alert">{linkError}</p> : null}
          <div className="oma-dialog-footer">
            <Button type="default" onClick={() => setLinkEditorOpen(false)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button
              type="primary"
              onClick={() => {
                try {
                  const parsed = new URL(linkDraft.trim());
                  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
                  setForm((f) => ({
                    ...f,
                    links: f.links.includes(parsed.toString())
                      ? f.links
                      : [...f.links, parsed.toString()],
                  }));
                  setLinkEditorOpen(false);
                } catch {
                  setLinkError(
                    isAr
                      ? 'أدخل رابطًا صالحًا يبدأ بـ http أو https.'
                      : 'Enter a valid http or https URL.',
                  );
                }
              }}
            >
              {isAr ? 'إضافة الرابط' : 'Add link'}
            </Button>
          </div>
        </div>
      </Dialog>

      <ConfirmActionDialog
        open={Boolean(archiveTarget)}
        title={isAr ? 'أرشفة الحملة' : 'Archive campaign'}
        description={
          isAr
            ? 'ستُنقل الحملة إلى المكتملة/المؤرشفة. تبقى عناصر المحتوى والمهام مرتبطة بها.'
            : 'This moves the campaign to archived. Its posts and tasks remain linked.'
        }
        confirmLabel={isAr ? 'أرشفة الحملة' : 'Archive campaign'}
        cancelLabel={isAr ? 'إلغاء' : 'Cancel'}
        tone="danger"
        onConfirm={() => void archiveCampaign()}
        onCancel={() => setArchiveTarget(null)}
        testId="confirm-archive-campaign-dialog"
      />

      {menuId && menuPos && menuCampaign && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={campaignMenuRef}
              className="oma-campaign-menu oma-campaign-menu--float"
              role="menu"
              style={{
                position: 'fixed',
                top: menuPos.top,
                left: menuPos.left,
                zIndex: 9999,
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <button type="button" role="menuitem" onClick={() => openEdit(menuCampaign)}>
                {isAr ? 'تعديل' : 'Edit'}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void duplicateCampaign(menuCampaign)}
              >
                {isAr ? 'نسخ' : 'Duplicate'}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void copyCampaignLink(menuCampaign)}
              >
                {isAr ? 'نسخ الرابط' : 'Copy link'}
              </button>
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                onClick={() => {
                  setMenuId(null);
                  setMenuPos(null);
                  setArchiveTarget(menuCampaign.id);
                }}
              >
                {isAr ? 'أرشفة الحملة' : 'Archive campaign'}
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
