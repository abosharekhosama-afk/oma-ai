-- Measurement centre (Meta Pixel / Conversions API): per-brand config,
-- unified deduplicated events (browser+server same event_id = one row with
-- pixel/capi flags), and short tracked links with click counting.
-- Additive only. Live CAPI sending additionally requires the explicit
-- OMA_META_CAPI_LIVE=1 environment gate; capiTokenEnc is encrypted at rest
-- and never returned by the API.

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdMeasurementConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "metaDatasetId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "testEventCode" TEXT,
    "capiTokenEnc" TEXT,
    "lastSendStatus" TEXT,
    "lastSendError" TEXT,
    "lastSendAt" TIMESTAMP(3),
    "lastEventAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdMeasurementConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdMeasurementEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "eventName" TEXT NOT NULL,
    "metaEventName" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "pixelSeen" BOOLEAN NOT NULL DEFAULT false,
    "capiSeen" BOOLEAN NOT NULL DEFAULT false,
    "value" DECIMAL(18,2),
    "currency" TEXT,
    "contentId" TEXT,
    "campaignId" TEXT,
    "adCampaignId" TEXT,
    "url" TEXT,
    "utmJson" TEXT NOT NULL DEFAULT '{}',
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "sendStatus" TEXT NOT NULL DEFAULT 'not_sent',
    "sendError" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdMeasurementEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdTrackedLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "destinationUrl" TEXT NOT NULL,
    "finalUrl" TEXT NOT NULL,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "utmTerm" TEXT,
    "utmContent" TEXT,
    "contentItemId" TEXT,
    "campaignId" TEXT,
    "adCampaignId" TEXT,
    "clickCount" INTEGER NOT NULL DEFAULT 0,
    "lastClickedAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdTrackedLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AdMeasurementConfig_tenantId_brandId_key" ON "AdMeasurementConfig"("tenantId", "brandId");
CREATE INDEX IF NOT EXISTS "AdMeasurementConfig_tenantId_enabled_idx" ON "AdMeasurementConfig"("tenantId", "enabled");

CREATE UNIQUE INDEX IF NOT EXISTS "AdMeasurementEvent_tenantId_brandId_eventName_eventId_key" ON "AdMeasurementEvent"("tenantId", "brandId", "eventName", "eventId");
CREATE INDEX IF NOT EXISTS "AdMeasurementEvent_tenantId_brandId_occurredAt_idx" ON "AdMeasurementEvent"("tenantId", "brandId", "occurredAt");
CREATE INDEX IF NOT EXISTS "AdMeasurementEvent_tenantId_brandId_eventName_occurredAt_idx" ON "AdMeasurementEvent"("tenantId", "brandId", "eventName", "occurredAt");
CREATE INDEX IF NOT EXISTS "AdMeasurementEvent_adCampaignId_occurredAt_idx" ON "AdMeasurementEvent"("adCampaignId", "occurredAt");

CREATE UNIQUE INDEX IF NOT EXISTS "AdTrackedLink_slug_key" ON "AdTrackedLink"("slug");
CREATE INDEX IF NOT EXISTS "AdTrackedLink_tenantId_brandId_createdAt_idx" ON "AdTrackedLink"("tenantId", "brandId", "createdAt");
CREATE INDEX IF NOT EXISTS "AdTrackedLink_adCampaignId_idx" ON "AdTrackedLink"("adCampaignId");
