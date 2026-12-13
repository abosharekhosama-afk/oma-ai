-- CreateEnum
CREATE TYPE "WeeklyProductPickStatus" AS ENUM ('ACTIVE', 'SWAPPED_OUT', 'USED');

-- AlterTable
ALTER TABLE "ContentItem" ADD COLUMN     "brandProductId" TEXT,
ADD COLUMN     "briefId" TEXT,
ADD COLUMN     "discoveredProductId" TEXT,
ADD COLUMN     "planSlotKey" TEXT;

-- CreateTable
CREATE TABLE "BrandProduct" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "kind" "ProductServiceKind" NOT NULL DEFAULT 'PRODUCT',
    "name" TEXT NOT NULL,
    "currentSnapshotId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastFeaturedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrandProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WeeklyProductPick" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "weekStart" TIMESTAMP(3) NOT NULL,
    "brandProductId" TEXT NOT NULL,
    "discoveredProductId" TEXT,
    "score" DOUBLE PRECISION NOT NULL,
    "reasonJson" JSONB NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "status" "WeeklyProductPickStatus" NOT NULL DEFAULT 'ACTIVE',
    "rank" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WeeklyProductPick_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BrandProduct_tenantId_brandId_lastSeenAt_idx" ON "BrandProduct"("tenantId", "brandId", "lastSeenAt");

-- CreateIndex
CREATE INDEX "BrandProduct_tenantId_brandId_lastFeaturedAt_idx" ON "BrandProduct"("tenantId", "brandId", "lastFeaturedAt");

-- CreateIndex
CREATE INDEX "BrandProduct_currentSnapshotId_idx" ON "BrandProduct"("currentSnapshotId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandProduct_brandId_dedupeKey_key" ON "BrandProduct"("brandId", "dedupeKey");

-- CreateIndex
CREATE INDEX "WeeklyProductPick_tenantId_brandId_weekStart_idx" ON "WeeklyProductPick"("tenantId", "brandId", "weekStart");

-- CreateIndex
CREATE UNIQUE INDEX "WeeklyProductPick_brandId_weekStart_brandProductId_key" ON "WeeklyProductPick"("brandId", "weekStart", "brandProductId");

-- CreateIndex
CREATE INDEX "DiscoveredProductService_tenantId_brandId_dedupeKey_idx" ON "DiscoveredProductService"("tenantId", "brandId", "dedupeKey");

-- CreateIndex
CREATE INDEX "ContentItem_tenantId_brandId_brandProductId_idx" ON "ContentItem"("tenantId", "brandId", "brandProductId");

-- CreateIndex
CREATE INDEX "ContentItem_tenantId_brandId_discoveredProductId_idx" ON "ContentItem"("tenantId", "brandId", "discoveredProductId");

-- AddForeignKey
ALTER TABLE "BrandProduct" ADD CONSTRAINT "BrandProduct_currentSnapshotId_fkey" FOREIGN KEY ("currentSnapshotId") REFERENCES "DiscoveredProductService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeeklyProductPick" ADD CONSTRAINT "WeeklyProductPick_brandProductId_fkey" FOREIGN KEY ("brandProductId") REFERENCES "BrandProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeeklyProductPick" ADD CONSTRAINT "WeeklyProductPick_discoveredProductId_fkey" FOREIGN KEY ("discoveredProductId") REFERENCES "DiscoveredProductService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

