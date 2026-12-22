-- Scheduler intelligence: posting slots, evergreen library, hashtag
-- groups, approval proposals, scoped agent API keys (hash only).
-- Additive only. Nothing here publishes, spends, resumes or raises a
-- budget; proposals/drafts always need human approval.

CREATE TABLE IF NOT EXISTS "BrandPostingSlot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "timeLocal" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BrandPostingSlot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "BrandPostingSlot_tenantId_brandId_platform_dayOfWeek_timeLocal_key" ON "BrandPostingSlot"("tenantId", "brandId", "platform", "dayOfWeek", "timeLocal");
CREATE INDEX IF NOT EXISTS "BrandPostingSlot_tenantId_brandId_idx" ON "BrandPostingSlot"("tenantId", "brandId");

CREATE TABLE IF NOT EXISTS "EvergreenItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "contentItemId" TEXT NOT NULL,
    "repeatCount" INTEGER NOT NULL DEFAULT 0,
    "lastRecycledAt" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EvergreenItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "EvergreenItem_tenantId_brandId_contentItemId_key" ON "EvergreenItem"("tenantId", "brandId", "contentItemId");
CREATE INDEX IF NOT EXISTS "EvergreenItem_tenantId_brandId_idx" ON "EvergreenItem"("tenantId", "brandId");

CREATE TABLE IF NOT EXISTS "HashtagGroup" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "avgReward" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "samples" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HashtagGroup_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HashtagGroup_tenantId_brandId_idx" ON "HashtagGroup"("tenantId", "brandId");

CREATE TABLE IF NOT EXISTS "SchedulerProposal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "payloadJson" TEXT NOT NULL DEFAULT '{}',
    "createdBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SchedulerProposal_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "SchedulerProposal_tenantId_brandId_status_createdAt_idx" ON "SchedulerProposal"("tenantId", "brandId", "status", "createdAt");

CREATE TABLE IF NOT EXISTS "AgentApiKey" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentApiKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AgentApiKey_prefix_key" ON "AgentApiKey"("prefix");
CREATE INDEX IF NOT EXISTS "AgentApiKey_tenantId_createdAt_idx" ON "AgentApiKey"("tenantId", "createdAt");
