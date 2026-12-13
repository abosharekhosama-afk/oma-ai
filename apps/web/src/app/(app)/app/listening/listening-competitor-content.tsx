'use client';

import { useEffect, useState } from 'react';
import {
  getListeningCompetitorContent,
  type CompetitorContentRow,
  type ListeningCompetitorContent,
} from '../../../../lib/listening-api';
import { useLocale, useT } from '../../../../lib/use-locale';
import { formatCount, relativeDay } from './listening-utils';

const WEEKDAYS = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ar: ['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'],
};

function Competitor({ row, ar }: { row: CompetitorContentRow; ar: boolean }) {
  const t = useT();
  const s = row.summary;
  const days = ar ? WEEKDAYS.ar : WEEKDAYS.en;
  const maxDay = Math.max(...s.byWeekday, 1);
  return (
    <article className="oma-listening-ccontent__item" data-testid="competitor-content-row">
      <header>
        <strong>{row.name}</strong>
        {row.availability.available ? (
          <span className="oma-muted">
            {s.postsPerWeek != null
              ? t('listening.competitorContent.postsPerWeek').replace('{n}', String(s.postsPerWeek))
              : t('listening.competitorContent.posts').replace('{n}', String(s.posts))}
            {s.lastPostAt
              ? ' · ' +
                t('listening.competitorContent.lastPost').replace(
                  '{when}',
                  relativeDay(s.lastPostAt),
                )
              : ''}
          </span>
        ) : null}
      </header>
      {!row.availability.available ? (
        <p className="oma-muted" data-testid="competitor-content-unavailable">
          {t('listening.competitorContent.unavailable.' + (row.availability.reason ?? 'no_posts'))}
        </p>
      ) : (
        <div className="oma-listening-ccontent__cols">
          <div>
            <h4>{t('listening.competitorContent.cadence')}</h4>
            <div className="oma-listening-ccontent__week" aria-hidden>
              {s.byWeekday.map((n, i) => (
                <span key={i} title={days[i] + ': ' + n}>
                  <i style={{ height: Math.max(2, (n / maxDay) * 28) + 'px' }} />
                  <small>{days[i]}</small>
                </span>
              ))}
            </div>
          </div>
          <div>
            <h4>
              {t('listening.competitorContent.formats')}
              {s.topFormat ? (
                <span className="oma-muted">
                  {' · '}
                  {t('listening.competitorContent.bestFormat')}:{' '}
                  {t('listening.format.' + s.topFormat)}
                </span>
              ) : null}
            </h4>
            {!s.formatAvailable ? (
              <p className="oma-muted">{t('listening.competitorContent.formatUnavailable')}</p>
            ) : (
              <ul>
                {s.formats.map((f) => (
                  <li key={f.format}>
                    {t('listening.format.' + f.format)} · {f.sharePct}%
                    {f.avgEngagement != null ? ' · ♥ ' + formatCount(f.avgEngagement) : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4>{t('listening.competitorContent.topPosts')}</h4>
            {!s.engagementAvailable ? (
              <p className="oma-muted">{t('listening.competitorContent.engagementUnavailable')}</p>
            ) : (
              <ol>
                {s.topPosts.map((p, i) => (
                  <li key={i}>
                    {p.url ? (
                      <a href={p.url} target="_blank" rel="noreferrer noopener">
                        {p.text ?? p.url}
                      </a>
                    ) : (
                      (p.text ?? '—')
                    )}
                    <span className="oma-muted">
                      {' '}
                      {p.format ? '· ' + t('listening.format.' + p.format) : ''}{' '}
                      {p.engagement != null ? '· ♥ ' + formatCount(p.engagement) : ''}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

/** Competitors' own posts: cadence, format mix and top posts (unavailable when the source has none). */
export function ListeningCompetitorContent({ brandId }: { brandId: string | null }) {
  const t = useT();
  const ar = useLocale().startsWith('ar');
  const [data, setData] = useState<ListeningCompetitorContent | null>(null);

  useEffect(() => {
    let live = true;
    if (!brandId) {
      setData(null);
      return;
    }
    void getListeningCompetitorContent(brandId, 30).then((res) => {
      if (live) setData(res);
    });
    return () => {
      live = false;
    };
  }, [brandId]);

  if (!brandId || !data || !data.competitors.length) return null;
  return (
    <section
      className="oma-plx-listening-panel oma-listening-ccontent"
      data-testid="listening-competitor-content"
    >
      <header className="oma-plx-listening-panel__head">
        <h2>{t('listening.competitorContent.title')}</h2>
        <span className="oma-listening-topics__meta">
          {t('listening.competitorContent.subtitle').replace('{days}', String(data.windowDays))}
        </span>
      </header>
      {data.competitors.map((c) => (
        <Competitor key={c.competitorId} row={c} ar={ar} />
      ))}
    </section>
  );
}
