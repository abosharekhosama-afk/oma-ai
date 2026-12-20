-- Ads & Promotion end-to-end: provider connections + external campaign ids.
-- Additive only. Meta keeps MetaAdsLink as token source of truth;
-- AdAccountLink is the generic per brand+platform mirror/connection row
-- (tokenEnc null for meta). No real spend is enabled by this migration.

ALTER TABLE "MetaAdsLink" ADD COLUMN IF NOT EXISTS "pageId" TEXT;
ALTER TABLE "MetaAdsLink" ADD COLUMN IF NOT EXISTS "igAccountId" TEXT;
ALTER TABLE "MetaAdsLink" ADD COLUMN IF NOT EXISTS "whatsappNumber" TEXT;

ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "origin" TEXT NOT NULL DEFAULT 'oma';
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "externalCampaignId" TEXT;
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "externalAdSetId" TEXT;
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "externalAdId" TEXT;
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "externalStatus" TEXT;
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "destinationType" TEXT NOT NULL DEFAULT 'url';
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "whatsappNumber" TEXT;
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "lastSyncedAt" TIMESTAMP(3);
ALTER TABLE "AdCampaign" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "AdCampaign_idempotencyKey_key"
    ON "AdCampaign"("idempotencyKey");
-- Import dedupe: one local row per provider campaign (NULL external ids are
-- distinct in Postgres, so OMA-only drafts never collide).
CREATE UNIQUE INDEX IF NOT EXISTS "AdCampaign_tenantId_brandId_platform_externalCampaignId_key"
    ON "AdCampaign"("tenantId", "brandId", "platform", "externalCampaignId");

CREATE TABLE IF NOT EXISTS "AdAccountLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
    "externalAccountId" TEXT,
    "externalAccountName" TEXT,
    "currency" TEXT,
    "pageId" TEXT,
    "igAccountId" TEXT,
    "whatsappNumber" TEXT,
    "tokenEnc" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "connectedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdAccountLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AdAccountLink_tenantId_brandId_platform_key"
    ON "AdAccountLink"("tenantId", "brandId", "platform");
CREATE INDEX IF NOT EXISTS "AdAccountLink_tenantId_platform_status_idx"
    ON "AdAccountLink"("tenantId", "platform", "status");
