'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button, DateField, Field, Input, OmaSelect, TextArea } from '@oma/ui/controls';
import {
  ADS_OBJECTIVES,
  ADS_PLATFORMS,
  createAdsCampaign,
  formatAdsDate,
  formatAdsMoney,
  type AdsCampaign,
  type AdsObjective,
  type AdsPlatform,
} from '../../lib/ads-api';
import { listScopedBrands, type ApiBrandListItem } from '../../lib/campaign-api';
import { listContentForBrand, type ApiContent } from '../../lib/content-api';
import { pickCopy } from '../../lib/demo/use-demo-api';
import { addDays, todayKey } from '../../lib/calendar-today';
import { useLocale, useT } from '../../lib/use-locale';
import { Dialog } from '../ui/dialog';
import { useToast } from '../ui/toast';

export type AdsWizardPrefill = {
  brandId?: string;
  contentItemId?: string;
  title?: string;
};

const STEPS = ['content', 'platform', 'audience', 'budget', 'review'] as const;
const CURRENCIES = ['USD', 'ILS', 'JOD', 'EGP', 'SAR', 'AED', 'EUR'];

function splitList(value: string): string[] {
  return value
    .split(/[,،]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function AdsCreateWizard({
  open,
  prefill,
  onClose,
  onCreated,
}: {
  open: boolean;
  prefill: AdsWizardPrefill;
  onClose: () => void;
  onCreated: (campaign: AdsCampaign) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [brands, setBrands] = useState<ApiBrandListItem[]>([]);
  const [posts, setPosts] = useState<ApiContent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    brandId: '',
    contentItemId: '',
    name: '',
    creativeTitle: '',
    caption: '',
    imageUrl: '',
    platform: 'meta' as AdsPlatform,
    objective: 'traffic' as AdsObjective,
    locations: '',
    interests: '',
    ageMin: '18',
    ageMax: '65',
    genders: [] as string[],
    languages: ['ar'] as string[],
    budgetTotal: '100',
    budgetDaily: '',
    currency: 'USD',
    startDate: todayKey(),
    endDate: addDays(todayKey(), 13),
    destinationUrl: '',
  });

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setError(null);
    setForm((f) => ({
      ...f,
      brandId: prefill.brandId || f.brandId,
      contentItemId: prefill.contentItemId || '',
      name: prefill.title || f.name,
      creativeTitle: prefill.title || f.creativeTitle,
    }));
    listScopedBrands()
      .then((rows) => {
        setBrands(rows);
        setForm((f) => ({
          ...f,
          brandId:
            prefill.brandId && rows.some((b) => b.id === prefill.brandId)
              ? prefill.brandId
              : f.brandId && rows.some((b) => b.id === f.brandId)
                ? f.brandId
                : (rows[0]?.id ?? ''),
        }));
      })
      .catch(() => setBrands([]));
  }, [open, prefill.brandId, prefill.contentItemId, prefill.title]);

  useEffect(() => {
    if (!open || !form.brandId) {
      setPosts([]);
      return;
    }
    let cancelled = false;
    listContentForBrand(form.brandId)
      .then((rows) => {
        if (!cancelled) setPosts(rows.slice(0, 100));
      })
      .catch(() => {
        if (!cancelled) setPosts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, form.brandId]);

  const brandName = useMemo(
    () => brands.find((b) => b.id === form.brandId)?.name ?? '',
    [brands, form.brandId],
  );
  const selectedPost = posts.find((p) => p.id === form.contentItemId);

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function toggleList(key: 'genders' | 'languages', value: string) {
    setForm((f) => ({
      ...f,
      [key]: f[key].includes(value) ? f[key].filter((v) => v !== value) : [...f[key], value],
    }));
  }

  function validateStep(current: number): string | null {
    if (current === 0) {
      if (!form.brandId) return t('ads.validation.brand');
      if (!form.name.trim()) return t('ads.validation.name');
      if (form.imageUrl.trim() && !/^https?:\/\//i.test(form.imageUrl.trim()))
        return t('ads.validation.url');
    }
    if (current === 2) {
      const min = Number(form.ageMin);
      const max = Number(form.ageMax);
      if (
        form.ageMin !== '' &&
        form.ageMax !== '' &&
        (!Number.isFinite(min) || !Number.isFinite(max) || min < 13 || max > 65 || min > max)
      )
        return t('ads.validation.age');
    }
    if (current === 3) {
      const total = Number(form.budgetTotal);
      if (!Number.isFinite(total) || total <= 0) return t('ads.validation.budgetTotal');
      const daily = form.budgetDaily === '' ? null : Number(form.budgetDaily);
      if (daily !== null && (!Number.isFinite(daily) || daily <= 0 || daily > total))
        return t('ads.validation.budgetDaily');
      if (!form.startDate || !form.endDate || form.endDate < form.startDate)
        return t('ads.validation.dates');
      if (form.destinationUrl.trim() && !/^https?:\/\//i.test(form.destinationUrl.trim()))
        return t('ads.validation.url');
    }
    return null;
  }

  function next() {
    const problem = validateStep(step);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  async function create() {
    for (let i = 0; i < STEPS.length - 1; i += 1) {
      const problem = validateStep(i);
      if (problem) {
        setStep(i);
        setError(problem);
        return;
      }
    }
    setCreating(true);
    setError(null);
    try {
      const res = await createAdsCampaign({
        brand_id: form.brandId,
        ...(form.contentItemId ? { content_item_id: form.contentItemId } : {}),
        name: form.name.trim(),
        platform: form.platform,
        objective: form.objective,
        budget_total: Number(form.budgetTotal),
        ...(form.budgetDaily !== '' ? { budget_daily: Number(form.budgetDaily) } : {}),
        currency: form.currency,
        start_date: form.startDate,
        end_date: form.endDate,
        audience: {
          locations: splitList(form.locations),
          age_min: form.ageMin === '' ? null : Number(form.ageMin),
          age_max: form.ageMax === '' ? null : Number(form.ageMax),
          genders: form.genders,
          interests: splitList(form.interests),
          languages: form.languages,
        },
        ...(form.destinationUrl.trim() ? { destination_url: form.destinationUrl.trim() } : {}),
        creative: {
          ...(form.creativeTitle.trim() ? { title: form.creativeTitle.trim() } : {}),
          ...(form.caption.trim() ? { caption: form.caption.trim() } : {}),
          ...(form.imageUrl.trim() ? { image_url: form.imageUrl.trim() } : {}),
        },
      });
      toast.push(t('ads.toast.created'), 'success');
      onCreated(res.data);
      onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('ads.toast.failed'));
    } finally {
      setCreating(false);
    }
  }

  return (
    <Dialog open={open} title={t('ads.wizard.title')} onClose={onClose} size="xl">
      <div className="oma-ads__steps" aria-label={t('ads.wizard.title')}>
        {STEPS.map((key, index) => (
          <span key={key} className="oma-ads__step" data-active={index === step ? 'true' : 'false'}>
            {index + 1}. {t(`ads.wizard.step.${key}`)}
          </span>
        ))}
      </div>

      {step === 0 ? (
        <div className="oma-ads__form-grid">
          <Field label={t('ads.field.brand')}>
            <OmaSelect
              value={form.brandId}
              onChange={(value) => {
                set('brandId', value);
                set('contentItemId', '');
              }}
              options={brands.map((b) => ({ value: b.id, label: b.name }))}
            />
          </Field>
          <Field label={t('ads.field.post')}>
            <OmaSelect
              value={form.contentItemId}
              onChange={(value) => {
                set('contentItemId', value);
                const post = posts.find((p) => p.id === value);
                if (post) {
                  const title = pickCopy(post.title, locale);
                  if (title && !form.name.trim()) set('name', title);
                  if (title && !form.creativeTitle.trim()) set('creativeTitle', title);
                  const caption = pickCopy(post.caption, locale);
                  if (caption && !form.caption.trim()) set('caption', caption);
                }
              }}
              options={[
                { value: '', label: t('ads.field.noPost') },
                ...posts.map((p) => ({
                  value: p.id,
                  label: pickCopy(p.title, locale) || p.id,
                })),
              ]}
            />
          </Field>
          <Field label={t('ads.field.name')}>
            <Input value={form.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label={t('ads.field.creativeTitle')}>
            <Input
              value={form.creativeTitle}
              onChange={(e) => set('creativeTitle', e.target.value)}
            />
          </Field>
          <div className="oma-ads__wide">
            <Field label={t('ads.field.caption')}>
              <TextArea
                rows={3}
                value={form.caption}
                onChange={(e) => set('caption', e.target.value)}
              />
            </Field>
          </div>
          <div className="oma-ads__wide">
            <Field label={t('ads.field.imageUrl')}>
              <Input
                dir="ltr"
                value={form.imageUrl}
                onChange={(e) => set('imageUrl', e.target.value)}
                placeholder="https://…"
              />
            </Field>
          </div>
        </div>
      ) : null}

      {step === 1 ? (
        <div className="oma-ads__form-grid">
          <Field label={t('ads.field.platform')}>
            <OmaSelect
              value={form.platform}
              onChange={(value) => set('platform', value as AdsPlatform)}
              options={ADS_PLATFORMS.map((p) => ({ value: p, label: t(`ads.platform.${p}`) }))}
            />
          </Field>
          <Field label={t('ads.field.objective')}>
            <OmaSelect
              value={form.objective}
              onChange={(value) => set('objective', value as AdsObjective)}
              options={ADS_OBJECTIVES.map((o) => ({
                value: o,
                label: t(`ads.objective.${o}`),
              }))}
            />
          </Field>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="oma-ads__form-grid">
          <Field label={t('ads.field.locations')} help={t('ads.field.locationsHint')}>
            <Input value={form.locations} onChange={(e) => set('locations', e.target.value)} />
          </Field>
          <Field label={t('ads.field.interests')} help={t('ads.field.interestsHint')}>
            <Input value={form.interests} onChange={(e) => set('interests', e.target.value)} />
          </Field>
          <Field label={t('ads.field.ageMin')}>
            <Input
              type="number"
              min={13}
              max={65}
              value={form.ageMin}
              onChange={(e) => set('ageMin', e.target.value)}
            />
          </Field>
          <Field label={t('ads.field.ageMax')}>
            <Input
              type="number"
              min={13}
              max={65}
              value={form.ageMax}
              onChange={(e) => set('ageMax', e.target.value)}
            />
          </Field>
          <Field label={t('ads.field.genders')}>
            <span className="oma-ads__checks">
              {(['female', 'male'] as const).map((gender) => (
                <label key={gender} className="oma-ads__check">
                  <input
                    type="checkbox"
                    checked={form.genders.includes(gender)}
                    onChange={() => toggleList('genders', gender)}
                  />
                  {t(`ads.gender.${gender}`)}
                </label>
              ))}
            </span>
          </Field>
          <Field label={t('ads.field.languages')}>
            <span className="oma-ads__checks">
              {(['ar', 'en'] as const).map((lang) => (
                <label key={lang} className="oma-ads__check">
                  <input
                    type="checkbox"
                    checked={form.languages.includes(lang)}
                    onChange={() => toggleList('languages', lang)}
                  />
                  {t(`ads.lang.${lang}`)}
                </label>
              ))}
            </span>
          </Field>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="oma-ads__form-grid">
          <Field label={t('ads.field.budgetTotal')}>
            <Input
              type="number"
              min={0}
              value={form.budgetTotal}
              onChange={(e) => set('budgetTotal', e.target.value)}
            />
          </Field>
          <Field label={t('ads.field.budgetDaily')}>
            <Input
              type="number"
              min={0}
              value={form.budgetDaily}
              onChange={(e) => set('budgetDaily', e.target.value)}
            />
          </Field>
          <Field label={t('ads.field.currency')}>
            <OmaSelect
              value={form.currency}
              onChange={(value) => set('currency', value)}
              options={CURRENCIES.map((c) => ({ value: c, label: c }))}
            />
          </Field>
          <Field label={t('ads.field.startDate')}>
            <DateField value={form.startDate} onChange={(e) => set('startDate', e.target.value)} />
          </Field>
          <Field label={t('ads.field.endDate')}>
            <DateField value={form.endDate} onChange={(e) => set('endDate', e.target.value)} />
          </Field>
          <Field label={t('ads.field.destinationUrl')}>
            <Input
              dir="ltr"
              value={form.destinationUrl}
              onChange={(e) => set('destinationUrl', e.target.value)}
              placeholder="https://…"
            />
          </Field>
        </div>
      ) : null}

      {step === 4 ? (
        <div>
          <div className="oma-ads__review">
            <section>
              <h3>{t('ads.wizard.step.content')}</h3>
              <p>
                <strong>{form.name}</strong>
              </p>
              <p>{brandName}</p>
              {selectedPost ? (
                <p>
                  {t('ads.detail.linkedPost')}: {pickCopy(selectedPost.title, locale)}
                </p>
              ) : null}
              {form.creativeTitle ? <p>{form.creativeTitle}</p> : null}
            </section>
            <section>
              <h3>{t('ads.wizard.step.platform')}</h3>
              <p>
                {t(`ads.platform.${form.platform}`)} · {t(`ads.objective.${form.objective}`)}
              </p>
            </section>
            <section>
              <h3>{t('ads.review.audience')}</h3>
              <p>{splitList(form.locations).join(', ') || t('ads.review.everywhere')}</p>
              <p>
                {form.ageMin || form.ageMax
                  ? `${form.ageMin || '13'}–${form.ageMax || '65'}`
                  : t('ads.review.allAges')}
                {form.genders.length
                  ? ` · ${form.genders.map((g) => t(`ads.gender.${g}`)).join(', ')}`
                  : ''}
                {form.languages.length
                  ? ` · ${form.languages.map((l) => t(`ads.lang.${l}`)).join(', ')}`
                  : ''}
              </p>
              {form.interests ? <p>{splitList(form.interests).join(', ')}</p> : null}
            </section>
            <section>
              <h3>{t('ads.review.budget')}</h3>
              <p>
                {formatAdsMoney(Number(form.budgetTotal) || 0, form.currency, locale)}
                {form.budgetDaily
                  ? ` · ${formatAdsMoney(Number(form.budgetDaily) || 0, form.currency, locale)} / ${t('ads.field.budgetDaily')}`
                  : ''}
              </p>
              <p>
                {formatAdsDate(form.startDate, locale)} – {formatAdsDate(form.endDate, locale)}
              </p>
              {form.destinationUrl ? <p dir="ltr">{form.destinationUrl}</p> : null}
            </section>
          </div>
          <p className="oma-ads__sub">{t('ads.review.note')}</p>
        </div>
      ) : null}

      {error ? (
        <p className="oma-ads__error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="oma-ads__wizard-actions">
        <Button onClick={step === 0 ? onClose : () => setStep((s) => s - 1)}>
          {step === 0 ? t('ads.action.cancel') : t('ads.action.back')}
        </Button>
        {step < STEPS.length - 1 ? (
          <Button type="primary" onClick={next}>
            {t('ads.action.next')}
          </Button>
        ) : (
          <Button type="primary" loading={creating} onClick={() => void create()}>
            {t('ads.action.createDraft')}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
