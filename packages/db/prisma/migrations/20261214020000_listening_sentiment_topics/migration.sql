-- Listening: lexicon sentiment metadata, weekly topic/question/complaint clusters, AI cache + daily cap.
-- AlterTable
ALTER TABLE "ListeningHit" ADD COLUMN     "sentimentConfidence" DOUBLE PRECISION,
ADD COLUMN     "sentimentScore" DOUBLE PRECISION,
ADD COLUMN     "sentimentSource" TEXT;

-- CreateTable
CREATE TABLE "ListeningTopicRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "weekStart" TIMESTAMP(3) NOT NULL,
    "mentions" INTEGER NOT NULL DEFAULT 0,
    "prevMentions" INTEGER NOT NULL DEFAULT 0,
    "clusterCount" INTEGER NOT NULL DEFAULT 0,
    "aiStatus" TEXT NOT NULL DEFAULT 'NONE',
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ListeningTopicRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListeningTopicCluster" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "weekStart" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "clusterKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "labelSource" TEXT NOT NULL DEFAULT 'RULE',
    "termsJson" TEXT NOT NULL DEFAULT '[]',
    "mentions" INTEGER NOT NULL,
    "prevMentions" INTEGER NOT NULL DEFAULT 0,
    "trend" TEXT NOT NULL DEFAULT 'flat',
    "trendPct" INTEGER,
    "positive" INTEGER NOT NULL DEFAULT 0,
    "neutral" INTEGER NOT NULL DEFAULT 0,
    "negative" INTEGER NOT NULL DEFAULT 0,
    "engagement" INTEGER NOT NULL DEFAULT 0,
    "examplesJson" TEXT NOT NULL DEFAULT '[]',
    "rank" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListeningTopicCluster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListeningSentimentCache" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "label" "InboxSentiment" NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListeningSentimentCache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListeningAiUsage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mentions" INTEGER NOT NULL DEFAULT 0,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ListeningAiUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ListeningTopicRun_tenantId_brandId_weekStart_key" ON "ListeningTopicRun"("tenantId", "brandId", "weekStart");

-- CreateIndex
CREATE INDEX "ListeningTopicCluster_tenantId_brandId_weekStart_idx" ON "ListeningTopicCluster"("tenantId", "brandId", "weekStart");

-- CreateIndex
CREATE UNIQUE INDEX "ListeningTopicCluster_runId_clusterKey_key" ON "ListeningTopicCluster"("runId", "clusterKey");

-- CreateIndex
CREATE UNIQUE INDEX "ListeningSentimentCache_tenantId_textHash_key" ON "ListeningSentimentCache"("tenantId", "textHash");

-- CreateIndex
CREATE UNIQUE INDEX "ListeningAiUsage_tenantId_brandId_day_kind_key" ON "ListeningAiUsage"("tenantId", "brandId", "day", "kind");

-- CreateIndex
CREATE INDEX "ListeningHit_sentimentSource_capturedAt_idx" ON "ListeningHit"("sentimentSource", "capturedAt");

-- AddForeignKey
ALTER TABLE "ListeningTopicCluster" ADD CONSTRAINT "ListeningTopicCluster_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ListeningTopicRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

