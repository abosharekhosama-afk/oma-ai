CREATE TABLE "Competitor" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tagsJson" TEXT NOT NULL DEFAULT '[]',
  "listeningRuleId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Competitor_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompetitorAccount" (
  "id" TEXT NOT NULL,
  "competitorId" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "handle" TEXT,
  "profileUrl" TEXT,
  "platformAccountId" TEXT,
  "displayName" TEXT,
  "avatarUrl" TEXT,
  "syncStatus" TEXT NOT NULL DEFAULT 'IDLE',
  "lastSyncAt" TIMESTAMP(3),
  "lastSyncError" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CompetitorAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompetitorMetricSnapshot" (
  "id" TEXT NOT NULL,
  "competitorAccountId" TEXT NOT NULL,
  "capturedAt" TIMESTAMP(3) NOT NULL,
  "followersCount" INTEGER,
  "followingCount" INTEGER,
  "postsCount" INTEGER,
  "periodPostsCount" INTEGER,
  "likesCount" INTEGER,
  "commentsCount" INTEGER,
  "sharesCount" INTEGER,
  "viewsCount" INTEGER,
  "engagementRate" DOUBLE PRECISION,
  "reach" INTEGER,
  "impressions" INTEGER,
  "contentTypeBreakdown" TEXT NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CompetitorMetricSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompetitorPost" (
  "id" TEXT NOT NULL,
  "competitorAccountId" TEXT NOT NULL,
  "platformPostId" TEXT NOT NULL,
  "contentType" TEXT,
  "publishedAt" TIMESTAMP(3),
  "likes" INTEGER,
  "comments" INTEGER,
  "shares" INTEGER,
  "views" INTEGER,
  "permalink" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CompetitorPost_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Competitor_tenantId_updatedAt_idx" ON "Competitor"("tenantId", "updatedAt");
CREATE UNIQUE INDEX "CompetitorAccount_competitorId_platform_handle_key" ON "CompetitorAccount"("competitorId", "platform", "handle");
CREATE UNIQUE INDEX "CompetitorAccount_competitorId_platform_platformAccountId_key" ON "CompetitorAccount"("competitorId", "platform", "platformAccountId");
CREATE INDEX "CompetitorAccount_competitorId_platform_idx" ON "CompetitorAccount"("competitorId", "platform");
CREATE INDEX "CompetitorAccount_syncStatus_isActive_idx" ON "CompetitorAccount"("syncStatus", "isActive");
CREATE UNIQUE INDEX "CompetitorMetricSnapshot_competitorAccountId_capturedAt_key" ON "CompetitorMetricSnapshot"("competitorAccountId", "capturedAt");
CREATE INDEX "CompetitorMetricSnapshot_competitorAccountId_capturedAt_idx" ON "CompetitorMetricSnapshot"("competitorAccountId", "capturedAt");
CREATE UNIQUE INDEX "CompetitorPost_competitorAccountId_platformPostId_key" ON "CompetitorPost"("competitorAccountId", "platformPostId");
CREATE INDEX "CompetitorPost_competitorAccountId_publishedAt_idx" ON "CompetitorPost"("competitorAccountId", "publishedAt");

ALTER TABLE "Competitor" ADD CONSTRAINT "Competitor_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitorAccount" ADD CONSTRAINT "CompetitorAccount_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitorMetricSnapshot" ADD CONSTRAINT "CompetitorMetricSnapshot_competitorAccountId_fkey" FOREIGN KEY ("competitorAccountId") REFERENCES "CompetitorAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitorPost" ADD CONSTRAINT "CompetitorPost_competitorAccountId_fkey" FOREIGN KEY ("competitorAccountId") REFERENCES "CompetitorAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
