-- Listening: competitor post text/format/posted time, source health tracking, Google Trends cache. File only, not applied.
-- AlterTable
ALTER TABLE "ListeningHit" ADD COLUMN     "contentFormat" TEXT,
ADD COLUMN     "postedAt" TIMESTAMP(3),
ADD COLUMN     "viewCount" INTEGER;

-- AlterTable
ALTER TABLE "CompetitorPost" ADD COLUMN     "text" TEXT;

-- CreateTable
CREATE TABLE "ListeningSourceHealth" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT,
    "kind" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "firstAttemptAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastErrorAt" TIMESTAMP(3),
    "lastError" TEXT,
    "consecutiveErrors" INTEGER NOT NULL DEFAULT 0,
    "errorStreakSince" TIMESTAMP(3),
    "dailyJson" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'OK',
    "statusSince" TIMESTAMP(3),
    "lastNotifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ListeningSourceHealth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListeningTrend" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "geo" TEXT NOT NULL DEFAULT '',
    "term" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OK',
    "interestJson" TEXT NOT NULL DEFAULT '[]',
    "avg" DOUBLE PRECISION,
    "recent" DOUBLE PRECISION,
    "previous" DOUBLE PRECISION,
    "changePct" INTEGER,
    "risingJson" TEXT NOT NULL DEFAULT '[]',
    "fetchedAt" TIMESTAMP(3),
    "attemptedAt" TIMESTAMP(3),
    "failCount" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ListeningTrend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ListeningSourceHealth_tenantId_brandId_status_idx" ON "ListeningSourceHealth"("tenantId", "brandId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ListeningSourceHealth_tenantId_kind_refId_source_key" ON "ListeningSourceHealth"("tenantId", "kind", "refId", "source");

-- CreateIndex
CREATE INDEX "ListeningTrend_tenantId_brandId_fetchedAt_idx" ON "ListeningTrend"("tenantId", "brandId", "fetchedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ListeningTrend_tenantId_brandId_geo_term_key" ON "ListeningTrend"("tenantId", "brandId", "geo", "term");

