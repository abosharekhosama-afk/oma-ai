-- Phase 1 (close the loop): daily account-level snapshots + per-account schedule.
ALTER TABLE "SocialPage" ADD COLUMN "accountInsightsStatus" TEXT;
ALTER TABLE "SocialPage" ADD COLUMN "nextAccountInsightsAt" TIMESTAMP(3);
ALTER TABLE "SocialPage" ADD COLUMN "lastAccountInsightsAt" TIMESTAMP(3);
ALTER TABLE "SocialPage" ADD COLUMN "lastAccountInsightsError" TEXT;
ALTER TABLE "SocialPage" ADD COLUMN "accountInsightsFailures" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "SocialAccountDailySnapshot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "socialPageId" TEXT NOT NULL,
    "network" "SocialNetwork" NOT NULL,
    "day" TEXT NOT NULL,
    "followers" INTEGER,
    "profileViews" INTEGER,
    "reach" INTEGER,
    "impressions" INTEGER,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SocialAccountDailySnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SocialAccountDailySnapshot_socialPageId_day_key" ON "SocialAccountDailySnapshot"("socialPageId", "day");
CREATE INDEX "SocialAccountDailySnapshot_tenantId_brandId_day_idx" ON "SocialAccountDailySnapshot"("tenantId", "brandId", "day");

ALTER TABLE "SocialAccountDailySnapshot" ADD CONSTRAINT "SocialAccountDailySnapshot_socialPageId_fkey" FOREIGN KEY ("socialPageId") REFERENCES "SocialPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
