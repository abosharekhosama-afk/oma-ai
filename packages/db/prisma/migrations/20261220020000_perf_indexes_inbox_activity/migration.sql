-- Performance indexes (2026-12-19 slow-surface audit): additive only, no drops.
-- Activity feed keyset-pages by (tenantId, occurredAt DESC, id DESC); the
-- existing (tenantId, occurredAt) index still needs a tie-break sort per page.
CREATE INDEX IF NOT EXISTS "AuditEvent_tenantId_occurredAt_id_idx" ON "AuditEvent"("tenantId", "occurredAt", "id");
-- Inbox list is brand-scoped and ordered priority/lastMessageAt; existing
-- indexes cover (tenantId, priority, lastMessageAt) and (brandId) separately,
-- so brand filtering fell back to a scan+sort of the tenant's conversations.
CREATE INDEX IF NOT EXISTS "InboxConversation_tenantId_brandId_priority_lastMessageAt_idx" ON "InboxConversation"("tenantId", "brandId", "priority", "lastMessageAt");
-- Inbox search uses ILIKE '%q%' on participant/subject/preview (contains/
-- insensitive): trigram GIN indexes, same pattern as 20261220010000. Prisma
-- cannot express these, so they live only in this migration.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS "InboxConversation_participantName_trgm_idx" ON "InboxConversation" USING gin ("participantName" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "InboxConversation_subject_trgm_idx" ON "InboxConversation" USING gin ("subject" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "InboxConversation_lastMessagePreview_trgm_idx" ON "InboxConversation" USING gin ("lastMessagePreview" gin_trgm_ops);
