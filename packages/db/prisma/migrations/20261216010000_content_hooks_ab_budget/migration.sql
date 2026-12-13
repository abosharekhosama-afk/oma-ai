-- Content phase 3: hook/CTA tags on posts, A/B variant groups, AI run brand attribution + cache key,
-- per-brand weekly AI call limit. Additive only: nullable columns + one new table.

-- AlterTable
ALTER TABLE "AiRun" ADD COLUMN     "brandId" TEXT,
ADD COLUMN     "cacheKey" TEXT;

-- AlterTable
ALTER TABLE "BrandWorkspace" ADD COLUMN     "aiWeeklyCallLimit" INTEGER;

-- AlterTable
ALTER TABLE "ContentItem" ADD COLUMN     "ctaType" TEXT,
ADD COLUMN     "hookSource" TEXT,
ADD COLUMN     "hookType" TEXT,
ADD COLUMN     "taggedAt" TIMESTAMP(3),
ADD COLUMN     "variantGroupId" TEXT,
ADD COLUMN     "variantLabel" TEXT;

-- CreateTable
CREATE TABLE "ContentVariantGroup" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "winnerContentId" TEXT,
    "winnerLabel" TEXT,
    "hookA" TEXT,
    "hookB" TEXT,
    "winnerHook" TEXT,
    "scoreA" DOUBLE PRECISION,
    "scoreB" DOUBLE PRECISION,
    "margin" DOUBLE PRECISION,
    "aiRunId" TEXT,
    "createdBy" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContentVariantGroup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ContentVariantGroup_tenantId_brandId_status_idx" ON "ContentVariantGroup"("tenantId", "brandId", "status");

-- CreateIndex
CREATE INDEX "ContentVariantGroup_status_createdAt_idx" ON "ContentVariantGroup"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AiRun_tenantId_brandId_createdAt_idx" ON "AiRun"("tenantId", "brandId", "createdAt");

-- CreateIndex
CREATE INDEX "AiRun_tenantId_cacheKey_createdAt_idx" ON "AiRun"("tenantId", "cacheKey", "createdAt");

-- CreateIndex
CREATE INDEX "ContentItem_tenantId_variantGroupId_idx" ON "ContentItem"("tenantId", "variantGroupId");

-- CreateIndex
CREATE INDEX "ContentItem_tenantId_brandId_hookType_idx" ON "ContentItem"("tenantId", "brandId", "hookType");

