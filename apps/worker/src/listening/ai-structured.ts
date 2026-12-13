import { createHash } from 'node:crypto';
import {
  checkBrandAiBudget,
  failAiRun,
  reserveAiRun,
  settleAiRun,
  tenantAllowsAiAssist,
  type AiRunFailureStage,
} from '@oma/db';
import {
  aiBudgetLimitsFromEnv,
  computeCostUsd,
  defaultAiModels,
  estimateReserveUsd,
  isAiLiveEnabled,
  newId,
  parsePriceTable,
} from '@oma/domain';
import { configuredAiProvider, createAiAdapterFromEnv, type ListeningPrompt } from '@oma/ai';

/** Listening AI is live-only: no test adapter, so nothing runs (and nothing is billed) when AI is off. */
export function listeningAiAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return isAiLiveEnabled(env);
}

export type ListeningAiFailure =
  | 'NOT_CONFIGURED'
  | 'PLAN_FEATURE_REQUIRED'
  | 'BUDGET_EXCEEDED'
  /** The brand's weekly AI budget leaves no room for background work. */
  | 'BRAND_BUDGET_EXCEEDED'
  | 'PROVIDER_ERROR'
  | 'SCHEMA_INVALID';

export type ListeningAiResult<T> =
  { ok: true; value: T; runId: string } | { ok: false; reason: ListeningAiFailure };

export type ListeningAiDeps = {
  available: () => boolean;
  allowsAiAssist: (tenantId: string) => Promise<boolean>;
  /** Weekly per-brand budget gate for background work (default: the AI run ledger meter). */
  brandBudgetAllows?: (tenantId: string, brandId: string) => Promise<boolean>;
  /** Runs the model; returns the raw structured output or a failure code. */
  complete: (input: {
    prompt: ListeningPrompt;
    schema: Record<string, unknown>;
    validate: (raw: unknown) => { ok: true; value: unknown } | { ok: false; issues: string[] };
  }) => Promise<
    | {
        ok: true;
        output: unknown;
        model: string;
        inputTokens: number;
        outputTokens: number;
        attempts: number;
      }
    | {
        ok: false;
        code: string;
        stage: AiRunFailureStage;
        model?: string;
        inputTokens?: number;
        outputTokens?: number;
        attempts?: number;
      }
  >;
};

const defaultDeps: ListeningAiDeps = {
  available: () => listeningAiAvailable(),
  allowsAiAssist: (tenantId) => tenantAllowsAiAssist(tenantId),
  complete: async ({ prompt, schema, validate }) => {
    const adapter = createAiAdapterFromEnv(process.env, { timeoutMs: 45_000, maxRetries: 1 });
    const result = await adapter.completeStructured({
      useCase: prompt.useCase,
      payload: { promptId: prompt.promptId },
      systemPrompt: prompt.system,
      userPrompt: prompt.user,
      schema,
      validate: (raw) => {
        const checked = validate(raw);
        return checked.ok
          ? { ok: true as const, value: checked.value }
          : { ok: false as const, issues: checked.issues };
      },
    });
    if (!result.ok) {
      return {
        ok: false,
        code: result.code,
        stage:
          result.stage === 'parse' ? 'parse' : result.stage === 'schema' ? 'schema' : 'provider',
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        attempts: result.attempts,
      };
    }
    return {
      ok: true,
      output: result.output,
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      attempts: result.attempts,
    };
  },
};

/**
 * One structured model call recorded in the AI run ledger (budget reserved before the call,
 * settled or failed after), for background listening work: sentiment batches and cluster labels.
 * Skips gracefully (no throw) when AI is not configured, the plan lacks AI assist, or the
 * tenant budget is exhausted.
 */
export async function runListeningAi<T>(
  input: {
    tenantId: string;
    brandId: string;
    sourceEntityType: 'listening_sentiment' | 'listening_clusters' | 'content_hook';
    sourceEntityId: string;
    prompt: ListeningPrompt;
    schema: Record<string, unknown>;
    parse: (raw: unknown) => { ok: true; value: T } | { ok: false; issues: string[] };
    maxOutputTokens?: number;
  },
  deps: ListeningAiDeps = defaultDeps,
): Promise<ListeningAiResult<T>> {
  if (!deps.available()) return { ok: false, reason: 'NOT_CONFIGURED' };
  if (!(await deps.allowsAiAssist(input.tenantId))) {
    return { ok: false, reason: 'PLAN_FEATURE_REQUIRED' };
  }
  // Background (non-essential) AI stops before user-initiated generation does.
  const brandAllowed = await (
    deps.brandBudgetAllows ??
    (async (t: string, b: string) => (await checkBrandAiBudget(t, b, 'background')).decision.ok)
  )(input.tenantId, input.brandId);
  if (!brandAllowed) return { ok: false, reason: 'BRAND_BUDGET_EXCEEDED' };
  const limits = aiBudgetLimitsFromEnv();
  const maxOutputTokens = limits.maxOutputTokens ?? input.maxOutputTokens ?? 900;
  const models = defaultAiModels();
  const priceTable = parsePriceTable(process.env.AI_MODEL_PRICES_JSON);
  const plannedModel = models.defaultModel;
  const reserveUsd = estimateReserveUsd({
    model: plannedModel,
    estimatedInputTokens: input.prompt.estimatedTokens,
    maxOutputTokens,
    table: priceTable,
  });
  const inputHash = createHash('sha256')
    .update(input.prompt.system)
    .update('\n---\n')
    .update(input.prompt.user)
    .digest('hex');
  const runId = newId();
  const provider = configuredAiProvider();
  const reservation = await reserveAiRun({
    tenantId: input.tenantId,
    runId,
    reuse: false,
    reserveUsd,
    limits,
    estimatedInputTokens: input.prompt.estimatedTokens,
    maxOutputTokens,
    data: {
      actorUserId: 'system:listening',
      useCase: input.prompt.useCase,
      provider,
      model: plannedModel,
      promptVersion: input.prompt.promptVersion,
      promptId: input.prompt.promptId,
      schemaVersion: '1',
      contractId: input.prompt.promptId,
      brandId: input.brandId,
      metadataJson: JSON.stringify({ brandId: input.brandId, background: true }),
      sourceEntityType: input.sourceEntityType,
      sourceEntityId: input.sourceEntityId,
      sourceVersion: input.prompt.promptVersion,
      idempotencyKey: 'listening:' + runId,
      inputHash,
      inputTokens: input.prompt.estimatedTokens,
      outputTokens: 0,
      estimatedCost: String(reserveUsd),
      latencyMs: null,
      attemptCount: 1,
    },
  });
  if (!reservation.ok) return { ok: false, reason: 'BUDGET_EXCEEDED' };

  const started = Date.now();
  const failRun = async (
    code: string,
    stage: AiRunFailureStage,
    usage: { model?: string; inputTokens?: number; outputTokens?: number; attempts?: number } = {},
  ) => {
    const model = usage.model ?? plannedModel;
    await failAiRun(runId, {
      status:
        code === 'SCHEMA_INVALID' ? 'SCHEMA_INVALID' : code === 'REFUSAL' ? 'REFUSED' : 'FAILED',
      errorCode: code,
      failureStage: stage,
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: computeCostUsd(model, usage.inputTokens ?? 0, usage.outputTokens ?? 0, priceTable),
      latencyMs: Date.now() - started,
      attemptCount: usage.attempts ?? 1,
    }).catch(() => undefined);
  };

  const done = await deps
    .complete({
      prompt: input.prompt,
      schema: input.schema,
      validate: (raw) => input.parse(raw),
    })
    .catch(() => null);
  if (!done) {
    await failRun('PROVIDER_ERROR', 'provider');
    return { ok: false, reason: 'PROVIDER_ERROR' };
  }
  if (!done.ok) {
    await failRun(done.code, done.stage, done);
    return {
      ok: false,
      reason: done.code === 'SCHEMA_INVALID' ? 'SCHEMA_INVALID' : 'PROVIDER_ERROR',
    };
  }
  const checked = input.parse(done.output);
  if (!checked.ok) {
    await failRun('SCHEMA_INVALID', 'schema', done);
    return { ok: false, reason: 'SCHEMA_INVALID' };
  }
  const costUsd = computeCostUsd(done.model, done.inputTokens, done.outputTokens, priceTable);
  const proposalJson = JSON.stringify(done.output);
  await settleAiRun(runId, {
    model: done.model,
    provider,
    inputTokens: done.inputTokens,
    outputTokens: done.outputTokens,
    costUsd,
    latencyMs: Date.now() - started,
    attemptCount: done.attempts,
    proposalJson,
    outputHash: createHash('sha256').update(proposalJson).digest('hex'),
  }).catch(() => undefined);
  return { ok: true, value: checked.value, runId };
}
