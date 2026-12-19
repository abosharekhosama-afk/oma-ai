'use client';

import Link from 'next/link';
import { memo, useState } from 'react';
import type { ActivityItem } from '../../lib/activity-api';
import { kindFromUrl, mediaIdFromUrl } from '../content/media-surface';

type T = (key: string) => string;

/** "did action" phrase for an audit action; i18n key `activity.verb.<action>` with a safe fallback. */
export function activityVerb(t: T, item: Pick<ActivityItem, 'action' | 'title'>): string {
  // A legacy/malformed row (null action) must render, not crash the whole page
  // into the 500 error boundary.
  const key = `activity.verb.${(item.action ?? '').replace(/\./g, '_')}`;
  const v = t(key);
  if (v && v !== key) return v;
  // Readable localized fallback; item.title is server English and mixed languages.
  const fallback = t('activity.verb.fallback');
  return fallback !== 'activity.verb.fallback' ? fallback : 'made a change';
}

const RELATIVE_TIME_CACHE = new Map<string, Intl.RelativeTimeFormat>();

function relativeTimeFormatter(lang: 'ar' | 'en') {
  if (!RELATIVE_TIME_CACHE.has(lang)) {
    RELATIVE_TIME_CACHE.set(
      lang,
      new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' }),
    );
  }
  return RELATIVE_TIME_CACHE.get(lang)!;
}

/** Short relative time ("5m ago", "منذ ٥ دقائق"), falling back to a date for older items. */
export function relativeTime(iso: string, locale: string, now = Date.now()): string {
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return '';
  const lang = locale.toLowerCase().startsWith('ar') ? 'ar' : 'en';
  const diff = Math.round((at - now) / 1000);
  const abs = Math.abs(diff);
  const rtf = relativeTimeFormatter(lang);
  if (abs < 45) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 7 * 86400) return rtf.format(Math.round(diff / 86400), 'day');
  return new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric' }).format(new Date(at));
}

/**
 * Row thumbnail. Deliberately a plain lazy `<img>`: the shared MediaSurface resolves every opaque
 * media URL with its own API request and can mount a `<video>` per row, which multiplied by an
 * ever-growing feed made scrolling stutter. A video or broken image falls back to the actor
 * initials instead.
 */
function ActivityThumb({
  src,
  alt,
  fallback,
}: {
  src: string;
  alt: string;
  fallback: React.ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed || kindFromUrl(src) === 'video') return <>{fallback}</>;
  const id = mediaIdFromUrl(src);
  return (
    <img
      className="oma-plx-activity-card__thumb"
      src={id ? `/api/v1/media/${id}/view` : src}
      alt={alt}
      width={40}
      height={40}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

/** Tooltip timestamp; '' for a missing/invalid date (Intl throws RangeError on those). */
export function fullTime(iso: string | null | undefined, locale: string): string {
  const at = iso ? new Date(iso).getTime() : Number.NaN;
  if (Number.isNaN(at)) return '';
  return fullTimeFormatter(locale.toLowerCase().startsWith('ar') ? 'ar' : 'en').format(
    new Date(at),
  );
}

const FULL_TIME_CACHE = new Map<string, Intl.DateTimeFormat>();

/** Cached formatter: `Date#toLocaleString` builds a new Intl formatter on every call (slow per row). */
function fullTimeFormatter(lang: 'ar' | 'en') {
  let f = FULL_TIME_CACHE.get(lang);
  if (!f) {
    // Named zone so the tooltip time is unambiguous next to brand-schedule times.
    // NOTE: dateStyle/timeStyle cannot combine with timeZoneName — Intl throws
    // TypeError, which crashed every activity row into the 500 error boundary.
    f = new Intl.DateTimeFormat(lang, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
    FULL_TIME_CACHE.set(lang, f);
  }
  return f;
}

function initials(name: string | null | undefined): string {
  const parts = (name ?? '')
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}

const CATEGORY_LABEL: Record<string, string> = {
  members: 'Members',
  approvals: 'Approvals',
  content: 'Content',
  settings: 'Settings',
};

export const ActivityFeedItem = memo(function ActivityFeedItem({
  item,
  locale,
  t,
}: {
  item: ActivityItem;
  locale: string;
  t: T;
}) {
  const isAr = locale.toLowerCase().startsWith('ar');
  const target = item.target ?? null;
  const targetName = target?.name
    ? isAr
      ? target.name.ar || target.name.en
      : target.name.en || target.name.ar
    : null;
  const isContentActivity = target?.type === 'content';
  const isCommentAction = (item.action ?? '').includes('comment');
  const snippet =
    isCommentAction && target?.snippet_kind !== 'comment'
      ? ''
      : target?.snippet
        ? isAr
          ? target.snippet.ar || target.snippet.en
          : target.snippet.en
        : '';
  const fullTimeLabel = fullTime(item.at, locale);
  const catKey = `activity.filter.${item.category}`;
  const catTranslated = t(catKey);
  const catLabel =
    catTranslated && catTranslated !== catKey
      ? catTranslated
      : CATEGORY_LABEL[item.category] || item.category;

  const avatar = item.actor_avatar_url ? (
    <img
      className="oma-plx-listening-card__avatar oma-plx-activity-card__avatar-img"
      src={item.actor_avatar_url}
      alt={item.actor_name}
      width={40}
      height={40}
      loading="lazy"
      decoding="async"
    />
  ) : (
    <span className="oma-plx-listening-card__avatar oma-plx-activity-card__avatar" aria-hidden>
      {initials(item.actor_name || '?')}
    </span>
  );

  return (
    <li
      className="oma-plx-listening-card oma-plx-activity-card"
      data-testid="activity-item"
      data-category={item.category}
      data-visual={isContentActivity && target?.thumbnail_url ? 'content' : 'actor'}
    >
      <div className="oma-plx-listening-card__top oma-plx-activity-card__top">
        <div className="oma-plx-listening-card__author">
          {isContentActivity && target?.thumbnail_url ? (
            <ActivityThumb src={target.thumbnail_url} alt={targetName || ''} fallback={avatar} />
          ) : (
            avatar
          )}
          <div className="oma-plx-listening-card__author-text">
            <div className="oma-plx-listening-card__name-row">
              <strong>{item.actor_name}</strong>
              <time
                className="oma-plx-activity-card__time"
                dateTime={item.at ?? undefined}
                title={fullTimeLabel || undefined}
              >
                {relativeTime(item.at, locale)}
              </time>
            </div>
            <span className="oma-plx-activity-card__verb">{activityVerb(t, item)}</span>
          </div>
        </div>
        <span className="oma-plx-activity-card__pill">{catLabel}</span>
      </div>

      <div className="oma-plx-listening-card__body oma-plx-activity-card__body">
        <p className="oma-plx-activity-card__line">
          {target && targetName && target.href ? (
            <Link
              href={target.href}
              // Dozens of rows would otherwise each prefetch their route while the list scrolls.
              prefetch={false}
              className="oma-plx-activity-card__target"
              data-testid="activity-item-link"
            >
              {targetName}
            </Link>
          ) : null}
        </p>
        {snippet ? (
          <blockquote className="oma-plx-activity-card__quote">{snippet}</blockquote>
        ) : null}
      </div>
    </li>
  );
});
