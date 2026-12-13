import { createHash } from 'node:crypto';
import {
  enqueueStorageBackupIfNeeded,
  getPrisma,
  resolveStorageWriteTarget,
  storageTargetForAsset,
  tenantWhere,
  uploadToStorageTarget,
} from '@oma/db';
import { assertSsrfAllowed, DomainError, newId, safeFileName } from '@oma/domain';

import type { CatalogGenerateKind } from '@oma/domain';

export type { CatalogGenerateKind };

async function loadSharp() {
  try {
    const mod = await import('sharp');
    return mod.default;
  } catch (e) {
    throw new DomainError(
      'STORAGE_OMA_UNAVAILABLE',
      `Image tooling unavailable: ${(e as Error).message}`,
      503,
      'errors.media_transcode_unavailable',
    );
  }
}

/** Reads a link-only product image straight from the store (https only, SSRF-guarded). */
async function fetchRemoteSourceImage(url: string | null): Promise<Buffer> {
  const fail = () =>
    new DomainError('WORKDRIVE_ERROR', 'Failed to read source image', 502, 'errors.media_fetch');
  if (!url) throw fail();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw fail();
  }
  if (parsed.protocol !== 'https:') throw fail();
  try {
    assertSsrfAllowed(parsed.hostname);
  } catch {
    throw fail();
  }
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'image/*' }, redirect: 'follow' });
  } catch {
    throw fail();
  }
  if (!res.ok) throw fail();
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length <= 0 || buf.length > 25 * 1024 * 1024) throw fail();
  return buf;
}

export async function generateCatalogProductCreative(input: {
  tenantId: string;
  brandId: string;
  discoveredProductId: string;
  kind: CatalogGenerateKind;
  actorUserId: string;
}) {
  if (input.kind === 'video' || input.kind === 'short_video') {
    throw new DomainError(
      'VALIDATION_FAILED',
      'Use async catalog queue for video generation.',
      400,
      'errors.catalog_use_async_video',
    );
  }

  const brand = await getPrisma().brandWorkspace.findFirst({
    where: tenantWhere(input.tenantId, { id: input.brandId }),
  });
  if (!brand) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
  if (!brand.currentApprovedProfileVersionId) {
    throw new DomainError(
      'APPROVAL_INELIGIBLE',
      'Approve a brand profile before generating catalog media.',
      409,
      'errors.catalog_profile_required',
      [{ code: 'PROFILE_NOT_APPROVED' }],
    );
  }

  const product = await getPrisma().discoveredProductService.findFirst({
    where: tenantWhere(input.tenantId, {
      id: input.discoveredProductId,
      brandId: input.brandId,
    }),
  });
  if (!product) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');

  const sourceLink = await getPrisma().catalogProductMedia.findFirst({
    where: {
      tenantId: input.tenantId,
      discoveredProductId: product.id,
      role: { in: ['SCAN_THUMBNAIL', 'SCAN_IMAGE'] },
      OR: [
        { mediaAsset: { mime: { startsWith: 'image/' } } },
        // Link-only scan media: the store's image URL, nothing stored.
        { mediaAssetId: null, sourceUrl: { startsWith: 'https://' } },
      ],
    },
    include: { mediaAsset: true },
    orderBy: { sortOrder: 'asc' },
  });
  if (!sourceLink || (!sourceLink.mediaAsset && !sourceLink.sourceUrl)) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'No product image to generate from.',
      400,
      'errors.catalog_no_source_image',
    );
  }

  // Read the source from wherever it lives; write output where the workspace setting says.
  const target = await resolveStorageWriteTarget(input.tenantId);

  let res: Response | null = null;
  let remoteBytes: Buffer | null = null;
  if (sourceLink.mediaAsset) {
    // Read the source from wherever it lives; write output where the workspace setting says.
    const reader = await storageTargetForAsset(input.tenantId, sourceLink.mediaAsset);
    const signed = await reader.client.downloadUrl(sourceLink.mediaAsset.workdriveFileId);
    res = await fetch(signed.url);
  } else {
    remoteBytes = await fetchRemoteSourceImage(sourceLink.sourceUrl);
  }
  if (!remoteBytes && (!res || !res.ok)) {
    throw new DomainError(
      'WORKDRIVE_ERROR',
      'Failed to read source image',
      502,
      'errors.media_fetch',
    );
  }
  const sourceBytes = remoteBytes ?? Buffer.from(await res!.arrayBuffer());
  const sharp = await loadSharp();

  const variants: Array<{
    label: string;
    width: number;
    height: number;
    role: 'GENERATED_IMAGE' | 'GENERATED_VIDEO' | 'GENERATED_SHORT_VIDEO';
  }> =
    input.kind === 'image'
      ? [
          { label: 'square', width: 1080, height: 1080, role: 'GENERATED_IMAGE' },
          { label: 'story', width: 1080, height: 1920, role: 'GENERATED_IMAGE' },
        ]
      : [];

  const created: string[] = [];
  for (const v of variants) {
    const out = await sharp(sourceBytes)
      .rotate()
      .resize(v.width, v.height, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: 88 })
      .toBuffer();
    const sha256 = createHash('sha256').update(out).digest('hex');
    const name = safeFileName(`${product.name}-${v.label}-${sha256.slice(0, 8)}.jpg`);
    const uploaded = await uploadToStorageTarget({
      target,
      brand,
      kind: 'catalog',
      name,
      mime: 'image/jpeg',
      bytes: out,
      sha256,
    });
    const asset = await getPrisma().mediaAsset.create({
      data: {
        id: newId(),
        tenantId: input.tenantId,
        brandId: input.brandId,
        kind: 'catalog',
        workdriveFileId: uploaded.fileId,
        folderId: uploaded.folderId,
        storageProvider: uploaded.storageProvider,
        storagePath: uploaded.storagePath,
        name: uploaded.name,
        mime: 'image/jpeg',
        size: BigInt(out.length),
        sha256,
        source: 'upload',
        lastCheckedAt: new Date(),
        createdBy: input.actorUserId,
      },
    });
    await enqueueStorageBackupIfNeeded(asset);
    const link = await getPrisma().catalogProductMedia.create({
      data: {
        id: newId(),
        tenantId: input.tenantId,
        brandId: input.brandId,
        discoveredProductId: product.id,
        mediaAssetId: asset.id,
        role: v.role,
        reviewStatus: 'PENDING',
        sortOrder: 100,
      },
    });
    created.push(link.id);
  }

  return { generated: created.length, media_link_ids: created };
}
