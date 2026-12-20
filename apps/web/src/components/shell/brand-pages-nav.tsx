'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import type { HomeBrandSummary, HomeData } from '../../lib/home-api';
import { useApiData } from '../../lib/use-api-data';
import { useT } from '../../lib/use-locale';
import { NetworkIcon } from '../content/network-icon';
import { initials } from '../content/post-preview-model';
import { brandNetworks, homeLinks } from '../../lib/home-view-model';
import { BRAND_LOGO_EVENT, setActiveBrandId, useActiveBrandId } from '../../lib/active-brand';
import { Tooltip } from '../ui/tooltip';

/** Planable-style "Pages": workspace brands with their connected network icons. */
export function BrandPagesNav({ collapsed }: { collapsed: boolean }) {
  const t = useT();
  // Shared, session-cached brand list: painted from cache on every navigation and reload,
  // refreshed in the background, and refetched only after a brand write or workspace switch
  // (see stale-while-revalidate in lib/api.ts).
  const primary = useApiData<{ data?: { brand_summaries?: HomeBrandSummary[] } }>(
    '/api/v1/home/brands',
  );
  // Older API without /home/brands: fall back to the full Home payload.
  const legacy = useApiData<{ data?: HomeData }>(
    (primary.error as { status?: number } | null)?.status === 404 ? '/api/v1/home' : null,
  );
  const loaded = primary.data?.data?.brand_summaries ?? legacy.data?.data?.brand_summaries;
  const failed = Boolean(primary.error) && (!legacy.loading || Boolean(legacy.error));
  const [logoOverrides, setLogoOverrides] = useState<Record<string, string | null>>({});
  const brands = useMemo<HomeBrandSummary[] | null>(() => {
    const rows = loaded ?? (failed ? [] : null);
    if (!rows) return null;
    return rows.map((b) => (b.id in logoOverrides ? { ...b, logo_url: logoOverrides[b.id] } : b));
  }, [loaded, failed, logoOverrides]);

  useEffect(() => {
    const onLogo = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; logo_url?: string | null }>).detail;
      if (!detail?.id) return;
      const id = detail.id;
      setLogoOverrides((prev) => ({ ...prev, [id]: detail.logo_url ?? null }));
    };
    window.addEventListener(BRAND_LOGO_EVENT, onLogo);
    return () => window.removeEventListener(BRAND_LOGO_EVENT, onLogo);
  }, []);

  const activeBrand = useActiveBrandId();

  return (
    <div className="oma-nav-group oma-nav-pages">
      <div className="oma-nav-pages__head">
        <span className="oma-nav-heading" id="nav-pages">
          {t('nav.pages')}
        </span>
        <Link
          href="/app/brands/new"
          className="oma-nav-pages__add"
          aria-label={t('brand.list.create')}
        >
          +
        </Link>
      </div>
      {brands === null ? (
        <div className="oma-nav-pages__loading" aria-hidden="true" />
      ) : brands.length === 0 ? (
        <p className="oma-nav-pages__empty">{t('nav.pagesEmpty')}</p>
      ) : (
        <ul className="oma-nav-list" aria-labelledby="nav-pages">
          {brands.map((b) => {
            const active = activeBrand === b.id;
            const link = (
              <Link
                href={homeLinks.brand(b.id)}
                className="oma-nav-link oma-nav-page"
                data-active={active ? 'true' : undefined}
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveBrandId(b.id)}
              >
                <span className="oma-nav-page__avatar" aria-hidden="true">
                  {b.logo_url ? (
                    <img
                      loading="lazy"
                      decoding="async"
                      className="oma-brand-logo__img"
                      src={b.logo_url}
                      alt=""
                    />
                  ) : (
                    initials(b.name)
                  )}
                </span>
                <span className="oma-nav-link-label">{b.name}</span>
                <span className="oma-nav-page__nets">
                  {brandNetworks(b)
                    .slice(0, 4)
                    .map((c) => (
                      <NetworkIcon key={c} channel={c} size={14} />
                    ))}
                </span>
              </Link>
            );
            return (
              <li key={b.id}>
                {collapsed ? (
                  <Tooltip label={b.name}>
                    <span className="oma-nav-tooltip-wrap">{link}</span>
                  </Tooltip>
                ) : (
                  link
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
