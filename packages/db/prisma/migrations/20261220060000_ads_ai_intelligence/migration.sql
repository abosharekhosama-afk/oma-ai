-- Ads AI Intelligence: promote suggestions, underperformance/anomaly
-- warnings, per-brand insights payload, ad copy variant drafts.
-- Additive only. Recommendations are approve-to-apply; nothing here spends,
-- resumes delivery, or increases a budget by itself.

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdAiSuggestion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "contentItemId" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "snoozedUntil" TIMESTAMP(3),
    "dismissedBy" TEXT,
    "dismissedAt" TIMESTAMP(3),
    "dataSource" TEXT NOT NULL DEFAULT 'organic',
    "signalsJson" TEXT NOT NULL DEFAULT '{}',
    "reasonsJson" TEXT NOT NULL DEFAULT '[]',
    "suggestedJson" TEXT NOT NULL DEFAULT '{}',
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdAiSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdAiWarning" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adCampaignId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "signalsJson" TEXT NOT NULL DEFAULT '[]',
    "actionsJson" TEXT NOT NULL DEFAULT '[]',
    "metricsJson" TEXT NOT NULL DEFAULT '{}',
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedBy" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "appliedAction" TEXT,
    "appliedBy" TEXT,
    "appliedAt" TIMESTAMP(3),
    "appliedResultJson" TEXT,
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdAiWarning_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdAiInsight" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL DEFAULT '{}',
    "aiEnriched" BOOLEAN NOT NULL DEFAULT false,
    "aiErrorCode" TEXT,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdAiInsight_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdCopyVariant" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adCampaignId" TEXT NOT NULL,
    "contentItemId" TEXT,
    "label" TEXT NOT NULL,
    "angle" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "primaryText" TEXT NOT NULL,
    "cta" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "source" TEXT NOT NULL DEFAULT 'template',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "spend" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "conversions" INTEGER NOT NULL DEFAULT 0,
    "revenue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "isWinner" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdCopyVariant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AdAiSuggestion_tenantId_contentItemId_key" ON "AdAiSuggestion"("tenantId", "contentItemId");
CREATE INDEX IF NOT EXISTS "AdAiSuggestion_tenantId_brandId_status_score_idx" ON "AdAiSuggestion"("tenantId", "brandId", "status", "score");

CREATE UNIQUE INDEX IF NOT EXISTS "AdAiWarning_tenantId_adCampaignId_code_key" ON "AdAiWarning"("tenantId", "adCampaignId", "code");
CREATE INDEX IF NOT EXISTS "AdAiWarning_tenantId_brandId_status_severity_idx" ON "AdAiWarning"("tenantId", "brandId", "status", "severity");
CREATE INDEX IF NOT EXISTS "AdAiWarning_tenantId_status_severity_idx" ON "AdAiWarning"("tenantId", "status", "severity");

CREATE UNIQUE INDEX IF NOT EXISTS "AdAiInsight_tenantId_brandId_key" ON "AdAiInsight"("tenantId", "brandId");
CREATE INDEX IF NOT EXISTS "AdAiInsight_tenantId_computedAt_idx" ON "AdAiInsight"("tenantId", "computedAt");

CREATE INDEX IF NOT EXISTS "AdCopyVariant_tenantId_adCampaignId_createdAt_idx" ON "AdCopyVariant"("tenantId", "adCampaignId", "createdAt");
CREATE INDEX IF NOT EXISTS "AdCopyVariant_tenantId_brandId_status_idx" ON "AdCopyVariant"("tenantId", "brandId", "status");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "AdAiWarning" ADD CONSTRAINT "AdAiWarning_adCampaignId_fkey" FOREIGN KEY ("adCampaignId") REFERENCES "AdCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "AdCopyVariant" ADD CONSTRAINT "AdCopyVariant_adCampaignId_fkey" FOREIGN KEY ("adCampaignId") REFERENCES "AdCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
