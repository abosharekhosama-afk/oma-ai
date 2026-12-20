'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  dismissAiSuggestion,
  getAiInsights,
  listAiListeningAlerts,
  listAiSuggestions,
  listAiWarnings,
  recomputeAi,
  snoozeAiSuggestion,
  type AiInsights,
  type AiListeningAlert,
  type AiSuggestion,
  type AiWarning,
} from '../../lib/ads-ai-api';
import { adsErrorMessage, formatAdsMoney, formatAdsNumber } from '../../lib/ads-api';
import { useLocale, useT } from '../../lib/use-locale';
import { EmptyState, ErrorState } from '../ui/empty-state';
import { PageSkeleton } from '../ui/page-skeleton';
import { useToast } from '../ui/toast';
import type { AdsWizardPrefill } from './ads-create-wizard';
import {
  AiGeneratedAt,
  AiMetricsList,
  AiScoreBadge,
  AiSourceBadge,
  AiWarningCard,
  aiAudienceSummary,
  aiBudgetSummary,
  aiObjectiveLabel,
  aiPlatformLabel,
  aiSentimentLabel,
  aiSentimentTone,
  listeningAlertToPrefill,
  suggestionToPrefill,
} from './ads-ai-shared';

type AiTab = 'suggestions' | 'warnings' | 'insights' | 'listening';
const AI_TABS: AiTab[] = ['suggestions', 'warnings', 'insights', 'listening'];

type TabState<T> = { loading: boolean; error: string | null; data: T | null };
const idle = <T,>(): TabState<T> => ({ loading: true, error: null, data: null });

/**
 * AI section inside Ads & Promotion. Rendered only for ads.manage members
 * (the parent gates it with the same rule as the ads nav item). Every tab
 * loads independently with honest empty/error states; recommended actions
 * are approve-to-apply only — nothing here spends automatically.
 */
export function AdsAiSection({
  brandId,
  brands = [],
  onPromote,
  onCampaignsChanged,
}: {
  /** Selected brand filter ('' = all brands). */
  brandId: string;
  /** Brands for insights, which the API scopes to one brand. */
  brands?: Array<{ id: string; name: string }>;
  onPromote: (prefill: AdsWizardPrefill) => void;
  onCampaignsChanged?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const toast = useToast();
  const [tab, setTab] = useState<AiTab>('suggestions');
  const [suggestions, setSuggestions] = useState<TabState<AiSuggestion[]>>(idle);
  const [warnings, setWarnings] = useState<TabState<AiWarning[]>>(idle);
  const [insights, setInsights] = useState<TabState<AiInsights>>(idle);
  const [alerts, setAlerts] = useState<TabState<AiListeningAlert[]>>(idle);
  const [recomputing, setRecomputing] = useState(false);
  const [busySuggestion, setBusySuggestion] = useState<string | null>(null);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    const brand = brandId || undefined;
    setSuggestions((s) => ({ ...s, loading: true, error: null }));
    setWarnings((s) => ({ ...s, loading: true, error: null }));
    setInsights((s) => ({ ...s, loading: true, error: null }));
    setAlerts((s) => ({ ...s, loading: true, error: null }));
    const insightsBrand = brand ?? brands[0]?.id;
    const [sug, warn, ins, lis] = await Promise.allSettled([
      listAiSuggestions(brand, locale),
      listAiWarnings(brand, locale),
      insightsBrand
        ? getAiInsights(insightsBrand, locale)
        : Promise.reject(new Error(t('ads.ai.insights.emptyBody'))),
      listAiListeningAlerts(brand, locale),
    ]);
    if (reqId.current !== id) return;
    const settle = <T,>(result: PromiseSettledResult<T>, set: (state: TabState<T>) => void) => {
      if (result.status === 'fulfilled') set({ loading: false, error: null, data: result.value });
      else
        set({
          loading: false,
          error: adsErrorMessage(result.reason, t, 'ads.ai.loadError'),
          data: null,
        });
    };
    settle(sug, setSuggestions);
    settle(warn, setWarnings);
    settle(ins, setInsights);
    settle(lis, setAlerts);
  }, [brandId, brands, locale, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function recompute() {
    setRecomputing(true);
    try {
      const result = await recomputeAi(locale, brandId || undefined);
      toast.push(result.message ?? t('ads.ai.recomputeDone'), 'success');
      await load();
    } catch (err) {
      toast.push(adsErrorMessage(err, t, 'ads.ai.recomputeFailed'), 'danger');
    } finally {
      setRecomputing(false);
    }
  }

  async function suggestionAction(suggestion: AiSuggestion, kind: 'dismiss' | 'snooze') {
    setBusySuggestion(suggestion.id);
    try {
      if (kind === 'dismiss') await dismissAiSuggestion(suggestion.id);
      else await snoozeAiSuggestion(suggestion.id);
      setSuggestions((s) => ({
        ...s,
        data: (s.data ?? []).filter((item) => item.id !== suggestion.id),
      }));
      toast.push(
        t(kind === 'dismiss' ? 'ads.ai.suggestions.dismissed' : 'ads.ai.suggestions.snoozed'),
        'success',
      );
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusySuggestion(null);
    }
  }

  const counts: Record<AiTab, number | null> = {
    suggestions: suggestions.data?.length ?? null,
    warnings: warnings.data?.length ?? null,
    insights: null,
    listening: alerts.data?.length ?? null,
  };

  return (
    <section
      className="oma-ads__card oma-ads-ai"
      data-testid="ads-ai-section"
      aria-label={t('ads.ai.title')}
    >
      <div className="oma-ads-ai__head">
        <div>
          <h2>{t('ads.ai.title')}</h2>
          <p className="oma-ads__sub">{t('ads.ai.subtitle')}</p>
          <p className="oma-ads__sub">{t('ads.ai.noAutoSpend')}</p>
        </div>
        <button
          type="button"
          className="oma-ads__btn"
          data-testid="ads-ai-recompute"
          disabled={recomputing}
          onClick={() => void recompute()}
        >
          {recomputing ? t('ads.ai.recomputing') : t('ads.ai.recompute')}
        </button>
      </div>

      <div className="oma-ads__metric-tabs" role="tablist" aria-label={t('ads.ai.title')}>
        {AI_TABS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className="oma-ads__metric-tab"
            data-active={tab === key ? 'true' : 'false'}
            data-testid={`ads-ai-tab-${key}`}
            onClick={() => setTab(key)}
          >
            {t(`ads.ai.tab.${key}`)}
            {counts[key] !== null ? ` (${formatAdsNumber(counts[key], locale)})` : ''}
          </button>
        ))}
      </div>

      {tab === 'suggestions' ? (
        <AiTabBody
          state={suggestions}
          onRetry={() => void load()}
          emptyTitle={t('ads.ai.suggestions.emptyTitle')}
          emptyBody={t('ads.ai.suggestions.emptyBody')}
          isEmpty={(rows) => rows.length === 0}
        >
          {(rows) => (
            <div className="oma-ads-ai__list">
              {rows.map((suggestion) => {
                const audience = aiAudienceSummary(suggestion, t);
                const budget = aiBudgetSummary(suggestion, t, locale);
                const platform = aiPlatformLabel(t, suggestion.suggested.platform);
                const objective = aiObjectiveLabel(t, suggestion.suggested.objective);
                return (
                  <article
                    key={suggestion.id}
                    className="oma-ads-ai__item"
                    data-testid="ads-ai-suggestion"
                  >
                    <div className="oma-ads-ai__suggestion">
                      {suggestion.postPreview.imageUrl ? (
                        <img
                          className="oma-ads-ai__thumb"
                          src={suggestion.postPreview.imageUrl}
                          alt={suggestion.postPreview.title ?? ''}
                        />
                      ) : null}
                      <div className="oma-ads-ai__suggestion-main">
                        <div className="oma-ads-ai__item-head">
                          <h3 className="oma-ads-ai__item-title" dir="auto">
                            {suggestion.postPreview.title ??
                              suggestion.postPreview.caption ??
                              t('ads.ai.suggestions.untitledPost')}
                          </h3>
                          <AiScoreBadge score={suggestion.score} />
                        </div>
                        <p className="oma-ads__sub">
                          {[suggestion.brandName, suggestion.postPreview.channel]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                        {suggestion.postPreview.title && suggestion.postPreview.caption ? (
                          <p className="oma-ads-ai__analysis" dir="auto">
                            {suggestion.postPreview.caption}
                          </p>
                        ) : null}
                        <div className="oma-ads__badges">
                          <AiSourceBadge
                            sourceLabel={suggestion.sourceLabel}
                            simulated={suggestion.simulated}
                          />
                          <AiGeneratedAt value={suggestion.createdAt} />
                        </div>
                        {suggestion.reasons.length ? (
                          <>
                            <h4 className="oma-ads-ai__subhead">
                              {t('ads.ai.suggestions.reasons')}
                            </h4>
                            <ul className="oma-ads-ai__reasons">
                              {suggestion.reasons.map((reason, index) => (
                                <li key={`${reason.code ?? 'reason'}-${index}`} dir="auto">
                                  {reason.text}
                                </li>
                              ))}
                            </ul>
                          </>
                        ) : null}
                        {platform || objective || audience || budget ? (
                          <>
                            <h4 className="oma-ads-ai__subhead">
                              {t('ads.ai.suggestions.suggestedSetup')}
                            </h4>
                            <dl className="oma-ads__kv oma-ads-ai__metrics">
                              {platform ? (
                                <div>
                                  <dt>{t('ads.field.platform')}</dt>
                                  <dd>{platform}</dd>
                                </div>
                              ) : null}
                              {objective ? (
                                <div>
                                  <dt>{t('ads.field.objective')}</dt>
                                  <dd>{objective}</dd>
                                </div>
                              ) : null}
                              {audience ? (
                                <div>
                                  <dt>{t('ads.ai.suggestions.audience')}</dt>
                                  <dd dir="auto">{audience}</dd>
                                </div>
                              ) : null}
                              {budget ? (
                                <div>
                                  <dt>{t('ads.ai.suggestions.budget')}</dt>
                                  <dd>{budget}</dd>
                                </div>
                              ) : null}
                            </dl>
                          </>
                        ) : null}
                        <div className="oma-ads-ai__item-foot">
                          <button
                            type="button"
                            className="oma-ads__btn"
                            data-primary="true"
                            onClick={() => onPromote(suggestionToPrefill(suggestion))}
                          >
                            {t('ads.ai.suggestions.promote')}
                          </button>
                          <button
                            type="button"
                            className="oma-ads__btn"
                            disabled={busySuggestion !== null}
                            onClick={() => void suggestionAction(suggestion, 'snooze')}
                          >
                            {t('ads.ai.suggestions.snooze')}
                          </button>
                          <button
                            type="button"
                            className="oma-ads__btn"
                            disabled={busySuggestion !== null}
                            onClick={() => void suggestionAction(suggestion, 'dismiss')}
                          >
                            {t('ads.ai.suggestions.dismiss')}
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </AiTabBody>
      ) : null}

      {tab === 'warnings' ? (
        <AiTabBody
          state={warnings}
          onRetry={() => void load()}
          emptyTitle={t('ads.ai.warnings.emptyTitle')}
          emptyBody={t('ads.ai.warnings.emptyBody')}
          isEmpty={(rows) => rows.length === 0}
        >
          {(rows) => (
            <div className="oma-ads-ai__list">
              {rows.map((warning) => (
                <AiWarningCard
                  key={warning.id}
                  warning={warning}
                  onResolved={(resolved, kind) => {
                    setWarnings((s) => ({
                      ...s,
                      data: (s.data ?? []).filter((item) => item.id !== resolved.id),
                    }));
                    if (kind === 'applied') onCampaignsChanged?.();
                  }}
                />
              ))}
            </div>
          )}
        </AiTabBody>
      ) : null}

      {tab === 'insights' ? (
        <AiTabBody
          state={insights}
          onRetry={() => void load()}
          emptyTitle={t('ads.ai.insights.emptyTitle')}
          emptyBody={t('ads.ai.insights.emptyBody')}
          isEmpty={(data) =>
            !data.summary &&
            data.patterns.length === 0 &&
            !data.forecast &&
            data.anomalies.length === 0 &&
            data.budgetAllocation.length === 0
          }
        >
          {(data) => (
            <div className="oma-ads-ai__insights">
              <div className="oma-ads__badges">
                <AiSourceBadge sourceLabel={data.sourceLabel} simulated={data.simulated} />
                <AiGeneratedAt value={data.generatedAt} />
              </div>
              {data.summary ? (
                <div>
                  <h3 className="oma-ads-ai__subhead">{t('ads.ai.insights.summary')}</h3>
                  <p className="oma-ads-ai__analysis" dir="auto">
                    {data.summary}
                  </p>
                </div>
              ) : null}
              {data.patterns.length ? (
                <div>
                  <h3 className="oma-ads-ai__subhead">{t('ads.ai.insights.patterns')}</h3>
                  <ul className="oma-ads-ai__reasons">
                    {data.patterns.map((pattern) => (
                      <li key={pattern.key} dir="auto">
                        <strong>{pattern.title}</strong>
                        {pattern.value ? ` · ${pattern.value}` : ''}
                        {pattern.description ? (
                          <span className="oma-ads__sub"> — {pattern.description}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {data.forecast ? (
                <div>
                  <h3 className="oma-ads-ai__subhead">{t('ads.ai.insights.forecast')}</h3>
                  {data.forecast.text ? (
                    <p className="oma-ads-ai__analysis" dir="auto">
                      {data.forecast.text}
                    </p>
                  ) : null}
                  <div className="oma-ads__badges">
                    {data.forecast.confidence !== null || data.forecast.confidenceLabel ? (
                      <span className="oma-ads__badge" data-tone="info">
                        {data.forecast.confidence !== null
                          ? t('ads.ai.insights.forecastConfidence').replace(
                              '{value}',
                              formatAdsNumber(Math.round(data.forecast.confidence), locale),
                            )
                          : ''}
                        {data.forecast.confidenceLabel
                          ? `${data.forecast.confidence !== null ? ' · ' : ''}${
                              t(`ads.ai.insights.confidence.${data.forecast.confidenceLabel}`) !==
                              `ads.ai.insights.confidence.${data.forecast.confidenceLabel}`
                                ? t(`ads.ai.insights.confidence.${data.forecast.confidenceLabel}`)
                                : data.forecast.confidenceLabel
                            }`
                          : ''}
                      </span>
                    ) : null}
                    <span
                      className="oma-ads__badge"
                      data-tone={data.forecast.basis ? 'neutral' : 'warning'}
                    >
                      {data.forecast.basis
                        ? t('ads.ai.insights.forecastBasis').replace('{basis}', data.forecast.basis)
                        : t('ads.ai.insights.forecastNoBasis')}
                    </span>
                  </div>
                  <AiMetricsList metrics={data.forecast.metrics} />
                </div>
              ) : null}
              {data.anomalies.length ? (
                <div>
                  <h3 className="oma-ads-ai__subhead">{t('ads.ai.insights.anomalies')}</h3>
                  <ul className="oma-ads-ai__reasons">
                    {data.anomalies.map((anomaly) => (
                      <li key={anomaly.key} dir="auto">
                        <strong>{anomaly.title}</strong>
                        {anomaly.value ? ` · ${anomaly.value}` : ''}
                        {anomaly.description ? (
                          <span className="oma-ads__sub"> — {anomaly.description}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {data.budgetAllocation.length ? (
                <div>
                  <h3 className="oma-ads-ai__subhead">{t('ads.ai.insights.budgetAllocation')}</h3>
                  <div className="oma-ads-ai__list">
                    {data.budgetAllocation.map((row) => (
                      <div key={row.key} className="oma-ads-ai__action-card">
                        <div>
                          <strong dir="auto">{row.label}</strong>
                          {row.rationale ? (
                            <p className="oma-ads__sub" dir="auto">
                              {row.rationale}
                            </p>
                          ) : null}
                        </div>
                        <span className="oma-ads__num">
                          {row.amount !== null
                            ? formatAdsMoney(row.amount, row.currency ?? 'USD', locale)
                            : ''}
                          {row.amount !== null && row.percent !== null ? ' · ' : ''}
                          {row.percent !== null
                            ? t('ads.ai.insights.allocationShare').replace(
                                '{percent}',
                                formatAdsNumber(Math.round(row.percent), locale),
                              )
                            : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </AiTabBody>
      ) : null}

      {tab === 'listening' ? (
        <AiTabBody
          state={alerts}
          onRetry={() => void load()}
          emptyTitle={t('ads.ai.listening.emptyTitle')}
          emptyBody={t('ads.ai.listening.emptyBody')}
          isEmpty={(rows) => rows.length === 0}
        >
          {(rows) => (
            <div className="oma-ads-ai__list">
              {rows.map((alert) => {
                const tone = aiSentimentTone(alert.sentiment, alert.sentimentScore);
                const sentiment = aiSentimentLabel(t, alert.sentiment);
                return (
                  <article
                    key={alert.id}
                    className="oma-ads-ai__item"
                    data-testid="ads-ai-listening-alert"
                  >
                    <div className="oma-ads-ai__item-head">
                      <h3 className="oma-ads-ai__item-title" dir="auto">
                        {alert.title}
                      </h3>
                      <div className="oma-ads__badges">
                        {sentiment ? (
                          <span className="oma-ads__badge" data-tone={tone}>
                            {t('ads.ai.listening.sentiment')}: {sentiment}
                          </span>
                        ) : null}
                        {alert.volume !== null ? (
                          <span className="oma-ads__badge" data-tone="neutral">
                            {t('ads.ai.listening.mentions').replace(
                              '{count}',
                              formatAdsNumber(alert.volume, locale),
                            )}
                          </span>
                        ) : null}
                        <AiSourceBadge
                          sourceLabel={alert.sourceLabel}
                          simulated={alert.simulated}
                        />
                      </div>
                    </div>
                    {alert.brandName ? <p className="oma-ads__sub">{alert.brandName}</p> : null}
                    {alert.description ? (
                      <p className="oma-ads-ai__analysis" dir="auto">
                        {alert.description}
                      </p>
                    ) : null}
                    {alert.suggestedAction ? (
                      <p className="oma-ads__sub" dir="auto">
                        {t(`ads.ai.listening.action.${alert.suggestedAction}`) !==
                        `ads.ai.listening.action.${alert.suggestedAction}`
                          ? t(`ads.ai.listening.action.${alert.suggestedAction}`)
                          : alert.suggestedAction.replace(/[_-]+/g, ' ')}
                      </p>
                    ) : null}
                    {tone === 'danger' ? (
                      <p className="oma-ads-ai__negative-note" role="note">
                        {t('ads.ai.listening.negativeNote')}
                      </p>
                    ) : null}
                    <div className="oma-ads-ai__item-foot">
                      <button
                        type="button"
                        className="oma-ads__btn"
                        data-primary="true"
                        onClick={() =>
                          onPromote(listeningAlertToPrefill(alert, brandId || undefined))
                        }
                      >
                        {t('ads.ai.listening.promoteNow')}
                      </button>
                      <AiGeneratedAt value={alert.createdAt} />
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </AiTabBody>
      ) : null}
    </section>
  );
}

function AiTabBody<T>({
  state,
  onRetry,
  emptyTitle,
  emptyBody,
  isEmpty,
  children,
}: {
  state: TabState<T>;
  onRetry: () => void;
  emptyTitle: string;
  emptyBody: string;
  isEmpty: (data: T) => boolean;
  children: (data: T) => React.ReactNode;
}) {
  const t = useT();
  if (state.loading && state.data === null) return <PageSkeleton rows={3} />;
  if (state.error) {
    return (
      <ErrorState
        title={t('ads.ai.loadError')}
        body={state.error}
        action={
          <button type="button" className="oma-ads__btn" onClick={onRetry}>
            {t('ads.ai.retry')}
          </button>
        }
      />
    );
  }
  if (state.data === null || isEmpty(state.data)) {
    return <EmptyState title={emptyTitle} body={emptyBody} />;
  }
  return <>{children(state.data)}</>;
}
