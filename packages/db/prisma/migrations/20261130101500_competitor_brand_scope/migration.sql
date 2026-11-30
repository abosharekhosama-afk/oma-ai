ALTER TABLE "Competitor" ADD COLUMN "brandId" TEXT;

CREATE INDEX "Competitor_tenantId_brandId_updatedAt_idx" ON "Competitor"("tenantId", "brandId", "updatedAt");

ALTER TABLE "Competitor" ADD CONSTRAINT "Competitor_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "BrandWorkspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;
