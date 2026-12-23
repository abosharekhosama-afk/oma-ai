'use client';

/**
 * Scheduler & publishing intelligence: posting slots, approved-queue
 * fill, bulk-reschedule proposals, cross-platform draft copies,
 * evergreen recycling, smart calendar (week/month + heatmap),
 * forecast & anomalies, performance board + CSV, learned hashtags,
 * winning templates, scoped agent API keys. Approval-only — nothing
 * here publishes, spends or resumes. All labels localised (ar/en,
 * RTL, Cairo via the app shell); no raw keys are shown.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { getApiError } from '../../lib/brand-api';
import { useLocale, useT } from '../../lib/use-locale';
import { EmptyState, ErrorState } from '../ui/empty-state';

type SlotRule = {
  id: string;
  platform: string;
  day_of_week: number;
  time_local: string;
  enabled: boolean;
};
type FillItem = {
  contentId: string;
  title: string;
  platform: string;
  slotAt: string;
  score: number | null;
  reasonEn: string;
  reasonAr: string;
};
type Evergreen = {
  contentId: string;
  title: string;
  platform: string;
  intervalDays: number;
  maxRepeats: number;
  repeatCount: number;
  eligibleNow: boolean;
  blockedReasonEn: string | null;
  blockedReasonAr: string | null;
};
type CalendarDay = {
  date: string;
  dayOfWeek: number;
  bestScore: number | null;
  bestHour: number | null;
  scheduledCount: number;
  warningEn: string | null;
  warningAr: string | null;
};
type Overview = {
  timezone: string;
  simulated: boolean;
  real_samples: number;
  slot_rules: SlotRule[];
  fill: { assignments: FillItem[] };
  scheduled: Array<{ contentId: string; title: string; platform: string; at: string }>;
  evergreen: Evergreen[];
  evergreen_library: Array<{ id: string; content_item_id: string; repeat_count: number }>;
  negative_wave: { negative: boolean; reasonEn: string; reasonAr: string };
  calendar: {
    week: CalendarDay[];
    month: CalendarDay[];
    gaps: Array<{ messageEn: string; messageAr: string }>;
    heatmap_peak: Array<{
      dayOfWeek: number;
      hour: number;
      platform: string;
      score: number;
      realSamples: number;
    }>;
  };
  forecast: {
    totalReach: number;
    totalEngagement: number;
    confidence: number;
    simulated: boolean;
    days: Array<{ date: string; reach: number; reachLow: number; reachHigh: number }>;
    methodEn: string;
    methodAr: string;
  };
  anomalies: Array<{
    date: string;
    metric: string;
    direction: string;
    value: number;
    expected: number;
    candidateCauseEn: string;
    candidateCauseAr: string;
  }>;
  board: {
    bestTimes: Array<{
      dayOfWeek: number;
      hour: number;
      platform: string;
      score: number;
      samples: number;
    }>;
    bestFormats: Array<{ format: string; avgReward: number; samples: number }>;
    bestPlatforms: Array<{ platform: string; avgReward: number; samples: number }>;
    forecastAccuracyPct: number | null;
    timingEffectPct: number | null;
  };
  hashtag_groups: Array<{
    nameEn: string;
    nameAr: string;
    tags: string[];
    avgReward: number;
    samples: number;
  }>;
  templates: Array<{
    sourceContentId: string;
    nameEn: string;
    nameAr: string;
    platform: string;
    templateCaption: string;
    reward: number;
  }>;
  proposals: Array<{ id: string; kind: string; status: string }>;
};

type AgentKey = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  revoked_at: string | null;
};

const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PLATFORMS = ['instagram', 'facebook', 'tiktok', 'x', 'linkedin', 'youtube', 'threads'];
const PLATFORM_LABELS_AR: Record<string, string> = {
  instagram: 'إنستغرام',
  facebook: 'فيسبوك',
  tiktok: 'تيك توك',
  x: 'إكس',
  linkedin: 'لينكدإن',
  youtube: 'يوتيوب',
  threads: 'ثريدز',
};
const PLATFORM_LABELS_EN: Record<string, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  x: 'X',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  threads: 'Threads',
};

export function SchedulerSection({ brandId }: { brandId: string }) {
  const t = useT();
  const locale = useLocale();
  const ar = locale === 'ar';
  const [data, setData] = useState<Overview | null>(null);
  const [keys, setKeys] = useState<AgentKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [secretOnce, setSecretOnce] = useState<string | null>(null);
  const [monthView, setMonthView] = useState(false);
  const [slotForm, setSlotForm] = useState({ platform: 'instagram', day: 3, time: '18:00' });
  const [shiftDays, setShiftDays] = useState(1);
  const [keyName, setKeyName] = useState('');
  const [copyId, setCopyId] = useState('');
  const [copyPlatforms, setCopyPlatforms] = useState<string[]>(['facebook']);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ data: Overview }>(`/api/v1/brands/${brandId}/scheduler`);
      setData(res.data);
      try {
        const keyRes = await api<{ data: AgentKey[] }>('/api/v1/agent-keys');
        setKeys(keyRes.data.filter((k) => !k.revoked_at));
      } catch {
        setKeys([]); // tenant.manage only; hide silently for other roles
      }
    } catch (err) {
      setError(getApiError(err).message || t('scheduler.error'));
    } finally {
      setLoading(false);
    }
  }, [brandId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(path: string, init: RequestInit = { method: 'POST', body: '{}' }) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await api<{ data: Record<string, unknown> }>(path, init);
      setNotice(t('scheduler.done'));
      await load();
      return res.data;
    } catch (err) {
      setError(getApiError(err).message || t('scheduler.error'));
      return null;
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <section aria-label={t('scheduler.title')} data-testid="scheduler">
        <h2>{t('scheduler.title')}</h2>
        <p className="oma-muted">{t('scheduler.loading')}</p>
      </section>
    );
  }
  if (error && !data) {
    return (
      <section aria-label={t('scheduler.title')} data-testid="scheduler">
        <ErrorState title={t('scheduler.error')} body={error} />
        <button type="button" onClick={() => void load()}>
          {t('scheduler.retry')}
        </button>
      </section>
    );
  }
  if (!data) return null;

  const dayName = (d: number) => (ar ? DAYS_AR[d] : DAYS_EN[d]) ?? String(d);
  const platformLabel = (platform: string) =>
    (ar ? PLATFORM_LABELS_AR : PLATFORM_LABELS_EN)[platform] ?? platform;
  const pct = (v: number) => `${Math.round(v * 100)}${ar ? '٪' : '%'}`;
  const base = `/api/v1/brands/${brandId}/scheduler`;
  const calendarDays = monthView ? data.calendar.month : data.calendar.week;
  const evergreenIdFor = (contentId: string) =>
    data.evergreen_library.find((e) => e.content_item_id === contentId)?.id;

  return (
    <section aria-label={t('scheduler.title')} data-testid="scheduler">
      <h2>{t('scheduler.title')}</h2>
      <p className="oma-muted">{t('scheduler.subtitle')}</p>
      <p className="oma-muted">{t('scheduler.noAuto')}</p>
      <p className="oma-muted">
        {data.timezone} · {data.real_samples} {t('scheduler.samples')}
        {data.simulated ? ` · ${t('scheduler.simulated')}` : ''}
      </p>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <h3>{t('scheduler.slots')}</h3>
      {data.slot_rules.length === 0 ? (
        <EmptyState title={t('scheduler.slotsEmpty')} />
      ) : (
        <ul>
          {data.slot_rules.map((s) => (
            <li key={s.id} data-testid="scheduler-slot">
              {dayName(s.day_of_week)} {s.time_local} · {platformLabel(s.platform)}{' '}
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(`${base}/slots/${s.id}`, { method: 'DELETE' })}
              >
                {t('scheduler.slotDelete')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <label>
          {t('scheduler.slotPlatform')}{' '}
          <select
            value={slotForm.platform}
            onChange={(e) => setSlotForm({ ...slotForm, platform: e.target.value })}
          >
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {platformLabel(p)}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          {t('scheduler.slotDay')}{' '}
          <select
            value={slotForm.day}
            onChange={(e) => setSlotForm({ ...slotForm, day: Number(e.target.value) })}
          >
            {DAYS_EN.map((_, d) => (
              <option key={d} value={d}>
                {dayName(d)}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          {t('scheduler.slotTime')}{' '}
          <input
            type="time"
            value={slotForm.time}
            onChange={(e) => setSlotForm({ ...slotForm, time: e.target.value })}
          />
        </label>{' '}
        <button
          type="button"
          disabled={busy}
          data-testid="scheduler-slot-add"
          onClick={() =>
            void act(`${base}/slots`, {
              method: 'POST',
              body: JSON.stringify({
                platform: slotForm.platform,
                day_of_week: slotForm.day,
                time_local: slotForm.time,
              }),
            })
          }
        >
          {t('scheduler.slotAdd')}
        </button>
      </div>
      <h3>{t('scheduler.fill')}</h3>
      {data.fill.assignments.length === 0 ? (
        <EmptyState title={t('scheduler.fillEmpty')} />
      ) : (
        <>
          <ol>
            {data.fill.assignments.map((a) => (
              <li key={a.contentId} data-testid="scheduler-fill-item">
                <span dir="auto">{a.title}</span>{' '}
                <span className="oma-muted">
                  {platformLabel(a.platform)} ·{' '}
                  {new Date(a.slotAt).toLocaleString(ar ? 'ar' : 'en')} ·{' '}
                  {ar ? a.reasonAr : a.reasonEn}
                </span>
              </li>
            ))}
          </ol>
          <button
            type="button"
            disabled={busy}
            data-testid="scheduler-fill-apply"
            onClick={() =>
              void act(`${base}/fill/apply`, {
                method: 'POST',
                body: JSON.stringify({
                  assignments: data.fill.assignments.map((a) => ({
                    content_id: a.contentId,
                    slot_at: a.slotAt,
                  })),
                }),
              })
            }
          >
            {t('scheduler.fillApply')}
          </button>
        </>
      )}
      <h3>{t('scheduler.reschedule')}</h3>
      <p className="oma-muted">{t('scheduler.rescheduleHint')}</p>
      <label>
        {t('scheduler.shiftDays')}{' '}
        <input
          type="number"
          value={shiftDays}
          min={-30}
          max={30}
          onChange={(e) => setShiftDays(Number(e.target.value))}
        />
      </label>{' '}
      <button
        type="button"
        disabled={busy || data.scheduled.length === 0}
        onClick={() =>
          void act(`${base}/reschedule/propose`, {
            method: 'POST',
            body: JSON.stringify({ shift_days: shiftDays }),
          })
        }
      >
        {t('scheduler.reschedulePropose')}
      </button>
      <h3>{t('scheduler.proposals')}</h3>
      {data.proposals.length === 0 ? (
        <EmptyState title={t('scheduler.proposalsEmpty')} />
      ) : (
        <ul>
          {data.proposals.map((p) => (
            <li key={p.id} data-testid="scheduler-proposal">
              {p.kind}{' '}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(`${base}/reschedule/${p.id}/decide`, {
                    method: 'POST',
                    body: JSON.stringify({ decision: 'approve' }),
                  })
                }
              >
                {t('scheduler.approve')}
              </button>{' '}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(`${base}/reschedule/${p.id}/decide`, {
                    method: 'POST',
                    body: JSON.stringify({ decision: 'reject' }),
                  })
                }
              >
                {t('scheduler.reject')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <h3>{t('scheduler.copy')}</h3>
      <p className="oma-muted">{t('scheduler.copyHint')}</p>
      <select
        value={copyId}
        onChange={(e) => setCopyId(e.target.value)}
        aria-label={t('scheduler.copy')}
      >
        <option value="">—</option>
        {data.scheduled.map((s) => (
          <option key={s.contentId} value={s.contentId}>
            {s.title} · {platformLabel(s.platform)}
          </option>
        ))}
      </select>{' '}
      {PLATFORMS.map((p) => (
        <label key={p}>
          <input
            type="checkbox"
            checked={copyPlatforms.includes(p)}
            onChange={(e) =>
              setCopyPlatforms(
                e.target.checked ? [...copyPlatforms, p] : copyPlatforms.filter((x) => x !== p),
              )
            }
          />{' '}
          {platformLabel(p)}{' '}
        </label>
      ))}
      <button
        type="button"
        disabled={busy || !copyId || copyPlatforms.length === 0}
        onClick={() =>
          void act(`${base}/copy`, {
            method: 'POST',
            body: JSON.stringify({ content_id: copyId, platforms: copyPlatforms }),
          })
        }
      >
        {t('scheduler.copyAction')}
      </button>
      <h3>{t('scheduler.evergreen')}</h3>
      {data.negative_wave.negative ? <p role="alert">{t('scheduler.negativeWave')}</p> : null}
      {data.evergreen.length === 0 ? (
        <EmptyState title={t('scheduler.evergreenEmpty')} />
      ) : (
        <ul>
          {data.evergreen.map((e) => (
            <li key={e.contentId} data-testid="scheduler-evergreen">
              <span dir="auto">{e.title}</span>{' '}
              <span className="oma-muted">
                {platformLabel(e.platform)} ·{' '}
                {t('scheduler.evergreenInterval').replace('{days}', String(e.intervalDays))} ·{' '}
                {t('scheduler.evergreenCap')
                  .replace('{count}', String(e.repeatCount))
                  .replace('{max}', String(e.maxRepeats))}
                {e.blockedReasonEn ? ` · ${ar ? e.blockedReasonAr : e.blockedReasonEn}` : ''}
              </span>{' '}
              <button
                type="button"
                disabled={busy || !e.eligibleNow || !evergreenIdFor(e.contentId)}
                onClick={() => void act(`${base}/evergreen/${evergreenIdFor(e.contentId)}/recycle`)}
              >
                {t('scheduler.evergreenRecycle')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <h3>{t('scheduler.calendar')}</h3>
      <button type="button" onClick={() => setMonthView(false)} aria-pressed={!monthView}>
        {t('scheduler.week')}
      </button>{' '}
      <button type="button" onClick={() => setMonthView(true)} aria-pressed={monthView}>
        {t('scheduler.month')}
      </button>
      <ul>
        {calendarDays.map((d) => (
          <li key={d.date} data-testid="scheduler-calendar-day">
            {d.date} {dayName(d.dayOfWeek)}
            {d.bestScore !== null
              ? ` · ${t('scheduler.score')} ${d.bestScore}/100 (${d.bestHour}:00)`
              : ''}
            {` · ${d.scheduledCount} ${t('scheduler.scheduled')}`}
            {d.warningEn ? (
              <span className="oma-muted"> · {ar ? d.warningAr : d.warningEn}</span>
            ) : null}
          </li>
        ))}
      </ul>
      <h4>{t('scheduler.heatmap')}</h4>
      {data.calendar.heatmap_peak.length === 0 ? (
        <EmptyState title={t('scheduler.empty')} />
      ) : (
        <ul>
          {data.calendar.heatmap_peak.map((c) => (
            <li key={`${c.platform}-${c.dayOfWeek}-${c.hour}`}>
              {dayName(c.dayOfWeek)} {c.hour}:00 · {platformLabel(c.platform)} ·{' '}
              {t('scheduler.score')} {c.score}
              /100 · {c.realSamples} {t('scheduler.samples')}
            </li>
          ))}
        </ul>
      )}
      {data.calendar.gaps.map((g) => (
        <p key={g.messageEn} className="oma-muted">
          {ar ? g.messageAr : g.messageEn}
        </p>
      ))}
      <h3>{t('scheduler.forecast')}</h3>
      <p>
        {t('scheduler.forecastReach')}: {data.forecast.totalReach.toLocaleString(ar ? 'ar' : 'en')}{' '}
        · {t('scheduler.forecastEngagement')}:{' '}
        {data.forecast.totalEngagement.toLocaleString(ar ? 'ar' : 'en')} ·{' '}
        {t('scheduler.confidence')} {pct(data.forecast.confidence)}
        {data.forecast.simulated ? ` · ${t('scheduler.simulated')}` : ''}
      </p>
      <ul>
        {data.forecast.days.map((d) => (
          <li key={d.date}>
            {d.date}: {d.reach.toLocaleString(ar ? 'ar' : 'en')} (
            {d.reachLow.toLocaleString(ar ? 'ar' : 'en')}–
            {d.reachHigh.toLocaleString(ar ? 'ar' : 'en')})
          </li>
        ))}
      </ul>
      <p className="oma-muted">{ar ? data.forecast.methodAr : data.forecast.methodEn}</p>
      <h3>{t('scheduler.anomalies')}</h3>
      {data.anomalies.length === 0 ? (
        <EmptyState title={t('scheduler.anomaliesEmpty')} />
      ) : (
        <ul>
          {data.anomalies.map((a) => (
            <li key={`${a.date}-${a.metric}`} data-testid="scheduler-anomaly">
              {a.date} · {a.metric} {a.direction}: {a.value} / {a.expected}{' '}
              <span className="oma-muted">{ar ? a.candidateCauseAr : a.candidateCauseEn}</span>
            </li>
          ))}
        </ul>
      )}
      <h3>{t('scheduler.board')}</h3>
      <p>
        {t('scheduler.accuracy')}: {data.board.forecastAccuracyPct ?? '—'}
        {data.board.forecastAccuracyPct !== null ? (ar ? '٪' : '%') : ''} ·{' '}
        {t('scheduler.timingEffect')}: {data.board.timingEffectPct ?? '—'}
        {data.board.timingEffectPct !== null ? (ar ? '٪' : '%') : ''}
      </p>
      <h4>{t('scheduler.bestFormats')}</h4>
      <ul>
        {data.board.bestFormats.map((f) => (
          <li key={f.format}>
            {f.format} · {f.avgReward} · {f.samples} {t('scheduler.samples')}
          </li>
        ))}
      </ul>
      <h4>{t('scheduler.bestPlatforms')}</h4>
      <ul>
        {data.board.bestPlatforms.map((p) => (
          <li key={p.platform}>
            {platformLabel(p.platform)} · {p.avgReward} · {p.samples} {t('scheduler.samples')}
          </li>
        ))}
      </ul>
      <a href={`${base}/export.csv?locale=${ar ? 'ar' : 'en'}`} download>
        {t('scheduler.exportCsv')}
      </a>
      <h3>{t('scheduler.hashtags')}</h3>
      {data.hashtag_groups.length === 0 ? (
        <EmptyState title={t('scheduler.hashtagsEmpty')} />
      ) : (
        <ul>
          {data.hashtag_groups.map((g) => (
            <li key={g.nameEn} data-testid="scheduler-hashtag-group">
              <span dir="auto">{g.tags.join(' ')}</span>{' '}
              <span className="oma-muted">
                {g.avgReward} · {g.samples} {t('scheduler.samples')}
              </span>{' '}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(`${base}/hashtag-groups`, {
                    method: 'POST',
                    body: JSON.stringify({
                      name_en: g.nameEn,
                      name_ar: g.nameAr,
                      tags: g.tags,
                      avg_reward: g.avgReward,
                      samples: g.samples,
                    }),
                  })
                }
              >
                {t('scheduler.hashtagSave')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <h3>{t('scheduler.templates')}</h3>
      {data.templates.length === 0 ? (
        <EmptyState title={t('scheduler.templatesEmpty')} />
      ) : (
        <ul>
          {data.templates.map((tpl) => (
            <li key={tpl.sourceContentId} data-testid="scheduler-template">
              <span dir="auto">{ar ? tpl.nameAr : tpl.nameEn}</span>{' '}
              <span className="oma-muted">
                {platformLabel(tpl.platform)} · {tpl.reward}
              </span>{' '}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(`${base}/templates`, {
                    method: 'POST',
                    body: JSON.stringify({
                      name_en: tpl.nameEn,
                      name_ar: tpl.nameAr,
                      platform: tpl.platform,
                      caption_en: tpl.templateCaption,
                      caption_ar: tpl.templateCaption,
                    }),
                  })
                }
              >
                {t('scheduler.templateSave')}
              </button>{' '}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(`${base}/evergreen`, {
                    method: 'POST',
                    body: JSON.stringify({ content_id: tpl.sourceContentId }),
                  })
                }
              >
                {t('scheduler.evergreenAdd')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <h3>{t('scheduler.agentKeys')}</h3>
      <p className="oma-muted">{t('scheduler.agentKeysHint')}</p>
      <p className="oma-muted">
        {t('scheduler.scopeDraft')} · {t('scheduler.scopePropose')} ·{' '}
        {t('scheduler.scopeAnalytics')}
      </p>
      <ul>
        {keys.map((k) => (
          <li key={k.id} data-testid="scheduler-agent-key">
            {k.name} · {k.prefix}… · {k.scopes.join(', ')}{' '}
            <button
              type="button"
              disabled={busy}
              onClick={() => void act(`/api/v1/agent-keys/${k.id}`, { method: 'DELETE' })}
            >
              {t('scheduler.agentKeyRevoke')}
            </button>
          </li>
        ))}
      </ul>
      <label>
        {t('scheduler.agentKeyName')}{' '}
        <input value={keyName} onChange={(e) => setKeyName(e.target.value)} />
      </label>{' '}
      <button
        type="button"
        disabled={busy || !keyName.trim()}
        data-testid="scheduler-agent-key-create"
        onClick={async () => {
          const created = await act('/api/v1/agent-keys', {
            method: 'POST',
            body: JSON.stringify({
              name: keyName.trim(),
              brand_id: brandId,
              scopes: ['draft.create', 'schedule.propose', 'analytics.read'],
            }),
          });
          if (created && typeof created.secret === 'string') setSecretOnce(created.secret);
          setKeyName('');
        }}
      >
        {t('scheduler.agentKeyCreate')}
      </button>
      {secretOnce ? (
        <p role="status">
          {t('scheduler.agentKeySecretOnce')} <code dir="ltr">{secretOnce}</code>
        </p>
      ) : null}
    </section>
  );
}
