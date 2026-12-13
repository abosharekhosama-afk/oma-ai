-- Scan product images: link-only by default, optional per-workspace "store images" setting.

-- AlterTable
ALTER TABLE "WorkspaceStorageSetting" ADD COLUMN     "storeScanProductImages" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: link-only scan media has no stored asset (only sourceUrl).
ALTER TABLE "CatalogProductMedia" ALTER COLUMN "mediaAssetId" DROP NOT NULL;
