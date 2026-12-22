# Scheduler & publishing intelligence

Deterministic, approval-only scheduler capabilities built inside OMA
(`packages/domain/src/analytics/scheduler-intelligence.ts`,
`apps/api/src/scheduler/`), on top of the existing calendar/editor/
scheduling/publishing, publish-timing intelligence, adaptive strategy,
listening and analytics. **Nothing publishes, spends, resumes delivery
or raises a budget automatically.** Every output is a proposal or a
draft a human approves. Promotion remains `ads.manage`-only territory
(publish-timing) and is not exposed here.

## What it does

1. **Multi-platform posting queue** — weekly posting slots per
   brand/platform (`BrandPostingSlot`), a proposed fill of approved
   queue items into free slots (applied only by a human, approved
   posts only), bulk-reschedule proposals (shift or re-pack into free
   slots) decided by a human, and cross-platform copies as drafts with
   per-platform adapted copy (character/hashtag limits).
2. **Evergreen library** — computed recycle interval and hard repeat
   cap from measured reward; recycling creates a draft and is blocked
   during a negative listening wave, at the cap, or before the
   interval elapses. Simulated posts are never eligible.
3. **Smart calendar** — window scores, activity heatmap, fatigue and
   gap warnings, weekly/monthly views in the brand strategies page.
4. **Forecast & anomalies (no Python)** — next-7-days reach/engagement
   forecast (median level × day-of-week seasonality × damped trend,
   hour seasonality, ±1.28σ interval) and robust median/MAD anomaly
   detection with labelled candidate causes. Confidence comes from
   real samples only; simulated data is labelled and never raises it.
5. **Publishing performance board** — best times/formats/platforms,
   forecast accuracy, timing effect, CSV export (Arabic/English).
6. **Agent API** — scoped keys (`draft.create`, `schedule.propose`,
   `analytics.read` only). The secret is shown once at creation; only
   its SHA-256 hash is stored, it is never logged or audited, and keys
   support brand restriction, optional expiry, revocation and audit.
   There is deliberately no agent publish/spend/resume endpoint.
7. **Learned hashtag groups & winning templates** — co-occurring tags
   from above-median measured posts; reusable templates extracted from
   winning posts with `{number}`/`{link}` placeholders.

## API

Human (session + capabilities, tenant-scoped):

- `GET /api/v1/brands/:brandId/scheduler` (`strategy.read`)
- `POST|DELETE /api/v1/brands/:brandId/scheduler/slots[/:slotId]` (`content.schedule`)
- `POST .../scheduler/fill/apply`, `.../scheduler/reschedule/propose`,
  `.../scheduler/reschedule/:proposalId/decide` (`content.schedule`)
- `POST .../scheduler/copy`, `.../scheduler/templates` (`content.create`)
- `POST .../scheduler/evergreen`, `.../scheduler/hashtag-groups` (`content.update`)
- `POST .../scheduler/evergreen/:evergreenId/recycle` (`content.create`)
- `GET .../scheduler/export.csv` (`analytics.read`)
- `GET|POST|DELETE /api/v1/agent-keys[/:keyId]` (`tenant.manage`)

Agent (key in `x-oma-agent-key` or `Authorization: Bearer …`):

- `POST /api/v1/agent/brands/:brandId/drafts` (`draft.create`)
- `POST /api/v1/agent/brands/:brandId/schedule-proposals` (`schedule.propose`)
- `GET /api/v1/agent/brands/:brandId/analytics` (`analytics.read`)

Every route is registered in the CapabilitiesGuard route table
(`packages/domain/src/authz/route-requirements.ts`) with a
route-matching test — unmapped routes are denied by default, even for
the owner. Agent routes authenticate by scoped key instead of session;
the capability listed there is the human equivalent enforced as a key
scope.

## Data & migration

Additive migration `20261223020000_scheduler_intelligence`:
`BrandPostingSlot`, `EvergreenItem`, `HashtagGroup`,
`SchedulerProposal`, `AgentApiKey`. No existing table is altered.
Run the usual migrate + `prisma generate` on deploy.

## Licenses

Written in-house. Concepts informed by permissively licensed
references only (postiz-cheap MIT, Darts Apache-2.0, Prophet MIT,
Vowpal Wabbit / MABWiser / contextualbandits); no code copied, no
dependency added. AGPL Postiz/Mixpost/Brightbean and
unconfirmed-license TryPost were not used. See
`docs/THIRD_PARTY_NOTICES.md`.
