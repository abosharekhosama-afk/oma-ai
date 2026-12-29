'use client';
import { CardGridShimmer } from '../../../../components/ui/shimmer';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api } from '../../../../lib/api';
import { createdTenantId, hasNoWorkspace } from '../../../../lib/no-workspace';
import { announceBrandLogo, setActiveBrandId } from '../../../../lib/active-brand';
import {
  brandSettingsApi,
  readLogoFile,
  timezoneOptions,
  type SocialNetwork,
} from '../../../../lib/brand-settings-api';
import { updateContentPreferences } from '../../../../lib/content-api';
import { TeamInviteDialog } from '../../../../components/team/team-invite-dialog';
import { OmaDotsLoader, OmaDotsLoaderOverlay } from '../../../../components/ui/oma-dots-loader';
import {
  BriefcaseIcon,
  CardIcon,
  ChartIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  CloseIcon,
  CrownIcon,
  ImageIcon,
  LinkIcon,
  MoreIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SparkleIcon,
  StarIcon,
  UserPlusIcon,
  UsersIcon,
  PlxLogo,
} from '../../../../components/ui/plx-icons';
import './planable-dashboard.css';
import { useLocale, useT } from '../../../../lib/use-locale';
import { useCapabilities } from '../../../../lib/use-capabilities';
import { NotificationsBell } from '../../../../components/shell/notifications-bell';
import { UserMenu } from '../../../../components/shell/user-menu';

type Me = {
  user?: { name?: string; email?: string };
  name?: string;
  email?: string;
  active_tenant_id: string | null;
  memberships: Array<{ id: string; tenant_id: string; tenant_name: string }>;
};

/** Planable "workspace" = brand workspace under the active company (tenant). */
type BrandWorkspace = {
  id: string;
  name: string;
  status?: string;
  primary_website_url?: string | null;
  logo_url?: string | null;
  updated_at?: string;
};

const FAV_KEY = 'plx-favorite-workspaces';

const PLATFORMS: Array<{ name: string; color: string }> = [
  { name: 'Facebook', color: '#1877F2' },
  { name: 'Instagram', color: '#E4405F' },
  { name: 'LinkedIn', color: '#0A66C2' },
  { name: 'Google Business Profile', color: '#4285F4' },
  { name: 'YouTube', color: '#FF0000' },
  { name: 'TikTok', color: '#111827' },
  { name: 'Pinterest', color: '#E60023' },
  { name: 'Threads', color: '#111827' },
  { name: 'Universal Content', color: '#374151' },
  { name: 'Newsletters', color: '#F59E0B' },
];

const PLATFORM_NETWORK: Record<string, SocialNetwork | 'universal'> = {
  Facebook: 'facebook',
  Instagram: 'instagram',
  LinkedIn: 'linkedin',
  TikTok: 'tiktok',
  'Universal Content': 'universal',
};

const LABEL_KEYS: Record<string, string> = {
  Administrator: 'companies.role.admin',
  Writer: 'companies.role.writer',
  'Billing Manager': 'companies.role.billing',
  'Can manage workspaces, people and billing plan': 'companies.role.admin_desc',
  'Has editing access to all workspaces, but cannot create workspaces or invite people':
    'companies.role.writer_desc',
  'Can manage billing plan, change payment details & see invoices': 'companies.role.billing_desc',
  'Comment on posts': 'companies.perm.comment',
  'Manage workspaces and collaborators': 'companies.perm.manage',
  'Create and edit posts': 'companies.perm.edit',
  'View invoices and manage billing': 'companies.perm.billing',
  'Company ownership': 'companies.perm.ownership',
  'Google Business Profile': 'companies.platform.gbp',
  'Universal Content': 'companies.platform.universal',
  Newsletters: 'companies.platform.newsletters',
  'Workspace name is required': 'companies.name_required',
  Facebook: 'companies.platform.facebook',
  Instagram: 'companies.platform.instagram',
  LinkedIn: 'companies.platform.linkedin',
  YouTube: 'companies.platform.youtube',
  TikTok: 'companies.platform.tiktok',
  Pinterest: 'companies.platform.pinterest',
  Threads: 'companies.platform.threads',
};

function initials(name: string) {
  return (name || '?').trim().charAt(0).toUpperCase();
}

function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).filter((item) => !(item instanceof HTMLButtonElement && item.disabled));
  if (!items.length) return;
  event.preventDefault();
  event.stopPropagation();
  const current =
    document.activeElement instanceof HTMLElement ? items.indexOf(document.activeElement) : -1;
  let next = 0;
  if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
  else if (event.key === 'ArrowUp')
    next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
  else if (event.key === 'Home') next = 0;
  else next = items.length - 1;
  items[next]?.focus();
}

export function PlanableDashboard() {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [brands, setBrands] = useState<BrandWorkspace[]>([]);
  const [brandsLoading, setBrandsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activating, setActivating] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [companyMenuOpen, setCompanyMenuOpen] = useState(false);
  const [wsMenuFor, setWsMenuFor] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [workspaceQuery, setWorkspaceQuery] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [needWorkspaceOpen, setNeedWorkspaceOpen] = useState(false);
  const [createStep, setCreateStep] = useState<1 | 2 | 3>(1);
  const [timezones] = useState(() =>
    timezoneOptions(Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  const [wsName, setWsName] = useState('');
  const [wsUrl, setWsUrl] = useState('');
  const [wsTz, setWsTz] = useState(() => {
    const list = timezoneOptions();
    const guess = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (list.includes(guess)) return guess;
    if (list.includes('Asia/Jerusalem')) return 'Asia/Jerusalem';
    return list[0] ?? 'UTC';
  });
  const [pageName, setPageName] = useState('');
  const [pageLogo, setPageLogo] = useState<string | null>(null);
  const [pageColor, setPageColor] = useState('#1677ff');
  const [contentStyle, setContentStyle] = useState<'default' | 'classic' | 'modern' | 'compact'>(
    'default',
  );
  const createdBrandId = useRef<string | null>(null);
  const createdTenantRef = useRef<string | null>(null);
  // OMA-029: true when the create flow must make a NEW tenant (additional
  // client workspace) instead of adding a brand to the active workspace.
  const createNewTenantRef = useRef(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const companyMenuRef = useRef<HTMLDivElement>(null);
  const activateGen = useRef(0);
  const caps = useCapabilities();
  const isPlatformAdmin = caps.can('platform.support.access');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const m = await api<Me>('/api/v1/auth/me');
        if (cancelled) return;
        setMe(m);
        if (m.active_tenant_id) {
          setBrandsLoading(true);
          try {
            const list = await api<{ data: BrandWorkspace[] }>('/api/v1/brands?limit=100');
            if (!cancelled) setBrands(Array.isArray(list.data) ? list.data : []);
          } catch {
            if (!cancelled) setBrands([]);
          } finally {
            if (!cancelled) setBrandsLoading(false);
          }
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    try {
      setFavorites(JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]'));
    } catch {
      setFavorites([]);
    }
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function onDown(e: MouseEvent) {
      const target = e.target as Node;
      if (companyMenuRef.current && !companyMenuRef.current.contains(target)) {
        setCompanyMenuOpen(false);
      }
      const el = target instanceof Element ? target : target.parentElement;
      if (wsMenuFor && !el?.closest('.plx-ws-menu-wrap')) {
        setWsMenuFor(null);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setCompanyMenuOpen(false);
        setWsMenuFor(null);
        setInviteOpen(false);
        setNeedWorkspaceOpen(false);
        setCreateOpen(false);
        setRenameOpen(false);
      }
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [wsMenuFor]);

  useEffect(() => {
    if (!companyMenuOpen) return;
    companyMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [companyMenuOpen]);

  useEffect(() => {
    if (!wsMenuFor) return;
    document
      .querySelector<HTMLElement>('[data-testid="workspace-card-actions-menu"] [role="menuitem"]')
      ?.focus();
  }, [wsMenuFor]);

  useEffect(() => {
    document.body.style.overflow = inviteOpen || createOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [inviteOpen, createOpen]);

  const memberships = useMemo(() => me?.memberships ?? [], [me]);
  const needsCompanyPick = Boolean(me && !me.active_tenant_id && memberships.length > 0);
  const primary = useMemo(() => {
    if (memberships.length === 0) return [];
    // Multi-company with no active tenant: do not invent a "primary" that cannot
    // load brands — every company is shown as an activatable card instead.
    if (!me?.active_tenant_id) return [];
    const active = memberships.find((m) => m.tenant_id === me.active_tenant_id);
    return active ? [active] : [];
  }, [memberships, me?.active_tenant_id]);
  const others = useMemo(() => {
    return memberships;
  }, [memberships]);
  const normalizedWorkspaceQuery = workspaceQuery.trim().toLowerCase();
  const visibleBrands = useMemo(() => {
    if (!normalizedWorkspaceQuery) return brands;
    return brands.filter((brand) =>
      [brand.name, brand.primary_website_url, brand.status]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(normalizedWorkspaceQuery)),
    );
  }, [brands, normalizedWorkspaceQuery]);
  const visibleOthers = useMemo(() => {
    if (!normalizedWorkspaceQuery) return others;
    return others.filter((membership) =>
      membership.tenant_name.toLowerCase().includes(normalizedWorkspaceQuery),
    );
  }, [others, normalizedWorkspaceQuery]);
  /** Signed in, but no workspace yet: billing, settings, team and invites have nothing to act on. */
  const noWorkspace = hasNoWorkspace(me);
  // Owner order (2026-12-19): the create-workspace entry is first-entry only.
  // Once a workspace exists the button is hidden (no additional-workspace entry here).
  const canCreateWorkspace = noWorkspace;

  function needWorkspace() {
    setCompanyMenuOpen(false);
    setWsMenuFor(null);
    setNeedWorkspaceOpen(true);
  }

  function openInvite() {
    if (noWorkspace) {
      needWorkspace();
      return;
    }
    setInviteOpen(true);
  }

  // `/app/workspaces/new` (and old links) land here with ?create=1 to open the create flow.
  useEffect(() => {
    if (!me || !canCreateWorkspace) return;
    if (new URLSearchParams(window.location.search).get('create') !== '1') return;
    window.history.replaceState(null, '', window.location.pathname);
    createNewTenantRef.current = false;
    createdTenantRef.current = null;
    createdBrandId.current = null;
    setCreateOpen(true);
    setCreateStep(1);
  }, [me]);

  const companyName =
    primary[0]?.tenant_name ??
    (needsCompanyPick ? t('selectCompany.title') : null) ??
    me?.user?.name ??
    me?.name ??
    'Workspace';

  function toggleFav(id: string) {
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        localStorage.setItem(FAV_KEY, JSON.stringify(next));
      } catch {
        /* noop */
      }
      return next;
    });
  }

  async function activate(tenantId: string, nextPath = '/app') {
    if (!tenantId) return;
    if (tenantId === me?.active_tenant_id) {
      setCompanyMenuOpen(false);
      setWsMenuFor(null);
      setActionError(null);
      window.location.assign(nextPath);
      return;
    }
    const gen = ++activateGen.current;
    setActivating(tenantId);
    setCompanyMenuOpen(false);
    setWsMenuFor(null);
    setActionError(null);
    try {
      await api('/api/v1/tenants/active', {
        method: 'POST',
        body: JSON.stringify({ tenant_id: tenantId }),
      });
      if (gen !== activateGen.current) return;
      setActiveBrandId(null);
      window.location.assign(nextPath);
    } catch (err) {
      if (gen !== activateGen.current) return;
      setActionError(err instanceof Error ? err.message : String(err));
      setActivating(null);
    }
  }

  function openCreate() {
    // With an existing workspace this creates an additional tenant; without
    // one it is the first-workspace onboarding. Either way a new tenant is
    // created and activated, keeping client data separated.
    createNewTenantRef.current = memberships.length > 0;
    createdTenantRef.current = null;
    createdBrandId.current = null;
    // /app/workspaces/new sits behind the membership gate, which bounces a user without a
    // workspace straight back to this page, so the click used to do nothing. Open the create
    // flow right here instead.
    setNeedWorkspaceOpen(false);
    setCompanyMenuOpen(false);
    setCreateError(null);
    setCreateStep(1);
    setCreateOpen(true);
  }

  async function saveRenamedWorkspace(e: FormEvent) {
    e.preventDefault();
    const trimmed = renameValue.trim();
    if (!trimmed || renameSaving) return;
    setRenameSaving(true);
    try {
      await api('/api/v1/tenants/current', {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      });
      setMe((prev) =>
        prev
          ? {
              ...prev,
              memberships: prev.memberships.map((m) =>
                m.tenant_id === prev.active_tenant_id ? { ...m, tenant_name: trimmed } : m,
              ),
            }
          : prev,
      );
      setRenameOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenameSaving(false);
    }
  }

  async function ensureBrand(): Promise<string> {
    if (createdBrandId.current) return createdBrandId.current;
    if (!wsName.trim()) throw new Error(t('companies.name_required'));
    let tenantId = createNewTenantRef.current
      ? createdTenantRef.current
      : (me?.active_tenant_id ?? createdTenantRef.current);
    if (!tenantId) {
      // The API answers `{ tenant: { id } }`. Reading `data.id` here left tenantId empty, and
      // a retry after a failed brand step then asked for a second workspace.
      const created = await api<unknown>('/api/v1/tenants', {
        method: 'POST',
        body: JSON.stringify({ name: wsName.trim() }),
      });
      tenantId = createdTenantId(created);
      createdTenantRef.current = tenantId;
      if (tenantId) {
        try {
          await api('/api/v1/tenants/active', {
            method: 'POST',
            body: JSON.stringify({ tenant_id: tenantId }),
          });
        } catch {
          /* session may already be active */
        }
      }
    }
    const brandRes = await api<{ data: { id: string } }>('/api/v1/brands', {
      method: 'POST',
      body: JSON.stringify({ name: wsName.trim() }),
    });
    const brandId = brandRes.data?.id;
    if (!brandId) throw new Error(t('companies.could_not_create_workspace'));
    createdBrandId.current = brandId;
    await updateContentPreferences(brandId, { defaultTimezone: wsTz });
    if (wsUrl.trim()) {
      try {
        await api(`/api/v1/brands/${brandId}/website`, {
          method: 'POST',
          body: JSON.stringify({
            url: wsUrl.trim().startsWith('http') ? wsUrl.trim() : `https://${wsUrl.trim()}`,
          }),
        });
      } catch {
        /* website connect stays optional */
      }
    }
    return brandId;
  }

  async function connectPlatform(name: string) {
    const network = PLATFORM_NETWORK[name];
    if (!network) {
      setCreateError(t('errors.social_unavailable'));
      return;
    }
    if (network === 'universal') {
      setCreateError(null);
      setCreateStep(3);
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    try {
      const brandId = await ensureBrand();
      const started = await brandSettingsApi.connect(brandId, network);
      window.location.assign(started.data.authorize_url);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : t('errors.social_unavailable'));
      setCreateBusy(false);
    }
  }

  async function finishCreate(e: FormEvent) {
    e.preventDefault();
    setCreateError(null);
    if (!wsName.trim()) {
      setCreateError(t('companies.name_required'));
      return;
    }
    setCreateBusy(true);
    try {
      const brandId = await ensureBrand();
      const detail = await brandSettingsApi.get(brandId);
      const pageLabel = pageName.trim() || wsName.trim();
      const saved = await brandSettingsApi.update(brandId, {
        version: detail.data.version,
        ...(pageLabel !== detail.data.name ? { name: pageLabel } : {}),
        ...(pageLogo ? { logoUrl: pageLogo } : {}),
      });
      announceBrandLogo(brandId, saved.data.logo_url ?? pageLogo);
      await updateContentPreferences(brandId, {
        defaultTimezone: wsTz,
        previewStyle: contentStyle,
        accentColor: pageColor,
      });
      window.location.assign(`/app/brands/${brandId}`);
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : t('companies.could_not_create_workspace'),
      );
    } finally {
      setCreateBusy(false);
    }
  }

  return (
    <div className="plx-dash" id="main" dir={locale === 'ar' ? 'rtl' : 'ltr'} ref={rootRef}>
      <header className="plx-topbar">
        <Link href="/app" className="plx-topbar-logo" aria-label={t('companies.oma_home')}>
          <PlxLogo sub={null} compact />
        </Link>
        <div className="plx-topbar-search" data-testid="workspace-management-search">
          <SearchIcon width={16} height={16} />
          <input
            type="search"
            value={workspaceQuery}
            onChange={(event) => setWorkspaceQuery(event.target.value)}
            placeholder={t('companies.search_workspaces')}
            aria-label={t('companies.search_workspaces')}
            data-testid="workspace-search-input"
          />
        </div>
        <span className="plx-topbar-spacer" />
        {me?.active_tenant_id ? <NotificationsBell /> : null}
        <UserMenu variant="header" onBillingBlocked={noWorkspace ? needWorkspace : undefined} />
      </header>

      {loading ? (
        <div className="plx-dash-loading">
          <CardGridShimmer cards={6} />
        </div>
      ) : error ? (
        <div className="plx-dash-body">
          <div className="plx-empty" role="alert">
            <p>{error}</p>
            <Link href="/app">{t('auth.login')}</Link>
          </div>
        </div>
      ) : (
        <div className="plx-dash-body">
          <div className="plx-company-row">
            <div className="plx-company-identity">
              <span className="plx-company-avatar">{initials(companyName)}</span>
              <div className="plx-company-menu-wrap" ref={companyMenuRef}>
                <button
                  type="button"
                  className="plx-company-name"
                  aria-expanded={companyMenuOpen}
                  aria-haspopup="menu"
                  aria-controls="plx-workspace-switcher-menu"
                  data-testid="workspace-switcher"
                  onClick={() => {
                    setCompanyMenuOpen((v) => !v);
                    setWsMenuFor(null);
                  }}
                >
                  <span className="plx-company-name-text">{companyName}</span>
                  <ChevronDownIcon />
                </button>
                {companyMenuOpen ? (
                  <div
                    id="plx-workspace-switcher-menu"
                    className="plx-menu"
                    role="menu"
                    data-testid="company-actions-menu"
                    onKeyDown={handleMenuKeyDown}
                  >
                    {memberships.length ? (
                      <>
                        <div className="plx-menu-label">{t('shell.workspaces')}</div>
                        {memberships.map((m) => {
                          const active = m.tenant_id === me?.active_tenant_id;
                          return (
                            <button
                              key={m.tenant_id}
                              type="button"
                              role="menuitem"
                              className="plx-menu-item"
                              data-testid={`workspace-switcher-option-${m.tenant_id}`}
                              disabled={activating === m.tenant_id}
                              onClick={() => {
                                void activate(m.tenant_id);
                              }}
                            >
                              <BriefcaseIcon /> {m.tenant_name}
                              {active ? <CheckSquareIcon /> : null}
                            </button>
                          );
                        })}
                        <div className="plx-menu-sep" />
                      </>
                    ) : null}
                    {isPlatformAdmin ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="plx-menu-item"
                        onClick={() => {
                          setCompanyMenuOpen(false);
                          router.push('/app/admin/billing');
                        }}
                      >
                        <CardIcon /> {t('companies.admin_billing')}
                      </button>
                    ) : noWorkspace ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="plx-menu-item"
                        onClick={needWorkspace}
                      >
                        <CrownIcon /> {t('companies.upgrade')}
                      </button>
                    ) : (
                      <Link
                        className="plx-menu-item"
                        role="menuitem"
                        href="/app/billing"
                        onClick={() => setCompanyMenuOpen(false)}
                      >
                        <CrownIcon /> {t('companies.upgrade')}
                      </Link>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="plx-menu-item"
                      onClick={() => {
                        if (noWorkspace) return needWorkspace();
                        setCompanyMenuOpen(false);
                        router.push('/app/subscription');
                      }}
                    >
                      <ChartIcon /> {t('billing.nav.subscription')}
                    </button>
                    {isPlatformAdmin ? null : (
                      <button
                        type="button"
                        role="menuitem"
                        className="plx-menu-item"
                        onClick={() => {
                          if (noWorkspace) return needWorkspace();
                          setCompanyMenuOpen(false);
                          router.push('/app/billing');
                        }}
                      >
                        <CardIcon /> {t('shell.billing')}
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="plx-menu-item"
                      onClick={() => {
                        if (noWorkspace) return needWorkspace();
                        setCompanyMenuOpen(false);
                        // This page has no app shell to receive the settings event, so open the
                        // settings card on the workspace home.
                        if (me?.active_tenant_id) window.location.assign('/app?settings=workspace');
                        else setActionError(t('selectCompany.body'));
                      }}
                    >
                      <SettingsIcon /> {t('nav.settings')}
                    </button>
                    {noWorkspace ? null : (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="plx-menu-item"
                          onClick={() => {
                            setCompanyMenuOpen(false);
                            setRenameValue(companyName);
                            setRenameOpen(true);
                          }}
                          data-testid="company-menu-rename"
                        >
                          <PencilIcon /> {t('companies.rename_company')}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="plx-menu-item"
                          onClick={() => {
                            setCompanyMenuOpen(false);
                            router.push('/app/team');
                          }}
                        >
                          <UsersIcon /> {t('nav.team')}
                        </button>
                      </>
                    )}
                    <div className="plx-menu-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="plx-menu-item"
                      onClick={() => {
                        setCompanyMenuOpen(false);
                        openInvite();
                      }}
                    >
                      <UserPlusIcon /> {t('companies.invite_users')}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
            <div className="plx-company-actions">
              {isPlatformAdmin ? (
                <button
                  type="button"
                  className="plx-ghost-pill"
                  onClick={() => router.push('/app/admin/billing')}
                  data-testid="workspace-admin-billing"
                >
                  <CardIcon width={15} height={15} />
                  {t('companies.admin_billing')}
                </button>
              ) : (
                <button
                  type="button"
                  className="plx-upgrade-pill"
                  onClick={() => (noWorkspace ? needWorkspace() : router.push('/app/billing'))}
                  data-testid="workspace-upgrade"
                >
                  <SparkleIcon width={15} height={15} />
                  {t('companies.upgrade')}
                </button>
              )}
              <button type="button" className="plx-ghost-pill" onClick={openInvite}>
                <UserPlusIcon width={16} height={16} />
                {t('companies.invite_users')}
              </button>
              {canCreateWorkspace ? (
                <button type="button" className="plx-new-ws" onClick={openCreate}>
                  <PlusIcon width={16} height={16} />
                  {t('shell.newWorkspace')}
                </button>
              ) : null}
            </div>
          </div>
          {actionError ? (
            <p className="plx-action-error" role="alert">
              {actionError}
            </p>
          ) : null}

          {me?.active_tenant_id ? (
            <div className="plx-other-head">
              <h2>{t('companies.brands_in_workspace') || 'Brands in this Workspace'}</h2>
              <hr />
            </div>
          ) : null}
          <div className="plx-ws-grid" data-testid="plx-brands-grid">
            {brandsLoading ? (
              <p className="plx-muted">{t('companies.loading_workspaces2')}</p>
            ) : null}
            {!brandsLoading &&
            normalizedWorkspaceQuery &&
            visibleBrands.length === 0 &&
            visibleOthers.length === 0 ? (
              <p className="plx-workspaces-empty" role="status">
                {t('companies.no_workspace_matches')}
              </p>
            ) : null}
            {needsCompanyPick && !brandsLoading ? (
              <p className="plx-workspaces-empty" role="status" data-testid="select-company-hint">
                {t('selectCompany.body')}
              </p>
            ) : null}
            {visibleBrands.map((b) => (
              <WorkspaceCard
                key={b.id}
                id={b.id}
                kind="brand"
                name={b.name}
                logoUrl={b.logo_url}
                meta={b.primary_website_url || b.status || t('shell.brand') || 'Brand'}
                fav={favorites.includes(b.id)}
                busy={activating === b.id}
                menuOpen={wsMenuFor === b.id}
                onActivate={() => {
                  window.location.assign(`/app/brands/${b.id}`);
                }}
                onToggleFav={() => toggleFav(b.id)}
                onToggleMenu={() => setWsMenuFor((cur) => (cur === b.id ? null : b.id))}
                onCloseMenu={() => setWsMenuFor(null)}
                onInvite={() => {
                  setWsMenuFor(null);
                  setInviteOpen(true);
                }}
                onSettings={() => {
                  setWsMenuFor(null);
                  window.location.assign(`/app/brands/${b.id}/settings?tab=general`);
                }}
                onConnect={() => {
                  setWsMenuFor(null);
                  window.location.assign(`/app/brands/${b.id}/settings?tab=accounts`);
                }}
                onOpenContent={() => {
                  setWsMenuFor(null);
                  window.location.assign(`/app/content?brand=${b.id}`);
                }}
                onApprovals={() => {
                  setWsMenuFor(null);
                  window.location.assign(`/app/brands/${b.id}/settings?tab=approvals`);
                }}
              />
            ))}
            {!normalizedWorkspaceQuery && Boolean(me?.active_tenant_id) ? (
              <button
                type="button"
                className="plx-ws-create"
                onClick={() => router.push('/app/brands/new')}
              >
                <span className="plx-ws-create-plus">
                  <PlusIcon />
                </span>
                <span className="plx-ws-create-label">{t('shell.newBrand') || 'New brand'}</span>
              </button>
            ) : null}
          </div>

          {visibleOthers.length > 0 ? (
            <>
              <div className="plx-other-head">
                <h2>
                  {needsCompanyPick
                    ? t('selectCompany.title')
                    : t('companies.workspaces') || 'Workspaces'}
                </h2>
                <hr />
              </div>
              <div
                className="plx-ws-grid plx-ws-grid--others"
                data-testid={needsCompanyPick ? 'select-company-cards' : 'other-company-cards'}
              >
                {visibleOthers.map((m) => (
                  <WorkspaceCard
                    key={m.tenant_id}
                    id={m.id || m.tenant_id}
                    tenantId={m.tenant_id}
                    name={m.tenant_name}
                    meta={t('shell.workspace') || 'Workspace'}
                    fav={favorites.includes(m.id || m.tenant_id)}
                    busy={activating === m.tenant_id}
                    menuOpen={wsMenuFor === (m.id || m.tenant_id)}
                    onActivate={() => activate(m.tenant_id)}
                    onToggleFav={() => toggleFav(m.id || m.tenant_id)}
                    onToggleMenu={() =>
                      setWsMenuFor((cur) =>
                        cur === (m.id || m.tenant_id) ? null : m.id || m.tenant_id,
                      )
                    }
                    onCloseMenu={() => setWsMenuFor(null)}
                    onInvite={() => {
                      void activate(m.tenant_id, '/app/team');
                    }}
                    onSettings={() => {
                      void activate(m.tenant_id, '/app?settings=workspace');
                    }}
                    onApprovals={() => {
                      void activate(m.tenant_id, '/app/approvals');
                    }}
                  />
                ))}
              </div>
            </>
          ) : null}
        </div>
      )}

      <TeamInviteDialog open={inviteOpen} onClose={() => setInviteOpen(false)} />

      {needWorkspaceOpen ? (
        <div
          className="plx-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => e.target === e.currentTarget && setNeedWorkspaceOpen(false)}
          data-testid="need-workspace-modal"
        >
          <div
            className="plx-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="plx-need-ws-title"
          >
            <button
              type="button"
              className="plx-modal-x"
              aria-label={t('brand.evidence.close')}
              onClick={() => setNeedWorkspaceOpen(false)}
            >
              <CloseIcon />
            </button>
            <h2 className="plx-modal-title-center" id="plx-need-ws-title">
              {t('noWorkspace.title')}
            </h2>
            <p className="plx-muted" style={{ textAlign: 'center' }}>
              {t('noWorkspace.body')}
            </p>
            <button
              type="button"
              className="plx-btn plx-btn--dark plx-btn--block"
              onClick={openCreate}
              data-testid="need-workspace-create"
            >
              {t('noWorkspace.create')}
            </button>
          </div>
        </div>
      ) : null}

      {renameOpen ? (
        <div
          className="plx-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => e.target === e.currentTarget && setRenameOpen(false)}
          data-testid="rename-workspace-modal"
        >
          <div className="plx-modal" role="dialog" aria-modal="true">
            <button
              type="button"
              className="plx-modal-x"
              aria-label={t('brand.evidence.close')}
              onClick={() => setRenameOpen(false)}
            >
              <CloseIcon />
            </button>
            <h2 className="plx-modal-title-center">
              {t('companies.rename_company') || 'Rename workspace'}
            </h2>
            <form onSubmit={(e) => void saveRenamedWorkspace(e)}>
              <label className="plx-label" htmlFor="plx-rename-ws">
                {t('wsPanel.workspace_name')}
              </label>
              <input
                id="plx-rename-ws"
                className="plx-input-sm"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                autoFocus
                data-testid="rename-workspace-input"
              />
              <button
                type="submit"
                className="plx-btn plx-btn--dark plx-btn--block"
                disabled={!renameValue.trim() || renameSaving}
                data-testid="rename-workspace-save"
              >
                {t('account.save')}
              </button>
            </form>
          </div>
        </div>
      ) : null}

      {createOpen ? (
        <div
          className="plx-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => e.target === e.currentTarget && setCreateOpen(false)}
        >
          {createStep === 1 ? (
            <div
              className="plx-modal"
              role="dialog"
              aria-modal="true"
              aria-label={t('companies.create_a_workspace')}
            >
              <button
                type="button"
                className="plx-modal-x"
                aria-label={t('brand.evidence.close')}
                onClick={() => setCreateOpen(false)}
              >
                <CloseIcon />
              </button>
              <h2 className="plx-modal-title-center">{t('companies.create_a_workspace')}</h2>
              <p className="plx-modal-sub-center">
                A workspace is a group of channels and collaborators, a place where you can organize
                your campaigns, workflows and assets.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setCreateStep(2);
                }}
              >
                <label className="plx-label" htmlFor="plx-ws-name">
                  {t('wsPanel.workspace_name')}
                </label>
                <input
                  id="plx-ws-name"
                  className="plx-input-sm"
                  placeholder={t('companies.ph.workspace_name')}
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  autoFocus
                />
                <label className="plx-label" htmlFor="plx-ws-url">
                  {t('brand.connect.urlLabel')}
                </label>
                <input
                  id="plx-ws-url"
                  className="plx-input-sm"
                  placeholder={t('companies.ph.website')}
                  value={wsUrl}
                  onChange={(e) => setWsUrl(e.target.value)}
                />
                <label className="plx-label" htmlFor="plx-ws-tz">
                  {t('wsPanel.workspace_timezone')}
                </label>
                <select
                  id="plx-ws-tz"
                  className="plx-input-sm plx-select"
                  value={wsTz}
                  onChange={(e) => setWsTz(e.target.value)}
                >
                  {timezones.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
                <div className="plx-progress" aria-hidden="true">
                  <span className="is-active" />
                  <span />
                  <span />
                </div>
                <button
                  type="submit"
                  className="plx-btn plx-btn--dark plx-btn--block"
                  disabled={!wsName.trim()}
                >
                  {t('demo.content.next')}
                </button>
              </form>
            </div>
          ) : createStep === 2 ? (
            <div
              className="plx-modal plx-modal--wide"
              role="dialog"
              aria-modal="true"
              aria-label={t('companies.connect_pages')}
            >
              <button
                type="button"
                className="plx-modal-x"
                aria-label={t('brand.evidence.close')}
                onClick={() => setCreateOpen(false)}
              >
                <CloseIcon />
              </button>
              <h2 className="plx-modal-title-center">
                Connect {wsName || 'your workspace'}&apos;s pages
              </h2>
              <p className="plx-modal-sub-center">
                Add all your brands&apos; content channels. You can always add more later.
              </p>
              <div className="plx-platform-grid">
                {PLATFORMS.map((p) => {
                  const network = PLATFORM_NETWORK[p.name];
                  return (
                    <button
                      key={p.name}
                      type="button"
                      className="plx-platform-tile"
                      disabled={createBusy}
                      data-available={network ? 'true' : 'false'}
                      onClick={() => void connectPlatform(p.name)}
                    >
                      <span className="plx-platform-glyph" style={{ background: p.color }}>
                        {initials(p.name)}
                      </span>
                      <span className="plx-platform-name">{t(LABEL_KEYS[p.name] ?? p.name)}</span>
                    </button>
                  );
                })}
              </div>
              {createError ? (
                <p role="alert" className="plx-error">
                  {createError}
                </p>
              ) : null}
              <div className="plx-connect-footer">
                <button type="button" className="plx-link-btn" onClick={() => setCreateStep(1)}>
                  {t('companies.go_back')}
                </button>
                <button
                  type="button"
                  className="plx-btn plx-btn--ghost"
                  onClick={() => setCreateStep(3)}
                >
                  {t('companies.connect_later')}
                </button>
              </div>
              <div className="plx-progress" aria-hidden="true">
                <span className="is-done" />
                <span className="is-active" />
                <span />
              </div>
            </div>
          ) : (
            <div
              className="plx-modal"
              role="dialog"
              aria-modal="true"
              aria-label={t('companies.create_a_page')}
            >
              <button
                type="button"
                className="plx-modal-x"
                aria-label={t('brand.evidence.close')}
                onClick={() => setCreateOpen(false)}
              >
                <CloseIcon />
              </button>
              <h2 className="plx-modal-title-center">{t('companies.create_a_page_for_any')}</h2>
              <form onSubmit={finishCreate}>
                <div className="plx-page-form">
                  <button
                    type="button"
                    className="plx-pic-upload"
                    aria-label={t('companies.add_profile_picture')}
                    onClick={() =>
                      (document.getElementById('plx-page-logo') as HTMLInputElement | null)?.click()
                    }
                  >
                    {pageLogo ? (
                      <img
                        loading="lazy"
                        decoding="async"
                        src={pageLogo}
                        alt=""
                        width={48}
                        height={48}
                      />
                    ) : (
                      <ImageIcon />
                    )}
                    <span>{t('companies.add_profile_picture')}</span>
                    <input
                      id="plx-page-logo"
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      hidden
                      onChange={async (event) => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (!file) return;
                        try {
                          setPageLogo(await readLogoFile(file));
                          setCreateError(null);
                        } catch (err) {
                          setCreateError(
                            t(
                              (err as Error).message === 'size'
                                ? 'brandSettings.general.logoTooBig'
                                : 'brandSettings.general.logoType',
                            ),
                          );
                        }
                      }}
                    />
                  </button>
                  <div className="plx-page-fields">
                    <label className="plx-label" htmlFor="plx-page-name">
                      {t('companies.page_name')}
                    </label>
                    <input
                      id="plx-page-name"
                      className="plx-input-sm"
                      placeholder={t('companies.ph.page_name')}
                      value={pageName}
                      onChange={(e) => setPageName(e.target.value)}
                      autoFocus
                    />
                    <div className="plx-page-meta-row">
                      <div>
                        <span className="plx-mini-label">{t('companies.platform_color')}</span>
                        <input
                          className="plx-color-swatch"
                          type="color"
                          aria-label={t('companies.platform_color')}
                          value={pageColor}
                          onChange={(event) => setPageColor(event.target.value)}
                        />
                      </div>
                      <div>
                        <span className="plx-mini-label">{t('companies.platform_icon')}</span>
                        <span
                          className="plx-icon-swatch"
                          style={{ background: pageColor, color: '#fff' }}
                        >
                          {pageLogo ? (
                            <img
                              loading="lazy"
                              decoding="async"
                              src={pageLogo}
                              alt=""
                              width={18}
                              height={18}
                            />
                          ) : (
                            initials(pageName || wsName || 'P')
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
                <span className="plx-label">{t('companies.content_style')}</span>
                <div
                  className="plx-style-row"
                  role="radiogroup"
                  aria-label={t('companies.content_style')}
                >
                  {(['default', 'classic', 'modern', 'compact'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      role="radio"
                      aria-checked={contentStyle === s}
                      className={contentStyle === s ? 'plx-style is-selected' : 'plx-style'}
                      onClick={() => setContentStyle(s)}
                    >
                      <span
                        className={
                          s === 'default'
                            ? 'plx-style-preview plx-style-preview--default'
                            : 'plx-style-preview'
                        }
                      >
                        {t('companies.ab')}
                      </span>
                      <span className="plx-style-name">{s}</span>
                    </button>
                  ))}
                </div>
                {createError ? (
                  <p role="alert" className="plx-error">
                    {createError}
                  </p>
                ) : null}
                <button
                  type="submit"
                  className="plx-btn plx-btn--soft plx-btn--block"
                  disabled={!pageName.trim() || createBusy}
                >
                  {createBusy ? (
                    <OmaDotsLoader label={t('companies.creating_page')} />
                  ) : (
                    t('companies.create_page')
                  )}
                </button>
              </form>
              <div className="plx-progress" aria-hidden="true">
                <span className="is-done" />
                <span className="is-done" />
                <span className="is-active" />
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function WorkspaceCard(props: {
  id: string;
  tenantId?: string;
  kind?: 'workspace' | 'brand';
  name: string;
  meta?: string;
  fav: boolean;
  busy: boolean;
  menuOpen: boolean;
  onActivate: () => void;
  onToggleFav: () => void;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onInvite: () => void;
  onSettings: () => void;
  onConnect?: () => void;
  onOpenContent?: () => void;
  onApprovals?: () => void;
  logoUrl?: string | null;
}) {
  const t = useT();
  const entityLabel =
    props.kind === 'brand'
      ? t('entity.type.brand') || 'Brand'
      : t('shell.workspace') || 'Workspace';
  const truncate = (n: string) => (n.length > 22 ? `${n.slice(0, 22)}…` : n);
  return (
    <div
      role="button"
      tabIndex={0}
      className="plx-ws-card"
      data-testid={`plx-workspace-card-${props.id}`}
      onClick={props.onActivate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          props.onActivate();
        }
      }}
      aria-label={
        props.kind === 'brand'
          ? `${entityLabel}: ${props.name}`
          : t('companies.open_workspace').replace('{name}', props.name)
      }
    >
      <button
        type="button"
        className={props.fav ? 'plx-ws-star is-fav' : 'plx-ws-star'}
        aria-label={
          props.fav ? t('companies.remove_from_favorites') : t('companies.add_to_favorites')
        }
        onClick={(e) => {
          e.stopPropagation();
          props.onToggleFav();
        }}
      >
        <StarIcon filled={props.fav} />
      </button>
      <span className="plx-ws-avatar">
        {props.logoUrl ? (
          <img loading="lazy" decoding="async" src={props.logoUrl} alt="" width={28} height={28} />
        ) : (
          <ImageIcon width={22} height={22} />
        )}
      </span>
      <span className="plx-ws-name">{truncate(props.name)}</span>
      <span className="plx-ws-meta">{props.meta || 'Workspace'}</span>
      <div className="plx-ws-menu-wrap">
        <button
          type="button"
          className="plx-ws-more"
          aria-label={t('companies.workspace_options').replace('{name}', props.name)}
          aria-expanded={props.menuOpen}
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation();
            props.onToggleMenu();
          }}
        >
          <MoreIcon />
        </button>
        {props.menuOpen ? (
          <div
            className="plx-menu plx-menu--up"
            role="menu"
            data-testid="workspace-card-actions-menu"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleMenuKeyDown}
          >
            <button
              type="button"
              role="menuitem"
              className="plx-menu-item"
              onClick={() => {
                props.onActivate();
                props.onCloseMenu();
              }}
            >
              <BriefcaseIcon />{' '}
              {props.kind === 'brand'
                ? t('companies.open_brand')
                : t('companies.open_workspace_action')}
            </button>
            {props.kind === 'brand' ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="plx-menu-item"
                  onClick={() => {
                    props.onConnect?.();
                    props.onCloseMenu();
                  }}
                >
                  <LinkIcon /> {t('brand.detail.connectCta')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="plx-menu-item"
                  onClick={() => {
                    props.onOpenContent?.();
                    props.onCloseMenu();
                  }}
                >
                  <ImageIcon /> {t('nav.content')}
                </button>
              </>
            ) : (
              <button
                type="button"
                role="menuitem"
                className="plx-menu-item"
                onClick={props.onInvite}
              >
                <UsersIcon /> {t('nav.team')}
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="plx-menu-item"
              onClick={props.onSettings}
            >
              <SettingsIcon />{' '}
              {props.kind === 'brand'
                ? t('companies.brand_settings')
                : t('shell.workspaceSettings')}
            </button>
            <button
              type="button"
              role="menuitem"
              className="plx-menu-item"
              onClick={() => {
                props.onApprovals?.();
                props.onCloseMenu();
              }}
            >
              <CheckSquareIcon /> {t('views.my_approvals')}
            </button>
          </div>
        ) : null}
      </div>
      {props.busy ? <OmaDotsLoaderOverlay label={t('companies.opening_workspace')} /> : null}
    </div>
  );
}
