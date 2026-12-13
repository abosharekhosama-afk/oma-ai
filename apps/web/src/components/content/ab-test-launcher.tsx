'use client';
import { useState } from 'react';
import { Button, SelectField } from '@oma/ui/controls';
import { CUSTOMER_SOCIAL_NETWORKS } from '@oma/domain/browser';
import { aiRefusalReason, brandBudgetWarning } from '../../lib/content-ai';
import { createAbTest, hookLabel, type CreateAbTestResult } from '../../lib/content-hooks';
import { useLocale, useT } from '../../lib/use-locale';

/**
 * "Test two hooks": one AI call writes two captions with different hooks. A goes on this post,
 * B on a copy planned a week later on the same platform (or at the same time on another one).
 * Nothing is scheduled or published until the user does it.
 */
export function AbTestLauncher(props: {
  contentId: string;
  channel: string;
  disabled?: boolean;
  onCreated?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<CreateAbTestResult | null>(null);
  const current = props.channel.split(',')[0]?.trim().toLowerCase() ?? '';
  const options = CUSTOMER_SOCIAL_NETWORKS.filter((n) => n !== current);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const res = await createAbTest(props.contentId, {
        otherChannel: other || undefined,
        language: locale,
      });
      setDone(res.data);
      props.onCreated?.();
    } catch (err) {
      const code = (err as { code?: string; data?: { error?: { code?: string } } })?.code;
      setError(
        code === 'BRAND_AI_BUDGET_EXCEEDED'
          ? t('errors.brand_ai_budget_exceeded')
          : (aiRefusalReason(err, locale) ?? t('content.ab.error')),
      );
    } finally {
      setBusy(false);
    }
  }

  const warn = brandBudgetWarning(done?.brand_budget, locale);
  return (
    <section className="oma-postgen oma-ab-launcher" data-testid="ab-test-launcher">
      <header className="oma-postgen__head">
        <div className="oma-postgen__intro">
          <h3 className="oma-postgen__title">{t('content.ab.title')}</h3>
          <p className="oma-muted oma-postgen__hint">{t('content.ab.hint')}</p>
        </div>
      </header>
      <div className="oma-postgen__controls">
        <label className="oma-postgen__field">
          <span>{t('content.ab.where')}</span>
          <SelectField
            value={other}
            aria-label={t('content.ab.where')}
            disabled={busy || props.disabled || Boolean(done)}
            onChange={(e) => setOther(e.target.value)}
            data-testid="ab-other-channel"
          >
            <option value="">{t('content.ab.sameWeekApart')}</option>
            {options.map((n) => (
              <option key={n} value={n}>
                {t('content.ab.otherPlatform').replace('{network}', t('preview.network.' + n))}
              </option>
            ))}
          </SelectField>
        </label>
        <Button
          type="primary"
          loading={busy}
          disabled={busy || props.disabled || Boolean(done)}
          onClick={() => void run()}
          data-testid="ab-create"
        >
          {t('content.ab.create')}
        </Button>
      </div>
      {error ? (
        <div className="oma-banner oma-banner-danger" role="alert">
          <p>{error}</p>
        </div>
      ) : null}
      {done ? (
        <div className="oma-banner oma-banner-info" role="status" data-testid="ab-created">
          <p>
            {t('content.ab.created')
              .replace('{a}', hookLabel(done.a.hook_type, locale))
              .replace('{b}', hookLabel(done.b.hook_type, locale))}{' '}
            {done.mode === 'WEEK_APART' ? t('content.ab.weekApart') : t('content.ab.otherChannel')}
          </p>
          {warn ? <p data-testid="ab-budget-warning">{warn}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
