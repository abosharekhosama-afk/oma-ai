# Social accounts: setup

Arabic owner runbook (env vars, API vs worker, platform dashboards, webhooks, inbox):
[`docs/SOCIAL_ENV_AND_PLATFORM_SETUP_AR.md`](./SOCIAL_ENV_AND_PLATFORM_SETUP_AR.md).

Brands connect their own Facebook Pages, Instagram professional accounts, LinkedIn,
TikTok, X, and WhatsApp Business numbers from **Brand → Settings → Accounts**. A
network appears as "Not available yet" until its keys below are set on **both** the
API and the worker services. No network is ever faked.

## Shared (required for any network)

| Variable                      | Where                     | Value                                                                                                                                                                              |
| ----------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SOCIAL_TOKEN_ENCRYPTION_KEY` | API + worker (same value) | 32 random bytes, base64 or hex. Generate: `openssl rand -base64 32`. Tokens are stored AES-256-GCM encrypted with it. Rotating it disconnects every account (they must reconnect). |
| `SOCIAL_OAUTH_REDIRECT_BASE`  | API                       | Public origin used to build the callback URL. Set to `https://oma-ai-ecru.vercel.app`. Falls back to `WEB_BASE_URL`, then `API_PUBLIC_URL`.                                        |
| `TIKTOK_REDIRECT_URI`         | API                       | Optional explicit TikTok callback URL. Overrides the base and must exactly match the TikTok dashboard.                                                                             |
| `META_FACEBOOK_REDIRECT_URI`  | API                       | Optional explicit Meta/Facebook callback URL. Overrides the base and must exactly match Meta.                                                                                      |
| `META_INSTAGRAM_REDIRECT_URI` | API                       | Optional explicit Meta/Instagram callback URL. Overrides the base and must exactly match Meta.                                                                                     |
| `WHATSAPP_REDIRECT_URI`       | API                       | Optional explicit WhatsApp Cloud API callback. Overrides the base.                                                                                                                 |
| `LINKEDIN_REDIRECT_URI`       | API                       | Optional explicit LinkedIn callback URL. Overrides the base.                                                                                                                       |
| `X_REDIRECT_URI`              | API                       | Optional explicit X callback URL.                                                                                                                                                  |
| `META_WEBHOOK_VERIFY_TOKEN`   | API                       | Token you type into Meta App → WhatsApp/Facebook webhooks. Also used for Instagram.                                                                                                |
| `WHATSAPP_VERIFY_TOKEN`       | API                       | Optional alias of the Meta verify token.                                                                                                                                           |
| `TIKTOK_WEBHOOK_SECRET`       | API                       | HMAC secret for TikTok event subscriptions. Unsigned payloads are rejected when set.                                                                                               |
| `LINKEDIN_WEBHOOK_SECRET`     | API                       | HMAC secret for LinkedIn event subscriptions.                                                                                                                                      |
| `X_WEBHOOK_SECRET`            | API                       | HMAC secret for X Account Activity CRC/signature. Falls back to `X_CLIENT_SECRET`.                                                                                                 |
| `SOCIAL_PUBLISH_INTERVAL_MS`  | worker (optional)         | How often due posts are published. Default `30000`.                                                                                                                                |
| `SOCIAL_REFRESH_INTERVAL_MS`  | worker (optional)         | How often tokens are refreshed/validated. Default `900000`.                                                                                                                        |
| `SOCIAL_INSIGHTS_INTERVAL_MS` | worker (optional)         | How often live post engagement is pulled into `ContentPublishTarget.insightsJson`. Default `900000`.                                                                               |

## Redirect (callback) URLs

The web app proxies `/api/*` to the Render API, so the callback goes through the
Vercel origin and keeps the signed-in session cookie first-party. Register exactly:

| Network                             | Redirect URL                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Facebook + Instagram (one Meta app) | `https://oma-ai-ecru.vercel.app/api/v1/social/oauth/facebook/callback` and `https://oma-ai-ecru.vercel.app/api/v1/social/oauth/instagram/callback` |
| LinkedIn                            | `https://oma-ai-ecru.vercel.app/api/v1/social/oauth/linkedin/callback`                                                                             |
| TikTok                              | `https://oma-ai-ecru.vercel.app/api/v1/social/oauth/tiktok/callback`                                                                               |
| X                                   | `https://oma-ai-ecru.vercel.app/api/v1/social/oauth/x/callback`                                                                                    |
| WhatsApp (same Meta app)            | `https://oma-ai-ecru.vercel.app/api/v1/social/oauth/whatsapp/callback`                                                                             |
| YouTube (Google OAuth client)       | `https://oma-ai-ecru.vercel.app/api/v1/social/oauth/youtube/callback`                                                                              |

Webhook callback URLs (no session cookie; signature-verified):

| Provider            | URL                                              | Verify                                             |
| ------------------- | ------------------------------------------------ | -------------------------------------------------- |
| Meta (FB + IG + WA) | `https://<API_PUBLIC_URL>/api/webhooks/meta`     | GET hub.challenge with `META_WEBHOOK_VERIFY_TOKEN` |
| WhatsApp (alias)    | `https://<API_PUBLIC_URL>/api/webhooks/whatsapp` | Same Meta app secret                               |
| TikTok              | `https://<API_PUBLIC_URL>/api/webhooks/tiktok`   | `TIKTOK_WEBHOOK_SECRET`                            |
| LinkedIn            | `https://<API_PUBLIC_URL>/api/webhooks/linkedin` | `LINKEDIN_WEBHOOK_SECRET`                          |
| X                   | `https://<API_PUBLIC_URL>/api/webhooks/x`        | CRC GET + `X_WEBHOOK_SECRET`                       |

If you instead point `SOCIAL_OAUTH_REDIRECT_BASE` at the Render API directly, the
URLs become `<API_PUBLIC_URL>/api/v1/social/oauth/<network>/callback`; that only
works when the session cookie is valid on that host, so the Vercel origin is preferred.
For local development use `http://localhost:3000/api/v1/social/oauth/<network>/callback`.

The callback path is `/api/v1/social/oauth/<network>/callback`. Do not append it to a
brand page path such as `/api/v1/brands/<brandId>/social-pages`, and do not use
`/api/auth/tiktok/callback`. If an explicit provider variable is used, set it to the
complete URL above; otherwise set `SOCIAL_OAUTH_REDIRECT_BASE` to the origin only.

## Meta (Facebook Pages + Instagram)

| Variable             | Value                                                             |
| -------------------- | ----------------------------------------------------------------- |
| `META_APP_ID`        | App ID from developers.facebook.com → your app → Settings → Basic |
| `META_APP_SECRET`    | App secret from the same page                                     |
| `META_GRAPH_VERSION` | Optional, default `v21.0`                                         |

App setup: add **Facebook Login for Business**; add both redirect URLs above to
"Valid OAuth Redirect URIs". Permissions requested — Facebook: `pages_show_list`, `pages_read_engagement`,
`pages_manage_posts`, `pages_messaging`, `pages_manage_metadata`; Instagram: `pages_show_list`, `pages_read_engagement`,
`business_management`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`,
`instagram_manage_messages`. Outside development mode these need
Meta App Review. Instagram must be a professional account linked to a Facebook Page,
and Instagram posts need an image (the post preview image URL must be public).

Subscribe the Meta app to webhooks: `feed`, `comments`, `messages`, `messaging_postbacks`,
`mention` (Page); `comments`, `mentions`, `messages` (Instagram). Callback:
`https://<API_PUBLIC_URL>/api/webhooks/meta`.

## WhatsApp Cloud API

Uses the **same Meta app** (`META_APP_ID` / `META_APP_SECRET`). Add the **WhatsApp** product,
set the webhook to `/api/webhooks/meta` (or `/api/webhooks/whatsapp`) with verify token
`META_WEBHOOK_VERIFY_TOKEN`, and subscribe the WABA to `messages`. OAuth scopes:
`business_management`, `whatsapp_business_management`, `whatsapp_business_messaging`.
Connecting lists phone numbers on owned WhatsApp Business Accounts. Inbox replies send
through `POST /{phone-number-id}/messages`. Calendar feed publishing is not a WhatsApp
surface — use Inbox for 1:1 messages.

## LinkedIn

| Variable                 | Value                                                                                    |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `LINKEDIN_CLIENT_ID`     | From linkedin.com/developers → app → Auth                                                |
| `LINKEDIN_CLIENT_SECRET` | Same page                                                                                |
| `LINKEDIN_API_VERSION`   | Optional, `YYYYMM`, default `202410`                                                     |
| `LINKEDIN_ORGANIZATIONS` | Optional, `1` to also connect company pages (needs the Community Management API product) |

Products: **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn**.
Scopes: `openid profile w_member_social` (plus `w_organization_social r_organization_admin` when organizations are on).
LinkedIn issues no refresh token on standard apps; tokens last 60 days, then the account shows "Reconnect".

## TikTok

| Variable                      | Value                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `TIKTOK_CLIENT_KEY`           | From developers.tiktok.com → app                                                                                          |
| `TIKTOK_CLIENT_SECRET`        | Same page                                                                                                                 |
| `TIKTOK_PRIVACY_LEVEL`        | Optional, default `SELF_ONLY`. Unaudited apps can only post privately; after TikTok's audit set `PUBLIC_TO_EVERYONE`.     |
| `TIKTOK_ENABLE_DIRECT_POST`   | Optional, default `0`. Set to `1` only after TikTok approves the app's `video.publish` scope, then reconnect the account. |
| `TIKTOK_BRAND_CONTENT_TOGGLE` | Optional, default `0`; set to `1` when the post promotes a third-party branded product/service.                           |
| `TIKTOK_BRAND_ORGANIC_TOGGLE` | Optional, default `0`; set to `1` for the relevant own-brand/organic disclosure.                                          |

Products: **Login Kit** and **Content Posting API** (Direct Post). Scopes:
`user.info.basic` is used for account connection. The `video.publish` scope is requested
only when `TIKTOK_ENABLE_DIRECT_POST=1`; TikTok must approve that scope before users can
authorize it. Direct Post uses a verified public URL through `PULL_FROM_URL`; verify the
OMA media-proxy domain/prefix in TikTok Developer settings. TikTok photo posts accept
JPEG or WebP only (maximum 35 photos, 20 MB each, maximum 1080p). PNG and GIF are not
accepted by TikTok's photo endpoint even though OMA's shared media library can store them.
TikTok video posts accept MP4, WebM, and MOV containers, with supported codecs H.264,
H.265, VP8, or VP9; each dimension must be 360–4096 pixels, the limit is 4 GB, and
frame rate must be 23–60 FPS. Video duration depends on the
creator account (3 minutes by default; eligible accounts may have 5 or 10 minutes).
One TikTok video is sent per post; use a separate post for each additional video.
TikTok validates the actual image dimensions/video codec and duration asynchronously;
the worker polls the publish status and the schedule detail displays TikTok's exact
`fail_reason` and diagnostic, rather than treating an accepted `publish_id` as success.

## X

| Variable          | Value                                                         |
| ----------------- | ------------------------------------------------------------- |
| `X_CLIENT_ID`     | OAuth 2.0 Client ID (developer.x.com → app → Keys and tokens) |
| `X_CLIENT_SECRET` | OAuth 2.0 Client Secret                                       |

App type: **Web App, confidential client**, with OAuth 2.0 enabled and read+write permissions.
Scopes: `tweet.read tweet.write users.read offline.access dm.read dm.write` (PKCE S256).
Posting requires an X API plan that allows `POST /2/tweets`. Text only. Direct Messages need
the DM product on the developer app; reconnect existing X accounts after adding DM scopes.

## YouTube

| Variable                                    | Where       | Value                                                                                                            |
| ------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | API, worker | Google OAuth Web client (shared with Google login). Override with `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET`. |
| `YOUTUBE_REDIRECT_URI`                      | API         | Optional explicit callback; otherwise `SOCIAL_OAUTH_REDIRECT_BASE` → `WEB_BASE_URL` → `WEB_ORIGIN`.              |
| `YOUTUBE_PRIVACY_STATUS`                    | worker      | `public` (default) / `unlisted` / `private`.                                                                     |
| `YOUTUBE_CATEGORY_ID`                       | worker      | Default `22`.                                                                                                    |
| `YOUTUBE_TITLE_SOURCE`                      | worker      | `caption` (default, first caption line) or `title` (post title).                                                 |

Google Cloud: enable **YouTube Data API v3** and **YouTube Analytics API**; add the scopes
`youtube.upload`, `youtube.readonly` and `yt-analytics.readonly` to the OAuth consent screen;
register the redirect URL above. These scopes are sensitive/restricted: until Google verifies
the app only test users can connect, and until the project passes the YouTube API audit every
upload is locked to **private** (OMA flags this as `youtube_private_lock` on the account).
An upload costs ~1,600 of the default 10,000 daily quota units (≈6 uploads/day per project);
`quotaExceeded` is shown as a clear error and insights back off as rate-limited.

Publishing: one video per post (MP4/MOV/WebM) via resumable upload; an optional JPEG/PNG
(≤2 MB) becomes the custom thumbnail (needs a verified channel; failure never blocks the
publish). Reel/Story content (or a vertical video ≤60s) gets `#Shorts` and a `/shorts/` URL.
Hashtags become tags. Insights: Data API statistics (views, likes, comments) + YouTube
Analytics (watch time, average view duration/percentage, subscribers gained, shares, thumbnail
impressions/CTR when the channel has them). Daily channel snapshot: subscribers + daily views.

## Channel readiness (connect / publish / inbox / insights)

| Network   | Connect (OAuth)                   | Feed publish                        | Inbox messages / comments                       | Engagement insights                      |
| --------- | --------------------------------- | ----------------------------------- | ----------------------------------------------- | ---------------------------------------- |
| Facebook  | `META_APP_ID` + `META_APP_SECRET` | Pages Graph posts                   | Webhooks + 14-day comment/DM pull               | Post impressions / engaged users         |
| Instagram | Same Meta app                     | Professional account media publish  | Webhooks + media comments / DMs                 | Media insights (reconnect for new scope) |
| LinkedIn  | `LINKEDIN_CLIENT_ID` + secret     | Member (and org) posts              | Webhooks (partner messaging not in this phase)  | Social actions likes/comments            |
| TikTok    | `TIKTOK_CLIENT_KEY` + secret      | Direct Post after `video.publish`   | Webhooks (business messaging not in this phase) | Video query counts when API allows       |
| X         | `X_CLIENT_ID` + secret            | `POST /2/tweets`                    | Account Activity webhooks + DM/mention pull     | Tweet `public_metrics`                   |
| WhatsApp  | Same Meta app + WhatsApp product  | **No** — messaging channel          | Cloud API webhooks + Inbox replies              | Not a feed post                          |
| YouTube   | `GOOGLE_CLIENT_ID` + secret       | Resumable `videos.insert` (+Shorts) | Not in this phase                               | Data API stats + YouTube Analytics       |

Shared: `SOCIAL_TOKEN_ENCRYPTION_KEY` on **API and worker**, public `SOCIAL_OAUTH_REDIRECT_BASE` (or `WEB_BASE_URL`), and webhook URLs reachable from the internet (`API_PUBLIC_URL`). Leave a network's keys blank to keep the honest "Not available yet" chip.

## How publishing works

1. Pick the account on a post (`POST /api/v1/content/:id/publish-target`) and schedule it.
2. Scheduling requires approval whenever the brand policy is not `NONE` (so `OPTIONAL`
   and `REQUIRED` both wait for `approvalState = APPROVED`). The worker then checks
   for **approved** posts (or any post when the brand's approval policy is `NONE`)
   whose scheduled time has passed. Due posts skipped for approval get
   `lastPublishSkipReason` recorded.
3. Success stores the post's link; temporary errors retry after 1, 5, 15 and 60 minutes
   (5 attempts max); the last error is shown on the post.
4. An expired or revoked grant marks the account **Reconnect needed** and notifies the brand's managers.
5. Archiving or deleting a brand unschedules its pending posts; deleting also disconnects its accounts.
