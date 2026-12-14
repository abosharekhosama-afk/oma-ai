'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@oma/ui/controls';
import { NetworkIcon } from './network-icon';
import { brandSettingsApi, type SocialPageRow } from '../../lib/brand-settings-api';
import { setContentPublishTarget } from '../../lib/content-api';
import {
  defaultRedditTitle,
  getPublishTargetOptions,
  REDDIT_TITLE_MAX,
  redditFlairs,
  redditSubreddits,
  savePublishTargetOptions,
  type RedditFlairRow,
  type RedditRequirements,
  type RedditSubredditRow,
  type RedditTargetOptions as Options,
} from '../../lib/reddit-api';
import { useT } from '../../lib/use-locale';

/**
 * Per-target Reddit options in the composer: subreddit (subscribed / moderated / free text or
 * the profile), title (defaults to the caption's first line), post type, flair, NSFW / spoiler.
 * Renders nothing when no Reddit account is selected.
 */
export function RedditTargetOptions({
  contentId,
  brandId,
  socialPageIds,
  caption,
  hasImage,
  testId = 'reddit-target-options',
}: {
  contentId: string | null;
  brandId: string;
  socialPageIds: string[];
  caption: string;
  hasImage: boolean;
  testId?: string;
}) {
  const [pages, setPages] = useState<SocialPageRow[]>([]);
  useEffect(() => {
    let cancelled = false;
    void brandSettingsApi
      .social(brandId)
      .then((r) => {
        if (!cancelled) setPages(r.data.pages.filter((p) => p.network === 'reddit'));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [brandId]);
  const selected = pages.filter((p) => socialPageIds.includes(p.id));
  if (!selected.length || !contentId) return null;
  return (
    <div className="oma-stack" data-testid={testId}>
      {selected.map((page) => (
        <RedditPageOptions
          key={page.id}
          contentId={contentId}
          page={page}
          socialPageIds={socialPageIds}
          caption={caption}
          hasImage={hasImage}
        />
      ))}
    </div>
  );
}

function RedditPageOptions({
  contentId,
  page,
  socialPageIds,
  caption,
  hasImage,
}: {
  contentId: string;
  page: SocialPageRow;
  socialPageIds: string[];
  caption: string;
  hasImage: boolean;
}) {
  const t = useT();
  const [opts, setOpts] = useState<Options>({});
  const [subs, setSubs] = useState<RedditSubredditRow[]>([]);
  const [flairs, setFlairs] = useState<RedditFlairRow[]>([]);
  const [req, setReq] = useState<RedditRequirements | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const listId = `reddit-subs-${page.id}`;

  useEffect(() => {
    let cancelled = false;
    void getPublishTargetOptions(contentId)
      .then((r) => {
        const row = r.data.targets.find((x) => x.social_page_id === page.id);
        if (!cancelled && row) setOpts(row.options as Options);
      })
      .catch(() => undefined);
    void redditSubreddits(page.id)
      .then((r) => {
        if (!cancelled) setSubs(r.data.subreddits);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [contentId, page.id]);

  const sr = (opts.subreddit ?? '').trim();
  useEffect(() => {
    if (!sr || sr.startsWith('u_')) {
      setFlairs([]);
      setReq(null);
      return;
    }
    let cancelled = false;
    const handle = setTimeout(() => {
      void redditFlairs(page.id, sr)
        .then((r) => {
          if (cancelled) return;
          setFlairs(r.data.flairs);
          setReq(r.data.requirements);
        })
        .catch(() => {
          if (!cancelled) {
            setFlairs([]);
            setReq(null);
          }
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [page.id, sr]);

  const sub = useMemo(
    () => subs.find((s) => s.name.toLowerCase() === sr.toLowerCase()) ?? null,
    [subs, sr],
  );
  const profile = subs.find((s) => s.profile);
  const placeholderTitle = defaultRedditTitle(caption);
  const title = opts.title ?? '';
  const kind = opts.kind ?? (opts.url ? 'link' : hasImage ? 'image' : 'self');
  const flairMissing = Boolean(req?.flair_required && !opts.flairId);
  const update = (patch: Partial<Options>) => {
    setOpts((o) => ({ ...o, ...patch }));
    setState('idle');
  };

  async function save() {
    setState('saving');
    setError(null);
    try {
      try {
        await savePublishTargetOptions(contentId, page.id, opts);
      } catch (e) {
        // The target row is created when channels are saved; create it, then retry once.
        if ((e as { status?: number }).status !== 404) throw e;
        await setContentPublishTarget(contentId, null, socialPageIds);
        await savePublishTargetOptions(contentId, page.id, opts);
      }
      setState('saved');
    } catch (e) {
      setState('error');
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="oma-compose-channel-field" data-testid={`reddit-options-${page.id}`}>
      <span className="oma-compose-field-label">
        <NetworkIcon network="reddit" size={14} /> {t('reddit.options.title')} ·{' '}
        <bdi>{page.name}</bdi>
        {typeof page.karma === 'number' ? (
          <span className="oma-muted">
            {' '}
            · {t('reddit.karma')}: {page.karma}
          </span>
        ) : null}
      </span>
      <label className="oma-stack">
        <span>{t('reddit.options.subreddit')}</span>
        <input
          list={listId}
          value={opts.subreddit ?? ''}
          placeholder={profile ? `${profile.title} (${t('reddit.options.profile')})` : 'r/…'}
          onChange={(e) => update({ subreddit: e.target.value, flairId: null, flairText: null })}
          data-testid="reddit-subreddit-input"
        />
        <datalist id={listId}>
          {subs.map((s) => (
            <option key={s.name} value={s.name}>
              {s.profile ? `${s.title} — ${t('reddit.options.profile')}` : `r/${s.name}`}
              {s.moderator && !s.profile ? ` · ${t('reddit.options.moderator')}` : ''}
            </option>
          ))}
        </datalist>
        <span className="oma-muted">{t('reddit.options.subredditHint')}</span>
        {sub?.submission_type === 'self' && kind !== 'self' ? (
          <span role="alert">{t('reddit.options.selfOnly')}</span>
        ) : null}
        {sub?.submission_type === 'link' && kind === 'self' ? (
          <span role="alert">{t('reddit.options.linkOnly')}</span>
        ) : null}
      </label>
      <label className="oma-stack">
        <span>
          {t('reddit.options.postTitle')} ({title.length || placeholderTitle.length}/
          {REDDIT_TITLE_MAX})
        </span>
        <input
          value={title}
          maxLength={REDDIT_TITLE_MAX}
          placeholder={placeholderTitle || t('reddit.options.postTitleHint')}
          onChange={(e) => update({ title: e.target.value })}
          data-testid="reddit-title-input"
        />
      </label>
      <label className="oma-stack">
        <span>{t('reddit.options.kind')}</span>
        <select
          value={kind}
          onChange={(e) => update({ kind: e.target.value as Options['kind'] })}
          data-testid="reddit-kind-select"
        >
          <option value="self">{t('reddit.options.kindSelf')}</option>
          <option value="link">{t('reddit.options.kindLink')}</option>
          <option value="image" disabled={!hasImage}>
            {t('reddit.options.kindImage')}
          </option>
        </select>
      </label>
      {kind === 'link' ? (
        <label className="oma-stack">
          <span>{t('reddit.options.url')}</span>
          <input
            type="url"
            value={opts.url ?? ''}
            placeholder="https://"
            onChange={(e) => update({ url: e.target.value })}
            data-testid="reddit-url-input"
          />
        </label>
      ) : null}
      {flairs.length ? (
        <label className="oma-stack">
          <span>
            {t('reddit.options.flair')}
            {req?.flair_required ? ` (${t('reddit.options.required')})` : ''}
          </span>
          <select
            value={opts.flairId ?? ''}
            onChange={(e) => {
              const f = flairs.find((x) => x.id === e.target.value);
              update({
                flairId: f?.id ?? null,
                flairText: f?.text_editable ? (f?.text ?? null) : null,
              });
            }}
            data-testid="reddit-flair-select"
          >
            <option value="">{t('reddit.options.noFlair')}</option>
            {flairs.map((f) => (
              <option key={f.id} value={f.id}>
                {f.text || f.id}
              </option>
            ))}
          </select>
        </label>
      ) : req?.flair_required ? (
        <span role="alert">{t('reddit.options.flairRequiredNoList')}</span>
      ) : null}
      {flairMissing ? <span role="alert">{t('reddit.options.flairMissing')}</span> : null}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <label>
          <input
            type="checkbox"
            checked={Boolean(opts.nsfw)}
            onChange={(e) => update({ nsfw: e.target.checked })}
          />{' '}
          {t('reddit.options.nsfw')}
        </label>{' '}
        <label>
          <input
            type="checkbox"
            checked={Boolean(opts.spoiler)}
            onChange={(e) => update({ spoiler: e.target.checked })}
          />{' '}
          {t('reddit.options.spoiler')}
        </label>
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button
          type="default"
          loading={state === 'saving'}
          onClick={() => void save()}
          data-testid="reddit-options-save"
        >
          {t('reddit.options.save')}
        </Button>
        {state === 'saved' ? <span role="status">{t('reddit.options.saved')}</span> : null}
        {state === 'error' && error ? <span role="alert">{error}</span> : null}
      </div>
      <span className="oma-muted">{t('reddit.options.rulesHint')}</span>
    </section>
  );
}
