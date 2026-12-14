import { friendlyApiMessage } from './api';

/**
 * File downloads for calendar / analytics exports (OMA-028).
 * The API returns the file body directly (or a JSON error, e.g. the 402
 * analytics plan gate), so this bypasses the JSON `api()` helper.
 */
export async function downloadExport(path: string, fallbackFilename: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'include', cache: 'no-store' });
  } catch (cause) {
    throw Object.assign(new Error(friendlyApiMessage({ code: 'NETWORK' }, 0)), {
      status: 0,
      code: 'NETWORK',
      cause,
    });
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string; message_key?: string };
    };
    throw Object.assign(new Error(friendlyApiMessage(data?.error, res.status)), {
      data,
      status: res.status,
      code: data?.error?.code,
    });
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackFilename;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function calendarExportPath(opts: {
  format: 'csv' | 'ics';
  brandId?: string | null;
  locale: string;
}): string {
  const qs = new URLSearchParams({
    format: opts.format,
    locale: opts.locale === 'ar' ? 'ar' : 'en',
  });
  if (opts.brandId) qs.set('brandId', opts.brandId);
  return `/api/v1/exports/calendar?${qs.toString()}`;
}

export function analyticsReportPath(opts: {
  period: string;
  from?: string;
  to?: string;
  brandId?: string | null;
  locale: string;
}): string {
  const qs = new URLSearchParams({ locale: opts.locale === 'ar' ? 'ar' : 'en' });
  if (opts.period === 'custom' && opts.from && opts.to) {
    qs.set('from', opts.from);
    qs.set('to', opts.to);
  } else {
    qs.set('period', opts.period === 'custom' ? '30' : opts.period);
  }
  if (opts.brandId) qs.set('brandId', opts.brandId);
  return `/api/v1/exports/analytics?${qs.toString()}`;
}
