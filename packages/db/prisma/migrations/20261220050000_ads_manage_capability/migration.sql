-- Ads & Promotion gets its own capability: ads.manage.
-- Backfill ONLY workspace owners/admins (active tenant.manage grant or
-- owner/admin source profile). Approver/reviewer/editor/viewer/member/client
-- memberships receive nothing; ads.manage is grantable per member afterwards
-- via Team -> Permissions. Idempotent: skips memberships already granted.

UPDATE "CapabilityProfile"
SET "capabilityCodes" = array_append("capabilityCodes", 'ads.manage')
WHERE "code" IN ('PLATFORM_OWNER', 'COMPANY_OWNER', 'ADMIN')
  AND NOT ('ads.manage' = ANY ("capabilityCodes"));

INSERT INTO "CapabilityGrant" ("id", "membershipId", "tenantId", "capabilityCode", "sourceProfileCode", "grantedAt")
SELECT
  'adsmanage_' || md5(m."id"),
  m."id",
  m."tenantId",
  'ads.manage',
  NULL,
  CURRENT_TIMESTAMP
FROM "Membership" m
WHERE m."status" = 'ACTIVE'
  AND EXISTS (
    SELECT 1 FROM "CapabilityGrant" g
    WHERE g."membershipId" = m."id"
      AND g."revokedAt" IS NULL
      AND (
        g."capabilityCode" = 'tenant.manage'
        OR g."sourceProfileCode" IN ('PLATFORM_OWNER', 'COMPANY_OWNER', 'ADMIN')
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM "CapabilityGrant" g2
    WHERE g2."membershipId" = m."id"
      AND g2."capabilityCode" = 'ads.manage'
      AND g2."revokedAt" IS NULL
  )
ON CONFLICT ("id") DO NOTHING;
