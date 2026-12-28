# Scanner intelligence

Written in-house for OMA (`packages/domain/src/brand/scanner-intelligence.ts`).
References and licenses: see `docs/THIRD_PARTY_NOTICES.md`. Firecrawl is
AGPL-3.0 — idea reference only, no code copied.

## Boundaries (unchanged)

- No live browser rendering by default; extraction is browserless
  (structured data, embedded JS state, same-origin JSON/GraphQL-read-only,
  feeds, semantic DOM, clean text).
- No bot-wall or CAPTCHA bypass, no stealth or fingerprint evasion.
  HTTP 401/403/404 are never retried.
- Robots, crawl-delay and politeness limits are honoured; all fetches go
  through the SSRF-guarded connector; same-origin public data only.
- Existing bounds stand (10k pages, 30 minutes, priority frontier,
  coverage/differential report).

## What it adds

1. **Multi-strategy merge** — the same product seen by structured data,
   embedded state, JSON API and DOM is merged field by field; the
   highest-confidence value wins, agreement raises confidence, conflict
   lowers it and stays visible in per-field evidence.
2. **Clean Markdown** — main-content conversion (headings, links, images,
   tables, lists) with navigation/footer/ads removed.
3. **Respectful request queue** — exponential backoff honouring
   Retry-After, adaptive politeness/concurrency under 429/503/5xx,
   same-origin non-credential cookies only, checkpoint/restore without
   persisting cookie values.
4. **Deeper discovery** — RSS/Atom/JSON feeds, hreflang language versions,
   canonical/alternate links, sitemap image/video extensions, and
   same-origin GraphQL endpoints where only public GET URLs already
   carrying a read-only query are fetched. Mutations are refused.
5. **Schema-guided extraction** — product/service/menu-item/article/event
   schemas with strict required-field validation and declared missing
   fields. Optional AI suggestions are accepted only when every value is
   literally present in the source text; provider failure returns the
   deterministic result with a named error code.
6. **Quality** — per-product confidence, semantic duplicate groups,
   price/availability/added/removed change events between scans, and a
   counted not-extracted report (price/currency/description/category/
   media/availability missing).
7. **UI** — coverage disclosure shows strategies with localized labels,
   average confidence, clean-text pages, feeds, language versions, schema
   items/missing fields, sitemap media, not-extracted reasons and change
   events in Arabic/English RTL.

Extractor version is 5, so unchanged pages are refetched once on the next
scan instead of copy-forwarded with the old gaps. No migration: results
ride in the existing scan coverage JSON.

## Scanner architecture v2 (2026-12-23)

Phases are explicit and separately counted (`phase_stats` in scan coverage):
**map/discover** (robots, sitemap tree, feeds, platform catalog discovery) →
**fetch** (bounded adaptive prefetch, per-page timeout
`BRAND_SCANNER_PAGE_TIMEOUT_MS`, default 12s, clamped 3–30s) →
**extract** (interchangeable strategies: JSON-LD, OpenGraph product, embedded
state, same-origin JSON, DOM, clean text) → **persist** (batched observation
writes, checkpoint snapshot for resume).

Reference ideas only, own code (licenses in `docs/THIRD_PARTY_NOTICES.md`):
Crawlee (Apache-2.0) request-queue dedupe + autoscaled concurrency;
Scrapy (BSD) request fingerprint/dupefilter, priority, stats, pause/resume;
Crawl4AI (Apache-2.0) interchangeable extraction strategies;
Trafilatura (Apache-2.0) feed/sitemap discovery and clean text;
Firecrawl (AGPL) map/scrape/crawl separation as an idea only — no code copied.

Stall handling: every fetch attempt (success, failure, robots skip, rate-limit
skip) emits a progress heartbeat. A scan whose heartbeat is stale while its
BullMQ job still reports active is force-requeued under a deterministic
generation job id (checkpoint + unique keys make the overlap idempotent);
manual resume uses the same decision. The ingestion worker runs
`BRAND_SCAN_WORKER_CONCURRENCY` scans in parallel (default 2, clamped 1–4) so
one hung scan cannot block the queue. Per-host politeness spacing is kept, but
requests may overlap up to the adaptive limit (1–3, collapsing to 1 on
429/503/5xx/timeout).

Product discovery: `/products/<slug>` (and localized equivalents) is always a
product detail page, never a collection; a detail page whose price only exists
in JavaScript still yields one incomplete product marked by the quality gate
instead of disappearing. When sitemap/frontier evidence shows product URLs but
no storefront markers were detected, one polite same-origin read-only probe of
Shopify `/products.json` and WooCommerce Store API runs (robots-checked,
deadline-bounded); a non-empty answer enables normal catalog pagination.
Catalog HTTP errors are reported, not silently zero.

AI provider status has one source (`resolveAiEngineStatus`) shared by API and
worker; the worker logs provider/availability/missing config names at startup
so API/worker env drift is visible. A provider failure never fails the scan:
the rule-extracted profile stays available and the UI shows a translated
message, never a raw error code.

## Catalog-first rebuild (2026-12-23 live stall)

Why v2 still stalled live (Allbirds frozen 372 pages/19% for 21+ minutes,
2h24m total, four resumes, no auto-finalize): resume/requeue refreshed
`progressUpdatedAt`, which is the stall heartbeat, so the watchdog kept
seeing a fresh scan; the deterministic generation job could already exist
while both worker slots were held by hung active jobs; each run re-granted
itself a full duration deadline from resume time; progress divided by a
growing discovered count (86% → 5%); progress patches overwrote coverage
JSON, wiping `failed_pages`; and catalog/profile persistence waited for the
whole crawl to finish.

The rebuild separates two stages with a hard terminal guarantee:

- **Stage A — catalog first (minutes):** home evidence + forced polite
  same-origin public catalog probe (Shopify `/products.json`, WooCommerce
  Store API, platform markers) before sitemap inventory, then priority
  product/service/menu/about/contact pages. Products persist incrementally
  (media deferred) and a preliminary profile draft is created from the fast
  stage; the final pass refreshes that same draft.
- **Stage B — deep crawl (background):** remaining frontier under
  `BRAND_SCAN_DEEP_MAX_PAGES` (default 2000) and a hard wall-clock deadline
  anchored at the scan's original `startedAt`
  (`BRAND_SCAN_FAST_STAGE_SECONDS` default 240,
  `BRAND_SCAN_MAP_STAGE_SECONDS` default 90,
  `BRAND_SCAN_FAST_MAX_PAGES` default 150; total duration still bounded by
  the existing duration clamp). Progress uses a denominator frozen after
  inventory and is monotonic in the processor; failed-page samples merge
  across patches.
- **Watchdog:** past the hard deadline, or after
  `BRAND_SCAN_MAX_RECOVERY_ATTEMPTS` (default 3) stale-heartbeat recoveries,
  the scan is finalized `PARTIAL` (or `FAILED` when nothing landed) with
  `SCAN_HARD_DEADLINE`/`SCAN_STALLED`, progress 100, stage snapshot in
  coverage, and whatever products/profile already published kept usable.
  This runs in the worker recovery tick and in the API resume path, so it
  holds even when the worker is dead or the job still reports active.
  Resume/requeue never refreshes the heartbeat.

Stage state (`catalog`/`products`/`profile`/`deep`) rides in coverage JSON
as `scan_stages` and renders localized in the coverage disclosure. No
migration. Robots behaviour follows the existing scanner configuration;
the ignore-robots default remains an owner decision, unchanged here.
