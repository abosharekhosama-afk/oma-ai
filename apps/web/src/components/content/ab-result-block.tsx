'use client';
import { useEffect, useState } from 'react';
import { fetchPostAbTest, hookLabel, type AbTestView } from '../../lib/content-hooks';
import { useLocale, useT } from '../../lib/use-locale';

/** Post card analytics tab: the A/B test this post belongs to (nothing when it has none). */
export function AbResultBlock({ contentId }: { contentId: string }) {
  const t = useT();
  const locale = useLocale();
  const [test, setTest] = useState<AbTestView | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setTest(null);
    fetchPostAbTest(contentId, controller.signal)
      .then((res) => setTest(res.data))
      .catch(() => undefined);
    return () => controller.abort();
  }, [contentId]);

  if (!test) return null;
  const mine = test.variants.find((v) => v.content_id === contentId);
  return (
    <section
      className="oma-post-analytics__sec"
      data-testid="post-analytics-ab"
      data-status={test.status}
    >
      <header className="oma-post-analytics__sec-head">
        <h4>{t('analytics.ab.title')}</h4>
      </header>
      <p className="oma-post-analytics__hint" data-testid="post-analytics-ab-status">
        {t('analytics.ab.status.' + test.status)}
        {test.status === 'DECIDED' && test.winner_label
          ? ' — ' + t('analytics.ab.winner').replace('{label}', test.winner_label)
          : ''}
        {test.status === 'DECIDED' && mine
          ? ' · ' +
            (mine.label === test.winner_label
              ? t('analytics.ab.thisWon')
              : t('analytics.ab.thisLost'))
          : ''}
      </p>
      <ul className="oma-post-analytics__track">
        {test.variants.map((v) => (
          <li key={v.label} data-winner={test.winner_label === v.label ? 'true' : 'false'}>
            <strong>{v.label}</strong> {hookLabel(v.hook_type, locale)}
            {' · '}
            {t('analytics.ab.score')}:{' '}
            <span className="oma-ltr">{v.score == null ? '—' : Math.round(v.score)}</span>
            {v.content_id === contentId ? ' (' + t('analytics.ab.thisPost') + ')' : ''}
          </li>
        ))}
      </ul>
      {test.status === 'TIE' ? (
        <p className="oma-post-analytics__hint">{t('analytics.ab.tieHint')}</p>
      ) : null}
    </section>
  );
}
