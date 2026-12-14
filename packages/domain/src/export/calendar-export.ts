/**
 * Pure CSV / ICS builders for calendar and report exports (OMA-028).
 * No I/O: callers load tenant-scoped rows and pass plain records in.
 */

export type CsvCell = string | number | boolean | null | undefined;

/** RFC 4180 cell escaping: quote when the value holds a comma, quote or newline. */
export function escapeCsvCell(value: CsvCell): string {
  if (value == null) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Build a CSV document with a UTF-8 BOM so Excel opens Arabic text correctly.
 * Rows are joined with CRLF per RFC 4180.
 */
export function buildCsv(rows: ReadonlyArray<ReadonlyArray<CsvCell>>): string {
  return `\uFEFF${rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')}\r\n`;
}

export type CalendarExportPost = {
  id: string;
  title: string;
  caption?: string | null;
  brandName: string;
  campaignName?: string | null;
  channel: string;
  status: string;
  /** Instant the post is planned/scheduled for. */
  startsAt: Date | string;
  /** IANA timezone the brand schedules in; local time is rendered in this zone. */
  timezone: string;
};

export type ExportLocale = 'en' | 'ar';

const CALENDAR_HEADERS: Record<ExportLocale, string[]> = {
  en: [
    'Title',
    'Brand',
    'Campaign',
    'Channel',
    'Status',
    'Date (brand timezone)',
    'Time (brand timezone)',
    'Timezone',
    'Starts at (UTC)',
    'Caption',
  ],
  ar: [
    'العنوان',
    'العلامة',
    'الحملة',
    'القناة',
    'الحالة',
    'التاريخ (منطقة العلامة الزمنية)',
    'الوقت (منطقة العلامة الزمنية)',
    'المنطقة الزمنية',
    'وقت البدء (UTC)',
    'النص',
  ],
};

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** `YYYY-MM-DD` and `HH:mm` wall-clock parts of an instant in a timezone. */
export function wallClockParts(
  instant: Date | string,
  timezone: string,
): { date: string; time: string } {
  const date = toDate(instant);
  const zone = isValidTimezone(timezone) ? timezone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

export function buildCalendarCsv(
  posts: readonly CalendarExportPost[],
  locale: ExportLocale = 'en',
): string {
  const rows: CsvCell[][] = [CALENDAR_HEADERS[locale]];
  for (const post of posts) {
    const startsAt = toDate(post.startsAt);
    const local = wallClockParts(startsAt, post.timezone);
    rows.push([
      post.title,
      post.brandName,
      post.campaignName ?? '',
      post.channel,
      post.status,
      local.date,
      local.time,
      post.timezone,
      startsAt.toISOString(),
      post.caption ?? '',
    ]);
  }
  return buildCsv(rows);
}

/** RFC 5545 TEXT escaping. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Fold a content line to at most 75 octets (RFC 5545 §3.1), UTF-8 safe. */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  // Continuation lines start with one space, leaving 74 octets of payload.
  let budget = 75;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (currentBytes + bytes > budget) {
      chunks.push(current);
      current = char;
      currentBytes = bytes;
      budget = 74;
    } else {
      current += char;
      currentBytes += bytes;
    }
  }
  if (current) chunks.push(current);
  return chunks.join('\r\n ');
}

function icsUtcStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/**
 * iCalendar feed of planned/scheduled posts. Times are emitted in UTC so any
 * calendar client renders them in the viewer's zone; the brand timezone and
 * local wall time are kept in the description.
 */
export function buildCalendarIcs(
  posts: readonly CalendarExportPost[],
  opts?: { calendarName?: string; now?: Date; durationMinutes?: number },
): string {
  const now = opts?.now ?? new Date();
  const durationMs = (opts?.durationMinutes ?? 30) * 60_000;
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//OMA AI//Calendar Export//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];
  if (opts?.calendarName) lines.push(`X-WR-CALNAME:${escapeIcsText(opts.calendarName)}`);
  for (const post of posts) {
    const startsAt = toDate(post.startsAt);
    const local = wallClockParts(startsAt, post.timezone);
    const description = [
      post.caption?.trim() ? post.caption.trim() : null,
      `${post.brandName} · ${post.channel} · ${post.status}`,
      post.campaignName ? `Campaign: ${post.campaignName}` : null,
      `${local.date} ${local.time} (${post.timezone})`,
    ]
      .filter(Boolean)
      .join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${post.id}@oma-ai`,
      `DTSTAMP:${icsUtcStamp(now)}`,
      `DTSTART:${icsUtcStamp(startsAt)}`,
      `DTEND:${icsUtcStamp(new Date(startsAt.getTime() + durationMs))}`,
      `SUMMARY:${escapeIcsText(post.title)}`,
      `DESCRIPTION:${escapeIcsText(description)}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
