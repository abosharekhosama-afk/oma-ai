-- Asia/Dubai was an invented schema default, not a user choice: it leaked
-- into brand scheduling for workspaces in other zones. New rows default to
-- Asia/Jerusalem (matching WorkspaceSetting), and stored Dubai values are
-- corrected to the workspace's own timezone where the workspace is not
-- itself in Dubai (explicit Dubai workspaces keep Dubai).
ALTER TABLE "ContentPreferences" ALTER COLUMN "defaultTimezone" SET DEFAULT 'Asia/Jerusalem';
ALTER TABLE "ContentItem" ALTER COLUMN "timezone" SET DEFAULT 'Asia/Jerusalem';

UPDATE "ContentPreferences" cp
SET "defaultTimezone" = ws."timezone"
FROM "WorkspaceSetting" ws
WHERE ws."tenantId" = cp."tenantId"
  AND cp."defaultTimezone" = 'Asia/Dubai'
  AND ws."timezone" <> 'Asia/Dubai';

UPDATE "ContentItem" ci
SET "timezone" = cp."defaultTimezone"
FROM "ContentPreferences" cp
WHERE cp."brandId" = ci."brandId"
  AND ci."timezone" = 'Asia/Dubai'
  AND cp."defaultTimezone" <> 'Asia/Dubai';
