import { describe, expect, it } from 'vitest';
import {
  AdaptiveStrategyService,
  type AdaptivePrisma,
} from '../../apps/api/src/strategy/adaptive-strategy.service';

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
        Object.entries(where).every(([k, v]) => {
          if (v && typeof v === 'object' && 'in' in (v as Row)) {
            return ((v as Row).in as unknown[]).includes(r[k]);
          }
          if (v === null) return r[k] === null || r[k] === undefined;
          return v === undefined || r[k] === v;
        }),
      );
    },
    async create(args: Row) {
      const row = { ...(args.data as Row), createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    },
    async update(args: Row) {
      const where = args.where as Row;
      const row = rows.find((r) => r.id === where.id)!;
      Object.assign(row, args.data as Row);
      return row;
    },
    async upsert(args: Row) {
      const where = (args.where as Row).tenantId_contentItemId as Row;
      const existing = rows.find(
        (r) => r.tenantId === where.tenantId && r.contentItemId === where.contentItemId,
      );
      if (existing) {
        Object.assign(existing, args.update as Row);
        return existing;
      }
      const row = { ...(args.create as Row), createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    },
    async count() {
      return rows.length;
    },
  };
}

function fakePrisma(overrides: Partial<Record<keyof AdaptivePrisma, Row[]>> = {}) {
  const base: Record<string, ReturnType<typeof delegate>> = {};
  const names: Array<keyof AdaptivePrisma> = [
    'brandWorkspace',
    'contentItem',
    'postMetricSnapshot',
    'adCampaign',
    'adMetricDaily',
    'adAiSuggestion',
    'listeningTrend',
    'brandProduct',
    'strategy',
    'contentGenome',
    'adaptiveStrategyProposal',
    'brandMemoryEntry',
    'contentPrediction',
    'adaptiveCalendarSuggestion',
  ];
  for (const name of names) base[name] = delegate(overrides[name] ?? []);
  return base as unknown as AdaptivePrisma & Record<string, ReturnType<typeof delegate>>;
}

const audit = async () => undefined;

function seedBrand() {
  return fakePrisma({
    brandWorkspace: [{ id: 'brand1', tenantId: 't1', name: 'Darna' }],
    contentItem: [
      {
        id: 'post1',
        tenantId: 't1',
        brandId: 'brand1',
        titleAr: 'قهوة',
        captionAr: 'هل جرّبت؟ تسوق الآن',
        contentType: 'REEL',
        channel: 'instagram',
        pillarKey: 'products',
        status: 'PUBLISHED',
        mediaAssetIds: ['a'],
        publishedAt: new Date('2026-12-01T18:00:00Z'),
        createdAt: new Date(),
        updatedAt: new Date(),
        archivedAt: null,
      },
    ],
    postMetricSnapshot: [
      {
        id: 'snap1',
        tenantId: 't1',
        brandId: 'brand1',
        contentItemId: 'post1',
        reach: 5000,
        impressions: 6000,
        likes: 300,
        comments: 40,
        shares: 60,
        source: 'insights_json',
        excluded: false,
        capturedAt: new Date(),
      },
    ],
    strategy: [
      { id: 'strat1', tenantId: 't1', brandId: 'brand1', status: 'ACTIVE', updatedAt: new Date() },
    ],
  });
}

describe('adaptive strategy service', () => {
  it('tenant isolation: another tenant brand resolves to not-found', async () => {
    const service = new AdaptiveStrategyService(seedBrand(), audit);
    await expect(
      service.overview('other-tenant', 'brand1', ['strategy.read']),
    ).rejects.toMatchObject({
      status: 404,
    });
  });

  it('recompute persists genome + proposal and never publishes/spends', async () => {
    const prisma = seedBrand();
    const service = new AdaptiveStrategyService(prisma, audit);
    const result = await service.recompute('t1', 'user1', 'brand1');
    expect(result.data.real_observations).toBe(1);
    expect(prisma.contentGenome.rows).toHaveLength(1);
    expect(prisma.adaptiveStrategyProposal.rows).toHaveLength(1);
    expect(prisma.adaptiveStrategyProposal.rows[0]?.status).toBe('proposed');
    // No campaign/post mutation happened.
    expect(prisma.adCampaign.rows).toHaveLength(0);
    expect(prisma.contentItem.rows[0]?.status).toBe('PUBLISHED');
  });

  it('approver without strategy.approve cannot decide; approver can with confirm', async () => {
    const prisma = seedBrand();
    const service = new AdaptiveStrategyService(prisma, audit);
    const { data } = await service.recompute('t1', 'user1', 'brand1');
    const proposalId = String(data.proposal.id);
    await expect(
      service.decideProposal(
        't1',
        'editor',
        'brand1',
        proposalId,
        { decision: 'approved', confirm: true },
        ['strategy.read', 'content.create'],
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.decideProposal('t1', 'approver', 'brand1', proposalId, { decision: 'approved' }, [
        'strategy.approve',
      ]),
    ).rejects.toMatchObject({ status: 403 });
    const decided = await service.decideProposal(
      't1',
      'approver',
      'brand1',
      proposalId,
      { decision: 'approved', confirm: true },
      ['strategy.approve'],
    );
    expect(decided.data.status).toBe('approved');
    expect(prisma.brandMemoryEntry.rows.some((r) => r.kind === 'decision')).toBe(true);
  });

  it('promotion suggestion hidden without ads.manage and undecidable by approver/editor', async () => {
    const prisma = seedBrand();
    prisma.adaptiveCalendarSuggestion.rows.push({
      id: 'sug1',
      tenantId: 't1',
      brandId: 'brand1',
      kind: 'promote_breakout',
      status: 'proposed',
      titleEn: 'Promote',
      titleAr: 'روّج',
      evidenceJson: '{}',
      contentItemId: 'post1',
      requiresAdsManage: true,
      createdAt: new Date(),
    });
    const service = new AdaptiveStrategyService(prisma, audit);
    const asEditor = await service.overview('t1', 'brand1', ['strategy.read', 'content.create']);
    expect(asEditor.data.suggestions).toHaveLength(0);
    expect(asEditor.data.can_promote).toBe(false);
    const asAds = await service.overview('t1', 'brand1', ['strategy.read', 'ads.manage']);
    expect(asAds.data.suggestions).toHaveLength(1);
    await expect(
      service.decideSuggestion(
        't1',
        'approver',
        'brand1',
        'sug1',
        { decision: 'accepted', confirm: true },
        ['strategy.approve', 'strategy.edit'],
      ),
    ).rejects.toMatchObject({ status: 403 });
    const accepted = await service.decideSuggestion(
      't1',
      'ads-user',
      'brand1',
      'sug1',
      { decision: 'accepted', confirm: true },
      ['strategy.edit', 'ads.manage'],
    );
    expect(accepted.data.status).toBe('accepted');
    expect(accepted.data.next_step).toBe('create_promotion_in_ads');
    // Accepting intent created no campaign and spent nothing.
    expect(prisma.adCampaign.rows).toHaveLength(0);
  });

  it('predict persists a labelled prediction for calibration', async () => {
    const prisma = seedBrand();
    const service = new AdaptiveStrategyService(prisma, audit);
    const result = await service.predict('t1', 'user1', 'brand1', 'post1');
    expect(result.data.score).toBeGreaterThan(0);
    expect(result.data.genome.armKey).toContain('products|');
    expect(prisma.contentPrediction.rows).toHaveLength(1);
    await expect(service.predict('t1', 'user1', 'brand1', 'missing')).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.predict('other', 'user1', 'brand1', 'post1')).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('adaptive proposal dedupe (live defect 2026-12-23)', () => {
  it('recompute twice with no material change keeps one proposal', async () => {
    const prisma = seedBrand();
    const service = new AdaptiveStrategyService(prisma, audit);
    const first = await service.recompute('t1', 'user1', 'brand1');
    const second = await service.recompute('t1', 'user1', 'brand1');
    expect(first.data.proposal_state).toBe('created');
    expect(second.data.proposal_state).toBe('duplicate_refreshed');
    expect(second.data.proposal.id).toBe(first.data.proposal.id);
    expect(prisma.adaptiveStrategyProposal.rows).toHaveLength(1);
    const memory = prisma.brandMemoryEntry.rows.at(-1);
    expect(String(memory?.detailAr)).toContain('لم يُنشأ من جديد');
  });

  it('material evidence change creates a new proposal', async () => {
    const prisma = seedBrand();
    const service = new AdaptiveStrategyService(prisma, audit);
    await service.recompute('t1', 'user1', 'brand1');
    // Material change: many more planned-but-unpublished posts (cadence gap).
    for (let i = 0; i < 6; i += 1) {
      prisma.contentItem.rows.push({
        id: `draft${i}`,
        tenantId: 't1',
        brandId: 'brand1',
        titleAr: 'مسودة',
        captionAr: 'نص',
        contentType: 'POST',
        channel: 'facebook',
        status: 'DRAFT',
        createdAt: new Date(),
        updatedAt: new Date(),
        archivedAt: null,
      });
    }
    const second = await service.recompute('t1', 'user1', 'brand1');
    expect(second.data.proposal_state).toBe('created');
    expect(prisma.adaptiveStrategyProposal.rows).toHaveLength(2);
  });

  it('rejected identical proposal is not resurrected without material change', async () => {
    const prisma = seedBrand();
    const service = new AdaptiveStrategyService(prisma, audit);
    const { data } = await service.recompute('t1', 'user1', 'brand1');
    await service.decideProposal(
      't1',
      'approver',
      'brand1',
      String(data.proposal.id),
      { decision: 'rejected', confirm: true },
      ['strategy.approve'],
    );
    const again = await service.recompute('t1', 'user1', 'brand1');
    expect(again.data.proposal_state).toBe('suppressed_rejected');
    expect(prisma.adaptiveStrategyProposal.rows).toHaveLength(1);
    expect(prisma.adaptiveStrategyProposal.rows[0]?.status).toBe('rejected');
  });

  it('overview collapses pre-existing identical pending duplicates to newest, keeps history', async () => {
    const prisma = seedBrand();
    const service = new AdaptiveStrategyService(prisma, audit);
    await service.recompute('t1', 'user1', 'brand1');
    const original = prisma.adaptiveStrategyProposal.rows[0]!;
    prisma.adaptiveStrategyProposal.rows.push({
      ...original,
      id: 'twin-newer',
      createdAt: new Date(Date.now() + 60_000),
    });
    prisma.adaptiveStrategyProposal.rows.push({
      ...original,
      id: 'decided-history',
      status: 'approved',
      createdAt: new Date(Date.now() - 60_000),
    });
    const view = await service.overview('t1', 'brand1', ['strategy.read']);
    const ids = view.data.proposals.map((p) => p.id);
    expect(ids).toContain('twin-newer');
    expect(ids).not.toContain(original.id);
    expect(ids).toContain('decided-history');
    // Nothing deleted.
    expect(prisma.adaptiveStrategyProposal.rows).toHaveLength(3);
    // Tenant isolation still holds for the deduped view.
    await expect(service.overview('other', 'brand1', ['strategy.read'])).rejects.toMatchObject({
      status: 404,
    });
  });
});
