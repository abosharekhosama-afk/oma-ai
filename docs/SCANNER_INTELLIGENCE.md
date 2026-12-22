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
