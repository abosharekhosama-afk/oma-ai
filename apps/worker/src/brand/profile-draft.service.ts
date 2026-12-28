import { getPrisma } from '@oma/db';
import {
  bootstrapIdentitySectionsFromObservations,
  discoveryTierForField,
  isRequiredForApproval,
  newId,
} from '@oma/domain';

export async function createProfileDraftFromScan(input: {
  tenantId: string;
  brandId: string;
  scanAttemptId: string;
  aiAvailability: 'NOT_CONFIGURED' | 'UNAVAILABLE' | 'USED' | 'SKIPPED';
  coverageSnapshot: Record<string, unknown>;
}) {
  const observations = await getPrisma().extractedObservation.findMany({
    where: { tenantId: input.tenantId, scanAttemptId: input.scanAttemptId },
  });

  // Catalog-first creates a preliminary draft from the fast stage; the
  // final pass refreshes that same NEEDS_REVIEW draft instead of stacking
  // a second profile version for one scan. An approved draft is never touched.
  const existing = await getPrisma().profileVersion.findFirst({
    where: { tenantId: input.tenantId, brandId: input.brandId, scanAttemptId: input.scanAttemptId },
    orderBy: { createdAt: 'desc' },
  });
  const reuse = existing && existing.status === 'NEEDS_REVIEW' ? existing : null;
  const versionId = reuse?.id ?? newId();
  const catalogFromObs = (fieldKey: string) => {
    const obs = observations.find((o) => o.fieldKey === fieldKey && o.valueJson);
    if (!obs?.valueJson) return undefined;
    try {
      return JSON.parse(obs.valueJson) as unknown;
    } catch {
      return undefined;
    }
  };
  const catalog = {
    ...(catalogFromObs('catalog.products') ? { products: catalogFromObs('catalog.products') } : {}),
    ...(catalogFromObs('catalog.services') ? { services: catalogFromObs('catalog.services') } : {}),
  };
  const identityBootstrap = bootstrapIdentitySectionsFromObservations(
    observations.map((o) => ({ fieldKey: o.fieldKey, valueJson: o.valueJson })),
  );
  const sections = {
    overview: identityBootstrap.overview ?? {},
    catalog,
    languages: identityBootstrap.languages ?? {},
    tone: {},
    audiences: {},
    messaging: {},
    visual_identity: identityBootstrap.visual_identity ?? {},
    contact: identityBootstrap.contact ?? {},
    social: identityBootstrap.social ?? {},
    claims: {},
    risks: {},
    evidence_refs: observations.map((o) => o.evidenceId).filter(Boolean),
  };

  if (reuse) {
    await getPrisma().insightClaim.deleteMany({ where: { profileVersionId: versionId } });
    await getPrisma().profileVersion.update({
      where: { id: versionId },
      data: {
        aiAvailability: input.aiAvailability,
        coverageSnapshotJson: JSON.stringify(input.coverageSnapshot),
        sectionsJson: JSON.stringify(sections),
      },
    });
  } else {
    await getPrisma().profileVersion.create({
      data: {
        id: versionId,
        tenantId: input.tenantId,
        brandId: input.brandId,
        scanAttemptId: input.scanAttemptId,
        status: 'NEEDS_REVIEW',
        aiAvailability: input.aiAvailability,
        coverageSnapshotJson: JSON.stringify(input.coverageSnapshot),
        sectionsJson: JSON.stringify(sections),
      },
    });
  }

  if (observations.length > 0) {
    await getPrisma().insightClaim.createMany({
      data: observations.map(
        (obs: {
          fieldKey: string;
          // BrandInfoState from the Prisma schema; never `never`, which
          // rejects the generated client type on Render.
          infoState: 'OBSERVED' | 'AI_INFERRED' | 'USER_CONFIRMED' | 'USER_CORRECTED' | 'STALE';
          valueJson: string | null;
          evidenceId: string | null;
        }) => {
          const value = obs.valueJson ? JSON.parse(obs.valueJson) : null;
          return {
            id: newId(),
            tenantId: input.tenantId,
            brandId: input.brandId,
            profileVersionId: versionId,
            fieldKey: obs.fieldKey,
            infoState: obs.infoState,
            reviewStatus: 'PENDING' as const,
            textValue: typeof value === 'string' ? value : value ? JSON.stringify(value) : null,
            valueJson: obs.valueJson,
            evidenceId: obs.evidenceId,
            discoveryTier: discoveryTierForField(obs.fieldKey) as never,
            createdBy: 'SYSTEM' as const,
          };
        },
      ),
    });
    await getPrisma().extractedObservation.updateMany({
      where: { tenantId: input.tenantId, scanAttemptId: input.scanAttemptId },
      data: { profileVersionId: versionId },
    });
  }

  return versionId;
}
