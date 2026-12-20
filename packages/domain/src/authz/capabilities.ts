export const FOUNDATION_CAPABILITIES = [
  'tenant.manage',
  'membership.invite',
  'membership.manage',
  'capability.assign',
  'audit.read',
  'job.read',
  'notification.read',
  'platform.tenant.create',
  'platform.support.access',
  /** Workspace owner or billing role: plans, invoices, checkout. */
  'billing.manage',
  /** Internal work analytics (content pipeline, approvals, on-time, team throughput). */
  'analytics.read',
] as const;

export const BRAND_CAPABILITIES = [
  'brand.create',
  'brand.read',
  'brand.archive',
  'brand.website.connect',
  'brand.scan.control',
  'brand.discovery.review',
  'brand.insight.edit',
  'brand.insight.decide',
  'brand.version.approve',
] as const;

export const AI_CAPABILITIES = [
  'ai.propose.brand',
  'ai.propose.strategy',
  'ai.propose.brief',
  'ai.compare',
  'ai.configure',
] as const;

export const STRATEGY_CAPABILITIES = [
  'strategy.read',
  'strategy.create',
  'strategy.edit',
  'strategy.organic.edit',
  'strategy.paid.edit',
  'strategy.evidence.link',
  'strategy.comment',
  'strategy.submit',
  'strategy.approve',
  'strategy.archive',
  'strategy.compare',
  'strategy.set_current',
] as const;

export const CAMPAIGN_CAPABILITIES = [
  'campaign.read',
  'campaign.create',
  'campaign.update',
  'campaign.archive',
] as const;

/** Ads & Promotion: create/approve/activate/manage paid campaigns and ad-account connections. Separate grant — approver/reviewer/editor roles do NOT include it by default. */
export const ADS_CAPABILITIES = ['ads.manage'] as const;

export const CONTENT_CAPABILITIES = [
  'content.read',
  'content.create',
  'content.update',
  'content.request_approval',
  'content.approve',
  'content.schedule',
  'content.archive',
] as const;

export const OPS_CAPABILITIES = [
  'request.read',
  'request.create',
  'request.update',
  'request.write',
  'request.convert',
  'task.read',
  'task.create',
  'task.update',
  'task.write',
  'task.assign',
  'task.convert',
  'deliverable.read',
  'deliverable.update',
  'deliverable.write',
  'deliverable.version.create',
  'deliverable.annotate',
  'deliverable.review',
  /**
   * Decide approve / request_changes / reject.
   * `deliverable.review` remains an equivalent grant for existing profiles.
   */
  'deliverable.review.decide',
] as const;

/** Brief aggregate (DEC-019). */
export const BRIEF_CAPABILITIES = [
  'brief.read',
  'brief.create',
  'brief.edit',
  'brief.submit',
  'brief.approve',
  'brief.convert',
  'brief.comment',
] as const;

const BRIEF_AUTHOR = [
  'brief.read',
  'brief.create',
  'brief.edit',
  'brief.submit',
  'brief.comment',
] as const;

export type CapabilityCode =
  | (typeof FOUNDATION_CAPABILITIES)[number]
  | (typeof BRAND_CAPABILITIES)[number]
  | (typeof STRATEGY_CAPABILITIES)[number]
  | (typeof AI_CAPABILITIES)[number]
  | (typeof CAMPAIGN_CAPABILITIES)[number]
  | (typeof ADS_CAPABILITIES)[number]
  | (typeof CONTENT_CAPABILITIES)[number]
  | (typeof OPS_CAPABILITIES)[number]
  | (typeof BRIEF_CAPABILITIES)[number]
  | string;

export function hasCapability(
  grants: readonly string[],
  required: string | string[],
  mode: 'any' | 'all' = 'all',
): boolean {
  const needed = Array.isArray(required) ? required : [required];
  if (needed.length === 0) return true;
  const set = new Set(grants);
  return mode === 'any' ? needed.some((c) => set.has(c)) : needed.every((c) => set.has(c));
}

export function approveImpliesSetCurrent(): boolean {
  return false;
}

const CONTENT_AUTHOR = [
  'content.read',
  'content.create',
  'content.update',
  'content.request_approval',
  'content.schedule',
  'content.archive',
  'campaign.read',
  'campaign.create',
  'campaign.update',
] as const;

const CONTENT_APPROVER = [
  'content.read',
  'content.approve',
  'content.request_approval',
  'campaign.read',
  'notification.read',
] as const;

/**
 * Planable-aligned system profiles.
 * Seeded into CapabilityProfile (tenantId null) via prisma seed.
 */
export const SYSTEM_PROFILES: Record<string, string[]> = {
  PLATFORM_OWNER: [
    'platform.tenant.create',
    'platform.support.access',
    'tenant.manage',
    'billing.manage',
    'membership.invite',
    'membership.manage',
    'capability.assign',
    'audit.read',
    'job.read',
    'notification.read',
    'analytics.read',
    ...BRAND_CAPABILITIES,
    ...STRATEGY_CAPABILITIES,
    ...AI_CAPABILITIES,
    ...CAMPAIGN_CAPABILITIES,
    ...ADS_CAPABILITIES,
    ...CONTENT_CAPABILITIES,
    ...OPS_CAPABILITIES,
    ...BRIEF_CAPABILITIES,
  ],
  COMPANY_OWNER: [
    'tenant.manage',
    'billing.manage',
    'membership.invite',
    'membership.manage',
    'capability.assign',
    'audit.read',
    'job.read',
    'notification.read',
    'analytics.read',
    ...BRAND_CAPABILITIES,
    ...STRATEGY_CAPABILITIES,
    ...AI_CAPABILITIES,
    ...CAMPAIGN_CAPABILITIES,
    ...ADS_CAPABILITIES,
    ...CONTENT_CAPABILITIES,
    ...OPS_CAPABILITIES,
    ...BRIEF_CAPABILITIES,
  ],
  /** Planable Administrator */
  ADMIN: [
    'tenant.manage',
    'membership.invite',
    'membership.manage',
    'capability.assign',
    'audit.read',
    'job.read',
    'notification.read',
    'analytics.read',
    ...BRAND_CAPABILITIES,
    ...STRATEGY_CAPABILITIES,
    ...CAMPAIGN_CAPABILITIES,
    ...ADS_CAPABILITIES,
    ...CONTENT_CAPABILITIES,
    ...OPS_CAPABILITIES,
    ...BRIEF_CAPABILITIES,
    'ai.propose.strategy',
    'ai.propose.brief',
  ],
  /** Billing manager — invoices, plan changes, payment methods. */
  BILLING: ['billing.manage', 'audit.read', 'notification.read', 'brand.read'],
  /** Planable Writer — create/edit content & campaigns */
  WRITER: [
    'notification.read',
    'analytics.read',
    'job.read',
    'brand.read',
    'strategy.read',
    'strategy.comment',
    ...CONTENT_AUTHOR,
    ...OPS_CAPABILITIES.filter((c) => c.startsWith('request.') || c.startsWith('task.')),
    'deliverable.read',
    'deliverable.update',
    'deliverable.write',
    'deliverable.version.create',
    'deliverable.annotate',
    ...BRIEF_AUTHOR,
    'brief.convert',
  ],
  /** Planable Approver — approve content and deliverable review decisions */
  APPROVER: [
    ...CONTENT_APPROVER,
    'analytics.read',
    'brand.read',
    'strategy.read',
    'strategy.approve',
    'request.read',
    'task.read',
    'deliverable.review',
    'deliverable.review.decide',
    'deliverable.read',
    'deliverable.annotate',
    'brief.read',
    'brief.approve',
    'brief.comment',
  ],
  /** Standard collaborator */
  MEMBER: [
    'notification.read',
    'analytics.read',
    'job.read',
    // Contributors need brand.read to open workspace brands (Planable-style).
    // Write/admin brand.* remain non-default.
    'brand.read',
    'campaign.read',
    'content.read',
    'content.create',
    'content.update',
    'content.request_approval',
    'request.read',
    'request.create',
    'request.write',
    'task.read',
    'task.update',
    'task.write',
    'deliverable.read',
    ...BRIEF_AUTHOR,
  ],
  /** External client / guest — view, request, comment & approve (hide-from-clients respected) */
  CLIENT: [
    'notification.read',
    'brand.read',
    'campaign.read',
    'content.read',
    'content.update',
    'content.approve',
    'request.read',
    'request.create',
    'deliverable.read',
    'deliverable.review',
    'deliverable.review.decide',
    'deliverable.annotate',
    'brief.read',
    'brief.approve',
    'brief.comment',
  ],
  GUEST: ['notification.read', 'content.read', 'campaign.read', 'brand.read', 'brief.read'],
  VIEWER: [
    'notification.read',
    'analytics.read',
    'content.read',
    'campaign.read',
    'brand.read',
    'strategy.read',
    'brief.read',
  ],
};

export const PLANABLE_ROLE_OPTIONS = [
  { role: 'Owner', profile: 'COMPANY_OWNER', kind: 'team' as const },
  { role: 'Administrator', profile: 'ADMIN', kind: 'team' as const },
  { role: 'Billing', profile: 'BILLING', kind: 'team' as const },
  { role: 'Writer', profile: 'WRITER', kind: 'team' as const },
  { role: 'Approver', profile: 'APPROVER', kind: 'team' as const },
  { role: 'Contributor', profile: 'MEMBER', kind: 'team' as const },
  { role: 'Client', profile: 'CLIENT', kind: 'client' as const },
  { role: 'Guest', profile: 'GUEST', kind: 'client' as const },
] as const;
