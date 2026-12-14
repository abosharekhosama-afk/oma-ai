'use client';

import { useState } from 'react';
import { analyticsReportPath, calendarExportPath, downloadExport } from '../../lib/export-api';
import { useLocale, useT } from '../../lib/use-locale';

/**
 * Calendar CSV / ICS download buttons (OMA-028) for the schedule surface.
 * Errors (including plan gates) are shown inline in the viewer's language.
 */
export function CalendarExportButtons({ brandId }: { brandId?: string | null }) {
  const t = useT();
  const locale = useLocale();
  const [busy, setBusy] = useState<'csv' | 'ics' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function download(format: 'csv' | 'ics') {
    setBusy(format);
    setError(null);
    try {
      await downloadExport(
        calendarExportPath({ format, brandId, locale }),
        `oma-calendar.${format}`,
      );
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('export.failed'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <span className="oma-export-actions">
      <button
        type="button"
        className="oma-pa-btn"
        data-testid="calendar-export-csv"
        disabled={busy !== null}
        onClick={() => void download('csv')}
      >
        <span className="oma-pa-btn__label">
          {busy === 'csv' ? t('export.downloading') : t('export.calendarCsv')}
        </span>
      </button>
      <button
        type="button"
        className="oma-pa-btn"
        data-testid="calendar-export-ics"
        disabled={busy !== null}
        onClick={() => void download('ics')}
      >
        <span className="oma-pa-btn__label">
          {busy === 'ics' ? t('export.downloading') : t('export.calendarIcs')}
        </span>
      </button>
      {error ? (
        <span role="alert" className="oma-export-actions__error">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/** Analytics report CSV button (OMA-028); the API enforces the analytics plan gate. */
export function AnalyticsReportButton({
  period,
  from,
  to,
  brandId,
}: {
  period: string;
  from?: string;
  to?: string;
  brandId?: string | null;
}) {
  const t = useT();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      await downloadExport(
        analyticsReportPath({ period, from, to, brandId, locale }),
        'oma-analytics-report.csv',
      );
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('export.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="oma-pa-btn"
        data-testid="analytics-export-report"
        disabled={busy}
        onClick={() => void download()}
      >
        <span className="oma-pa-btn__label">
          {busy ? t('export.downloading') : t('export.analyticsReport')}
        </span>
      </button>
      {error ? (
        <span role="alert" className="oma-export-actions__error">
          {error}
        </span>
      ) : null}
    </>
  );
}
