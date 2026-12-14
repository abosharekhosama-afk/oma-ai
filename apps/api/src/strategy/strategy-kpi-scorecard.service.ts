import { getPrisma, tenantWhere } from '@oma/db';
import {
  DomainError,
  KPI_DYNAMIC_DEFAULTS,
  KPI_METRIC_UNITS,
  defaultKpiTarget,
  isKpiTargetMode,
  isMeasurableKpiMetric,
  kpiProgress,
  kpiWindow,
  measureKpi,
  normalizePlanChannel,
  parseKpiUpliftPct,
  previousKpiWindows,
  resolveKpiTarget,
  type KpiMetricSample,
} from '@oma/domain';
import type { AuditService } from '../audit/audit.service';
import { readStrategyPlan } from './strategy-plan.service';

/**
 * DEC-029 4.5: KPI scorecard. Measurable KPIs are computed from the brand's own
 * content and post metric snapshots; everything else is a manual KPI and shows
 * the last recorded value (with who/when), or "not recorded".
 */
export class StrategyKpiScorecardService {
  constructor(private readonly audit: AuditService) {}

  private async requireVersion(
    tenantId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
  ) {
    const version = await getPrisma().strategyVersion.findFirst({
      where: tenantWhere(tenantId, { id: versionId, brandId, strategyId }),
    });
    if (!version) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    return version;
  }

  async scorecard(
    tenantId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
    now: Date = new Date(),
  ) {
    const version = await this.requireVersion(tenantId, brandId, strategyId, versionId);
    const kpis = await getPrisma().strategyKpi.findMany({
      where: tenantWhere(tenantId, { strategyVersionId: versionId, brandId }),
      orderBy: { name: 'asc' },
    });
    const rows = [];
    // Phase 4: dynamic targets. Plan cadence feeds the new-brand default for posts_published.
    const upliftPct = parseKpiUpliftPct(process.env.STRATEGY_KPI_UPLIFT_PCT);
    const needsPlan = kpis.some((k) => k.metric === 'posts_published');
    const cadence = needsPlan
      ? await readStrategyPlan(getPrisma(), versionId)
          .then((p) => p.organic.cadence ?? [])
          .catch(() => [])
      : [];
    for (const kpi of kpis) {
      const window = kpiWindow(kpi.period, now, version.approvedAt);
      const target = kpi.targetNumber;
      if (!isMeasurableKpiMetric(kpi.metric)) {
        rows.push({
          id: kpi.id,
          name: kpi.name,
          metric: null,
          source: 'manual' as const,
          period: kpi.period,
          scope: kpi.scope,
          target_value: kpi.targetValue,
          target_number: target,
          static_target: target,
          target_mode: 'FIXED' as string,
          target_source: (target != null ? 'fixed' : 'none') as string,
          baseline: null as number | null,
          history_windows: 0,
          uplift_pct: null as number | null,
          unit: kpi.unit,
          actual: kpi.manualValue,
          recorded_at: kpi.manualValueAt?.toISOString() ?? null,
          recorded_by: kpi.manualBy,
          note: kpi.manualNote,
          window: null,
          ...kpiProgress(kpi.manualValue, target, { manual: true }),
        });
        continue;
      }
      const contentWhere = {
        brandId,
        ...(kpi.scope === 'BRAND' ? {} : { strategyVersionId: versionId }),
        ...(kpi.pillarKey ? { pillarKey: kpi.pillarKey } : {}),
        ...(kpi.channel ? { channel: { equals: kpi.channel, mode: 'insensitive' as const } } : {}),
      };
      const history = previousKpiWindows(window, KPI_DYNAMIC_DEFAULTS.historyWindows);
      const histFrom = history[history.length - 1]?.from ?? window.from;
      const allPosts = await getPrisma().contentItem.findMany({
        where: tenantWhere(tenantId, {
          ...contentWhere,
          archivedAt: null,
          OR: [
            { publishedAt: { gte: histFrom, lte: window.to } },
            { plannedAt: { gte: histFrom, lte: window.to } },
          ],
        }),
        select: { id: true, plannedAt: true, publishedAt: true },
      });
      const inWin = (d: Date | null, w: { from: Date; to: Date }) =>
        !!d && d >= w.from && d <= w.to;
      const posts = allPosts.filter(
        (p) => inWin(p.publishedAt, window) || inWin(p.plannedAt, window),
      );
      let allMetrics: Array<KpiMetricSample & { publishedAt: Date | null }> = [];
      if (!['posts_published', 'publish_rate'].includes(kpi.metric)) {
        const scoped = kpi.scope !== 'BRAND' || kpi.pillarKey || kpi.channel;
        const ids = scoped
          ? (
              await getPrisma().contentItem.findMany({
                where: tenantWhere(tenantId, contentWhere),
                select: { id: true },
              })
            ).map((c) => c.id)
          : null;
        allMetrics = await getPrisma().postMetricSnapshot.findMany({
          where: tenantWhere(tenantId, {
            brandId,
            excluded: false,
            publishedAt: { gte: histFrom, lte: window.to },
            ...(ids ? { contentItemId: { in: ids } } : {}),
          }),
          select: {
            impressions: true,
            reach: true,
            likes: true,
            comments: true,
            shares: true,
            views: true,
            engagementRate: true,
            publishedAt: true,
          },
        });
      }
      const metrics = allMetrics.filter((m) => inWin(m.publishedAt, window));
      const actual = measureKpi(kpi.metric, window, posts, metrics);
      const metric = kpi.metric;
      const historyValues = history.map((w) =>
        measureKpi(
          metric,
          w,
          allPosts.filter((p) => inWin(p.publishedAt, w) || inWin(p.plannedAt, w)),
          allMetrics.filter((m) => inWin(m.publishedAt, w)),
        ),
      );
      const postsPerWeek = cadence
        .filter(
          (c) =>
            !kpi.channel || normalizePlanChannel(c.channel) === normalizePlanChannel(kpi.channel),
        )
        .reduce((s, c) => s + (c.posts_per_week > 0 ? c.posts_per_week : 0), 0);
      const resolved = resolveKpiTarget({
        metric,
        mode: kpi.targetMode,
        staticTarget: target,
        // A brand with no posts at all in a window has no baseline there (not a zero baseline).
        history: historyValues.map((v) => (v === 0 && metric !== 'posts_published' ? null : v)),
        fallback: defaultKpiTarget(metric, { postsPerWeek, days: window.days }),
        upliftPct,
      });
      rows.push({
        id: kpi.id,
        name: kpi.name,
        metric: kpi.metric,
        source: 'measured' as const,
        period: kpi.period,
        scope: kpi.scope,
        target_value: kpi.targetValue,
        target_number: resolved.target,
        static_target: target,
        target_mode: kpi.targetMode,
        target_source: resolved.source as string,
        baseline: resolved.baseline,
        history_windows: resolved.history_windows,
        uplift_pct: resolved.uplift_pct,
        unit: kpi.unit ?? KPI_METRIC_UNITS[kpi.metric],
        actual,
        recorded_at: now.toISOString(),
        recorded_by: null,
        note: null,
        sample_size: ['posts_published', 'publish_rate'].includes(kpi.metric)
          ? posts.length
          : metrics.length,
        window: { from: window.from.toISOString(), to: window.to.toISOString() },
        ...kpiProgress(actual, resolved.target),
      });
    }
    return {
      data: {
        version_id: versionId,
        version_status: version.status,
        generated_at: now.toISOString(),
        kpis: rows,
        summary: {
          total: rows.length,
          measured: rows.filter((r) => r.source === 'measured').length,
          manual: rows.filter((r) => r.source === 'manual').length,
          on_track: rows.filter((r) => r.status === 'on_track').length,
          at_risk: rows.filter((r) => r.status === 'at_risk').length,
          behind: rows.filter((r) => r.status === 'behind').length,
        },
      },
    };
  }

  /**
   * Phase 4: AUTO (dynamic target from history, default) or FIXED (pin the typed target).
   * Allowed on approved versions: it changes how results are judged, not the plan itself.
   */
  async setTargetMode(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
    kpiId: string,
    input: { mode?: unknown },
  ) {
    await this.requireVersion(tenantId, brandId, strategyId, versionId);
    if (!isKpiTargetMode(input.mode)) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'mode must be AUTO or FIXED',
        400,
        'errors.validation',
        [{ field: 'mode', code: 'INVALID_ENUM' }],
      );
    }
    const kpi = await getPrisma().strategyKpi.findFirst({
      where: tenantWhere(tenantId, { id: kpiId, strategyVersionId: versionId, brandId }),
    });
    if (!kpi) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    if (kpi.targetMode !== input.mode) {
      await getPrisma().strategyKpi.update({
        where: { id: kpi.id },
        data: { targetMode: input.mode },
      });
      await this.audit.write({
        actorUserId,
        tenantId,
        action: 'strategy.kpi.target_mode_changed',
        targetType: 'StrategyKpi',
        targetId: kpi.id,
        beforeRef: kpi.targetMode,
        afterRef: input.mode,
      });
    }
    return { data: { id: kpi.id, target_mode: input.mode } };
  }

  /** Record the actual value of a manual KPI. Allowed on approved versions (it is a result, not a plan edit). */
  async recordManual(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
    kpiId: string,
    input: { value?: unknown; note?: unknown },
  ) {
    await this.requireVersion(tenantId, brandId, strategyId, versionId);
    const kpi = await getPrisma().strategyKpi.findFirst({
      where: tenantWhere(tenantId, { id: kpiId, strategyVersionId: versionId, brandId }),
    });
    if (!kpi) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    if (isMeasurableKpiMetric(kpi.metric)) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Measured KPIs are computed from data and cannot be set manually',
        409,
        'errors.conflict_state',
        [{ code: 'KPI_MEASURED' }],
      );
    }
    const value = typeof input.value === 'number' ? input.value : Number(input.value);
    if (input.value === null || input.value === '' || !Number.isFinite(value)) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'value must be a number',
        400,
        'errors.validation',
        [{ field: 'value', code: 'INVALID_NUMBER' }],
      );
    }
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) || null : null;
    const before = { value: kpi.manualValue, note: kpi.manualNote };
    const at = new Date();
    await getPrisma().strategyKpi.update({
      where: { id: kpi.id },
      data: { manualValue: value, manualNote: note, manualValueAt: at, manualBy: actorUserId },
    });
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'strategy.kpi.manual_recorded',
      targetType: 'StrategyKpi',
      targetId: kpi.id,
      beforeRef: JSON.stringify(before),
      afterRef: JSON.stringify({ value, note, versionId }),
    });
    return { data: { id: kpi.id, actual: value, note, recorded_at: at.toISOString() } };
  }
}
