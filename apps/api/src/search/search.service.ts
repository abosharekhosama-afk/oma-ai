import { getPrisma, tenantWhere } from '@oma/db';
import {
  GLOBAL_SEARCH_CAPABILITIES,
  GLOBAL_SEARCH_TYPES,
  clampGlobalSearchLimit,
  globalSearchHref,
  hasCapability,
  normalizeGlobalSearchQuery,
  pickSearchTitle,
  type GlobalSearchResult,
  type GlobalSearchType,
} from '@oma/domain';
import type { BrandAccess } from '../brand/brand-access';

export type GlobalSearchViewer = {
  capabilities: string[];
  membershipKind?: string;
  brandAccess?: BrandAccess;
};

const contains = (q: string) => ({ contains: q, mode: 'insensitive' as const });

/**
 * Tenant-scoped global search (OMA-025).
 *
 * Every query is built with tenantWhere(tenantId, …) and additionally passes
 * through the per-request brand scope Prisma extension, so results can never
 * cross tenants or leak brands the viewer is not a member of. A group is only
 * searched when the viewer holds that entity's read capability.
 */
export class SearchService {
  async search(
    tenantId: string,
    rawQuery: string | undefined,
    opts: { limit?: string; locale?: string; viewer: GlobalSearchViewer },
  ) {
    const q = normalizeGlobalSearchQuery(rawQuery);
    const limit = clampGlobalSearchLimit(opts.limit);
    const locale = opts.locale === 'ar' ? 'ar' : 'en';
    const caps = opts.viewer.capabilities;
    const can = (type: GlobalSearchType) => hasCapability(caps, GLOBAL_SEARCH_CAPABILITIES[type]);

    const empty: Record<GlobalSearchType, GlobalSearchResult[]> = {
      brand: [],
      post: [],
      campaign: [],
      request: [],
      task: [],
      media: [],
    };
    if (!q) return { data: { query: q, groups: empty, total: 0 } };

    const prisma = getPrisma();
    // Clients/guests must not discover hide-from-clients posts (same rule as
    // the content list): client membership, read-without-update profiles, or
    // a per-brand VIEWER role.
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
              .map(([brandId]) => brandId),
          )
        : new Set<string>();

    const [brands, posts, campaigns, requests, tasks, media] = await Promise.all([
      can('brand')
        ? prisma.brandWorkspace.findMany({
            where: tenantWhere(tenantId, {
              deletedAt: null,
              archivedAt: null,
              name: contains(q),
            }),
            select: { id: true, name: true, status: true },
            orderBy: { updatedAt: 'desc' },
            take: limit,
          })
        : [],
      can('post')
        ? prisma.contentItem.findMany({
            where: tenantWhere(tenantId, {
              archivedAt: null,
              ...(clientAudience ? { clientVisible: true } : {}),
              OR: [
                { titleEn: contains(q) },
                { titleAr: contains(q) },
                { captionEn: contains(q) },
                { captionAr: contains(q) },
              ],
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
              clientVisible: true,
            },
            // Over-fetch so VIEWER-brand hidden posts can be dropped below.
            orderBy: { updatedAt: 'desc' },
            take: limit * 2,
          })
        : [],
      can('campaign')
        ? prisma.campaign.findMany({
            where: tenantWhere(tenantId, {
              archivedAt: null,
              OR: [{ nameEn: contains(q) }, { nameAr: contains(q) }],
            }),
            select: { id: true, brandId: true, nameEn: true, nameAr: true, status: true },
            orderBy: { updatedAt: 'desc' },
            take: limit,
          })
        : [],
      can('request')
        ? prisma.workRequest.findMany({
            where: tenantWhere(tenantId, {
              OR: [{ titleEn: contains(q) }, { titleAr: contains(q) }],
            }),
            select: { id: true, brandId: true, titleEn: true, titleAr: true, status: true },
            orderBy: { updatedAt: 'desc' },
            take: limit,
          })
        : [],
      can('task')
        ? prisma.workTask.findMany({
            where: tenantWhere(tenantId, {
              OR: [{ titleEn: contains(q) }, { titleAr: contains(q) }],
            }),
            select: { id: true, brandId: true, titleEn: true, titleAr: true, status: true },
            orderBy: { updatedAt: 'desc' },
            take: limit,
          })
        : [],
      can('media')
        ? prisma.mediaAsset.findMany({
            where: tenantWhere(tenantId, {
              status: { not: 'MISSING' },
              name: contains(q),
            }),
            select: { id: true, brandId: true, name: true, kind: true, mime: true },
            orderBy: { updatedAt: 'desc' },
            take: limit,
          })
        : [],
    ]);

    const visiblePosts = posts
      .filter((p) => p.clientVisible || !viewerBrandIds.has(p.brandId))
      .slice(0, limit);

    const brandIds = [
      ...new Set(
        [...visiblePosts, ...campaigns, ...requests, ...tasks, ...media]
          .map((row) => row.brandId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const brandNames = new Map<string, string>();
    for (const brand of brands) brandNames.set(brand.id, brand.name);
    if (brandIds.length) {
      const rows = await prisma.brandWorkspace.findMany({
        where: tenantWhere(tenantId, { id: { in: brandIds } }),
        select: { id: true, name: true },
      });
      for (const row of rows) brandNames.set(row.id, row.name);
    }
    const brandName = (brandId: string | null) =>
      brandId ? (brandNames.get(brandId) ?? null) : null;

    const groups: Record<GlobalSearchType, GlobalSearchResult[]> = {
      brand: brands.map((b) => ({
        type: 'brand',
        id: b.id,
        title: b.name,
        brand_id: b.id,
        brand_name: b.name,
        href: globalSearchHref('brand', b.id),
        subtitle: b.status,
      })),
      post: visiblePosts.map((p) => ({
        type: 'post',
        id: p.id,
        title:
          pickSearchTitle(locale, p.titleEn, p.titleAr) ||
          pickSearchTitle(locale, p.captionEn, p.captionAr),
        brand_id: p.brandId,
        brand_name: brandName(p.brandId),
        href: globalSearchHref('post', p.id, p.brandId),
        subtitle: `${p.channel} · ${p.status}`,
      })),
      campaign: campaigns.map((c) => ({
        type: 'campaign',
        id: c.id,
        title: pickSearchTitle(locale, c.nameEn, c.nameAr),
        brand_id: c.brandId,
        brand_name: brandName(c.brandId),
        href: globalSearchHref('campaign', c.id, c.brandId),
        subtitle: c.status,
      })),
      request: requests.map((r) => ({
        type: 'request',
        id: r.id,
        title: pickSearchTitle(locale, r.titleEn, r.titleAr),
        brand_id: r.brandId,
        brand_name: brandName(r.brandId),
        href: globalSearchHref('request', r.id, r.brandId),
        subtitle: r.status,
      })),
      task: tasks.map((t) => ({
        type: 'task',
        id: t.id,
        title: pickSearchTitle(locale, t.titleEn, t.titleAr),
        brand_id: t.brandId,
        brand_name: brandName(t.brandId),
        href: globalSearchHref('task', t.id, t.brandId),
        subtitle: t.status,
      })),
      media: media.map((m) => ({
        type: 'media',
        id: m.id,
        title: m.name,
        brand_id: m.brandId,
        brand_name: brandName(m.brandId),
        href: globalSearchHref('media', m.id, m.brandId),
        subtitle: m.kind,
      })),
    };

    const total = GLOBAL_SEARCH_TYPES.reduce((n, type) => n + groups[type].length, 0);
    return { data: { query: q, groups, total } };
  }
}

export const searchService = new SearchService();
