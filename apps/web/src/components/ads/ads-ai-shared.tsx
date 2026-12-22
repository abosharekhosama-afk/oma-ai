'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@oma/ui/controls';
import {
  acknowledgeAiWarning,
  applyAiWarningAction,
  type AiKeyValue,
  type AiListeningAlert,
  type AiRecommendedAction,
  type AiSeverity,
  type AiSuggestion,
  type AiWarning,
} from '../../lib/ads-ai-api';
import { adsErrorMessage, formatAdsDateTime, formatAdsMoney } from '../../lib/ads-api';
import { useLocale, useT } from '../../lib/use-locale';
import { sourceLabel as localiseSource } from '../../lib/evidence-label';
import { Dialog } from '../ui/dialog';
import { useToast } from '../ui/toast';
import type { AdsWizardPrefill } from './ads-create-wizard';

/** Localised label when the catalog has it, else the raw server value. */
export function aiLabel(t: (key: string) => string, key: string, fallback: string): string {
  const value = t(key);
  return value === key ? fallback : value;
}

export function aiPlatformLabel(
  t: (key: string) => string,
  platform: string | null,
): string | null {
  if (!platform) return null;
  return aiLabel(t, `ads.platform.${platform}`, platform);
}

export function aiObjectiveLabel(
  t: (key: string) => string,
  objective: string | null,
): string | null {
  if (!objective) return null;
  return aiLabel(t, `ads.objective.${objective}`, objective);
}

export function aiSentimentLabel(
  t: (key: string) => string,
  sentiment: string | null,
): string | null {
  if (!sentiment) return null;
  return aiLabel(t, `ads.ai.listening.sentiment.${sentiment.toLowerCase()}`, sentiment);
}

export function aiSentimentTone(sentiment: string | null, score: number | null): string {
  if ((sentiment && /negativ|hostile|angry/i.test(sentiment)) || (score !== null && score < 0)) {
    return 'danger';
  }
  if (sentiment && /positiv/i.test(sentiment)) return 'success';
  if (sentiment && /mixed/i.test(sentiment)) return 'warning';
  return 'neutral';
}

/**
 * Source badge — always preserved. Simulated/demo sources get the dashed
 * demo tone and an explicit "not real delivery data" label; real sources
 * show their server label verbatim.
 */
export function AiSourceBadge({
  sourceLabel,
  simulated,
}: {
  sourceLabel: string | null;
  simulated: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  if (!sourceLabel && !simulated) return null;
  return (
    <span
      className="oma-ads__badge"
      data-tone={simulated ? 'demo' : 'info'}
      title={simulated ? t('ads.ai.sourceSimulated') : undefined}
    >
      {t('ads.ai.source')}: {localiseSource(sourceLabel, locale === 'ar' ? 'ar' : 'en') ?? t('ads.mode.demo')}
      {simulated ? ` · ${t('ads.ai.sourceSimulated')}` : ''}
    </span>
  );
}

export function AiScoreBadge({ score }: { score: number | null }) {
  const t = useT();
  const locale = useLocale();
  if (score === null) return null;
  const rounded = Math.round(score);
  const display = new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-US').format(rounded);
  return (
    <span
      className="oma-ads__badge oma-ads-ai__score"
      data-tone={rounded >= 70 ? 'success' : rounded >= 40 ? 'warning' : 'neutral'}
    >
      {t('ads.ai.score')}: {t('ads.ai.scoreValue').replace('{score}', display)}
    </span>
  );
}

const SEVERITY_TONE: Record<AiSeverity, string> = {
  critical: 'danger',
  severe: 'danger',
  high: 'danger',
  warning: 'warning',
  medium: 'warning',
  low: 'info',
  info: 'neutral',
};

export function AiSeverityBadge({ severity }: { severity: AiSeverity }) {
  const t = useT();
  return (
    <span className="oma-ads__badge" data-tone={SEVERITY_TONE[severity]}>
      {t(`ads.ai.warnings.severity.${severity}`)}
    </span>
  );
}

export function AiMetricsList({ metrics }: { metrics: AiKeyValue[] }) {
  const t = useT();
  if (!metrics.length) return null;
  return (
    <dl className="oma-ads__kv oma-ads-ai__metrics">
      {metrics.map((metric) => (
        <div key={metric.key}>
          <dt>{aiLabel(t, `ads.kpi.${metric.key}`, metric.label.replace(/[_-]+/g, ' '))}</dt>
          <dd dir="auto">{metric.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function AiGeneratedAt({ value }: { value: string | null }) {
  const t = useT();
  const locale = useLocale();
  if (!value) return null;
  return (
    <span className="oma-ads__sub">
      {t('ads.ai.generatedAt').replace('{date}', formatAdsDateTime(value, locale))}
    </span>
  );
}

/** Wizard prefill from a suggestion's recommended setup. */
export function suggestionToPrefill(suggestion: AiSuggestion): AdsWizardPrefill {
  const { suggested } = suggestion;
  return {
    brandId: suggestion.brandId ?? undefined,
    contentItemId: suggestion.postId ?? undefined,
    title: suggestion.postPreview.title ?? undefined,
    caption: suggestion.postPreview.caption ?? undefined,
    imageUrl: suggestion.postPreview.imageUrl ?? undefined,
    platform: suggested.platform ?? undefined,
    objective: suggested.objective ?? undefined,
    budgetTotal: suggested.budgetTotal ?? undefined,
    budgetDaily: suggested.budgetDaily ?? undefined,
    currency: suggested.currency ?? undefined,
    locations: suggested.locations.length ? suggested.locations : undefined,
    interests: suggested.interests.length ? suggested.interests : undefined,
    genders: suggested.genders.length ? suggested.genders : undefined,
    languages: suggested.languages.length ? suggested.languages : undefined,
    ageMin: suggested.ageMin ?? undefined,
    ageMax: suggested.ageMax ?? undefined,
  };
}

/** Query params for /app/ads?create=1… (content-card badge deep link). */
export function suggestionToQuery(
  suggestion: AiSuggestion,
  fallbackTitle?: string,
): URLSearchParams {
  const prefill = suggestionToPrefill(suggestion);
  const params = new URLSearchParams({ create: '1' });
  if (prefill.brandId) params.set('brand_id', prefill.brandId);
  if (prefill.contentItemId) params.set('content_item_id', prefill.contentItemId);
  const title = prefill.title ?? fallbackTitle;
  if (title) params.set('title', title);
  if (prefill.caption) params.set('caption', prefill.caption);
  if (prefill.imageUrl) params.set('image_url', prefill.imageUrl);
  if (prefill.platform) params.set('platform', prefill.platform);
  if (prefill.objective) params.set('objective', prefill.objective);
  if (prefill.budgetTotal != null) params.set('budget_total', String(prefill.budgetTotal));
  if (prefill.budgetDaily != null) params.set('budget_daily', String(prefill.budgetDaily));
  if (prefill.currency) params.set('currency', prefill.currency);
  if (prefill.locations?.length) params.set('locations', prefill.locations.join(','));
  if (prefill.interests?.length) params.set('interests', prefill.interests.join(','));
  if (prefill.ageMin != null) params.set('age_min', String(prefill.ageMin));
  if (prefill.ageMax != null) params.set('age_max', String(prefill.ageMax));
  return params;
}

export function listeningAlertToPrefill(
  alert: AiListeningAlert,
  fallbackBrandId?: string,
): AdsWizardPrefill {
  return {
    brandId: alert.brandId ?? fallbackBrandId,
    contentItemId: alert.postId ?? undefined,
    title: alert.title || undefined,
    caption: alert.description ?? undefined,
  };
}

export function aiAudienceSummary(
  suggestion: AiSuggestion,
  t: (key: string) => string,
): string | null {
  const { suggested } = suggestion;
  const parts: string[] = [];
  if (suggested.audienceText) parts.push(suggested.audienceText);
  if (suggested.locations.length) parts.push(suggested.locations.join(', '));
  if (suggested.ageMin !== null || suggested.ageMax !== null) {
    parts.push(`${suggested.ageMin ?? '—'}–${suggested.ageMax ?? '—'}`);
  }
  if (suggested.genders.length) {
    parts.push(suggested.genders.map((g) => aiLabel(t, `ads.gender.${g}`, g)).join(', '));
  }
  if (suggested.interests.length) parts.push(suggested.interests.join(', '));
  if (suggested.languages.length) {
    parts.push(suggested.languages.map((l) => aiLabel(t, `ads.lang.${l}`, l)).join(', '));
  }
  return parts.length ? parts.join(' · ') : null;
}

export function aiBudgetSummary(
  suggestion: AiSuggestion,
  t: (key: string) => string,
  locale: string,
): string | null {
  const { suggested } = suggestion;
  if (suggested.budgetTotal === null && suggested.budgetDaily === null) return null;
  const currency = suggested.currency ?? 'USD';
  const parts: string[] = [];
  if (suggested.budgetTotal !== null) {
    parts.push(formatAdsMoney(suggested.budgetTotal, currency, locale));
  }
  if (suggested.budgetDaily !== null) {
    parts.push(
      `${formatAdsMoney(suggested.budgetDaily, currency, locale)} / ${t('ads.field.budgetDaily')}`,
    );
  }
  if (suggested.durationDays !== null) {
    parts.push(t('ads.ai.suggestions.duration').replace('{days}', String(suggested.durationDays)));
  }
  return parts.join(' · ');
}

const CLOSED_WARNING_STATUSES = /acknowledged|resolved|applied|dismissed|closed/i;

/**
 * One warning with approve-to-apply action cards. Applying always goes
 * through an explicit confirmation dialog stating it can change delivery
 * and spend — there is no auto-apply path.
 */
export function AiWarningCard({
  warning,
  showCampaignLink = true,
  onResolved,
}: {
  warning: AiWarning;
  showCampaignLink?: boolean;
  /** Called after acknowledge/apply so the parent can drop or refresh it. */
  onResolved?: (warning: AiWarning, kind: 'acknowledged' | 'applied') => void;
}) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<AiRecommendedAction | null>(null);
  const closed = warning.status !== null && CLOSED_WARNING_STATUSES.test(warning.status);

  async function acknowledge() {
    setBusy('acknowledge');
    try {
      await acknowledgeAiWarning(warning.id);
      toast.push(t('ads.ai.warnings.acknowledged'), 'success');
      onResolved?.(warning, 'acknowledged');
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function apply(action: AiRecommendedAction) {
    setBusy(action.key);
    try {
      await applyAiWarningAction(warning.id, action.payload);
      toast.push(t('ads.ai.warnings.applied'), 'success');
      onResolved?.(warning, 'applied');
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(null);
      setConfirmAction(null);
    }
  }

  return (
    <article
      className="oma-ads-ai__item"
      data-severity={warning.severity}
      data-testid="ads-ai-warning"
    >
      <div className="oma-ads-ai__item-head">
        <div className="oma-ads__badges">
          <AiSeverityBadge severity={warning.severity} />
          <AiSourceBadge sourceLabel={warning.sourceLabel} simulated={warning.simulated} />
          {warning.status ? (
            <span className="oma-ads__badge" data-tone="neutral">
              {warning.status}
            </span>
          ) : null}
        </div>
        <AiGeneratedAt value={warning.createdAt} />
      </div>
      {warning.title ? <h3 className="oma-ads-ai__item-title">{warning.title}</h3> : null}
      {warning.campaignName ? <p className="oma-ads__sub">{warning.campaignName}</p> : null}
      {warning.analysis ? <p className="oma-ads-ai__analysis">{warning.analysis}</p> : null}
      {warning.metrics.length ? (
        <>
          <h4 className="oma-ads-ai__subhead">{t('ads.ai.warnings.metrics')}</h4>
          <AiMetricsList metrics={warning.metrics} />
        </>
      ) : null}
      {!closed && warning.recommendedActions.length ? (
        <>
          <h4 className="oma-ads-ai__subhead">{t('ads.ai.warnings.recommendedActions')}</h4>
          <div className="oma-ads-ai__actions">
            {warning.recommendedActions.map((action) => (
              <div key={action.key} className="oma-ads-ai__action-card">
                <div>
                  <strong>{action.label}</strong>
                  {action.description ? <p className="oma-ads__sub">{action.description}</p> : null}
                </div>
                <button
                  type="button"
                  className="oma-ads__btn"
                  data-primary="true"
                  disabled={busy !== null}
                  onClick={() => setConfirmAction(action)}
                >
                  {t('ads.ai.warnings.apply')}
                </button>
              </div>
            ))}
          </div>
        </>
      ) : null}
      <div className="oma-ads-ai__item-foot">
        {showCampaignLink && warning.campaignId ? (
          <Link className="oma-ads__btn" href={`/app/ads/${warning.campaignId}`}>
            {t('ads.ai.warnings.viewCampaign')}
          </Link>
        ) : null}
        {!closed ? (
          <button
            type="button"
            className="oma-ads__btn"
            disabled={busy !== null}
            onClick={() => void acknowledge()}
          >
            {t('ads.ai.warnings.acknowledge')}
          </button>
        ) : null}
      </div>

      <Dialog
        open={confirmAction !== null}
        title={t('ads.ai.warnings.confirmTitle')}
        onClose={() => setConfirmAction(null)}
      >
        <p>{t('ads.ai.warnings.confirmBody').replace('{action}', confirmAction?.label ?? '')}</p>
        {confirmAction?.description ? (
          <p className="oma-ads__sub">{confirmAction.description}</p>
        ) : null}
        <p className="oma-ads__sub">{t('ads.ai.noAutoSpend')}</p>
        <div className="oma-ads__wizard-actions">
          <Button onClick={() => setConfirmAction(null)}>{t('ads.action.cancel')}</Button>
          <Button
            type="primary"
            loading={busy !== null}
            onClick={() => {
              if (confirmAction) void apply(confirmAction);
            }}
          >
            {t('ads.ai.warnings.apply')}
          </Button>
        </div>
      </Dialog>
    </article>
  );
}
