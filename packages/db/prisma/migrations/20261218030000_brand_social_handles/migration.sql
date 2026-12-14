-- Manual social handles per channel (OMA-018): optional JSON map on the brand.
-- Additive only; display/planning metadata, never a connected account.

-- AlterTable
ALTER TABLE "BrandWorkspace" ADD COLUMN IF NOT EXISTS "socialHandlesJson" TEXT;
