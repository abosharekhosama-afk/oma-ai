import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchRequirements } from '@oma/domain';
import {
  SchedulerService,
  hashAgentSecret,
  type SchedulerPrisma,
} from '../../apps/api/src/scheduler/scheduler.service';

type Row = Record<string, unknown>;

function delegate(rows: Row[] = []) {
  return {
    rows,
    async findFirst(args: Row) {
      const where = (args.where ?? {}) as Row;
      return rows.find((r) => matches(r, where)) ?? null;
    },
    async findMany(args: Row = {}) {
      const where = (args.where ?? {}) as Row;
      return rows.filter((r) => matches(r, where));
    },
    async create(args: Row) {
      const row = { ...(args.data as Row), createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    },
    async update(args: Row) {
      const where = (args.where ?? {}) as Row;
      const row = rows.find((r) => matches(r, where));
      if (row) Object.assign(row, args.data as Row);
      return row ?? (args.data as Row);
    },
    async delete(args: Row) {
      const where = (args.where ?? {}) as Row;
      const i = rows.findIndex((r) => matches(r, where));
      return i >= 0 ? rows.splice(i, 1)[0]! : {};
    },
    async count() {
      return rows.length;
    },
  };
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const cond = v as Row;
      if ('gte' in cond) return new Date(row[k] as string) >= new Date(cond.gte as string);
      return true;
    }
    return row[k] === v;
  });
}

const future = (days: number) => new Date(Date.now() + days * 86_400_000);

function fixture(opts: { negativeWave?: boolean } = {}) {
  const posts: Row[] = [
    {
      id: 'approved1',
      tenantId: 't1',
      brandId: 'b1',
      titleAr: 'قهوة',
      titleEn: 'Coffee',
      captionAr: 'قهوة الشتاء #قهوة #شتاء',
      captionEn: 'Winter coffee #coffee',
      channel: 'instagram',
      contentType: 'REEL',
      status: 'APPROVED',
      approvalState: 'APPROVED',
      timezone: 'Asia/Jerusalem',
      publishedAt: null,
      scheduledAt: null,
      plannedAt: null,
      labels: [],
      archivedAt: null,
      updatedAt: new Date(),
    },
    {
      id: 'draft1',
      tenantId: 't1',
      brandId: 'b1',
      titleAr: 'مسودة',
      titleEn: 'Draft',
      captionAr: 'نص',
      captionEn: 'Text',
      channel: 'instagram',
      contentType: 'POST',
      status: 'DRAFT',
      approvalState: 'NOT_REQUESTED',
      timezone: 'Asia/Jerusalem',
      publishedAt: null,
      scheduledAt: null,
      plannedAt: null,
      labels: [],
      archivedAt: null,
      updatedAt: new Date(),
    },
    {
      id: 'scheduled1',
      tenantId: 't1',
      brandId: 'b1',
      titleAr: 'مجدول',
      titleEn: 'Scheduled',
      captionAr: 'عرض 30% اليوم #قهوة #شتاء',
      captionEn: 'Offer 30% today',
      channel: 'instagram',
      contentType: 'REEL',
      status: 'SCHEDULED',
      approvalState: 'APPROVED',
      timezone: 'Asia/Jerusalem',
      publishedAt: null,
      scheduledAt: future(3),
      plannedAt: future(3),
      labels: [],
      archivedAt: null,
      updatedAt: new Date(),
    },
    {
      id: 'winner1',
      tenantId: 't1',
      brandId: 'b1',
      titleAr: 'فائز',
      titleEn: 'Winner',
      captionAr: 'خصم 30% #قهوة #شتاء',
      captionEn: '30% off #coffee',
      channel: 'instagram',
      contentType: 'REEL',
      status: 'PUBLISHED_SAMPLE',
      approvalState: 'APPROVED',
      timezone: 'Asia/Jerusalem',
      publishedAt: new Date(Date.now() - 40 * 86_400_000),
      scheduledAt: null,
      plannedAt: null,
      labels: [],
      archivedAt: null,
      updatedAt: new Date(),
    },
  ];
  const snapshots: Row[] = [40, 33, 26, 19, 12, 5].map((daysAgo, i) => ({
    id: `s${i}`,
    tenantId: 't1',
    brandId: 'b1',
    contentItemId: i === 0 ? 'winner1' : null,
    channel: 'instagram',
    contentType: 'REEL',
    publishedAt: new Date(Date.now() - daysAgo * 86_400_000),
    capturedAt: new Date(),
    reach: 5000,
    impressions: 6000,
    likes: 500,
    comments: 80,
    shares: 60,
    source: 'insights_json',
    excluded: false,
  }));
  const hits: Row[] = opts.negativeWave
    ? Array.from({ length: 10 }, (_, i) => ({
        id: `h${i}`,
        tenantId: 't1',
        ruleId: 'rule1',
        sentiment: i < 8 ? 'NEGATIVE' : 'POSITIVE',
        capturedAt: new Date(),
      }))
    : [];
  const prisma = {
    brandWorkspace: delegate([{ id: 'b1', tenantId: 't1', name: 'Darna' }]),
    contentItem: delegate(posts),
    contentTemplate: delegate(),
    postMetricSnapshot: delegate(snapshots),
    contentPrediction: delegate([
      {
        id: 'p1',
        tenantId: 't1',
        brandId: 'b1',
        score: 80,
        actualReward: 0.75,
        simulatedBasis: false,
      },
    ]),
    listeningRule: delegate([{ id: 'rule1', tenantId: 't1', brandId: 'b1' }]),
    listeningHit: delegate(hits),
    listeningTrend: delegate([]),
    brandPostingSlot: delegate(),
    evergreenItem: delegate(),
    hashtagGroup: delegate(),
    schedulerProposal: delegate(),
    agentApiKey: delegate(),
  };
  const audits: Row[] = [];
  const service = new SchedulerService(prisma as unknown as SchedulerPrisma, async (input) => {
    audits.push(input as unknown as Row);
  });
  return { service, prisma, posts, audits };
}

describe('scheduler overview + tenant isolation', () => {
  it('returns calendar/forecast/board and hides other tenants', async () => {
    const { service } = fixture();
    const res = await service.overview('t1', 'b1');
    expect(res.data.calendar.week).toHaveLength(7);
    expect(res.data.calendar.month).toHaveLength(28);
    expect(res.data.forecast.days).toHaveLength(7);
    expect(res.data.board.realSamples).toBe(6);
    expect(res.data.simulated).toBe(false);
    await expect(service.overview('t2', 'b1')).rejects.toMatchObject({ status: 404 });
    await expect(service.overview('t1', 'other-brand')).rejects.toMatchObject({ status: 404 });
  });
});

describe('slots + fill', () => {
  it('creates/deletes slots and fills only approved posts on human apply', async () => {
    const { service, posts } = fixture();
    const slot = await service.createSlot('t1', 'u1', 'b1', {
      platform: 'instagram',
      day_of_week: (new Date().getUTCDay() + 2) % 7,
      time_local: '18:00',
    });
    const overview = await service.overview('t1', 'b1');
    expect(overview.data.fill.assignments.map((a) => a.contentId)).toEqual(['approved1']);
    const applied = await service.applyFill('t1', 'u1', 'b1', {
      assignments: [
        ...overview.data.fill.assignments.map((a) => ({
          content_id: a.contentId,
          slot_at: a.slotAt,
        })),
        { content_id: 'draft1', slot_at: future(2).toISOString() },
      ],
    });
    expect(applied.data.applied).toBe(1);
    expect(applied.data.skipped).toContain('draft1');
    expect(posts.find((p) => p.id === 'approved1')!.scheduleState).toBe('SCHEDULED');
    expect(posts.find((p) => p.id === 'draft1')!.scheduledAt).toBeNull();
    await service.deleteSlot('t1', 'u1', 'b1', slot.data.id);
    await expect(service.deleteSlot('t2', 'u1', 'b1', slot.data.id)).rejects.toMatchObject({
      status: 404,
    });
  });
  it('rejects invalid slot input', async () => {
    const { service } = fixture();
    await expect(
      service.createSlot('t1', 'u1', 'b1', {
        platform: 'instagram',
        day_of_week: 9,
        time_local: '18:00',
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.createSlot('t1', 'u1', 'b1', {
        platform: 'instagram',
        day_of_week: 1,
        time_local: '25:00',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('bulk reschedule proposal flow', () => {
  it('proposes, then approval moves the schedule; rejection does not', async () => {
    const { service, posts } = fixture();
    const before = posts.find((p) => p.id === 'scheduled1')!.scheduledAt as Date;
    const proposed = await service.proposeReschedule('t1', 'u1', 'b1', { shift_days: 2 });
    expect(proposed.data.moves).toHaveLength(1);
    // Nothing moved before the human decision.
    expect((posts.find((p) => p.id === 'scheduled1')!.scheduledAt as Date).getTime()).toBe(
      before.getTime(),
    );
    const decided = await service.decideProposal('t1', 'u1', 'b1', proposed.data.proposal_id, {
      decision: 'approve',
    });
    expect(decided.data.applied).toBe(1);
    const after = posts.find((p) => p.id === 'scheduled1')!.scheduledAt as Date;
    expect(after.getTime() - before.getTime()).toBe(2 * 86_400_000);

    const second = await service.proposeReschedule('t1', 'u1', 'b1', { shift_days: 5 });
    await service.decideProposal('t1', 'u1', 'b1', second.data.proposal_id, { decision: 'reject' });
    expect((posts.find((p) => p.id === 'scheduled1')!.scheduledAt as Date).getTime()).toBe(
      after.getTime(),
    );
  });
});

describe('cross-platform copy + templates + hashtags + CSV', () => {
  it('creates adapted drafts, saves template/group, exports CSV', async () => {
    const { service, prisma } = fixture();
    const copy = await service.copyToPlatforms('t1', 'u1', 'b1', {
      content_id: 'scheduled1',
      platforms: ['x', 'facebook'],
    });
    expect(copy.data.drafts).toHaveLength(2);
    const drafts = prisma.contentItem.rows.filter((r) => r.status === 'DRAFT' && r.id !== 'draft1');
    expect(drafts.every((d) => !d.scheduledAt && !d.publishedAt)).toBe(true);
    const tpl = await service.saveTemplate('t1', 'u1', 'b1', {
      name_en: 'Winner',
      name_ar: 'فائز',
      platform: 'instagram',
      caption_ar: 'خصم {number}',
    });
    expect(tpl.data.id).toBeTruthy();
    const group = await service.saveHashtagGroup('t1', 'u1', 'b1', {
      name_en: 'Coffee',
      name_ar: 'قهوة',
      tags: ['#قهوة', '#شتاء'],
      avg_reward: 0.8,
      samples: 3,
    });
    expect(group.data.tags).toHaveLength(2);
    const csv = await service.exportCsv('t1', 'b1', 'ar');
    expect(csv).toContain('توقع وصول');
    await expect(service.exportCsv('t2', 'b1', 'ar')).rejects.toMatchObject({ status: 404 });
  });
});

describe('evergreen recycle', () => {
  it('recycles an eligible winner into a draft and counts repeats', async () => {
    const { service } = fixture();
    const added = await service.addEvergreen('t1', 'u1', 'b1', { content_id: 'winner1' });
    const recycled = await service.recycleEvergreen('t1', 'u1', 'b1', added.data.id);
    expect(recycled.data.repeat_count).toBe(1);
    expect(recycled.data.draft_id).toBeTruthy();
  });
  it('blocks recycling during a negative listening wave', async () => {
    const { service } = fixture({ negativeWave: true });
    const added = await service.addEvergreen('t1', 'u1', 'b1', { content_id: 'winner1' });
    await expect(service.recycleEvergreen('t1', 'u1', 'b1', added.data.id)).rejects.toMatchObject({
      status: 409,
    });
    const overview = await service.overview('t1', 'b1');
    expect(overview.data.negative_wave.negative).toBe(true);
    expect(overview.data.evergreen[0]!.eligibleNow).toBe(false);
  });
});

describe('agent API keys', () => {
  it('shows the secret once, stores only its hash, lists without secrets', async () => {
    const { service, prisma, audits } = fixture();
    const created = await service.createAgentKey('t1', 'u1', {
      name: 'Agent',
      brand_id: 'b1',
      scopes: ['draft.create', 'schedule.propose', 'analytics.read'],
    });
    const secret = created.data.secret;
    expect(secret).toContain(created.data.prefix);
    const stored = prisma.agentApiKey.rows[0]!;
    expect(stored.secretHash).toBe(hashAgentSecret(secret));
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(JSON.stringify(audits)).not.toContain(secret);
    const listed = await service.listAgentKeys('t1');
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect(JSON.stringify(listed)).not.toContain('secretHash');
  });

  it('rejects publish/spend scopes at creation', async () => {
    const { service } = fixture();
    await expect(
      service.createAgentKey('t1', 'u1', { name: 'Bad', scopes: ['content.publish'] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.createAgentKey('t1', 'u1', { name: 'Bad', scopes: ['ads.manage'] }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('agent can draft/propose/read within scope and brand, nothing more', async () => {
    const { service, prisma } = fixture();
    const created = await service.createAgentKey('t1', 'u1', {
      name: 'Agent',
      brand_id: 'b1',
      scopes: ['draft.create', 'schedule.propose'],
    });
    const secret = created.data.secret;
    const draft = await service.agentCreateDraft(secret, 'b1', {
      title_ar: 'مسودة وكيل',
      caption_ar: 'نص',
      platform: 'instagram',
    });
    const row = prisma.contentItem.rows.find((r) => r.id === draft.data.id)!;
    expect(row.status).toBe('DRAFT');
    expect(row.scheduledAt).toBeUndefined();
    const proposal = await service.agentProposeSchedule(secret, 'b1', {
      content_id: 'approved1',
      at: future(2).toISOString(),
    });
    expect(proposal.data.status).toBe('proposed');
    // No analytics scope, wrong brand, and bad secret all fail.
    await expect(service.agentAnalytics(secret, 'b1')).rejects.toMatchObject({ status: 403 });
    await expect(
      service.agentCreateDraft(secret, 'other-brand', { title_ar: 'x' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.agentCreateDraft('oma_deadbeef.wrong', 'b1', { title_ar: 'x' }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('revoked and expired keys stop working', async () => {
    const { service } = fixture();
    const created = await service.createAgentKey('t1', 'u1', {
      name: 'Agent',
      scopes: ['analytics.read'],
    });
    const ok = await service.agentAnalytics(created.data.secret, 'b1');
    expect(ok.data.brand_id).toBe('b1');
    await service.revokeAgentKey('t1', 'u1', created.data.id);
    await expect(service.agentAnalytics(created.data.secret, 'b1')).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      service.createAgentKey('t1', 'u1', {
        name: 'Expired',
        scopes: ['analytics.read'],
        expires_at: new Date(Date.now() - 1000).toISOString(),
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('route requirements matching (deny-by-default lesson)', () => {
  const routes: Array<[string, string, string[]]> = [
    ['GET', '/api/v1/brands/b1/scheduler', ['strategy.read']],
    ['POST', '/api/v1/brands/b1/scheduler/slots', ['content.schedule']],
    ['DELETE', '/api/v1/brands/b1/scheduler/slots/s1', ['content.schedule']],
    ['POST', '/api/v1/brands/b1/scheduler/fill/apply', ['content.schedule']],
    ['POST', '/api/v1/brands/b1/scheduler/reschedule/propose', ['content.schedule']],
    ['POST', '/api/v1/brands/b1/scheduler/reschedule/p1/decide', ['content.schedule']],
    ['POST', '/api/v1/brands/b1/scheduler/copy', ['content.create']],
    ['POST', '/api/v1/brands/b1/scheduler/evergreen', ['content.update']],
    ['POST', '/api/v1/brands/b1/scheduler/evergreen/e1/recycle', ['content.create']],
    ['GET', '/api/v1/brands/b1/scheduler/export.csv', ['analytics.read']],
    ['POST', '/api/v1/brands/b1/scheduler/templates', ['content.create']],
    ['POST', '/api/v1/brands/b1/scheduler/hashtag-groups', ['content.update']],
    ['GET', '/api/v1/agent-keys', ['tenant.manage']],
    ['POST', '/api/v1/agent-keys', ['tenant.manage']],
    ['DELETE', '/api/v1/agent-keys/k1', ['tenant.manage']],
    ['POST', '/api/v1/agent/brands/b1/drafts', ['content.create']],
    ['POST', '/api/v1/agent/brands/b1/schedule-proposals', ['content.schedule']],
    ['GET', '/api/v1/agent/brands/b1/analytics', ['analytics.read']],
  ];
  it('every new route is mapped with the intended capability', () => {
    for (const [method, path, caps] of routes) {
      expect(matchRequirements(method, path), `${method} ${path}`).toEqual(caps);
    }
  });
});

describe('i18n parity + no raw keys', () => {
  it('scheduler keys exist in ar and en, and every t() key in the section resolves', () => {
    const ar = JSON.parse(readFileSync('packages/i18n/messages/ar.json', 'utf8')) as Record<
      string,
      string
    >;
    const en = JSON.parse(readFileSync('packages/i18n/messages/en.json', 'utf8')) as Record<
      string,
      string
    >;
    const arKeys = Object.keys(ar)
      .filter((k) => k.startsWith('scheduler.'))
      .sort();
    const enKeys = Object.keys(en)
      .filter((k) => k.startsWith('scheduler.'))
      .sort();
    expect(arKeys.length).toBeGreaterThan(50);
    expect(arKeys).toEqual(enKeys);
    const component = readFileSync(
      'apps/web/src/components/strategy/scheduler-section.tsx',
      'utf8',
    );
    const used = [...component.matchAll(/t\('([a-z0-9_.]+)'\)/gi)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(40);
    for (const key of used) {
      expect(ar[key], `ar ${key}`).toBeTruthy();
      expect(en[key], `en ${key}`).toBeTruthy();
    }
  });
});
