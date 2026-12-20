-- Ads & Promotion: paid AdCampaign + daily metrics. Additive only.
-- Live delivery stays blocked until a connected ad account exists; demo
-- mode writes simulated rows with source = 'demo'. No real spend here.

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdCampaign" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "contentItemId" TEXT,
    "name" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "mode" TEXT,
    "budgetTotal" DECIMAL(18,2) NOT NULL,
    "budgetDaily" DECIMAL(18,2),
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "audienceJson" TEXT NOT NULL DEFAULT '{}',
    "creativeJson" TEXT NOT NULL DEFAULT '{}',
    "destinationUrl" TEXT,
    "blockedReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdMetricDaily" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "adCampaignId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "reach" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "spend" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "conversions" INTEGER NOT NULL DEFAULT 0,
    "revenue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "source" TEXT NOT NULL DEFAULT 'demo',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdMetricDaily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AdCampaign_tenantId_status_idx" ON "AdCampaign"("tenantId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AdCampaign_tenantId_brandId_status_idx" ON "AdCampaign"("tenantId", "brandId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AdCampaign_brandId_status_idx" ON "AdCampaign"("brandId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AdMetricDaily_adCampaignId_date_source_key" ON "AdMetricDaily"("adCampaignId", "date", "source");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AdMetricDaily_tenantId_date_idx" ON "AdMetricDaily"("tenantId", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AdMetricDaily_adCampaignId_date_idx" ON "AdMetricDaily"("adCampaignId", "date");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "AdMetricDaily" ADD CONSTRAINT "AdMetricDaily_adCampaignId_fkey" FOREIGN KEY ("adCampaignId") REFERENCES "AdCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
