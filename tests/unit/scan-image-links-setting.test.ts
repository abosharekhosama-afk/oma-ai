import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { remoteMediaMime, safeRemoteMediaUrl } from '@oma/domain';
import { planProductContentFields } from '../../apps/api/src/content/plan-content-handoff.service';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const en = JSON.parse(read('packages/i18n/messages/en.json')) as Record<string, string>;
const ar = JSON.parse(read('packages/i18n/messages/ar.json')) as Record<string, string>;

describe('scan image links: remote URL helpers', () => {
  it('accepts only absolute https URLs', () => {
    expect(safeRemoteMediaUrl('https://cdn.shopify.com/a/b.jpg')).toBe(
      'https://cdn.shopify.com/a/b.jpg',
    );
    expect(safeRemoteMediaUrl('http://example.com/a.jpg')).toBeNull();
    expect(safeRemoteMediaUrl('javascript:alert(1)')).toBeNull();
    expect(safeRemoteMediaUrl('/relative.jpg')).toBeNull();
    expect(safeRemoteMediaUrl(null)).toBeNull();
  });

  it('guesses mime from the URL extension, then the role', () => {
    expect(remoteMediaMime('https://x.com/a.PNG?v=1')).toBe('image/png');
    expect(remoteMediaMime('https://x.com/a.webp')).toBe('image/webp');
    expect(remoteMediaMime('https://x.com/clip.mp4')).toBe('video/mp4');
    expect(remoteMediaMime('https://x.com/image', 'SCAN_VIDEO')).toBe('video/mp4');
    expect(remoteMediaMime('https://x.com/image', 'SCAN_THUMBNAIL')).toBe('image/jpeg');
  });
});

describe('scan image links: schema + migration', () => {
  it('adds a default-false workspace setting and allows link-only catalog media', () => {
    const schema = read('packages/db/prisma/schema.prisma');
    expect(schema).toMatch(/storeScanProductImages\s+Boolean\s+@default\(false\)/);
    expect(schema).toMatch(/mediaAssetId\s+String\?\n\s+role\s+CatalogMediaRole/);
    const sql = read(
      'packages/db/prisma/migrations/20261213220000_scan_image_links_setting/migration.sql',
    );
    expect(sql).toContain('"storeScanProductImages" BOOLEAN NOT NULL DEFAULT false');
    expect(sql).toContain('ALTER COLUMN "mediaAssetId" DROP NOT NULL');
  });
});

describe('scan image links: worker honors the setting', () => {
  const src = read('apps/worker/src/brand/catalog-product-media.ts');
  it('reads the workspace setting and defaults to link-only', () => {
    expect(src).toContain('storeScanProductImagesEnabled');
    expect(src).toContain('return row?.storeScanProductImages === true;');
    expect(src).toContain(
      'input.storeImages ?? (await storeScanProductImagesEnabled(input.tenantId))',
    );
  });
  it('writes link-only rows (mediaAssetId null) when storing is off, and keeps stored images', () => {
    expect(src).toContain('if (!storeImages) {\n      await linkOnly();');
    expect(src).toContain('mediaAssetId: null,');
    // Existing stored rows are matched by source URL and kept regardless of the setting.
    expect(src).toContain('keptByKey.set(key, link);');
  });
  it('counts linked media in scan and re-import stats', () => {
    expect(read('apps/worker/src/brand/extraction.service.ts')).toContain(
      'synced.imported + synced.linked',
    );
    expect(read('apps/worker/src/brand/catalog-reimport.ts')).toContain(
      'synced.imported + synced.linked',
    );
  });
  it('catalog creative generation can read a link-only source image', () => {
    for (const f of [
      'apps/worker/src/brand/catalog-creative.ts',
      'apps/api/src/catalog/catalog-generate.ts',
    ]) {
      expect(read(f)).toContain('fetchRemoteSourceImage(sourceLink.sourceUrl)');
    }
  });
});

describe('scan image links: API', () => {
  it('exposes the setting on storage status and a tenant.manage PATCH endpoint', () => {
    const svc = read('apps/api/src/media/workdrive.service.ts');
    expect(svc).toContain('store_scan_product_images: await this.storeScanProductImages(tenantId)');
    expect(svc).toContain("typeof value !== 'boolean'");
    const ctl = read('apps/api/src/media/media.controller.ts');
    expect(ctl).toContain("@Patch('api/v1/workspace/storage/scan-product-images')");
    expect(read('apps/api/src/common/guards/capabilities.guard.ts')).toContain(
      "'PATCH /api/v1/workspace/storage/scan-product-images': ['tenant.manage']",
    );
  });

  it('catalog media falls back to the remote URL when no asset is stored', () => {
    const cat = read('apps/api/src/catalog/catalog.service.ts');
    expect(cat).toContain('const remote = safeRemoteMediaUrl(row.sourceUrl);');
    const picks = read('apps/api/src/catalog/weekly-picks.service.ts');
    expect(picks).toContain('thumbnail_url: thumb ? thumb.url : null');
    expect(picks).toContain('preview_media_url: snapshotId ? remotePreviewUrl(');
  });

  it('plan posts use the remote product image as preview when nothing is stored', () => {
    const remote = planProductContentFields({
      product: {
        brand_product_id: 'bp1',
        discovered_product_id: 'dp1',
        media_asset_ids: [],
        preview_media_url: 'https://store.example/p/1.jpg',
      },
    } as never);
    expect(remote.previewAssetId).toBeNull();
    expect(remote.previewAssetUrl).toBe('https://store.example/p/1.jpg');
    expect(remote.mediaAssetIds).toEqual([]);

    const stored = planProductContentFields({
      product: {
        brand_product_id: 'bp1',
        discovered_product_id: 'dp1',
        media_asset_ids: ['asset1'],
        preview_media_url: 'https://store.example/p/1.jpg',
      },
    } as never);
    expect(stored.previewAssetId).toBe('asset1');
    expect(stored.previewAssetUrl).toBe('/api/v1/media/asset1/view');

    const unsafe = planProductContentFields({
      product: { media_asset_ids: [], preview_media_url: 'javascript:alert(1)' },
    } as never);
    expect(unsafe.previewAssetUrl).toBeNull();
  });
});

describe('scan image links: storage settings UI', () => {
  it('adds the toggle with a confirmation dialog in both languages', () => {
    const ui = read('apps/web/src/components/settings/storage-settings.tsx');
    expect(ui).toContain('data-testid="storage-scan-images-toggle"');
    expect(ui).toContain('data-testid="storage-scan-images-confirm"');
    expect(ui).toContain("setScanImagesConfirm(next ? 'on' : 'off')");
    expect(ui).toContain('workDriveApi.setStoreScanProductImages(next)');
    expect(read('apps/web/src/lib/workdrive-api.ts')).toContain(
      '/api/v1/workspace/storage/scan-product-images',
    );
    for (const key of [
      'storage.scanImages.title',
      'storage.scanImages.confirmOnTitle',
      'storage.scanImages.confirmOnQuota',
      'storage.scanImages.confirmOnPlans',
      'storage.scanImages.confirmOnLinks',
      'storage.scanImages.confirmOffBody',
    ]) {
      expect(en[key], key).toBeTruthy();
      expect(ar[key], key).toBeTruthy();
    }
    expect(ar['storage.scanImages.title']).toBe('تخزين صور المنتجات عند المسح');
    expect(en['storage.scanImages.confirmOnQuota']).toContain('{max}');
    expect(ar['storage.scanImages.confirmOnQuota']).toContain('{max}');
  });
});
