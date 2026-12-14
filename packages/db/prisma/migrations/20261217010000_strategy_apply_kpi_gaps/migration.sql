-- Strategy phase 4: dynamic KPI targets (mode per KPI) and one-click monthly-review apply log.
-- Additive only: one column with a default + one new table.

-- AlterTable
ALTER TABLE "StrategyKpi" ADD COLUMN     "targetMode" TEXT NOT NULL DEFAULT 'AUTO';

-- CreateTable
CREATE TABLE "StrategyPlanAdjustment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "strategyId" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "weekStart" TEXT NOT NULL,
    "changesJson" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StrategyPlanAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StrategyPlanAdjustment_tenantId_brandId_strategyId_createdAt_idx" ON "StrategyPlanAdjustment"("tenantId", "brandId", "strategyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StrategyPlanAdjustment_reviewId_weekStart_key" ON "StrategyPlanAdjustment"("reviewId", "weekStart");
