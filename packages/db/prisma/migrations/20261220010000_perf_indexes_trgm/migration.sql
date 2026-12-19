-- Performance indexes (2026-12-19 audit): additive only, no drops.
-- Hot list endpoints filter tenant+brand and sort updatedAt; home counts
-- filter state columns; notifications filter tenant+recipient+readAt;
-- discovery lists sort within a scan; strategy plan tables query by
-- strategyVersionId alone. Names follow Prisma's default convention.
CREATE INDEX IF NOT EXISTS "ContentItem_tenantId_brandId_updatedAt_idx" ON "ContentItem"("tenantId", "brandId", "updatedAt");
CREATE INDEX IF NOT EXISTS "ContentItem_tenantId_approvalState_updatedAt_idx" ON "ContentItem"("tenantId", "approvalState", "updatedAt");
CREATE INDEX IF NOT EXISTS "WorkTask_tenantId_brandId_updatedAt_idx" ON "WorkTask"("tenantId", "brandId", "updatedAt");
CREATE INDEX IF NOT EXISTS "WorkTask_tenantId_assigneeUserId_status_dueAt_idx" ON "WorkTask"("tenantId", "assigneeUserId", "status", "dueAt");
CREATE INDEX IF NOT EXISTS "WorkTask_tenantId_status_dueAt_idx" ON "WorkTask"("tenantId", "status", "dueAt");
CREATE INDEX IF NOT EXISTS "WorkRequest_tenantId_brandId_updatedAt_idx" ON "WorkRequest"("tenantId", "brandId", "updatedAt");
CREATE INDEX IF NOT EXISTS "WorkRequest_tenantId_status_updatedAt_idx" ON "WorkRequest"("tenantId", "status", "updatedAt");
CREATE INDEX IF NOT EXISTS "WorkDeliverable_tenantId_brandId_updatedAt_idx" ON "WorkDeliverable"("tenantId", "brandId", "updatedAt");
CREATE INDEX IF NOT EXISTS "WorkDeliverable_tenantId_reviewStatus_updatedAt_idx" ON "WorkDeliverable"("tenantId", "reviewStatus", "updatedAt");
CREATE INDEX IF NOT EXISTS "Campaign_tenantId_brandId_updatedAt_idx" ON "Campaign"("tenantId", "brandId", "updatedAt");
CREATE INDEX IF NOT EXISTS "Notification_tenantId_recipientUserId_readAt_createdAt_idx" ON "Notification"("tenantId", "recipientUserId", "readAt", "createdAt");
CREATE INDEX IF NOT EXISTS "ProfileVersion_tenantId_scanAttemptId_createdAt_idx" ON "ProfileVersion"("tenantId", "scanAttemptId", "createdAt");
CREATE INDEX IF NOT EXISTS "DiscoveredPage_tenantId_scanAttemptId_discoveredAt_id_idx" ON "DiscoveredPage"("tenantId", "scanAttemptId", "discoveredAt", "id");
CREATE INDEX IF NOT EXISTS "DiscoveredProductService_tenantId_scanAttemptId_name_id_idx" ON "DiscoveredProductService"("tenantId", "scanAttemptId", "name", "id");
CREATE INDEX IF NOT EXISTS "EvidenceExcerpt_tenantId_scanAttemptId_fetchedAt_id_idx" ON "EvidenceExcerpt"("tenantId", "scanAttemptId", "fetchedAt", "id");
CREATE INDEX IF NOT EXISTS "StrategySeoKeyword_strategyVersionId_sortOrder_idx" ON "StrategySeoKeyword"("strategyVersionId", "sortOrder");
CREATE INDEX IF NOT EXISTS "StrategyContentGap_strategyVersionId_sortOrder_idx" ON "StrategyContentGap"("strategyVersionId", "sortOrder");
CREATE INDEX IF NOT EXISTS "StrategyExperiment_strategyVersionId_sortOrder_idx" ON "StrategyExperiment"("strategyVersionId", "sortOrder");
CREATE INDEX IF NOT EXISTS "Membership_tenantId_status_createdAt_idx" ON "Membership"("tenantId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "MediaAsset_tenantId_createdAt_id_idx" ON "MediaAsset"("tenantId", "createdAt", "id");

-- Global search uses ILIKE '%q%' (contains/insensitive): trigram GIN indexes
-- turn tenant-wide scans into index lookups. Prisma cannot express these,
-- so they live only in this migration (schema.prisma has no matching @@index).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS "ContentItem_titleEn_trgm_idx" ON "ContentItem" USING gin ("titleEn" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "ContentItem_titleAr_trgm_idx" ON "ContentItem" USING gin ("titleAr" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "ContentItem_captionEn_trgm_idx" ON "ContentItem" USING gin ("captionEn" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "ContentItem_captionAr_trgm_idx" ON "ContentItem" USING gin ("captionAr" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "BrandWorkspace_name_trgm_idx" ON "BrandWorkspace" USING gin ("name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Campaign_nameEn_trgm_idx" ON "Campaign" USING gin ("nameEn" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Campaign_nameAr_trgm_idx" ON "Campaign" USING gin ("nameAr" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "WorkRequest_titleEn_trgm_idx" ON "WorkRequest" USING gin ("titleEn" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "WorkRequest_titleAr_trgm_idx" ON "WorkRequest" USING gin ("titleAr" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "WorkTask_titleEn_trgm_idx" ON "WorkTask" USING gin ("titleEn" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "WorkTask_titleAr_trgm_idx" ON "WorkTask" USING gin ("titleAr" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "MediaAsset_name_trgm_idx" ON "MediaAsset" USING gin ("name" gin_trgm_ops);
