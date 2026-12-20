'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@oma/ui/controls';
import {
  generateCampaignVariants,
  getCampaignAiAnalysis,
  listAiListeningAlerts,
  listAiWarnings,
  listCampaignVariants,
  applyAiWarningAction,
  type AiCampaignAnalysis,
  type AiListeningAlert,
  type AiRecommendedAction,
  type AiVariantsResult,
  type AiWarning,
} from '../../lib/ads-ai-api';
import { adsErrorMessage, formatAdsNumber, type AdsCampaign } from '../../lib/ads-api';
import { useLocale, useT } from '../../lib/use-locale';
import { EmptyState, ErrorState } from '../ui/empty-state';
import { PageSkeleton } from '../ui/page-skeleton';
import { Dialog } from '../ui/dialog';
import { useToast } from '../ui/toast';
import {
  AiGeneratedAt,
  AiMetricsList,
  AiScoreBadge,
  AiSourceBadge,
  AiWarningCard,
  aiPlatformLabel,
  aiSentimentLabel,
  aiSentimentTone,
} from './ads-ai-shared';

/**
 * Campaign-detail AI panel: analysis, this campaign's warnings
 * (approve-to-apply), creative variants with comparison + winner
 * recommendation, and listening sentiment context with a negative-wave
 * warning. Rendered only for ads.manage members (parent gates it).
 * Recommendations never apply themselves.
 */
export function AdsAiCampaignPanel({ campaign }: { campaign: AdsCampaign }) {
  const t = useT();
  const locale = useLocale();
  const toast = useToast();
  const [analysis, setAnalysis] = useState<AiCampaignAnalysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<AiWarning[] | null>(null);
  const [variants, setVariants] = useState<AiVariantsResult | null>(null);
  const [variantsError, setVariantsError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AiListeningAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [confirmRec, setConfirmRec] = useState<{
    action: AiRecommendedAction;
    warningId: string;
  } | null>(null);
  const [applyingRec, setApplyingRec] = useState(false);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    setAnalysisError(null);
    setVariantsError(null);
    const [analysisRes, variantsRes, warningsRes, alertsRes] = await Promise.allSettled([
      getCampaignAiAnalysis(campaign.id, locale),
      listCampaignVariants(campaign.id, locale),
      listAiWarnings(campaign.brand_id || undefined, locale),
      listAiListeningAlerts(campaign.brand_id || undefined, locale),
    ]);
    if (reqId.current !== id) return;
    if (analysisRes.status === 'fulfilled') setAnalysis(analysisRes.value);
    else {
      setAnalysis(null);
      setAnalysisError(adsErrorMessage(analysisRes.reason, t, 'ads.ai.campaign.loadError'));
    }
    if (variantsRes.status === 'fulfilled') setVariants(variantsRes.value);
    else {
      setVariants(null);
      setVariantsError(adsErrorMessage(variantsRes.reason, t, 'ads.ai.loadError'));
    }
    // Prefer warnings embedded in the analysis; otherwise filter the inbox.
    const embedded = analysisRes.status === 'fulfilled' ? analysisRes.value.warnings : [];
    if (embedded.length) setWarnings(embedded);
    else if (warningsRes.status === 'fulfilled') {
      setWarnings(warningsRes.value.filter((warning) => warning.campaignId === campaign.id));
    } else setWarnings([]);
    if (alertsRes.status === 'fulfilled') {
      setAlerts(
        alertsRes.value.filter(
          (alert) =>
            alert.campaignId === campaign.id ||
            (alert.campaignId === null &&
              (alert.brandId === null || alert.brandId === campaign.brand_id)),
        ),
      );
    } else setAlerts([]);
    setLoading(false);
  }, [campaign.id, campaign.brand_id, locale, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function generateVariants() {
    setGenerating(true);
    try {
      const result = await generateCampaignVariants(campaign.id, locale);
      setVariants(result);
      setVariantsError(null);
      toast.push(t('ads.ai.campaign.variantsGenerated'), 'success');
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setGenerating(false);
    }
  }

  async function applyRecommendation() {
    if (!confirmRec) return;
    setApplyingRec(true);
    try {
      await applyAiWarningAction(confirmRec.warningId, confirmRec.action.payload);
      toast.push(t('ads.ai.warnings.applied'), 'success');
      setConfirmRec(null);
      void load();
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setApplyingRec(false);
    }
  }

  const listening = analysis?.listening ?? null;
  const negativeWave =
    (listening?.negativeWave ?? false) ||
    alerts.some((alert) => aiSentimentTone(alert.sentiment, alert.sentimentScore) === 'danger');
  const variantMetricKeys = useMemo(() => {
    const keys: string[] = [];
    for (const variant of variants?.variants ?? []) {
      for (const metric of variant.metrics) {
        if (!keys.includes(metric.label)) keys.push(metric.label);
      }
    }
    return keys.slice(0, 5);
  }, [variants]);

  const analysisEmpty =
    analysis !== null &&
    !analysis.summary &&
    analysis.healthScore === null &&
    analysis.strengths.length === 0 &&
    analysis.risks.length === 0 &&
    analysis.recommendations.length === 0 &&
    analysis.metrics.length === 0;

  return (
    <section
      className="oma-ads__card oma-ads-ai"
      data-testid="ads-ai-campaign-panel"
      aria-label={t('ads.ai.campaign.title')}
    >
      <div className="oma-ads-ai__head">
        <div>
          <h2>{t('ads.ai.campaign.title')}</h2>
          <p className="oma-ads__sub">{t('ads.ai.campaign.subtitle')}</p>
          <p className="oma-ads__sub">{t('ads.ai.noAutoSpend')}</p>
        </div>
        <button
          type="button"
          className="oma-ads__btn"
          disabled={loading}
          onClick={() => void load()}
        >
          {t('ads.action.refresh')}
        </button>
      </div>

      {loading && !analysis ? (
        <PageSkeleton rows={3} />
      ) : analysisError ? (
        <ErrorState
          title={t('ads.ai.campaign.loadError')}
          body={analysisError}
          action={
            <button type="button" className="oma-ads__btn" onClick={() => void load()}>
              {t('ads.ai.retry')}
            </button>
          }
        />
      ) : analysisEmpty ? (
        <EmptyState title={t('ads.ai.campaign.emptyTitle')} body={t('ads.ai.campaign.emptyBody')} />
      ) : analysis ? (
        <div className="oma-ads-ai__insights">
          <div className="oma-ads__badges">
            {analysis.healthScore !== null ? (
              <span className="oma-ads__badge" data-tone="info">
                {t('ads.ai.campaign.healthScore')}:{' '}
                {t('ads.ai.scoreValue').replace(
                  '{score}',
                  formatAdsNumber(Math.round(analysis.healthScore), locale),
                )}
              </span>
            ) : null}
            <AiSourceBadge sourceLabel={analysis.sourceLabel} simulated={analysis.simulated} />
            <AiGeneratedAt value={analysis.generatedAt} />
          </div>
          {analysis.summary ? (
            <p className="oma-ads-ai__analysis" dir="auto">
              {analysis.summary}
            </p>
          ) : null}
          <AiMetricsList metrics={analysis.metrics} />
          {analysis.strengths.length ? (
            <div>
              <h3 className="oma-ads-ai__subhead">{t('ads.ai.campaign.strengths')}</h3>
              <ul className="oma-ads-ai__reasons">
                {analysis.strengths.map((item, index) => (
                  <li key={index} dir="auto">
                    {item.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {analysis.risks.length ? (
            <div>
              <h3 className="oma-ads-ai__subhead">{t('ads.ai.campaign.risks')}</h3>
              <ul className="oma-ads-ai__reasons">
                {analysis.risks.map((item, index) => (
                  <li key={index} dir="auto">
                    {item.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {analysis.recommendations.length ? (
            <div>
              <h3 className="oma-ads-ai__subhead">{t('ads.ai.campaign.recommendations')}</h3>
              <div className="oma-ads-ai__actions">
                {analysis.recommendations.map((action) => {
                  // Only recommendations tied to a warning can be applied,
                  // via that warning's approve-to-apply endpoint. Others are
                  // proposals for the human workflow — no invented endpoint.
                  const payload =
                    action.payload && typeof action.payload === 'object'
                      ? (action.payload as Record<string, unknown>)
                      : {};
                  const warningId =
                    typeof payload.warningId === 'string'
                      ? payload.warningId
                      : typeof payload.warning_id === 'string'
                        ? payload.warning_id
                        : null;
                  return (
                    <div key={action.key} className="oma-ads-ai__action-card">
                      <div>
                        <strong dir="auto">{action.label}</strong>
                        {action.description ? (
                          <p className="oma-ads__sub" dir="auto">
                            {action.description}
                          </p>
                        ) : null}
                      </div>
                      {warningId ? (
                        <button
                          type="button"
                          className="oma-ads__btn"
                          data-primary="true"
                          onClick={() => setConfirmRec({ action, warningId })}
                        >
                          {t('ads.ai.warnings.apply')}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <h3 className="oma-ads-ai__subhead">{t('ads.ai.campaign.warnings')}</h3>
      {warnings === null ? (
        <PageSkeleton rows={2} />
      ) : warnings.length === 0 ? (
        <p className="oma-ads__sub">{t('ads.ai.campaign.noWarnings')}</p>
      ) : (
        <div className="oma-ads-ai__list">
          {warnings.map((warning) => (
            <AiWarningCard
              key={warning.id}
              warning={warning}
              showCampaignLink={false}
              onResolved={(resolved) =>
                setWarnings((rows) => (rows ?? []).filter((item) => item.id !== resolved.id))
              }
            />
          ))}
        </div>
      )}

      <div className="oma-ads-ai__head">
        <h3 className="oma-ads-ai__subhead">{t('ads.ai.campaign.variants')}</h3>
        <button
          type="button"
          className="oma-ads__btn"
          data-testid="ads-ai-generate-variants"
          disabled={generating}
          onClick={() => void generateVariants()}
        >
          {generating
            ? t('ads.ai.campaign.generatingVariants')
            : t('ads.ai.campaign.generateVariants')}
        </button>
      </div>
      {variantsError ? (
        <ErrorState
          title={t('ads.ai.loadError')}
          body={variantsError}
          action={
            <button type="button" className="oma-ads__btn" onClick={() => void load()}>
              {t('ads.ai.retry')}
            </button>
          }
        />
      ) : !variants || variants.variants.length === 0 ? (
        <EmptyState
          title={t('ads.ai.campaign.variants')}
          body={t('ads.ai.campaign.variantsEmpty')}
        />
      ) : (
        <>
          <div className="oma-ads__badges">
            <AiSourceBadge sourceLabel={variants.sourceLabel} simulated={variants.simulated} />
          </div>
          {variants.recommendation ? (
            <p className="oma-ads-ai__analysis" dir="auto">
              <strong>{t('ads.ai.campaign.winner')}:</strong> {variants.recommendation}
            </p>
          ) : null}
          <p className="oma-ads__sub">{t('ads.ai.campaign.winnerNote')}</p>
          <h4 className="oma-ads-ai__subhead">{t('ads.ai.campaign.compare')}</h4>
          <div className="oma-ads__table-wrap">
            <table className="oma-ads__table">
              <thead>
                <tr>
                  <th>{t('ads.ai.campaign.variant')}</th>
                  <th>{t('ads.ai.score')}</th>
                  {variantMetricKeys.map((key) => (
                    <th key={key}>{key.replace(/[_-]+/g, ' ')}</th>
                  ))}
                  <th>{t('ads.detail.source')}</th>
                </tr>
              </thead>
              <tbody>
                {variants.variants.map((variant) => (
                  <tr key={variant.id} data-winner={variant.recommended ? 'true' : 'false'}>
                    <td>
                      <strong dir="auto">{variant.name}</strong>
                      {variant.recommended ? (
                        <span className="oma-ads__badge" data-tone="success">
                          {t('ads.ai.campaign.winner')}
                        </span>
                      ) : null}
                      {variant.headline && variant.headline !== variant.name ? (
                        <div className="oma-ads__sub" dir="auto">
                          {variant.headline}
                        </div>
                      ) : null}
                      {variant.caption ? (
                        <div className="oma-ads__sub" dir="auto">
                          {variant.caption}
                        </div>
                      ) : null}
                      {variant.platform ? (
                        <div className="oma-ads__sub">{aiPlatformLabel(t, variant.platform)}</div>
                      ) : null}
                      {variant.cta ? (
                        <div className="oma-ads__sub" dir="auto">
                          {variant.cta}
                        </div>
                      ) : null}
                      {variant.rationale ? (
                        <div className="oma-ads__sub" dir="auto">
                          {variant.rationale}
                        </div>
                      ) : null}
                      {variant.imageUrl ? (
                        <img
                          className="oma-ads-ai__thumb"
                          src={variant.imageUrl}
                          alt={variant.headline ?? variant.name}
                        />
                      ) : null}
                    </td>
                    <td className="oma-ads__num">
                      <AiScoreBadge score={variant.score} />
                    </td>
                    {variantMetricKeys.map((key) => (
                      <td key={key} className="oma-ads__num">
                        {variant.metrics.find((metric) => metric.label === key)?.value ?? '—'}
                      </td>
                    ))}
                    <td>
                      <AiSourceBadge
                        sourceLabel={variant.sourceLabel}
                        simulated={variant.simulated}
                      />
                      {variant.status ? (
                        <span className="oma-ads__badge" data-tone="neutral">
                          {variant.status}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h3 className="oma-ads-ai__subhead">{t('ads.ai.campaign.listening')}</h3>
      {negativeWave ? (
        <div className="oma-ads__banner" data-tone="warning" role="alert">
          <p>{t('ads.ai.campaign.negativeWave')}</p>
        </div>
      ) : null}
      {listening?.summary ? (
        <p className="oma-ads-ai__analysis" dir="auto">
          {listening.summary}
        </p>
      ) : null}
      {listening?.sentiment ? (
        <div className="oma-ads__badges">
          <span
            className="oma-ads__badge"
            data-tone={aiSentimentTone(listening.sentiment, listening.sentimentScore)}
          >
            {t('ads.ai.listening.sentiment')}: {aiSentimentLabel(t, listening.sentiment)}
          </span>
        </div>
      ) : null}
      {(listening?.alerts.length ? listening.alerts : alerts).length ? (
        <ul className="oma-ads-ai__reasons">
          {(listening?.alerts.length ? listening.alerts : alerts).map((alert) => (
            <li key={alert.id} dir="auto">
              <strong>{alert.title}</strong>
              {alert.sentiment ? (
                <span
                  className="oma-ads__badge"
                  data-tone={aiSentimentTone(alert.sentiment, alert.sentimentScore)}
                >
                  {aiSentimentLabel(t, alert.sentiment)}
                </span>
              ) : null}
              {alert.description ? (
                <span className="oma-ads__sub"> — {alert.description}</span>
              ) : null}{' '}
              <AiSourceBadge sourceLabel={alert.sourceLabel} simulated={alert.simulated} />
            </li>
          ))}
        </ul>
      ) : !listening?.summary && !listening?.sentiment ? (
        <p className="oma-ads__sub">{t('ads.ai.listening.emptyBody')}</p>
      ) : null}

      <Dialog
        open={confirmRec !== null}
        title={t('ads.ai.warnings.confirmTitle')}
        onClose={() => setConfirmRec(null)}
      >
        <p>
          {t('ads.ai.warnings.confirmBody').replace('{action}', confirmRec?.action.label ?? '')}
        </p>
        <p className="oma-ads__sub">{t('ads.ai.noAutoSpend')}</p>
        <div className="oma-ads__wizard-actions">
          <Button onClick={() => setConfirmRec(null)}>{t('ads.action.cancel')}</Button>
          <Button type="primary" loading={applyingRec} onClick={() => void applyRecommendation()}>
            {t('ads.ai.warnings.apply')}
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
