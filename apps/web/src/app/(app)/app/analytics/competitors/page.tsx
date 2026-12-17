'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale, useT } from '../../../../../lib/use-locale';
import { listBrandsProduction, type ApiBrandListItem } from '../../../../../lib/campaign-api';
import {
  createCompetitor,
  getCompetitorOverview,
  getCompetitorTimeseries,
  listCompetitors,
  syncCompetitors,
  type Competitor,
  type Overview,
} from '../../../../../lib/competitor-analytics-api';
import './competitors.css';

const PLATFORMS = [
  ['YOUTUBE', 'YouTube'],
  ['X', 'X'],
  ['FACEBOOK', 'Facebook'],
  ['INSTAGRAM', 'Instagram'],
  ['LINKEDIN', 'LinkedIn'],
  ['TIKTOK', 'TikTok'],
] as const;
const number = (value: unknown, locale: string) =>
  value == null
    ? '—'
    : new Intl.NumberFormat(locale.startsWith('ar') ? 'ar' : 'en').format(Number(value));
const percent = (value: unknown) => (value == null ? '—' : `${Number(value).toFixed(1)}%`);

export default function CompetitorsPage() {
  const t = useT();
  const locale = useLocale();
  const ar = locale.startsWith('ar');
  const [brands, setBrands] = useState<ApiBrandListItem[]>([]);
  const [brandId, setBrandId] = useState('');
  const [showBrandPicker, setShowBrandPicker] = useState(false);
  const [competitors, setCompetitors] = useState<Competitor[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [platform, setPlatform] = useState('');
  const [period, setPeriod] = useState('30');
  const [timeseries, setTimeseries] = useState<Awaited<
    ReturnType<typeof getCompetitorTimeseries>
  > | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [accountPlatform, setAccountPlatform] = useState('YOUTUBE');
  const [handle, setHandle] = useState('');
  const [accountId, setAccountId] = useState('');
  const [saving, setSaving] = useState(false);

  const dateRange = useMemo(() => {
    const to = new Date();
    const from = new Date(to);
    from.setDate(from.getDate() - Number(period));
    return { from: from.toISOString(), to: to.toISOString() };
  }, [period]);
  const selectedBrand = brands.find((brand) => brand.id === brandId);

  useEffect(() => {
    void listBrandsProduction()
      .then((items) => {
        setBrands(items);
        setBrandId((current) => current || items[0]?.id || '');
        if (!items.length) setLoading(false);
      })
      .catch((e) => {
        setError(
          e instanceof Error ? e.message : ar ? 'تعذر تحميل البراندات' : 'Unable to load brands',
        );
        setLoading(false);
      });
  }, [ar]);

  const load = useCallback(async () => {
    if (!brandId) return;
    setLoading(true);
    setError(null);
    try {
      const [items, data] = await Promise.all([
        listCompetitors(brandId),
        getCompetitorOverview(dateRange.from, dateRange.to, platform || undefined, brandId),
      ]);
      setCompetitors(items);
      setOverview(data);
      setTimeseries(
        await getCompetitorTimeseries(
          'followersCount',
          dateRange.from,
          dateRange.to,
          platform || undefined,
          brandId,
        ),
      );
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : ar
            ? 'تعذر تحميل تحليلات المنافسين'
            : 'Unable to load competitor analytics',
      );
    } finally {
      setLoading(false);
    }
  }, [ar, brandId, dateRange, platform]);

  useEffect(() => void load(), [load]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!brandId || !name.trim() || (!handle.trim() && !accountId.trim())) return;
    setSaving(true);
    setError(null);
    try {
      await createCompetitor({
        brandId,
        name: name.trim(),
        accounts: [
          {
            platform: accountPlatform,
            handle: handle.trim() || undefined,
            platformAccountId: accountId.trim() || undefined,
          },
        ],
      });
      setName('');
      setHandle('');
      setAccountId('');
      setShowAdd(false);
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : ar ? 'تعذر إضافة المنافس' : 'Unable to add competitor',
      );
    } finally {
      setSaving(false);
    }
  };

  const sync = async () => {
    setSyncing(true);
    setError(null);
    try {
      await syncCompetitors(undefined, brandId);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : ar ? 'تعذر بدء المزامنة' : 'Unable to start sync');
    } finally {
      setSyncing(false);
    }
  };

  const cards = useMemo(() => {
    const brand = overview?.brand ?? {};
    return [
      [
        ar ? 'إجمالي المتابعين' : 'Total followers',
        number(brand.followersCount, locale),
        percent(brand.followersGrowthPct),
      ],
      [ar ? 'المنشورات خلال الفترة' : 'Posts in period', number(brand.postsCount, locale), ''],
      [
        ar ? 'إجمالي التفاعل' : 'Total engagement',
        number(sum(brand.likesCount, brand.commentsCount, brand.sharesCount), locale),
        percent(brand.engagementRate),
      ],
      [
        ar ? 'الوصول / الانطباعات' : 'Reach / impressions',
        `${number(brand.reach, locale)} / ${number(brand.impressions, locale)}`,
        '',
      ],
    ];
  }, [ar, locale, overview]);

  return (
    <div className="oma-pa oma-competitor-analytics" data-testid="analytics-competitors">
      <header className="oma-pa-top">
        <div className="oma-pa-top__start">
          <h1 className="oma-pa-title">
            {t('analytics.nav.competitors') || (ar ? 'تحليلات المنافسين' : 'Competitor analytics')}
          </h1>
        </div>
        <div className="oma-pa-top__end">
          <div className="oma-competitor-picker">
            <button
              className="oma-competitor-picker__trigger"
              type="button"
              onClick={() => setShowBrandPicker((open) => !open)}
              aria-expanded={showBrandPicker}
              aria-haspopup="listbox"
            >
              <span className="oma-competitor-picker__eyebrow">{ar ? 'البراند' : 'Brand'}</span>
              <strong>{selectedBrand?.name || (ar ? 'اختر البراند' : 'Select brand')}</strong>
              <span className="oma-competitor-picker__chevron">⌄</span>
            </button>
            {showBrandPicker ? (
              <div className="oma-competitor-picker__menu" role="listbox">
                {brands.map((brand) => (
                  <button
                    className={brand.id === brandId ? 'is-selected' : ''}
                    key={brand.id}
                    type="button"
                    role="option"
                    aria-selected={brand.id === brandId}
                    onClick={() => {
                      setBrandId(brand.id);
                      setShowBrandPicker(false);
                    }}
                  >
                    <span className="oma-competitor-picker__avatar">
                      {(brand.name || '?').slice(0, 1).toUpperCase()}
                    </span>
                    <span>{brand.name}</span>
                    {brand.id === brandId ? <b>✓</b> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            className="oma-pa-btn"
            type="button"
            onClick={() => void sync()}
            disabled={syncing || !brandId || !competitors.length}
          >
            {syncing ? (ar ? 'جارٍ...' : 'Syncing...') : ar ? 'مزامنة الآن' : 'Sync now'}
          </button>
          <button
            className="oma-pa-btn"
            type="button"
            onClick={() => setShowAdd(true)}
            disabled={!brandId}
          >
            {ar ? 'إضافة منافس' : 'Add competitor'}
          </button>
        </div>
      </header>

      <div
        className="oma-competitor-platforms"
        role="tablist"
        aria-label={ar ? 'المنصة' : 'Platform'}
      >
        <button
          className={`oma-competitor-platform-card${platform ? '' : ' is-active'}`}
          type="button"
          role="tab"
          aria-selected={!platform}
          onClick={() => setPlatform('')}
        >
          <strong>ALL</strong>
          <span>{ar ? 'كل المنصات' : 'All platforms'}</span>
        </button>
        {PLATFORMS.map(([value, label]) => (
          <button
            className={`oma-competitor-platform-card${platform === value ? ' is-active' : ''}`}
            key={value}
            type="button"
            role="tab"
            aria-selected={platform === value}
            onClick={() => setPlatform(value)}
          >
            <strong>
              {value === 'YOUTUBE' ? 'YT' : value === 'INSTAGRAM' ? 'IG' : value.slice(0, 2)}
            </strong>
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="oma-competitor-status">
        <span
          className="oma-competitor-status__dot"
          data-ok={overview?.connectedAccounts.length ? 'true' : 'false'}
        />
        {overview?.connectedAccounts.length
          ? ar
            ? `تم العثور على ${overview.connectedAccounts.length} حساب مربوط`
            : `${overview.connectedAccounts.length} connected brand account(s)`
          : ar
            ? 'لا توجد حسابات علامة تجارية مربوطة'
            : 'No connected brand accounts'}
        <span className="oma-competitor-status__muted">
          {overview
            ? `${ar ? 'آخر قراءة' : 'Updated'} ${new Date(overview.generatedAt).toLocaleString(locale)}`
            : ''}
        </span>
      </div>

      {error ? (
        <div className="oma-competitor-error" role="alert">
          {error}
        </div>
      ) : null}
      {loading ? (
        <div className="oma-pa-empty">
          {ar ? 'جارٍ تحميل البيانات...' : 'Loading benchmark data...'}
        </div>
      ) : null}

      {!loading && !competitors.length ? (
        <section className="oma-pa-card oma-competitor-empty">
          <h2 className="oma-pa-card__title">
            {ar ? 'ابدأ مقارنة الحسابات' : 'Start account benchmarking'}
          </h2>
          <p className="oma-pa-muted">
            {ar
              ? 'أضف حسابًا عامًا لمنافس. لن نطلب OAuth للمنافسين، وستبقى المؤشرات غير المتاحة فارغة بوضوح.'
              : 'Add a public competitor account. Competitors never require OAuth, and unsupported metrics remain clearly unavailable.'}
          </p>
          <div className="oma-competitor-empty__actions">
            <button className="oma-pa-btn" type="button" onClick={() => setShowAdd(true)}>
              {ar ? 'إضافة أول منافس' : 'Add your first competitor'}
            </button>
            <Link className="oma-pa-btn" href="/app/listening/competitors">
              {ar ? 'تتبع الإشارات في Listening' : 'Track mentions in Listening'}
            </Link>
          </div>
        </section>
      ) : null}

      {!loading && overview ? (
        <>
          <section className="oma-pa-kpis oma-competitor-kpis">
            {cards.map(([label, value, delta]) => (
              <article className="oma-pa-kpi" key={label}>
                <span className="oma-pa-kpi__label">{label}</span>
                <strong className="oma-pa-kpi__value">{value}</strong>
                {delta ? <span className="oma-pa-delta">{delta}</span> : null}
              </article>
            ))}
          </section>
          <section className="oma-pa-card oma-competitor-chart-card">
            <div className="oma-pa-card__head">
              <div>
                <h2 className="oma-pa-card__title">{ar ? 'اتجاه المتابعين' : 'Follower trend'}</h2>
                <p className="oma-pa-muted">
                  {ar
                    ? 'تطور آخر لقطات المتابعين الناجحة خلال الفترة المحددة.'
                    : 'Successful follower snapshots across the selected period.'}
                </p>
              </div>
              <div
                className="oma-competitor-period-picker"
                role="tablist"
                aria-label={ar ? 'الفترة الزمنية' : 'Time period'}
              >
                {[
                  ['7', ar ? '7 أيام' : '7 days'],
                  ['30', ar ? '30 يومًا' : '30 days'],
                  ['90', ar ? '90 يومًا' : '90 days'],
                ].map(([value, label]) => (
                  <button
                    className={period === value ? 'is-active' : ''}
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={period === value}
                    onClick={() => setPeriod(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {timeseries?.series.some((series) =>
              series.points.some((point) => point.value != null),
            ) ? (
              <FollowerChart series={timeseries.series} locale={locale} />
            ) : (
              <div className="oma-pa-empty oma-competitor-chart-empty">
                {ar ? 'لا توجد لقطات كافية للرسم بعد.' : 'Not enough snapshots for a chart yet.'}
              </div>
            )}
          </section>
          <section className="oma-pa-card oma-competitor-table-card">
            <div className="oma-pa-card__head">
              <div>
                <h2 className="oma-pa-card__title">
                  {ar ? 'مقارنة الحسابات' : 'Account comparison'}
                </h2>
                <p className="oma-pa-muted">
                  {ar
                    ? 'المؤشرات مأخوذة من آخر لقطة ناجحة لكل حساب.'
                    : 'Metrics come from the latest successful snapshot for each account.'}
                </p>
              </div>
            </div>
            <div className="oma-competitor-table-wrap">
              <table className="oma-competitor-table">
                <thead>
                  <tr>
                    <th>{ar ? 'المنافس' : 'Competitor'}</th>
                    <th>{ar ? 'المنصة' : 'Platform'}</th>
                    <th>{ar ? 'المتابعون' : 'Followers'}</th>
                    <th>{ar ? 'النمو' : 'Growth'}</th>
                    <th>{ar ? 'المنشورات' : 'Posts'}</th>
                    <th>{ar ? 'التفاعل' : 'Engagement'}</th>
                    <th>{ar ? 'الحالة' : 'Status'}</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.competitors.map((row) => (
                    <tr key={String(row.accountId)}>
                      <td>
                        <strong>{String(row.competitorName)}</strong>
                        <small>{String(row.handle || row.displayName || '')}</small>
                      </td>
                      <td>{String(row.platform)}</td>
                      <td>{number(row.followersCount, locale)}</td>
                      <td>{percent(row.followersGrowthPct)}</td>
                      <td>{number(row.postsCount, locale)}</td>
                      <td>{percent(row.engagementRate)}</td>
                      <td>
                        <span
                          className={`oma-competitor-state oma-competitor-state--${String(row.syncStatus).toLowerCase()}`}
                        >
                          {String(row.syncStatus)}
                        </span>
                        {row.lastSyncError ? (
                          <small className="oma-competitor-error-text">
                            {String(row.lastSyncError)}
                          </small>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <div className="oma-competitor-footnote">
            {ar
              ? 'الوصول والانطباعات تظهر كغير متاحة عندما لا تسمح المنصة بقراءتها للحسابات العامة.'
              : 'Reach and impressions remain unavailable when a platform does not expose them for public accounts.'}{' '}
            <Link href="/app/listening/competitors">
              {ar
                ? 'افتح Listening للمقارنة بالإشارات'
                : 'Open Listening for mention-based comparison'}
            </Link>
          </div>
        </>
      ) : null}

      {showAdd ? (
        <div
          className="oma-competitor-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.currentTarget === e.target) setShowAdd(false);
          }}
        >
          <form className="oma-competitor-modal oma-pa-card" onSubmit={submit}>
            <div className="oma-pa-card__head">
              <h2 className="oma-pa-card__title">{ar ? 'إضافة منافس' : 'Add competitor'}</h2>
              <button
                className="oma-pa-iconbtn"
                type="button"
                onClick={() => setShowAdd(false)}
                aria-label={ar ? 'إغلاق' : 'Close'}
              >
                ×
              </button>
            </div>
            <label>
              {ar ? 'اسم المنافس' : 'Competitor name'}
              <input value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label>
              {ar ? 'المنصة' : 'Platform'}
              <select value={accountPlatform} onChange={(e) => setAccountPlatform(e.target.value)}>
                {PLATFORMS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {ar ? 'المعرّف أو اسم المستخدم' : 'Handle or account ID'}
              <input
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder={accountPlatform === 'YOUTUBE' ? 'Channel ID' : '@handle'}
              />
            </label>
            <label>
              {ar ? 'معرّف الحساب اختياري' : 'Platform account ID (optional)'}
              <input value={accountId} onChange={(e) => setAccountId(e.target.value)} />
            </label>
            <div className="oma-competitor-modal__actions">
              <button className="oma-pa-btn" type="button" onClick={() => setShowAdd(false)}>
                {ar ? 'إلغاء' : 'Cancel'}
              </button>
              <button className="oma-pa-btn oma-pa-btn--primary" type="submit" disabled={saving}>
                {saving ? (ar ? 'جارٍ الحفظ...' : 'Saving...') : ar ? 'حفظ' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function FollowerChart({
  series,
  locale,
}: {
  series: Array<{
    competitorName: string;
    platform: string;
    points: Array<{ capturedAt: string; value: number | null }>;
  }>;
  locale: string;
}) {
  const width = 760;
  const height = 250;
  const padding = 28;
  const values = series.flatMap((item) =>
    item.points.flatMap((point) => (point.value == null ? [] : [point.value])),
  );
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const colors = ['#2563eb', '#7c3aed', '#059669', '#ea580c', '#db2777', '#0891b2'];

  return (
    <div className="oma-competitor-chart" role="img" aria-label="Follower trend chart">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {[0, 0.5, 1].map((ratio) => (
          <line
            key={ratio}
            x1={padding}
            x2={width - padding}
            y1={padding + (height - padding * 2) * ratio}
            y2={padding + (height - padding * 2) * ratio}
            className="oma-competitor-chart__grid"
          />
        ))}
        {series.map((item, index) => {
          const points = item.points.filter((point) => point.value != null);
          if (!points.length) return null;
          const path = points
            .map((point, pointIndex) => {
              const x =
                padding + (pointIndex / Math.max(points.length - 1, 1)) * (width - padding * 2);
              const y = height - padding - ((point.value! - min) / range) * (height - padding * 2);
              return `${pointIndex ? 'L' : 'M'} ${x.toFixed(1)} ${y.toFixed(1)}`;
            })
            .join(' ');
          return (
            <path
              key={`${item.competitorName}-${item.platform}`}
              d={path}
              stroke={colors[index % colors.length]}
              className="oma-competitor-chart__line"
            />
          );
        })}
      </svg>
      <div className="oma-competitor-chart__legend">
        {series.map((item, index) => (
          <span key={`${item.competitorName}-${item.platform}`}>
            <i style={{ backgroundColor: colors[index % colors.length] }} />
            {item.competitorName} · {item.platform}
          </span>
        ))}
        <small>
          {new Intl.NumberFormat(locale.startsWith('ar') ? 'ar' : 'en').format(min)} –{' '}
          {new Intl.NumberFormat(locale.startsWith('ar') ? 'ar' : 'en').format(max)}
        </small>
      </div>
    </div>
  );
}

function sum(...values: unknown[]) {
  const numbers = values.filter((value): value is number => typeof value === 'number');
  return numbers.length ? numbers.reduce((a, b) => a + b, 0) : null;
}
