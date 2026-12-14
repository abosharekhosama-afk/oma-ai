import { describe, expect, it } from 'vitest';
import {
  buildCalendarCsv,
  buildCalendarIcs,
  buildCsv,
  escapeCsvCell,
  escapeIcsText,
  foldIcsLine,
  wallClockParts,
  type CalendarExportPost,
} from './calendar-export';

const post: CalendarExportPost = {
  id: 'post-1',
  title: 'قهوة دارنا, "افتتاح"\nجديد',
  caption: 'سطر أول\nسطر ثانٍ; مع فاصلة, منقوطة',
  brandName: 'قهوة دارنا',
  campaignName: 'رمضان',
  channel: 'instagram',
  status: 'SCHEDULED',
  // 07:00 UTC = 10:00 in Asia/Jerusalem (UTC+3 in June).
  startsAt: '2026-06-15T07:00:00.000Z',
  timezone: 'Asia/Jerusalem',
};

describe('csv builders', () => {
  it('escapes commas, quotes and newlines and prefixes a UTF-8 BOM', () => {
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('plain')).toBe('plain');
    expect(escapeCsvCell(null)).toBe('');
    const csv = buildCsv([
      ['name', 'note'],
      ['قهوة', 'x\ny'],
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"x\ny"');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('renders calendar rows with brand-timezone local time and UTC instant', () => {
    const csv = buildCalendarCsv([post], 'ar');
    expect(csv).toContain('العنوان');
    expect(csv).toContain('2026-06-15');
    expect(csv).toContain('10:00');
    expect(csv).toContain('Asia/Jerusalem');
    expect(csv).toContain('2026-06-15T07:00:00.000Z');
    expect(csv).toContain('"قهوة دارنا, ""افتتاح""\nجديد"');
  });

  it('falls back to UTC for an invalid timezone', () => {
    expect(wallClockParts('2026-06-15T07:00:00.000Z', 'Not/AZone')).toEqual({
      date: '2026-06-15',
      time: '07:00',
    });
  });
});

describe('ics builder', () => {
  it('escapes text and emits UTC start/end with brand timezone in the description', () => {
    expect(escapeIcsText('a;b,c\\d\ne')).toBe('a\\;b\\,c\\\\d\\ne');
    const ics = buildCalendarIcs([post], {
      calendarName: 'OMA',
      now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('UID:post-1@oma-ai');
    expect(ics).toContain('DTSTART:20260615T070000Z');
    expect(ics).toContain('DTEND:20260615T073000Z');
    // Unfold continuation lines before matching long description text.
    expect(ics.replace(/\r\n /g, '')).toContain('2026-06-15 10:00 (Asia/Jerusalem)');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    for (const line of ics.split('\r\n')) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
  });

  it('folds long Arabic lines within 75 octets', () => {
    const folded = foldIcsLine(`SUMMARY:${'قهوة دارنا '.repeat(20)}`);
    for (const line of folded.split('\r\n')) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(folded.replace(/\r\n /g, '')).toBe(`SUMMARY:${'قهوة دارنا '.repeat(20)}`);
  });
});
