'use client';

import { useEffect, useState } from 'react';
import { Button, SelectField } from '@oma/ui/controls';
import { useT } from '../../lib/use-locale';
import {
  POST_LENGTHS,
  POST_TONES,
  aiRefusalReason,
  basedOnItems,
  fetchGenerationContext,
  generatePostForSlot,
  type GenerationContextView,
  normalizePostType,
  type GeneratedPostProposal,
  type GeneratedPostVariant,
  type PostLength,
  type PostTone,
} from '../../lib/content-ai';

/**
 * Content loop phase 2: "Generate post" for one planned slot. Generates a full, format-aware
 * post (Reel scenes, Carousel slides, Story frames, Post hook/caption/CTA) from the slot's
 * product, strategy pillar and channel, then applies the chosen variant to the post.
 */
export function SlotPostGenerator(props: {
  contentId: string;
  contentType: string;
  channel: string;
  locale: string;
  brandName?: string;
  pillarName?: string | null;
  disabled?: boolean;
  onApply: (variant: GeneratedPostVariant, proposal: GeneratedPostProposal) => Promise<void>;
}) {
  const t = useT();
  const type = normalizePostType(props.contentType);
  const [tone, setTone] = useState<PostTone>('friendly');
  const [length, setLength] = useState<PostLength>('medium');
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState<number | null>(null);
  const [applied, setApplied] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<GeneratedPostProposal | null>(null);
  const [genContext, setGenContext] = useState<GenerationContextView | null>(null);

  // Why-this-context: top past posts, weekly-pick reason and the audience question.
  useEffect(() => {
    let live = true;
    setGenContext(null);
    void fetchGenerationContext(props.contentId, props.locale).then((c) => {
      if (live) setGenContext(c);
    });
    return () => {
      live = false;
    };
  }, [props.contentId, props.locale]);
  const basedOn = basedOnItems(genContext, props.locale);

  async function generate() {
    setBusy(true);
    setError(null);
    setApplied(null);
    try {
      const next = await generatePostForSlot({
        contentId: props.contentId,
        contentType: type,
        locale: props.locale,
        tone,
        length,
        brandName: props.brandName,
        channel: props.channel,
      });
      setProposal(next);
    } catch (err) {
      setError(aiRefusalReason(err, props.locale) ?? t('content.postGen.error'));
    } finally {
      setBusy(false);
    }
  }

  async function apply(variant: GeneratedPostVariant, index: number) {
    if (!proposal) return;
    setApplying(index);
    setError(null);
    try {
      await props.onApply(variant, proposal);
      setApplied(index);
    } catch {
      setError(t('content.postGen.applyError'));
    } finally {
      setApplying(null);
    }
  }

  const product = proposal?.product ?? null;
  const pillar = proposal?.pillarName ?? props.pillarName ?? null;

  return (
    <section
      className="oma-postgen"
      aria-labelledby={'postgen-' + props.contentId}
      data-testid="slot-post-generator"
    >
      <header className="oma-postgen__head">
        <div className="oma-postgen__intro">
          <h3 id={'postgen-' + props.contentId} className="oma-postgen__title">
            {t('content.postGen.title')}
          </h3>
          <p className="oma-muted oma-postgen__hint">
            {t('content.postGen.hint').replace('{format}', t('content.postGen.format.' + type))}
          </p>
        </div>
        <div className="oma-postgen__chips">
          <span className="oma-postgen__chip">{t('content.postGen.format.' + type)}</span>
          {proposal?.formatSpec?.aspectRatio ? (
            <span className="oma-postgen__chip oma-ltr">{proposal.formatSpec.aspectRatio}</span>
          ) : null}
          {product ? (
            <span
              className="oma-postgen__chip oma-postgen__chip--product"
              data-testid="postgen-product"
            >
              {t('content.postGen.product')}: {product.name}
            </span>
          ) : null}
          {pillar ? (
            <span className="oma-postgen__chip">
              {t('content.postGen.pillar')}: {pillar}
            </span>
          ) : null}
        </div>
      </header>

      {basedOn.length ? (
        <div className="oma-postgen__basedon" data-testid="postgen-based-on">
          <strong>{t('content.postGen.basedOn')}</strong>
          <ul>
            {basedOn.map((item) => (
              <li key={item.kind} data-kind={item.kind}>
                {item.kind === 'examples'
                  ? t('content.postGen.basedOn.examples').replace('{n}', item.text)
                  : t('content.postGen.basedOn.' + item.kind).replace('{text}', item.text)}
              </li>
            ))}
          </ul>
          {genContext?.examples.length ? (
            <details className="oma-postgen__why">
              <summary>{t('content.postGen.basedOn.examplesWhy')}</summary>
              <ol>
                {genContext.examples.map((e) => (
                  <li key={e.content_id}>
                    <span className="oma-ltr">{e.hook}</span>
                    <span className="oma-muted">
                      {' '}
                      — {e.metrics}. {e.why}
                    </span>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </div>
      ) : null}

      <div className="oma-postgen__controls">
        <label className="oma-postgen__field">
          <span>{t('content.postGen.tone')}</span>
          <SelectField
            value={tone}
            aria-label={t('content.postGen.tone')}
            disabled={busy || props.disabled}
            onChange={(e) => setTone(e.target.value as PostTone)}
            data-testid="postgen-tone"
          >
            {POST_TONES.map((v) => (
              <option key={v} value={v}>
                {t('content.postGen.tone.' + v)}
              </option>
            ))}
          </SelectField>
        </label>
        <label className="oma-postgen__field">
          <span>{t('content.postGen.length')}</span>
          <SelectField
            value={length}
            aria-label={t('content.postGen.length')}
            disabled={busy || props.disabled}
            onChange={(e) => setLength(e.target.value as PostLength)}
            data-testid="postgen-length"
          >
            {POST_LENGTHS.map((v) => (
              <option key={v} value={v}>
                {t('content.postGen.length.' + v)}
              </option>
            ))}
          </SelectField>
        </label>
        <Button
          type="primary"
          loading={busy}
          disabled={busy || props.disabled}
          onClick={() => void generate()}
          data-testid="postgen-generate"
        >
          {proposal ? t('content.postGen.regenerate') : t('content.postGen.generate')}
        </Button>
      </div>

      {error ? (
        <div className="oma-banner oma-banner-danger" role="alert">
          <p>{error}</p>
        </div>
      ) : null}

      {proposal ? (
        <>
          <div
            className={
              'oma-banner ' +
              (proposal.source === 'template' ? 'oma-banner-warning' : 'oma-banner-info')
            }
            role="status"
            data-testid="postgen-banner"
            data-source={proposal.source}
          >
            <p>{proposal.banner}</p>
          </div>
          <ol className="oma-postgen__variants">
            {proposal.variants.map((v, i) => (
              <li key={i} className="oma-postgen__variant" data-testid="postgen-variant">
                <div className="oma-postgen__variant-head">
                  <strong>{t('content.postGen.variant').replace('{n}', String(i + 1))}</strong>
                  <Button
                    type={applied === i ? 'default' : 'primary'}
                    loading={applying === i}
                    disabled={applying != null || props.disabled}
                    onClick={() => void apply(v, i)}
                    data-testid="postgen-apply"
                  >
                    {applied === i ? t('content.postGen.applied') : t('content.postGen.apply')}
                  </Button>
                </div>
                <VariantBody variant={v} type={proposal.contentType} t={t} />
                {v.rationale ? (
                  <details className="oma-postgen__why">
                    <summary>{t('content.postGen.why')}</summary>
                    <p>{v.rationale}</p>
                  </details>
                ) : null}
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
  );
}

function VariantBody({
  variant: v,
  type,
  t,
}: {
  variant: GeneratedPostVariant;
  type: string;
  t: (key: string) => string;
}) {
  const field = (label: string, value: string) =>
    value ? (
      <p className="oma-postgen__field-row">
        <span className="oma-postgen__label">{label}</span>
        <span className="oma-postgen__value">{value}</span>
      </p>
    ) : null;
  if (type === 'REEL') {
    let clock = 0;
    return (
      <div className="oma-postgen__body">
        {field(t('content.postGen.hook2s'), v.hook)}
        <ol className="oma-postgen__scenes">
          {v.scenes.map((s, i) => {
            const from = clock;
            clock += s.seconds;
            return (
              <li key={i} className="oma-postgen__card">
                <span className="oma-postgen__card-num oma-ltr">
                  {i + 1} · {from}–{clock}s
                </span>
                {field(t('content.postGen.visual'), s.visual)}
                {field(t('content.postGen.onScreen'), s.onScreenText)}
                {field(t('content.postGen.voiceover'), s.voiceover)}
              </li>
            );
          })}
        </ol>
        {field(t('content.postGen.caption'), v.caption)}
        {field(t('content.postGen.cta'), v.cta)}
        {v.hashtags.length ? field(t('content.postGen.hashtags'), v.hashtags.join(' ')) : null}
      </div>
    );
  }
  if (type === 'CAROUSEL') {
    return (
      <div className="oma-postgen__body">
        {field(t('content.postGen.cover'), v.coverTitle)}
        <ol className="oma-postgen__slides">
          {v.slides.map((s) => (
            <li key={s.index} className="oma-postgen__card">
              <span className="oma-postgen__card-num">
                {t('content.postGen.slide').replace('{n}', String(s.index))}
              </span>
              <strong>{s.heading}</strong>
              {s.body ? <p>{s.body}</p> : null}
              {s.visualNote ? <p className="oma-muted">{s.visualNote}</p> : null}
            </li>
          ))}
          {v.ctaSlide ? (
            <li className="oma-postgen__card oma-postgen__card--cta">
              <span className="oma-postgen__card-num">{t('content.postGen.ctaSlide')}</span>
              <strong>{v.ctaSlide}</strong>
            </li>
          ) : null}
        </ol>
        {field(t('content.postGen.caption'), v.caption)}
        {v.hashtags.length ? field(t('content.postGen.hashtags'), v.hashtags.join(' ')) : null}
      </div>
    );
  }
  if (type === 'STORY') {
    return (
      <div className="oma-postgen__body">
        <ol className="oma-postgen__frames">
          {v.frames.map((f) => (
            <li key={f.index} className="oma-postgen__card oma-postgen__card--frame">
              <span className="oma-postgen__card-num">
                {t('content.postGen.frame').replace('{n}', String(f.index))}
              </span>
              <strong>{f.text}</strong>
              {f.stickerPrompt ? (
                <p className="oma-postgen__sticker">
                  {t('content.postGen.sticker')}: {f.stickerPrompt}
                </p>
              ) : null}
              {f.visualNote ? <p className="oma-muted">{f.visualNote}</p> : null}
            </li>
          ))}
        </ol>
        {field(t('content.postGen.cta'), v.cta)}
      </div>
    );
  }
  return (
    <div className="oma-postgen__body">
      {field(t('content.postGen.hook'), v.hook)}
      {field(t('content.postGen.caption'), v.caption)}
      {field(t('content.postGen.cta'), v.cta)}
      {v.hashtags.length ? field(t('content.postGen.hashtags'), v.hashtags.join(' ')) : null}
      {field(t('content.postGen.mediaBrief'), v.mediaBrief)}
    </div>
  );
}
