-- CreateEnum
CREATE TYPE "PostMetricWindow" AS ENUM ('H24', 'D7', 'D30');

-- AlterTable
ALTER TABLE "WeeklyProductPick" ADD COLUMN     "recommendedFormat" TEXT;

-- AlterTable
ALTER TABLE "PostMetricSnapshot" ADD COLUMN     "brandProductId" TEXT,
ADD COLUMN     "channel" TEXT,
ADD COLUMN     "contentType" TEXT,
ADD COLUMN     "discoveredProductId" TEXT,
ADD COLUMN     "pillarKey" TEXT;

-- CreateTable
CREATE TABLE "PostMetricHistory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "publishTargetId" TEXT NOT NULL,
    "contentItemId" TEXT,
    "socialPageId" TEXT NOT NULL,
    "brandProductId" TEXT,
    "contentType" TEXT,
    "channel" TEXT,
    "pillarKey" TEXT,
    "window" "PostMetricWindow" NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "impressions" INTEGER,
    "reach" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "views" INTEGER,
    "engagementRate" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostMetricHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PostMetricHistory_tenantId_brandId_window_idx" ON "PostMetricHistory"("tenantId", "brandId", "window");

-- CreateIndex
CREATE INDEX "PostMetricHistory_tenantId_brandId_brandProductId_idx" ON "PostMetricHistory"("tenantId", "brandId", "brandProductId");

-- CreateIndex
CREATE UNIQUE INDEX "PostMetricHistory_publishTargetId_window_key" ON "PostMetricHistory"("publishTargetId", "window");

-- CreateIndex
CREATE INDEX "PostMetricSnapshot_tenantId_brandId_brandProductId_idx" ON "PostMetricSnapshot"("tenantId", "brandId", "brandProductId");

-- CreateIndex
CREATE INDEX "PostMetricSnapshot_tenantId_brandId_contentType_idx" ON "PostMetricSnapshot"("tenantId", "brandId", "contentType");

