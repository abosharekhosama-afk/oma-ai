'use client';

import { useEffect, useState } from 'react';
import {
  flaggedSources,
  getListeningSourceHealth,
  type ListeningSourceHealthItem,
} from '../../../../lib/listening-api';
import { useLocale, useT } from '../../../../lib/use-locale';
import { relativeDay } from './listening-utils';

/** Flags listening / competitor sources that returned nothing for 7 days or keep failing. */
export function ListeningSourceHealthBanner({ brandId }: { brandId: string | null }) {
  const t = useT();
  const ar = useLocale().startsWith('ar');
  const [items, setItems] = useState<ListeningSourceHealthItem[]>([]);

  useEffect(() => {
    let live = true;
    void getListeningSourceHealth(brandId).then((res) => {
      if (live) setItems(flaggedSources(res.items));
    });
    return () => {
      live = false;
    };
  }, [brandId]);

  if (!items.length) return null;
  return (
    <section
      className="oma-plx-listening-panel oma-listening-health"
      role="status"
      data-testid="listening-source-health"
    >
      <header className="oma-plx-listening-panel__head">
        <h2>⚠ {t('listening.sourceHealth.title')}</h2>
      </header>
      <ul>
        {items.map((i) => (
          <li key={i.id} data-status={i.status}>
            <strong>{i.label}</strong>
            <span className="oma-listening-health__src">
              {ar ? i.sourceLabel.ar : i.sourceLabel.en}
            </span>
            <span>
              {i.status === 'NO_RESULTS'
                ? t('listening.sourceHealth.noResults')
                : t('listening.sourceHealth.erroring').replace('{error}', i.lastError ?? '—')}
            </span>
            <span className="oma-muted">
              {t('listening.sourceHealth.lastSuccess').replace(
                '{when}',
                i.lastSuccessAt ? relativeDay(i.lastSuccessAt) : t('listening.sourceHealth.never'),
              )}
            </span>
          </li>
        ))}
      </ul>
      <p className="oma-muted">{t('listening.sourceHealth.hint')}</p>
    </section>
  );
}
