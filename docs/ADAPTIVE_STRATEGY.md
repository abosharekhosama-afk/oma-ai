# Adaptive (self-adjusting) strategy

The strategy learns from what actually happened — engagement, reach,
spread, and promotion results — and proposes evidence-based revisions for
human approval. It never publishes, spends, resumes delivery, or raises a
budget by itself.

## How the loop works

1. **Content genome** — every post is decomposed deterministically into
   topic, angle, format, caption length, publish-time bucket, platform,
   call to action, and media kind (`ContentGenome`). The combination is
   the bandit arm key.
2. **Bandit learning** — measured post snapshots become normalised rewards
   (shares/comments weigh more than likes; reach adds a bounded spread
   term). Arms are ranked by mean reward plus a UCB exploration bonus, so
   under-tried combinations still get explored. A combination needs at
   least 3 real observations before it can be recommended; confidence
   grows with real samples only. Simulated/demo metrics are labelled and
   never raise confidence. The engine is written in-house; see
   `docs/THIRD_PARTY_NOTICES.md`.
3. **Living strategy versions** — recompute compares planned vs actual
   (posts, reach, engagement, paid spend/conversions) and writes an
   `AdaptiveStrategyProposal` with numeric diffs and the evidence behind
   each change. Approving/rejecting requires `strategy.approve` plus an
   explicit confirmation, and the decision is recorded in brand memory.
4. **Pre-publish prediction** — a post gets an expected score/reach/
   engagement with confidence, reasons, and the single most impactful
   improvement. After publishing, the measured outcome calibrates future
   predictions (systematic over-prediction shrinks later scores).
5. **Adaptive calendar** — breakout posts suggest promotion (ads
   permission required) and follow-up series; stale drafts suggest
   replacement; calendar gaps suggest scanned products; rising listening
   trends suggest timely content. All are approval-only suggestions.
6. **Brand memory** — `BrandMemoryEntry` records what was tried, what
   won, what failed, and every human decision, with evidence snapshots.
7. **Ads-AI link** — promote-worthy signals and real ad metrics feed the
   learning evidence. Actually creating a promotion stays in the Ads flow
   behind the separate `ads.manage` capability, approval, and budget caps;
   members without `ads.manage` (approver/editor by default) never see
   promotion suggestions.

## API

Tenant-scoped, under `/api/v1/brands/:brandId/adaptive-strategy`:

- `GET /` — overview (`strategy.read`): winning genome, arms, proposals,
  suggestions (promotion ones hidden without `ads.manage`), predictions,
  brand memory.
- `POST /recompute` — persist genomes, calibrate predictions, write a
  revision proposal + calendar suggestions + memory (`strategy.edit`).
- `POST /proposals/:id/decide` — approve/reject with `{decision, confirm}`
  (`strategy.approve`).
- `POST /suggestions/:id/decide` — accept/dismiss with
  `{decision, confirm}` (`strategy.edit`; promotion kinds also need
  `ads.manage`).
- `POST /predict/:contentItemId` — pre-publish prediction (`strategy.edit`).

Every mutation is audited.

## Honest limits

- Learning quality depends on real data: connected social accounts with
  measured post insights, and conversion tracking (pixel) for paid
  outcomes. Without them the loop works on whatever measured/demo data
  exists, with confidence stated and simulated data labelled.
- Marketing-mix modelling (PyMC-Marketing/Robyn) is a later phase: it
  needs long weekly spend/outcome history before its budget advice is
  trustworthy.
- Approving a revision records the decision and memory; applying the
  diffs to plan/cadence still goes through the existing strategy editing
  and approval flow — the loop proposes, humans dispose.
