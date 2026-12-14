import { getPrisma, tenantWhere } from '@oma/db';
import {
  DomainError,
  buildCalendarCsv,
  buildCalendarIcs,
  buildCsv,
  pickSearchTitle,
  type CalendarExportPost,
  type CsvCell,
  type ExportLocale,
} from '@oma/domain';
import { analyticsService, type AnalyticsQuery } from '../analytics/analytics.service';
import { billingService } from '../billing/billing.service';
import type { BrandAccess } from '../brand/brand-access';

export type ExportViewer = {
  capabilities: string[];
  membershipKind?: string;
  brandAccess?: BrandAccess;
};

export type ExportFile = { filename: string; contentType: string; body: string };

const MAX_CALENDAR_ROWS = 5000;
const MAX_RANGE_MS = 366 * 86400_000;

function parseDate(raw: string | undefined, fallback: Date): Date {
  if (!raw?.trim()) return fallback;
  const parsed = new Date(raw.trim());
  if (Number.isNaN(parsed.getTime())) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'Invalid date; use an ISO date or datetime',
      400,
      'errors.validation_failed',
    );
  }
  return parsed;
}

function stamp(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * Calendar + analytics report exports (OMA-028). All reads are tenant-scoped
 * (tenantWhere + brand-scope extension). The analytics report respects the
 * same plan gate as the analytics screen; calendar export does not.
 */
export class ExportService {
  async calendar(
    tenantId: string,
    opts: {
      format?: string;
      brandId?: string;
      from?: string;
      to?: string;
      locale?: string;
      viewer: ExportViewer;
    },
  ): Promise<ExportFile> {
    const format = (opts.format ?? 'csv').toLowerCase();
    if (format !== 'csv' && format !== 'ics') {
      throw new DomainError(
        'VALIDATION_FAILED',
        'format must be csv or ics',
        400,
        'errors.validation_failed',
      );
    }
    const locale: ExportLocale = opts.locale === 'ar' ? 'ar' : 'en';
    const now = new Date();
    const from = parseDate(opts.from, new Date(now.getTime() - 30 * 86400_000));
    const to = parseDate(opts.to, new Date(now.getTime() + 180 * 86400_000));
    if (to.getTime() < from.getTime() || to.getTime() - from.getTime() > MAX_RANGE_MS) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Export range must be within one year and end after it starts',
        400,
        'errors.validation_failed',
      );
    }
    const brandId = opts.brandId?.trim() || undefined;
    const prisma = getPrisma();
    if (brandId) {
      const brand = await prisma.brandWorkspace.findFirst({
        where: tenantWhere(tenantId, { id: brandId, deletedAt: null }),
        select: { id: true },
      });
      if (!brand) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
    }

    const caps = opts.viewer.capabilities;
    const clientAudience =
      opts.viewer.membershipKind === 'client' ||
      (caps.includes('content.read') &&
        !caps.includes('content.update') &&
        !caps.includes('tenant.manage'));
    const viewerBrandIds =
      opts.viewer.brandAccess && !opts.viewer.brandAccess.all
        ? new Set(
            [...opts.viewer.brandAccess.roles.entries()]
              .filter(([, role]) => role === 'VIEWER')
              .map(([id]) => id),
          )
        : new Set<string>();

    const window = { gte: from, lte: to };
    const [items, brands, prefs] = await Promise.all([
      prisma.contentItem.findMany({
        where: tenantWhere(tenantId, {
          archivedAt: null,
          ...(brandId ? { brandId } : {}),
          ...(clientAudience ? { clientVisible: true } : {}),
          OR: [{ scheduledAt: window }, { scheduledAt: null, plannedAt: window }],
        }),
        select: {
          id: true,
          brandId: true,
          titleEn: true,
          titleAr: true,
          captionEn: true,
          captionAr: true,
          channel: true,
          status: true,
          plannedAt: true,
          scheduledAt: true,
          timezone: true,
          clientVisible: true,
          campaign: { select: { nameEn: true, nameAr: true } },
        },
        orderBy: [{ scheduledAt: 'asc' }, { plannedAt: 'asc' }],
        take: MAX_CALENDAR_ROWS,
      }),
      prisma.brandWorkspace.findMany({
        where: tenantWhere(tenantId, { deletedAt: null }),
        select: { id: true, name: true },
      }),
      prisma.contentPreferences.findMany({
        where: tenantWhere(tenantId),
        select: { brandId: true, defaultTimezone: true },
      }),
    ]);
    const brandNames = new Map(brands.map((b) => [b.id, b.name]));
    const brandTimezones = new Map(prefs.map((p) => [p.brandId, p.defaultTimezone]));

    const posts: CalendarExportPost[] = items
      .filter((item) => item.clientVisible || !viewerBrandIds.has(item.brandId))
      .flatMap((item) => {
        const startsAt = item.scheduledAt ?? item.plannedAt;
        if (!startsAt) return [];
        return [
          {
            id: item.id,
            title:
              pickSearchTitle(locale, item.titleEn, item.titleAr) ||
              pickSearchTitle(locale, item.captionEn, item.captionAr),
            caption: pickSearchTitle(locale, item.captionEn, item.captionAr) || null,
            brandName: brandNames.get(item.brandId) ?? '—',
            campaignName: item.campaign
              ? pickSearchTitle(locale, item.campaign.nameEn, item.campaign.nameAr)
              : null,
            channel: item.channel,
            status: item.status,
            startsAt,
            // Brand timezone is the source of truth; the item zone is a fallback.
            timezone: brandTimezones.get(item.brandId) || item.timezone,
          },
        ];
      })
      .sort(
        (a, b) =>
          new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime() ||
          a.title.localeCompare(b.title),
      );

    const filename = `oma-calendar-${stamp(from)}_${stamp(to)}.${format}`;
    return format === 'ics'
      ? {
          filename,
          contentType: 'text/calendar; charset=utf-8',
          body: buildCalendarIcs(posts, { calendarName: 'OMA' }),
        }
      : { filename, contentType: 'text/csv; charset=utf-8', body: buildCalendarCsv(posts, locale) };
  }

  async analyticsReport(
    tenantId: string,
    opts: AnalyticsQuery & { locale?: string },
  ): Promise<ExportFile> {
    // Same 402 plan gate as GET /api/v1/analytics (Starter has no analytics).
    await billingService.assertFeature(tenantId, 'analytics');
    const locale: ExportLocale = opts.locale === 'ar' ? 'ar' : 'en';
    const ar = locale === 'ar';
    const { data } = await analyticsService.contentOverview(tenantId, opts);

    const rows: CsvCell[][] = [
      [ar ? 'تقرير التحليلات' : 'Analytics report'],
      [ar ? 'من' : 'From', data.range.from],
      [ar ? 'إلى' : 'To', data.range.to],
      [ar ? 'أُنشئ في' : 'Generated at', data.generated_at],
      [],
      [ar ? 'المؤشرات' : 'Key metrics'],
      [
        ar ? 'المؤشر' : 'Metric',
        ar ? 'القيمة' : 'Value',
        ar ? 'الفترة السابقة' : 'Previous period',
        ar ? 'التغيّر' : 'Change',
      ],
      ...Object.entries(data.kpis).map(([metric, kpi]) => [
        metric,
        kpi.value,
        kpi.previous,
        kpi.delta ?? '',
      ]),
      [],
      [ar ? 'حسب القناة' : 'By channel'],
      [
        ar ? 'القناة' : 'Channel',
        ar ? 'المنشورات' : 'Posts',
        ar ? 'المنشورة' : 'Published',
        ar ? 'المجدولة' : 'Scheduled',
        ar ? 'الموافقات' : 'Approvals',
        ar ? 'التعليقات' : 'Comments',
      ],
      ...data.channels.map((c) => [
        c.channel,
        c.current.posts,
        c.current.published,
        c.current.scheduled,
        c.current.approvals,
        c.current.comments,
      ]),
      [],
      [ar ? 'المنشورات' : 'Posts'],
      [
        ar ? 'التاريخ' : 'Date',
        ar ? 'القناة' : 'Channel',
        ar ? 'العلامة' : 'Brand',
        ar ? 'العنوان' : 'Title',
        ar ? 'الحالة' : 'Status',
        ar ? 'التعليقات' : 'Comments',
        ar ? 'الموافقات' : 'Approvals',
        ar ? 'طلبات التعديل' : 'Changes requested',
      ],
      ...data.content.rows.map((row) => [
        row.date.slice(0, 10),
        row.channel,
        row.brand_name,
        pickSearchTitle(locale, row.title.en, row.title.ar) ||
          pickSearchTitle(locale, row.caption.en, row.caption.ar),
        row.status,
        row.comments,
        row.approvals,
        row.changes_requested,
      ]),
    ];

    return {
      filename: `oma-analytics-report-${data.range.from.slice(0, 10).replace(/-/g, '')}_${data.range.to.slice(0, 10).replace(/-/g, '')}.csv`,
      contentType: 'text/csv; charset=utf-8',
      body: buildCsv(rows),
    };
  }
}

export const exportService = new ExportService();
