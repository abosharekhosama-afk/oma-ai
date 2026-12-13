/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  item: null as any,
  updates: [] as any[],
  updateMany: [] as any[],
  failUpdate: false,
  backfillRows: [] as any[],
  groups: [] as any[],
  members: [] as any[],
  groupUpdates: [] as any[],
  scored: [] as any[],
}));

vi.mock('../../packages/db/src/prisma.service', () => ({
  getPrisma: () => ({
    contentItem: {
      findFirst: async () => db.item,
      findMany: async (args: any) => (args.select?.variantLabel ? db.members : db.backfillRows),
      update: async (args: any) => {
        if (db.failUpdate) throw new Error('db down');
        db.updates.push(args);
        return {};
      },
      updateMany: async (args: any) => {
        db.updateMany.push(args);
        return { count: 1 };
      },
    },
    contentVariantGroup: {
      findMany: async () => db.groups,
      updateMany: async (args: any) => {
        db.groupUpdates.push(args);
        return { count: 1 };
      },
    },
  }),
}));
vi.mock('../../packages/db/src/account-snapshots', () => ({
  loadD7ScoredPosts: async () => db.scored,
}));

const { tagContentItem, applyAiHookTag, backfillContentTags } =
  await import('../../packages/db/src/content-tagging');
const { decideDueVariantGroups } = await import('../../packages/db/src/content-variants');

beforeEach(() => {
  db.item = {
    captionEn: 'Do you know why this works?',
    captionAr: null,
    hookSource: null,
    hookType: null,
  };
  db.updates = [];
  db.updateMany = [];
  db.failUpdate = false;
  db.backfillRows = [];
  db.groups = [];
  db.members = [];
  db.groupUpdates = [];
  db.scored = [];
});

describe('tagContentItem', () => {
  it('writes hook + CTA tags as RULE', async () => {
    const tags = await tagContentItem('t1', 'c1');
    expect(tags?.hookType).toBe('QUESTION');
    expect(db.updates[0].data).toMatchObject({ hookType: 'QUESTION', hookSource: 'RULE' });
    expect(db.updates[0].data.taggedAt).toBeInstanceOf(Date);
  });

  it('never overrides a manual tag, nor an AI tag unless the caption changed', async () => {
    db.item.hookSource = 'MANUAL';
    expect(await tagContentItem('t1', 'c1', { captionChanged: true })).toBeNull();
    db.item.hookSource = 'AI';
    expect(await tagContentItem('t1', 'c1')).toBeNull();
    expect(db.updates).toHaveLength(0);
    await tagContentItem('t1', 'c1', { captionChanged: true });
    expect(db.updates).toHaveLength(1);
  });

  it('leaves a post without a caption untagged', async () => {
    db.item = { captionEn: null, captionAr: '  ', hookSource: null, hookType: null };
    await tagContentItem('t1', 'c1');
    expect(db.updates).toHaveLength(0);
  });

  it('classifies Arabic captions too', async () => {
    db.item = {
      captionEn: null,
      captionAr: 'هل تبحث عن هدية مميزة؟ راسلنا الآن',
      hookSource: null,
      hookType: null,
    };
    const tags = await tagContentItem('t1', 'c1');
    expect(tags).toMatchObject({ hookType: 'QUESTION', language: 'ar' });
  });

  it('is fail-soft: a database error never breaks saving a post', async () => {
    db.failUpdate = true;
    await expect(tagContentItem('t1', 'c1')).resolves.toBeNull();
  });

  it('applies an AI answer only to an untouched unclear rule tag', async () => {
    expect(await applyAiHookTag('t1', 'c1', { hookType: 'STORY', ctaType: 'DM' })).toBe(true);
    expect(db.updateMany[0].where).toMatchObject({
      hookType: 'OTHER',
      hookSource: { in: ['RULE'] },
    });
    expect(db.updateMany[0].data).toMatchObject({
      hookType: 'STORY',
      ctaType: 'DM',
      hookSource: 'AI',
    });
    expect(await applyAiHookTag('t1', 'c1', { hookType: 'nope' as any })).toBe(false);
  });
});

describe('backfillContentTags (opt-in)', () => {
  it('is a dry run unless apply is set', async () => {
    db.backfillRows = [
      { id: 'a', captionEn: 'Limited offer: 20% off today', captionAr: null },
      { id: 'b', captionEn: null, captionAr: null },
    ];
    const dry = await backfillContentTags({});
    expect(dry).toMatchObject({ scanned: 2, tagged: 1 });
    expect(db.updateMany).toHaveLength(0);
    const applied = await backfillContentTags({ apply: true });
    expect(applied.tagged).toBe(1);
    expect(db.updateMany).toHaveLength(1);
    expect(db.updateMany[0].where).toEqual({ id: 'a', hookType: null });
  });
});

describe('decideDueVariantGroups', () => {
  const group = { id: 'g1', createdAt: new Date('2026-11-01T00:00:00Z') };
  const member = (id: string, label: 'A' | 'B', caption: string) => ({
    id,
    titleEn: 't',
    titleAr: '',
    channel: 'instagram',
    hookType: null,
    ctaType: null,
    captionEn: caption,
    captionAr: null,
    status: 'PUBLISHED_SAMPLE',
    variantLabel: label,
    scheduledAt: null,
    plannedAt: null,
    publishedAt: new Date('2026-11-02T00:00:00Z'),
  });
  const now = new Date('2026-12-10T00:00:00Z');

  it('marks the higher D7 score as winner and stores both scores', async () => {
    db.groups = [group];
    db.members = [
      member('ca', 'A', 'Why is it so hard to choose?'),
      member('cb', 'B', '5 reasons to love it'),
    ];
    db.scored = [
      { contentItemId: 'ca', score: 130 },
      { contentItemId: 'cb', score: 95 },
    ];
    const res = await decideDueVariantGroups({ tenantId: 't1', brandId: 'b1', now });
    expect(res).toEqual({ checked: 1, decided: 1 });
    expect(db.groupUpdates[0].where).toEqual({ id: 'g1', status: 'RUNNING' }); // idempotent guard
    expect(db.groupUpdates[0].data).toMatchObject({
      status: 'DECIDED',
      winnerContentId: 'ca',
      winnerLabel: 'A',
      scoreA: 130,
      scoreB: 95,
      margin: 35,
    });
  });

  it('records a tie when scores are within the margin', async () => {
    db.groups = [group];
    db.members = [member('ca', 'A', 'x'), member('cb', 'B', 'y')];
    db.scored = [
      { contentItemId: 'ca', score: 101 },
      { contentItemId: 'cb', score: 99 },
    ];
    await decideDueVariantGroups({ tenantId: 't1', brandId: 'b1', now });
    expect(db.groupUpdates[0].data).toMatchObject({ status: 'TIE', winnerContentId: null });
  });

  it('leaves a group running while the D7 window is still open', async () => {
    db.groups = [{ id: 'g2', createdAt: new Date('2026-12-08T00:00:00Z') }];
    db.members = [
      { ...member('ca', 'A', 'x'), publishedAt: new Date('2026-12-09T00:00:00Z') },
      { ...member('cb', 'B', 'y'), publishedAt: new Date('2026-12-09T00:00:00Z') },
    ];
    db.scored = [{ contentItemId: 'ca', score: 130 }];
    const res = await decideDueVariantGroups({ tenantId: 't1', brandId: 'b1', now });
    expect(res).toEqual({ checked: 1, decided: 0 });
    expect(db.groupUpdates).toHaveLength(0);
  });
});
