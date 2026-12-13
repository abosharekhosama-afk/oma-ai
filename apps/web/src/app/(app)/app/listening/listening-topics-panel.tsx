'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  answerContentHref,
  clusterTrendText,
  getListeningTopics,
  type ListeningCluster,
  type ListeningClusterKind,
  type ListeningTopics,
} from '../../../../lib/listening-api';
import { useT } from '../../../../lib/use-locale';
import { useCapabilities } from '../../../../lib/use-capabilities';

const KINDS: Array<{ kind: ListeningClusterKind; titleKey: string }> = [
  { kind: 'TOPIC', titleKey: 'listening.topics.topics' },
  { kind: 'QUESTION', titleKey: 'listening.topics.questions' },
  { kind: 'COMPLAINT', titleKey: 'listening.topics.complaints' },
];

function MiniSentiment({ c }: { c: ListeningCluster }) {
  const total = c.sentiment.positive + c.sentiment.neutral + c.sentiment.negative || 1;
  return (
    <span className="oma-listening-topics__mix" aria-hidden>
      <i className="seg seg--pos" style={{ width: (c.sentiment.positive / total) * 100 + '%' }} />
      <i className="seg seg--neu" style={{ width: (c.sentiment.neutral / total) * 100 + '%' }} />
      <i className="seg seg--neg" style={{ width: (c.sentiment.negative / total) * 100 + '%' }} />
    </span>
  );
}

/** "المواضيع والأسئلة هذا الأسبوع": weekly topic / question / complaint clusters of the brand. */
export function ListeningTopicsPanel({ brandId }: { brandId: string | null }) {
  const t = useT();
  const router = useRouter();
  const caps = useCapabilities();
  const canCreate = !caps.loading && caps.can('content.create');
  const [data, setData] = useState<ListeningTopics | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    setLoaded(false);
    if (!brandId) {
      setData(null);
      setLoaded(true);
      return;
    }
    void getListeningTopics(brandId).then((res) => {
      if (!live) return;
      setData(res);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [brandId]);

  if (!brandId) return null;

  return (
    <section
      className="oma-plx-listening-panel oma-listening-topics"
      data-testid="listening-topics"
    >
      <header className="oma-plx-listening-panel__head">
        <h2>{t('listening.topics.title')}</h2>
        {data ? (
          <span className="oma-listening-topics__meta">
            {t('listening.topics.subtitle')
              .replace('{n}', String(data.mentions))
              .replace('{date}', data.week_start)}
          </span>
        ) : null}
      </header>
      {!loaded ? null : !data || !data.clusters.length ? (
        <p className="oma-muted">{t('listening.topics.empty')}</p>
      ) : (
        <>
          {!data.current_week ? (
            <p className="oma-muted">{t('listening.topics.lastWeek')}</p>
          ) : null}
          <div className="oma-listening-topics__cols">
            {KINDS.map(({ kind, titleKey }) => {
              const rows = data.clusters.filter((c) => c.kind === kind);
              if (!rows.length) return null;
              return (
                <div key={kind} className="oma-listening-topics__col" data-kind={kind}>
                  <h3>{t(titleKey)}</h3>
                  <ul>
                    {rows.map((c) => (
                      <li key={c.key} data-trend={c.trend}>
                        <div className="oma-listening-topics__row">
                          <span className="oma-listening-topics__label">{c.label}</span>
                          <span
                            className={'oma-listening-topics__trend trend--' + c.trend}
                            title={t('listening.topics.trend.' + c.trend)}
                            data-testid="cluster-trend"
                          >
                            {clusterTrendText(c)}
                          </span>
                        </div>
                        <div className="oma-listening-topics__sub">
                          <span>
                            {t('listening.topics.mentions').replace('{n}', String(c.mentions))}
                          </span>
                          <MiniSentiment c={c} />
                          {canCreate && c.kind !== 'COMPLAINT' ? (
                            <button
                              type="button"
                              className="oma-listening-topics__make"
                              onClick={() => router.push(answerContentHref(brandId, c.label))}
                            >
                              {t('listening.topics.makeContent')}
                            </button>
                          ) : null}
                        </div>
                        {c.examples[0] ? (
                          <details className="oma-listening-topics__examples">
                            <summary>{t('listening.topics.examples')}</summary>
                            <ul>
                              {c.examples.map((e) => (
                                <li key={e.id}>{e.text}</li>
                              ))}
                            </ul>
                          </details>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
