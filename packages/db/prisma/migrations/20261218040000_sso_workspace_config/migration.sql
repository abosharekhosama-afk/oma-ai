-- Workspace SSO configuration (OMA-019..024): protocol (oidc/saml), IdP metadata,
-- DNS domain verification, enforcement, JIT provisioning with role mapping,
-- break-glass account, and last connection-test result.
-- Additive only; existing rows keep working with OIDC defaults and enforcement off.

-- AlterTable
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "protocol" TEXT NOT NULL DEFAULT 'oidc';
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "metadataUrl" TEXT;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "entityId" TEXT;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "certificate" TEXT;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "oidcIssuer" TEXT;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "authorizationEndpoint" TEXT;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "jwksUri" TEXT;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "domainVerifiedAt" TIMESTAMP(3);
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "dnsToken" TEXT;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "enforceSso" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "jitEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "roleMappingJson" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "defaultRole" TEXT NOT NULL DEFAULT 'Guest';
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "breakGlassUserId" TEXT;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "lastTestAt" TIMESTAMP(3);
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "lastTestOk" BOOLEAN;
ALTER TABLE "SsoDomainConfig" ADD COLUMN IF NOT EXISTS "lastTestMessage" TEXT;
