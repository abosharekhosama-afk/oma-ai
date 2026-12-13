import type { PrismaClient } from '@prisma/client';
import { newId } from '@oma/domain';

type Db = Pick<PrismaClient, 'brandProduct' | 'discoveredProductService'>;

/**
 * Stable product identity across scans (content loop phase 1): one BrandProduct per
 * (brand, dedupeKey), pointing at the newest DiscoveredProductService snapshot.
 */
export async function upsertBrandProductSnapshot(
  prisma: Db,
  input: {
    tenantId: string;
    brandId: string;
    dedupeKey: string;
    kind: 'PRODUCT' | 'SERVICE';
    name: string;
    snapshotId: string;
    seenAt?: Date;
  },
): Promise<{ id: string }> {
  const seenAt = input.seenAt ?? new Date();
  return prisma.brandProduct.upsert({
    where: { brandId_dedupeKey: { brandId: input.brandId, dedupeKey: input.dedupeKey } },
    create: {
      id: newId(),
      tenantId: input.tenantId,
      brandId: input.brandId,
      dedupeKey: input.dedupeKey,
      kind: input.kind,
      name: input.name.slice(0, 500),
      currentSnapshotId: input.snapshotId,
      firstSeenAt: seenAt,
      lastSeenAt: seenAt,
    },
    update: {
      kind: input.kind,
      name: input.name.slice(0, 500),
      currentSnapshotId: input.snapshotId,
      lastSeenAt: seenAt,
    },
    select: { id: true },
  });
}

/**
 * Upserts BrandProduct rows for every product of one scan (used to backfill brands scanned
 * before stable identity existed). Idempotent; returns how many rows were touched.
 */
export async function syncBrandProductsFromScan(
  prisma: Db,
  input: { tenantId: string; brandId: string; scanAttemptId: string; seenAt?: Date },
): Promise<number> {
  const rows = await prisma.discoveredProductService.findMany({
    where: { tenantId: input.tenantId, brandId: input.brandId, scanAttemptId: input.scanAttemptId },
    select: { id: true, dedupeKey: true, kind: true, name: true },
  });
  for (const row of rows) {
    await upsertBrandProductSnapshot(prisma, {
      tenantId: input.tenantId,
      brandId: input.brandId,
      dedupeKey: row.dedupeKey,
      kind: row.kind,
      name: row.name,
      snapshotId: row.id,
      seenAt: input.seenAt,
    });
  }
  return rows.length;
}
