# OMA Ads & Promotion — end-to-end plan

Status: implemented in code on `feat/oma-ads-promotion` (PR #322). No real ad
account is connected and no real spend is possible until the owner steps at the
end are completed. Demo metrics are deterministic simulation, always labelled.

## Goal

Promote content directly from OMA and manage paid campaigns end to end:
connect ad account → see existing platform campaigns → create/publish →
manage (pause/resume/budget/duplicate/archive) → track results and alerts.
Publishing connection (Page/IG profile, organic) and ads connection (ad
account, paid) are different assets and different OAuth scopes, even on Meta.

## Architecture

- Provider-neutral adapter interface in `packages/domain/src/ads/`
  (`AdsProviderAdapter`): connection listing, campaign list/import, create
  (campaign → ad set/group → ad), manage, delivery estimate, insights.
  Meta is the reference real implementation (Marketing API via Graph);
  Google/TikTok/LinkedIn implement the same interface behind env+connection
  gates and refuse honestly until configured.
- API: `apps/api/src/ads/` tenant-scoped, capability `ads.manage` (separate grant: owner/admin profiles include it and existing owner/admin memberships are backfilled by migration `20261220050000`; approver/reviewer/editor/viewer/member/client do NOT have it unless explicitly granted per member in Team → Permissions), plan
  gate `ads_promotion` + active-campaign limits, audit on every mutation.
- Data: `AdCampaign` (origin `oma|platform`, external ids, idempotency key,
  destination type incl. WhatsApp click-to-message), `AdMetricDaily`
  (source `demo|platform`), `AdAccountLink` per brand+platform (Meta reuses
  and extends the existing `MetaAdsLink`; tokens encrypted with the existing
  AES-256-GCM token crypto, key from `SOCIAL_TOKEN_ENCRYPTION_KEY`).
- Worker: periodic metrics/campaign sync for connected links; manual
  "sync now" in UI. Notifications on spend-cap reached / campaign ended.
- UI: Ads section — connection settings per platform, unified campaign list
  (OMA + platform origin badge/filter), create wizard with estimate step,
  detail dashboard, manage actions, kill-switch (pause all).

## Platform matrix

| Platform | Assets | OAuth scopes (write) | Create | Sync/import | Estimate |
|---|---|---|---|---|---|
| Meta (FB+IG) | ad account, Page, IG account | `ads_management`, `ads_read`, `pages_read_engagement`, `instagram_basic`, `business_management` | Marketing API campaign/adset/ad | campaigns+insights | `delivery_estimate` |
| WhatsApp | via Meta ad account + WA number | same Meta scopes | click-to-message destination (`WHATSAPP_MESSAGE`) | via Meta | via Meta |
| Google Ads | customer id, MCC optional | `https://www.googleapis.com/auth/adwords` | Google Ads API mutate | GAQL search | reach forecast (gated) |
| TikTok | advertiser id | Marketing API scopes (app review) | campaign/adgroup/ad | report API | gated |
| LinkedIn | ad account, campaign group | `rw_ads`, `r_ads_reporting` | Marketing API | analytics finder | gated |

## Sync model

- Import: list provider campaigns, upsert by `(tenant, brand, platform,
  externalCampaignId)` with `origin=platform`; never duplicate on re-sync.
- Metrics: daily insights upserted into `AdMetricDaily source=platform`;
  restated days overwrite. Demo rows never mix with platform rows.
- Reconciliation: provider status wins for external campaigns on sync;
  local edits to budget/dates push to provider, failures surface as
  `blockedReason` + localized error, never silent divergence.

## Lifecycle & safety

- Draft → pending approval → approved/paused → active. First activation
  requires approval. Provider objects are always created **PAUSED**; going
  live is a separate explicit resume.
- Hard caps: total + daily budget validated server-side; spend-cap alert at
  100% and auto-pause recommendation; kill-switch pauses all active.
- Idempotency keys on create so retries never double-create on provider.
- Tenant isolation on every query; plan limits on active campaigns.
- No invented numbers: estimates/metrics only from provider or labelled demo.

## Pricing / reach

Budget is user-set (total + daily + currency). Reach/delivery estimate comes
from the provider when connected (Meta `delivery_estimate`); otherwise the UI
shows an honest unavailable state. OMA never fabricates CPM/reach.

## Rollout / owner steps to go live

1. Meta: create/verify Meta app + Business Manager, request `ads_management`
   via App Review, set `META_ADS_MODE=live`, `META_APP_ID/SECRET`,
   `SOCIAL_TOKEN_ENCRYPTION_KEY` on Render API+worker; connect ad account in
   Ads settings, pick account/Page/IG, sync, create paused test campaign,
   verify in Ads Manager before resuming.
2. Google: Google Ads API developer token + OAuth client, env
   `GOOGLE_ADS_*`; TikTok: Marketing API app + review, env `TIKTOK_ADS_*`;
   LinkedIn: Marketing Developer Platform access, env `LINKEDIN_ADS_*`.
3. Deploy migration, then live pass: connect → import → create paused →
   resume → metrics sync → pause/kill-switch.
