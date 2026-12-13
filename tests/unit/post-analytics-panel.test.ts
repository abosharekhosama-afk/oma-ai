import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// Resolve React from the web app so the component and the renderer share one instance.
import * as React from '../../apps/web/node_modules/react';
import { renderToStaticMarkup } from '../../apps/web/node_modules/react-dom/server';

(globalThis as { React?: typeof React }).React = React;

vi.mock('@oma/ui/controls', () => ({
  useOmaFeedback: () => ({ notification: { open: () => {} } }),
}));

const panel = await import('../../apps/web/src/components/content/post-analytics-panel');
const { LocaleContext } = await import('../../apps/web/src/lib/locale-context');
const { ToastProvider } = await import('../../apps/web/src/components/ui/toast');
const { createElement } = React;

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const en = JSON.parse(read('packages/i18n/messages/en.json')) as Record<string, string>;
const ar = JSON.parse(read('packages/i18n/messages/ar.json')) as Record<string, string>;

const withLocale = (locale: 'en' | 'ar', node: React.ReactElement) =>
  renderToStaticMarkup(createElement(LocaleContext.Provider, { value: locale }, node));

describe('post analytics panel helpers', () => {
  it('formats metrics compactly and engagement rate as a percentage', () => {
    expect(panel.formatMetric('impressions', null, 'en')).toBe('—');
    expect(panel.formatMetric('impressions', 1234, 'en')).toBe('1,234');
    expect(panel.formatMetric('impressions', 12_500, 'en')).toBe('12.5K');
    expect(panel.formatMetric('impressions', 2_500_000, 'en')).toBe('2.5M');
    expect(panel.formatMetric('engagement_rate', 0.0734, 'en')).toBe('7.34%');
    // Arabic UI still uses Latin digits so numbers line up with the dashboards.
    expect(panel.formatMetric('likes', 1234, 'ar')).toBe('1,234');
  });

  it('renders the vs-average badge in Arabic and English, and nothing without a baseline', () => {
    const above = (l: 'en' | 'ar') =>
      withLocale(
        l,
        createElement(panel.VsAverageBadge, { verdict: 'above', deltaPct: 23.4, locale: l }),
      );
    expect(above('en')).toContain('▲ 23.4% above average');
    expect(above('ar')).toContain('أعلى من المتوسط بـ 23.4%');
    expect(above('en')).toContain('data-verdict="above"');
    expect(
      withLocale(
        'ar',
        createElement(panel.VsAverageBadge, { verdict: 'below', deltaPct: -12, locale: 'ar' }),
      ),
    ).toContain('أقل من المتوسط بـ 12%');
    expect(
      withLocale(
        'en',
        createElement(panel.VsAverageBadge, {
          verdict: 'insufficient',
          deltaPct: null,
          locale: 'en',
        }),
      ),
    ).toBe('');
  });

  it('draws the time series chart from the window points and the latest reading', () => {
    const metrics = (impressions: number) => ({
      impressions,
      reach: null,
      views: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
      clicks: null,
      engagement_rate: null,
    });
    const target = {
      series: [
        { at: '2026-12-10T00:00:00Z', label: 'H24' as const, metrics: metrics(100) },
        { at: '2026-12-14T00:00:00Z', label: 'latest' as const, metrics: metrics(300) },
      ],
    } as never;
    const pts = panel.chartPoints(target, 'impressions', (l) => l);
    expect(pts.map((p) => p.value)).toEqual([100, 300]);
    expect(panel.chartPoints(target, 'reach', (l) => l)).toEqual([]);
    const html = renderToStaticMarkup(
      createElement(panel.MetricChart, { points: pts, metric: 'impressions', locale: 'en' }),
    );
    expect(html).toContain('data-testid="post-analytics-chart"');
    expect(html).toContain('<polyline');
    expect(html).toContain('>H24<');
    // one reading = a dot, no line
    const one = renderToStaticMarkup(
      createElement(panel.MetricChart, {
        points: pts.slice(0, 1),
        metric: 'impressions',
        locale: 'en',
      }),
    );
    expect(one).not.toContain('<polyline');
    expect(one).toContain('<circle');
  });

  it('combines refresh state across platforms: allowed when any can refresh', () => {
    const t = (state: unknown, published = true) =>
      ({ publish_state: published ? 'PUBLISHED' : 'QUEUED', refresh: state }) as never;
    const ok = { allowed: true, reason: null, retry_at: null };
    const recent = { allowed: false, reason: 'recent', retry_at: '2026-12-14T12:05:00Z' };
    const nope = { allowed: false, reason: 'not_trackable', retry_at: null };
    expect(panel.combineRefresh([t(recent), t(ok)])).toEqual(ok);
    expect(panel.combineRefresh([t(nope), t(recent)])).toEqual(recent);
    expect(panel.combineRefresh([t(ok, false)])).toBeNull();
    expect(panel.combineRefresh([])).toBeNull();
  });

  it('shows a loading state first (data loads on mount)', () => {
    const html = withLocale(
      'ar',
      createElement(
        ToastProvider,
        null,
        createElement(panel.PostAnalyticsPanel, { contentId: 'c1', brandId: 'b1' }),
      ),
    );
    expect(html).toContain('data-testid="post-analytics-loading"');
    expect(html).toContain('جاري تحميل التحليلات');
  });
});

describe('post card wiring', () => {
  it('adds a labelled "Analytics & Engagement" button and panel to the post card', () => {
    const client = read('apps/web/src/app/(app)/app/content/content-client.tsx');
    expect(client).toContain('PostAnalyticsPanel');
    expect(client).toContain('data-testid="content-modal-analytics"');
    expect(client).toContain("t('content.analytics.title')");
    expect(client).toContain("search.get('panel') === 'analytics'");
    expect(client).toContain('brandId={selected.brandId}');
  });

  it('links the schedule post card to the analytics tab', () => {
    const schedule = read('apps/web/src/app/(app)/app/schedule/schedule-client.tsx');
    expect(schedule).toContain('panel=analytics');
    expect(schedule).toContain('schedule-open-post-analytics');
  });

  it('has Arabic and English copy for every key the panel uses', () => {
    const src = read('apps/web/src/components/content/post-analytics-panel.tsx');
    const keys = new Set<string>();
    for (const m of src.matchAll(/t\(\s*'(content\.analytics\.[\w.]+)'/g))
      if (!m[1]!.endsWith('.')) keys.add(m[1]!);
    // keys built from a suffix
    const dynamic = [
      ...[
        'impressions',
        'reach',
        'views',
        'likes',
        'comments',
        'shares',
        'saves',
        'clicks',
        'engagement_rate',
      ].map((k) => 'content.analytics.metric.' + k),
      ...[
        'not_published',
        'no_data_yet',
        'unsupported',
        'needs_reconnect',
        'fetch_failed',
        'not_connected',
        'no_external_id',
      ].map((k) => 'content.analytics.status.' + k),
      ...['H24', 'D7', 'D30', 'latest'].map((k) => 'content.analytics.window.' + k),
      ...['platform_format', 'platform'].map((k) => 'content.analytics.baseline.' + k),
      ...[
        'scheduled',
        'ok',
        'complete',
        'failed',
        'no_data',
        'rate_limited',
        'reauth',
        'permission',
        'unsupported',
        'no_external_id',
        'refresh_requested',
        'none',
      ].map((k) => 'content.analytics.tracking.status.' + k),
      'errors.insights_refresh_unavailable',
    ];
    for (const k of [...keys, ...dynamic]) {
      expect(en[k], k).toBeTruthy();
      expect(ar[k], k).toMatch(/[\u0600-\u06FF]/);
    }
    expect(ar['content.analytics.title']).toBe('التحليلات والتفاعل');
  });
});
