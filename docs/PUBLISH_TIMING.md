# Publish & promotion timing intelligence

Deterministic, approval-only timing engine written inside OMA (no ready-made
open-source best-time-to-post project was found in the 2026-12-22 GitHub
research; references and licenses are documented in
`docs/THIRD_PARTY_NOTICES.md`).

## What it does

- **Audience activity heatmap** per brand/platform from measured post
  performance, in the brand/audience timezone, with declared confidence
  from real samples only. Simulated/demo data is labelled and never
  raises confidence.
- **Three ranked publish windows** with expected score, confidence and a
  plain-language reason; **dead-time warning** for measured weak slots.
- **Calibration** of predicted vs actual, separating the time effect from
  the content baseline.
- **Cadence/fatigue balance**: saturation, silent gaps, weekly proposal.
- **Smart queue** of approved drafts ordered by trend match, topic
  freshness and next platform peak. Proposal only.
- **Winner recycling** as a new draft in a different format after a
  cooldown.
- **Pre-publish guard**: spread score, best window, negative-wave and
  schedule-conflict warnings.
- **Promotion timing**: waits for an early organic breakout signal, then
  proposes promotion into the audience peak with an hourly budget split
  bounded by the approved cap. Requires the separate `ads.manage`
  capability and explicit approval; never spends, resumes or raises a
  budget automatically. Approver/editor without the grant never see it.
- **Timing experiments** with declared winner/loser rules; never
  auto-executed.
- **Listening moment alerts** with an approval-ready draft idea; negative
  waves are never promoted.

## API

- `GET /api/v1/brands/:brandId/publish-timing` (`strategy.read`)
- `POST /api/v1/brands/:brandId/publish-timing/recompute` (`strategy.edit`)

Both routes are registered in the CapabilitiesGuard route table
(deny-by-default). Recompute persists proposals into the existing
adaptive calendar suggestions, always writes a visible brand-memory
entry, and audits. No migration was needed.

## Honest limits

Reliable peaks need measured posts from connected accounts; before that,
confidence is low/zero and declared, windows may be empty, and promotion
timing stays a proposal. Conversion-level timing needs pixel/conversion
tracking.
