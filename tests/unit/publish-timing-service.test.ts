import { describe, expect, it } from 'vitest';
import { matchRequirements } from '@oma/domain';
import {
  PublishTimingService,
  type TimingPrisma,
} from '../../apps/api/src/analytics/publish-timing.service';

type Row = Record<string, unknown>;

function delegate(rows: Row[] = []) {
  return {
    rows,
    async findFirst(args: Row) {
      const where = (args.where ?? {}) as Row;
      return (
        rows.find((r) => Object.entries(where).every(([k, v]) => v === undefined || r[k] === v)) ??
        null
      );
    },
    async findMany(args: Row = {}) {
      const where = (args.where ?? {}) as Row;
      return rows.filter((r) =>
        Object.entries(where).every(([k, v]) => v === undefined || r[k] === v),
      );
    },
    async create(args: Row) {
      const row = { ...(args.data as Row), createdAt: new Date() };
      rows.push(row);
      return row;
    },
    async update(args: Row) {
      return args.data as Row;
    },
    async upsert(args: Row) {
      return args.create as Row;
    },
    async count() {
      return rows.length;
    },
  };
}

function fixture() {
  const posts: Row[] = [
    {
      id: 'draft1', tenantId: 't1', brandId: 'b1', titleAr: 'قهوة الشتاء', titleEn: 'Winter coffee',
      channel: 'instagram', contentType: 'POST', status: 'APPROVED', approvalState: 'APPROVED',
      timezone: 'Asia/Jerusalem', publishedAt: null, scheduledAt: null, plannedAt: null,
      captionAr: 'قهوة الشتاء', createdAt: new Date(), updatedAt: new Date(), archivedAt: null,
    },
  ];
  const snapshots: Row[] = [6, 13, 20].map((day, i) => ({
    id: `s${i}`, tenantId: 't1', brandId: 'b1', contentItemId: null, channel: 'instagram',
    publishedAt: new Date(Date.UTC(2026, 11, day, 17)), capturedAt: new Date(),
    reach: 2000, impressions: 2600, likes: 180, comments: 40, shares: 30,
    source: 'insights_json', excluded: false,
  }));
  const prisma = {
    brandWorkspace: delegate([{ id: 'b1', tenantId: 't1', name: 'Darna' }]),
    contentItem: delegate(posts),
    postMetricSnapshot: delegate(snapshots),
    listeningTrend: delegate([
      { id: 'tr1', tenantId: 't1', brandId: 'b1', status: 'OK', term: 'قهوة الشتاء', changePct: 80 },
    ]),
    contentPrediction: delegate([]),
    adaptiveCalendarSuggestion: delegate([]),
    brandMemoryEntry: delegate([]),
  };
  const audits: Row[] = [];
  const service = new PublishTimingService(prisma as unknown as TimingPrisma, async (input) => {
    audits.push(input as unknown as Row);
  });
  return { service, prisma, audits };
}

describe('publish timing service', () => {
  it('guard route table maps timing routes (deny-by-default lesson)', () => {
    expect(matchRequirements('GET', '/api/v1/brands/b1/publish-timing')).toEqual(['strategy.read']);
    expect(matchRequirements('POST', '/api/v1/brands/b1/publish-timing/recompute')).toEqual([
      'strategy.edit',
    ]);
  });

  it('overview: windows/queue/moments; promotion hidden without ads.manage', async () => {
    const { service } = fixture();
    const editor = await service.overview('t1', 'b1', ['strategy.read', 'strategy.edit']);
    expect(editor.data.windows.length).toBeGreaterThan(0);
    expect(editor.data.queue[0]?.id).toBe('draft1');
    expect(editor.data.moments.length).toBe(1);
    expect(editor.data.promotion).toBeNull();
    expect(editor.data.can_promote).toBe(false);

    const owner = await service.overview('t1', 'b1', ['strategy.read', 'ads.manage']);
    expect(owner.data.promotion).not.toBeNull();
    expect(owner.data.promotion?.autoSpend).toBe(false);
  });

  it('recompute always writes a visible brand-memory entry + audit', async () => {
    const { service, prisma, audits } = fixture();
    const result = await service.recompute('t1', 'u1', 'b1', ['strategy.edit', 'ads.manage']);
    expect(result.data.memory_entry_id).toBeTruthy();
    expect(prisma.brandMemoryEntry.rows.length).toBe(1);
    expect(String(prisma.brandMemoryEntry.rows[0]!.titleAr)).toContain('التوقيت');
    expect(audits).toHaveLength(1);
  });

  it('tenant isolation: other tenant brand is not found', async () => {
    const { service } = fixture();
    await expect(service.overview('other-tenant', 'b1', ['strategy.read'])).rejects.toThrow();
  });
});
