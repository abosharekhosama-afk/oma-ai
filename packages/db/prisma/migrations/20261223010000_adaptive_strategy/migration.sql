-- Adaptive (self-adjusting) strategy: content genome, revision proposals,
-- brand memory, pre-publish predictions, calendar suggestions.
-- Additive only. Proposals/suggestions are approval-only; nothing here
-- publishes, spends, resumes delivery, or raises a budget by itself.

CREATE TABLE IF NOT EXISTS "ContentGenome" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "contentItemId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "angle" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "length" TEXT NOT NULL,
    "timeBucket" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "cta" TEXT NOT NULL,
    "media" TEXT NOT NULL,
    "armKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContentGenome_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ContentGenome_tenantId_contentItemId_key" ON "ContentGenome"("tenantId", "contentItemId");
CREATE INDEX IF NOT EXISTS "ContentGenome_tenantId_brandId_armKey_idx" ON "ContentGenome"("tenantId", "brandId", "armKey");

CREATE TABLE IF NOT EXISTS "AdaptiveStrategyProposal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "strategyId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "summaryEn" TEXT NOT NULL,
    "summaryAr" TEXT NOT NULL,
    "diffsJson" TEXT NOT NULL DEFAULT '[]',
    "evidenceJson" TEXT NOT NULL DEFAULT '{}',
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AdaptiveStrategyProposal_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "AdaptiveStrategyProposal_tenantId_brandId_status_createdAt_idx" ON "AdaptiveStrategyProposal"("tenantId", "brandId", "status", "createdAt");

CREATE TABLE IF NOT EXISTS "BrandMemoryEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "detailEn" TEXT,
    "detailAr" TEXT,
    "evidenceJson" TEXT NOT NULL DEFAULT '{}',
    "sourceType" TEXT,
    "sourceId" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BrandMemoryEntry_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "BrandMemoryEntry_tenantId_brandId_createdAt_idx" ON "BrandMemoryEntry"("tenantId", "brandId", "createdAt");
CREATE INDEX IF NOT EXISTS "BrandMemoryEntry_tenantId_brandId_kind_idx" ON "BrandMemoryEntry"("tenantId", "brandId", "kind");

CREATE TABLE IF NOT EXISTS "ContentPrediction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "contentItemId" TEXT NOT NULL,
    "armKey" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "expectedReach" INTEGER,
    "expectedEngagement" INTEGER,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reasonsJson" TEXT NOT NULL DEFAULT '[]',
    "simulatedBasis" BOOLEAN NOT NULL DEFAULT false,
    "actualReward" DOUBLE PRECISION,
    "calibratedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContentPrediction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ContentPrediction_tenantId_contentItemId_key" ON "ContentPrediction"("tenantId", "contentItemId");
CREATE INDEX IF NOT EXISTS "ContentPrediction_tenantId_brandId_createdAt_idx" ON "ContentPrediction"("tenantId", "brandId", "createdAt");

CREATE TABLE IF NOT EXISTS "AdaptiveCalendarSuggestion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "titleEn" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "evidenceJson" TEXT NOT NULL DEFAULT '{}',
    "contentItemId" TEXT,
    "requiresAdsManage" BOOLEAN NOT NULL DEFAULT false,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AdaptiveCalendarSuggestion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AdaptiveCalendarSuggestion_tenantId_brandId_kind_contentItemId_key" ON "AdaptiveCalendarSuggestion"("tenantId", "brandId", "kind", "contentItemId");
CREATE INDEX IF NOT EXISTS "AdaptiveCalendarSuggestion_tenantId_brandId_status_createdAt_idx" ON "AdaptiveCalendarSuggestion"("tenantId", "brandId", "status", "createdAt");
