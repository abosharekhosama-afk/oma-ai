import { runAdsAiTick } from '@oma/db';

/**
 * Ads AI Intelligence periodic recompute (worker tick, every 6h from main).
 *
 * Deterministic only: refreshes promote suggestions, campaign warnings and
 * insights for brands with active campaigns whose insight is stale, and
 * notifies ads.manage holders about new severe warnings. It never spends,
 * resumes, or changes a campaign, and never calls an AI provider unattended
 * (narrative/copy enrichment is human-triggered in the API).
 *
 * Env: ADS_AI_JOB=false disables; ADS_AI_BATCH (1–100, default 50) bounds
 * brands per tick.
 */
export async function runAdsAiJobTick(): Promise<{
  skipped: boolean;
  computed: number;
  failed: number;
  notifications: number;
}> {
  const batchRaw = Number(process.env.ADS_AI_BATCH);
  const limit = Number.isFinite(batchRaw) && batchRaw > 0 ? Math.min(100, batchRaw) : 50;
  return runAdsAiTick({ limit });
}
