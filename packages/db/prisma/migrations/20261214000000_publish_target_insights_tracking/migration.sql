-- Insights coverage: schedule + per-target fetch status so every published post keeps
-- getting engagement metrics and failures are visible. Additive and nullable; existing
-- PUBLISHED targets (insightsStatus NULL) are picked up by the worker catch-up sweep.

-- AlterTable
ALTER TABLE "ContentPublishTarget" ADD COLUMN     "nextInsightsAt" TIMESTAMP(3),
ADD COLUMN     "insightsStatus" TEXT,
ADD COLUMN     "lastInsightsError" TEXT,
ADD COLUMN     "insightsFailureCount" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "ContentPublishTarget_publishState_nextInsightsAt_idx" ON "ContentPublishTarget"("publishState", "nextInsightsAt");
