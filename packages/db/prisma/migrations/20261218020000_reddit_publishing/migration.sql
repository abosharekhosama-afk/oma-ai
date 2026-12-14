-- Reddit publishing: new social network, per-target publish options, karma in daily snapshots.
-- Additive only.

-- AlterEnum
ALTER TYPE "SocialNetwork" ADD VALUE IF NOT EXISTS 'REDDIT';

-- AlterTable
ALTER TABLE "ContentPublishTarget" ADD COLUMN IF NOT EXISTS "optionsJson" TEXT;

-- AlterTable
ALTER TABLE "SocialAccountDailySnapshot" ADD COLUMN IF NOT EXISTS "karma" INTEGER;
