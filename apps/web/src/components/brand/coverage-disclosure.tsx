'use client';

import { useT } from '../../lib/use-locale';
import { statusLabel } from '../ui/status-chip';
import { fieldLabel } from './profile-sections';

const MAX_LISTED_PAGES = 8;

type Translate = (key: string) => string;

/** Translated value for a programmatic code, or the honest generic fallback. */
function codeLabel(t: Translate, prefix: string, code: string, fallbackKey: string): string {
  const key = `${prefix}.${code}`;
  const value = t(key);
  if (value && value !== key) return value;
  const fallback = t(fallbackKey);
  return fallback && fallback !== fallbackKey ? fallback : statusLabel(t, code);
}

/** Wrapping stat list: long coverage figures never truncate mid-sentence. */
function StatList({
  items,
  testId,
}: {
  items: Array<{ label: string; value: string | number }>;
  testId?: string;
}) {
  return (
    <ul className="oma-coverage-stats" data-testid={testId}>
      {items.map((item) => (
        <li key={item.label}>
          <span className="oma-muted">{item.label}</span> <strong>{item.value}</strong>
        </li>
      ))}
    </ul>
  );
}

function ChipList({ items, testId }: { items: string[]; testId?: string }) {
  return (
    <ul className="oma-brand-tag-list oma-coverage-chips" data-testid={testId}>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

/**
 * Strategy confidence weights mirrored from the domain scanner
 * (STRATEGY_CONFIDENCE) so scans recorded before clean-text pages were
 * counted still show a confidence derived from their actual pages.
 */
const STRATEGY_CONFIDENCE: Record<string, number> = {
  STRUCTURED_DATA: 0.92,
  EMBEDDED_STATE: 0.84,
  JSON_API: 0.88,
  GRAPHQL: 0.88,
  FEED: 0.82,
  SEMANTIC_DOM: 0.7,
  CLEAN_TEXT: 0.55,
  AI_SUGGESTION: 0.45,
};

function PageList({
  pages,
  t,
  testId,
}: {
  pages: { url: string; reason: string }[];
  t: (key: string) => string;
  testId?: string;
}) {
  if (!pages.length) return <span data-testid={testId}>{t('brand.coverage.noneListed')}</span>;
  const shown = pages.slice(0, MAX_LISTED_PAGES);
  const rest = pages.length - shown.length;
  return (
    <ul className="oma-coverage-pages" data-testid={testId}>
      {shown.map((p) => (
        <li key={`${p.url}-${p.reason}`}>
          <span className="oma-ltr">{p.url}</span>{' '}
          <span className="oma-muted">({statusLabel(t, p.reason)})</span>
        </li>
      ))}
      {rest > 0 ? (
        <li className="oma-muted">
          {t('brand.coverage.moreItems').replace('{count}', String(rest))}
        </li>
      ) : null}
    </ul>
  );
}

type CoverageSnapshot = {
  required_missing?: string[];
  unknown_fields?: string[];
  unknown_field_counts?: Record<string, number>;
  catalog_rejected_store_locations?: number;
  catalog_incomplete_products?: number;
  failed_pages?: { url: string; reason: string }[];
  skipped_pages?: { url: string; reason: string }[];
  pages_fetched?: number;
  pages_failed?: number;
  scan_max_pages?: number;
  pages_discovered?: number;
  products_discovered?: number;
  services_discovered?: number;
  pages_js_rendered?: number;
  pages_js_render_attempted?: number;
  pages_js_render_failed?: number;
  js_render_errors?: string[];
  js_render_error_details?: string[];
  js_render_launch_detail?: string | null;
  js_render_mode?: string;
  scan_engine?: string;
  extractor_version?: number | null;
  pages_refetched_extractor_upgrade?: number;
  js_render_decision_reasons?: Record<string, number>;
  js_render_budget?: number | null;
  pages_js_render_not_adopted?: number;
  product_source_counts?: Record<string, number>;
  embedded_state_products?: number;
  json_api_products?: number;
  json_api_endpoints_discovered?: number;
  json_api_endpoints_tried?: number;
  json_api_endpoints_failed?: number;
  json_api_bundles_fetched?: number;
  json_api_patterns_seen?: number;
  json_api_rejected_cross_origin?: number;
  json_api_failures?: { url: string; reason: string }[];
  coverage_report?: {
    discovered: number;
    scanned: number;
    unchanged: number;
    failed: number;
    deduped: number;
    skipped_robots: number;
    remaining: number;
    coverage_percent: number;
    complete: boolean;
  } | null;
  scanner_intelligence?: {
    strategy_counts?: Record<string, number>;
    markdown_pages?: number;
    feeds_discovered?: number;
    feed_entries?: number;
    hreflang_alternates?: number;
    schema_items?: number;
    schema_missing_fields?: number;
    sitemap_images?: number;
    sitemap_videos?: number;
    quality?: {
      averageConfidence?: number;
      notExtractedReasons?: Record<string, number>;
    };
    change_event_counts?: Record<string, number>;
    change_events?: Array<{
      name: string;
      type: string;
      before?: string | null;
      after?: string | null;
    }>;
  } | null;
  scan_stages?: Record<string, { state: string; detail?: string; count?: number }> | null;
  watchdog?: { reason: string; finalized_at: string } | null;
  differential?: {
    added: number;
    changed: number;
    removed: number;
    unchanged: number;
  } | null;
} | null;

/**
 * Semrush-authority coverage presentation: which subset the figure covers,
 * and what remains unknown or failed — never implied as a complete site audit.
 */
export function CoverageDisclosure({
  coverage,
  scanStatus,
}: {
  coverage: CoverageSnapshot;
  scanStatus?: string | null;
}) {
  const t = useT();
  if (!coverage && !scanStatus) return null;

  const requiredMissing = coverage?.required_missing ?? [];
  const unknownFields = coverage?.unknown_fields ?? [];
  const failed = coverage?.failed_pages ?? [];
  const skipped = coverage?.skipped_pages ?? [];

  return (
    <section
      className="oma-plx-listening-panel oma-coverage-disclosure"
      aria-labelledby="coverage-disclosure-title"
    >
      <h3 id="coverage-disclosure-title">{t('brand.coverage.title')}</h3>
      <p className="oma-muted">{t('brand.coverage.subsetBody')}</p>
      <dl className="oma-detail-dl">
        {coverage?.scan_stages ? (
          <div>
            <dt>{t('brand.coverage.stages')}</dt>
            <dd data-testid="coverage-scan-stages">
              <ul className="oma-coverage-stats">
                {(['catalog', 'products', 'profile', 'deep'] as const).map((stage) => {
                  const row = coverage.scan_stages?.[stage];
                  if (!row) return null;
                  const detailKey = row.detail ? `brand.coverage.stageDetail.${row.detail}` : null;
                  const detailText = detailKey ? t(detailKey) : '';
                  return (
                    <li key={stage}>
                      <span>{t(`brand.coverage.stage.${stage}`)}</span>
                      <strong>{t(`brand.coverage.stageState.${row.state}`)}</strong>
                      {typeof row.count === 'number' ? (
                        <span>
                          {t('brand.coverage.stageCount').replace('{count}', String(row.count))}
                        </span>
                      ) : null}
                      {detailText && detailText !== detailKey ? <span>{detailText}</span> : null}
                    </li>
                  );
                })}
              </ul>
              {coverage.watchdog ? (
                <p className="oma-muted">{t('brand.coverage.watchdogFinalized')}</p>
              ) : null}
            </dd>
          </div>
        ) : null}
        {coverage?.coverage_report ? (
          <div>
            <dt>{t('brand.coverage.siteCoverage')}</dt>
            <dd data-testid="coverage-site-coverage">
              <strong>{coverage.coverage_report.coverage_percent}%</strong>{' '}
              {coverage.coverage_report.complete
                ? t('brand.coverage.siteCoverageComplete')
                : t('brand.coverage.siteCoverageIncomplete')}
              <StatList
                items={[
                  {
                    label: t('brand.coverage.count.scanned'),
                    value: coverage.coverage_report.scanned,
                  },
                  {
                    label: t('brand.coverage.count.discovered'),
                    value: coverage.coverage_report.discovered,
                  },
                  {
                    label: t('brand.coverage.count.unchanged'),
                    value: coverage.coverage_report.unchanged,
                  },
                  {
                    label: t('brand.coverage.count.failed'),
                    value: coverage.coverage_report.failed,
                  },
                  {
                    label: t('brand.coverage.count.robots'),
                    value: coverage.coverage_report.skipped_robots,
                  },
                  {
                    label: t('brand.coverage.count.deduped'),
                    value: coverage.coverage_report.deduped,
                  },
                  {
                    label: t('brand.coverage.count.remaining'),
                    value: coverage.coverage_report.remaining,
                  },
                ]}
              />
            </dd>
          </div>
        ) : null}
        {coverage?.differential ? (
          <div>
            <dt>{t('brand.coverage.differential')}</dt>
            <dd data-testid="coverage-differential">
              {t('brand.coverage.differentialDetail')
                .replace('{added}', String(coverage.differential.added))
                .replace('{changed}', String(coverage.differential.changed))
                .replace('{removed}', String(coverage.differential.removed))
                .replace('{unchanged}', String(coverage.differential.unchanged))}
            </dd>
          </div>
        ) : null}
        {coverage?.pages_fetched != null && coverage.scan_max_pages != null ? (
          <div>
            <dt>{t('brand.coverage.pageBudget')}</dt>
            <dd data-testid="coverage-page-budget">
              {t('brand.coverage.pageBudgetDetail')
                .replace('{fetched}', String(coverage.pages_fetched))
                .replace('{max}', String(coverage.scan_max_pages))
                .replace(
                  '{hitLimit}',
                  coverage.pages_fetched >= coverage.scan_max_pages
                    ? t('brand.coverage.pageBudgetHitLimit')
                    : t('brand.coverage.pageBudgetBelowLimit'),
                )}
            </dd>
          </div>
        ) : null}
        {coverage?.products_discovered != null ? (
          <div>
            <dt>{t('brand.coverage.discoveryTotals')}</dt>
            <dd>
              {t('brand.coverage.discoveryTotalsDetail')
                .replace('{products}', String(coverage.products_discovered ?? 0))
                .replace('{services}', String(coverage.services_discovered ?? 0))
                .replace('{pages}', String(coverage.pages_discovered ?? 0))}
            </dd>
          </div>
        ) : null}
        {coverage?.catalog_rejected_store_locations != null ||
        coverage?.catalog_incomplete_products != null ? (
          <div>
            <dt>{t('brand.coverage.catalogQuality')}</dt>
            <dd data-testid="coverage-catalog-quality">
              {t('brand.coverage.catalogQualityDetail')
                .replace('{rejected}', String(coverage.catalog_rejected_store_locations ?? 0))
                .replace('{incomplete}', String(coverage.catalog_incomplete_products ?? 0))}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>{t('brand.coverage.requiredMissing')}</dt>
          <dd data-testid="coverage-required-missing">
            {requiredMissing.length ? (
              <ul className="oma-brand-tag-list">
                {requiredMissing.map((k) => (
                  <li key={k}>{fieldLabel(t, k)}</li>
                ))}
              </ul>
            ) : (
              t('brand.coverage.noneListed')
            )}
          </dd>
        </div>
        <div>
          <dt>{t('brand.coverage.unknownFields')}</dt>
          <dd data-testid="coverage-unknown-fields">
            {unknownFields.length ? (
              <ul className="oma-brand-tag-list">
                {[...new Set(unknownFields)].map((k) => {
                  const count = coverage?.unknown_field_counts?.[k];
                  return (
                    <li key={k}>
                      {fieldLabel(t, k)}
                      {count && count > 1 ? ` ×${count}` : ''}
                    </li>
                  );
                })}
              </ul>
            ) : (
              t('brand.coverage.noneListed')
            )}
          </dd>
        </div>
        <div>
          <dt>{t('brand.coverage.failedPages')}</dt>
          <dd>
            {failed.length === 0 && (coverage?.pages_failed ?? 0) > 0 ? (
              <span data-testid="coverage-failed-pages">
                {t('brand.coverage.failedPagesPending').replace(
                  '{count}',
                  String(coverage?.pages_failed ?? 0),
                )}
              </span>
            ) : (
              <PageList pages={failed} t={t} testId="coverage-failed-pages" />
            )}
          </dd>
        </div>
        <div>
          <dt>{t('brand.coverage.skippedPages')}</dt>
          <dd>
            <PageList pages={skipped} t={t} />
          </dd>
        </div>
        {coverage?.product_source_counts || coverage?.json_api_endpoints_discovered != null ? (
          <div>
            <dt>{t('brand.coverage.jsData')}</dt>
            <dd data-testid="coverage-js-data">
              <StatList
                items={[
                  {
                    label: t('brand.coverage.count.embedded'),
                    value: coverage.embedded_state_products ?? 0,
                  },
                  {
                    label: t('brand.coverage.count.apiProducts'),
                    value: coverage.json_api_products ?? 0,
                  },
                  {
                    label: t('brand.coverage.count.endpointsDiscovered'),
                    value: coverage.json_api_endpoints_discovered ?? 0,
                  },
                  {
                    label: t('brand.coverage.count.endpointsTried'),
                    value: coverage.json_api_endpoints_tried ?? 0,
                  },
                  {
                    label: t('brand.coverage.count.endpointsFailed'),
                    value: coverage.json_api_endpoints_failed ?? 0,
                  },
                  {
                    label: t('brand.coverage.count.bundles'),
                    value: coverage.json_api_bundles_fetched ?? 0,
                  },
                  ...(coverage.json_api_patterns_seen != null
                    ? [
                        {
                          label: t('brand.coverage.count.patterns'),
                          value: coverage.json_api_patterns_seen,
                        },
                        {
                          label: t('brand.coverage.count.crossOrigin'),
                          value: coverage.json_api_rejected_cross_origin ?? 0,
                        },
                      ]
                    : []),
                ]}
              />
              {coverage.product_source_counts &&
              Object.keys(coverage.product_source_counts).length > 0 ? (
                <>
                  <span className="oma-muted">{t('brand.coverage.sourcesLabel')}</span>
                  <ChipList
                    items={Object.entries(coverage.product_source_counts).map(
                      ([source, count]) =>
                        `${codeLabel(t, 'brand.coverage.source', source, 'brand.coverage.source.UNKNOWN')} ×${count}`,
                    )}
                  />
                </>
              ) : null}
            </dd>
          </div>
        ) : null}
        {coverage?.scanner_intelligence ? (
          <>
            <div>
              <dt>{t('brand.coverage.scannerIntelligence')}</dt>
              <dd data-testid="coverage-scanner-intelligence">
                {(() => {
                  const intel = coverage.scanner_intelligence;
                  const counts: Record<string, number> = { ...(intel.strategy_counts ?? {}) };
                  // Scans recorded before clean-text pages were counted as a
                  // strategy: derive it from the actual clean pages found.
                  if ((intel.markdown_pages ?? 0) > 0 && !counts.CLEAN_TEXT) {
                    counts.CLEAN_TEXT = intel.markdown_pages ?? 0;
                  }
                  const strategies = Object.entries(counts).filter(([, c]) => c > 0);
                  const recorded = intel.quality?.averageConfidence ?? 0;
                  let weighted = 0;
                  let total = 0;
                  for (const [strategy, count] of strategies) {
                    const w = STRATEGY_CONFIDENCE[strategy];
                    if (w != null) {
                      weighted += w * count;
                      total += count;
                    }
                  }
                  const confidence = recorded > 0 ? recorded : total ? weighted / total : 0;
                  return (
                    <>
                      {strategies.length ? (
                        <ChipList
                          testId="coverage-strategies"
                          items={strategies.map(
                            ([strategy, count]) =>
                              `${codeLabel(t, 'brand.coverage.strategy', strategy, 'status.enum.UNKNOWN')} ×${count}`,
                          )}
                        />
                      ) : (
                        <p className="oma-muted">{t('brand.coverage.strategiesNone')}</p>
                      )}
                      {confidence > 0 ? (
                        <StatList
                          items={[
                            {
                              label: t('brand.coverage.averageConfidence'),
                              value: `${Math.round(confidence * 100)}%`,
                            },
                            {
                              label: t('brand.coverage.count.markdown'),
                              value: intel.markdown_pages ?? 0,
                            },
                            {
                              label: t('brand.coverage.count.feeds'),
                              value: intel.feeds_discovered ?? 0,
                            },
                            {
                              label: t('brand.coverage.count.feedEntries'),
                              value: intel.feed_entries ?? 0,
                            },
                            {
                              label: t('brand.coverage.count.hreflang'),
                              value: intel.hreflang_alternates ?? 0,
                            },
                            {
                              label: t('brand.coverage.count.schema'),
                              value: intel.schema_items ?? 0,
                            },
                            {
                              label: t('brand.coverage.count.schemaMissing'),
                              value: intel.schema_missing_fields ?? 0,
                            },
                            {
                              label: t('brand.coverage.count.sitemapImages'),
                              value: intel.sitemap_images ?? 0,
                            },
                            {
                              label: t('brand.coverage.count.sitemapVideos'),
                              value: intel.sitemap_videos ?? 0,
                            },
                          ]}
                        />
                      ) : (
                        <>
                          <p className="oma-muted">{t('brand.coverage.confidenceNone')}</p>
                          <StatList
                            items={[
                              {
                                label: t('brand.coverage.count.markdown'),
                                value: intel.markdown_pages ?? 0,
                              },
                              {
                                label: t('brand.coverage.count.feeds'),
                                value: intel.feeds_discovered ?? 0,
                              },
                              {
                                label: t('brand.coverage.count.feedEntries'),
                                value: intel.feed_entries ?? 0,
                              },
                              {
                                label: t('brand.coverage.count.hreflang'),
                                value: intel.hreflang_alternates ?? 0,
                              },
                              {
                                label: t('brand.coverage.count.schema'),
                                value: intel.schema_items ?? 0,
                              },
                              {
                                label: t('brand.coverage.count.schemaMissing'),
                                value: intel.schema_missing_fields ?? 0,
                              },
                              {
                                label: t('brand.coverage.count.sitemapImages'),
                                value: intel.sitemap_images ?? 0,
                              },
                              {
                                label: t('brand.coverage.count.sitemapVideos'),
                                value: intel.sitemap_videos ?? 0,
                              },
                            ]}
                          />
                        </>
                      )}
                    </>
                  );
                })()}
              </dd>
            </div>
            {coverage.scanner_intelligence.quality?.notExtractedReasons &&
            Object.keys(coverage.scanner_intelligence.quality.notExtractedReasons).length > 0 ? (
              <div>
                <dt>{t('brand.coverage.notExtracted')}</dt>
                <dd data-testid="coverage-not-extracted">
                  <ChipList
                    items={Object.entries(
                      coverage.scanner_intelligence.quality.notExtractedReasons,
                    ).map(
                      ([reason, count]) =>
                        `${codeLabel(t, 'brand.coverage.missing', reason, 'status.enum.UNKNOWN')} ×${count}`,
                    )}
                  />
                </dd>
              </div>
            ) : null}
            {coverage.scanner_intelligence.change_events &&
            coverage.scanner_intelligence.change_events.length > 0 ? (
              <div>
                <dt>{t('brand.coverage.changeEvents')}</dt>
                <dd data-testid="coverage-change-events">
                  <ul className="oma-coverage-pages">
                    {coverage.scanner_intelligence.change_events.slice(0, 8).map((event, i) => (
                      <li key={`${event.name}-${event.type}-${i}`}>
                        {event.name} —{' '}
                        {codeLabel(t, 'brand.coverage.change', event.type, 'status.enum.UNKNOWN')}
                        {event.before || event.after
                          ? ` (${event.before ?? '—'} ← ${event.after ?? '—'})`
                          : ''}
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
          </>
        ) : null}
        {coverage?.js_render_mode ? (
          <>
            <div>
              <dt>{t('brand.coverage.jsRender')}</dt>
              <dd data-testid="coverage-js-render">
                <StatList
                  items={[
                    {
                      label: t('brand.coverage.engineLabel'),
                      value: coverage.scan_engine
                        ? codeLabel(
                            t,
                            'brand.coverage.engine',
                            coverage.scan_engine,
                            'status.enum.UNKNOWN',
                          )
                        : t('status.enum.UNKNOWN'),
                    },
                    {
                      label: t('brand.coverage.renderModeLabel'),
                      value: codeLabel(
                        t,
                        'brand.coverage.renderMode',
                        coverage.js_render_mode,
                        'status.enum.UNKNOWN',
                      ),
                    },
                    {
                      label: t('brand.coverage.count.rendered'),
                      value: coverage.pages_js_rendered ?? 0,
                    },
                    {
                      label: t('brand.coverage.count.attempted'),
                      value: coverage.pages_js_render_attempted ?? 0,
                    },
                    {
                      label: t('brand.coverage.count.renderFailed'),
                      value: coverage.pages_js_render_failed ?? 0,
                    },
                  ]}
                />
              </dd>
            </div>
            {coverage.js_render_decision_reasons &&
            Object.keys(coverage.js_render_decision_reasons).length > 0 ? (
              <div>
                <dt>{t('brand.coverage.jsRenderDecisions')}</dt>
                <dd data-testid="coverage-js-render-decisions">
                  <ChipList
                    items={Object.entries(coverage.js_render_decision_reasons).map(
                      ([reason, count]) =>
                        `${codeLabel(t, 'brand.coverage.renderDecision', reason, 'brand.coverage.renderDecision.unknown')} ×${count}`,
                    )}
                  />
                </dd>
              </div>
            ) : null}
            {(coverage.pages_refetched_extractor_upgrade ?? 0) > 0 ? (
              <div>
                <dt>{t('brand.coverage.extractorRefetch')}</dt>
                <dd data-testid="coverage-extractor-refetch">
                  {t('brand.coverage.extractorRefetchDetail')
                    .replace('{count}', String(coverage.pages_refetched_extractor_upgrade))
                    .replace('{version}', String(coverage.extractor_version ?? '—'))}
                </dd>
              </div>
            ) : null}
            {(coverage.js_render_errors?.length ?? 0) > 0 ? (
              <div>
                <dt>{t('brand.coverage.jsRenderErrors')}</dt>
                <dd data-testid="coverage-js-render-errors">
                  <ChipList
                    items={coverage.js_render_errors!.map((code) =>
                      codeLabel(
                        t,
                        'brand.coverage.renderError',
                        code,
                        'brand.coverage.renderError.unknown',
                      ),
                    )}
                  />
                </dd>
              </div>
            ) : null}
            {(coverage.js_render_error_details?.length ?? 0) > 0 ? (
              <div>
                <dt>{t('brand.coverage.jsRenderErrorDetails')}</dt>
                <dd data-testid="coverage-js-render-error-details">
                  <ul className="oma-coverage-pages">
                    {coverage.js_render_error_details!.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
            {(coverage.pages_js_render_failed ?? 0) > 0 && (coverage.pages_js_rendered ?? 0) > 0 ? (
              <p className="oma-muted" role="status">
                {t('brand.coverage.jsRenderPartialHint')}
              </p>
            ) : null}
            {coverage.js_render_errors?.includes('PLAYWRIGHT_LAUNCH_FAILED') ? (
              <div
                className="oma-banner oma-banner-warning"
                role="status"
                data-testid="coverage-js-chromium-fix"
              >
                <strong>{t('brand.coverage.chromiumFixTitle')}</strong>
                <p>{t('brand.coverage.chromiumFixBody')}</p>
                <p className="oma-muted">
                  <code>{t('brand.coverage.chromiumFixCommand')}</code>
                </p>
                {coverage.js_render_launch_detail ? (
                  <p className="oma-muted" data-testid="coverage-js-launch-detail">
                    {t('brand.coverage.chromiumFixDetail')}: {coverage.js_render_launch_detail}
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </dl>
    </section>
  );
}
