import { CanActivate, ExecutionContext, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { capabilitiesForBrandRole, DomainError, hasCapability, SYSTEM_PROFILES } from '@oma/domain';
import { getPrisma, tenantWhere, withoutBrandScope } from '@oma/db';
import { REQUIRE_CAPABILITIES_KEY } from '../decorators/require-capabilities.decorator';
import {
  membershipIsWorkspaceAdmin,
  resolveBrandAccess,
  type BrandAccess,
} from '../../brand/brand-access';
import type { Request } from 'express';
import { createIdentityCache } from '../auth/identity-cache';

function loadMembershipGrants(tenantId: string, userId: string) {
  return getPrisma().membership.findMany({
    where: tenantWhere(tenantId, { userId, status: 'ACTIVE' }),
    include: { grants: { where: { revokedAt: null } } },
    orderBy: { createdAt: 'asc' },
  });
}

const membershipGrantsCache =
  createIdentityCache<Awaited<ReturnType<typeof loadMembershipGrants>>>();

const routeRequirements: Record<string, string[]> = {
  'POST /api/v1/tenants/current/invitations': ['membership.invite'],
  'PATCH /api/v1/tenants/current': ['tenant.manage'],
  'POST /api/v1/memberships/:id/suspend': ['membership.manage'],
  'POST /api/v1/memberships/:id/remove': ['membership.manage'],
  'POST /api/v1/memberships/:id/capabilities': ['capability.assign'],
  'POST /api/v1/memberships/:id/profiles': ['capability.assign'],
  'GET /api/v1/audit-events': ['audit.read'],
  'GET /api/v1/analytics': ['analytics.read'],
  'GET /api/v1/analytics/content': ['analytics.read'],
  'GET /api/v1/analytics/seo': ['analytics.read'],
  'GET /api/v1/analytics/optimal-times': ['analytics.read'],
  'GET /api/v1/analytics/optimal-times/heatmap': ['analytics.read'],
  'GET /api/v1/analytics/optimal-times/suggest': ['content.schedule'],
  'GET /api/v1/analytics/competitors': ['analytics.read'],
  'GET /api/v1/analytics/competitors/overview': ['analytics.read'],
  'GET /api/v1/analytics/competitors/timeseries': ['analytics.read'],
  'POST /api/v1/analytics/competitors': ['content.update'],
  'PATCH /api/v1/analytics/competitors/:id': ['content.update'],
  'DELETE /api/v1/analytics/competitors/:id': ['content.update'],
  'POST /api/v1/analytics/competitors/sync': ['content.update'],
  'PATCH /api/v1/workspace/settings': ['tenant.manage'],
  'PATCH /api/v1/workspace/holiday-calendars': ['content.update'],
  'GET /api/v1/workspace/storage': ['tenant.manage'],
  'PATCH /api/v1/workspace/storage': ['tenant.manage'],
  'PATCH /api/v1/workspace/storage/scan-product-images': ['tenant.manage'],
  'GET /api/v1/workspace/storage/backup': ['tenant.manage'],
  'POST /api/v1/workspace/storage/backup/backfill': ['tenant.manage'],
  'POST /api/v1/workspace/storage/backup/retry-failed': ['tenant.manage'],
  'GET /api/v1/workspace/storage/migrate': ['tenant.manage'],
  'POST /api/v1/workspace/storage/migrate': ['tenant.manage'],
  'POST /api/v1/workspace/storage/migrate/cancel': ['tenant.manage'],
  'GET /api/v1/workspace/workdrive': ['tenant.manage'],
  'PUT /api/v1/workspace/workdrive': ['tenant.manage'],
  'POST /api/v1/workspace/workdrive/test': ['tenant.manage'],
  'DELETE /api/v1/workspace/workdrive': ['tenant.manage'],
  'GET /api/v1/brands/:brandId/media': ['brand.read'],
  // Kind-specific capability (content.create / brand.create / deliverable.write) is checked in MediaService.
  'POST /api/v1/brands/:brandId/media': ['brand.read'],
  'POST /api/v1/brands/:brandId/media/import': ['brand.read'],
  'POST /api/v1/brands/:brandId/media/upload-grant': ['brand.read'],
  'POST /api/v1/media/upload-complete': ['brand.read'],
  'GET /api/v1/brands/:brandId/catalog/products/:productId/media': ['brand.read'],
  'POST /api/v1/brands/:brandId/catalog/products/:productId/generate': ['brand.read'],
  'POST /api/v1/brands/:brandId/catalog/media/:linkId/review': ['brand.read'],
  'POST /api/v1/brands/:brandId/scans/:scanId/catalog/reimport-media': ['brand.read'],
  'GET /api/v1/brands/:brandId/media/browse': ['brand.read'],
  'POST /api/v1/brands/:brandId/media/folders': ['brand.read'],
  'GET /api/v1/brands/:brandId/media/file-preview': ['brand.read'],
  'GET /api/v1/media/:assetId': ['brand.read'],
  'DELETE /api/v1/media/:assetId': ['brand.read'],
  'GET /api/v1/media/:assetId/url': ['brand.read'],
  'GET /api/v1/media/:assetId/view': ['brand.read'],
  'GET /api/v1/media/:assetId/stream': ['brand.read'],
  'GET /api/v1/home': ['brand.read'],
  'GET /api/v1/home/brands': ['brand.read'],
  'GET /api/v1/activity': ['brand.read'],
  'GET /api/v1/notifications': ['notification.read'],
  'GET /api/v1/notifications/unread-count': ['notification.read'],
  'POST /api/v1/notifications/read-all': ['notification.read'],
  'POST /api/v1/notifications/:id/read': ['notification.read'],
  'GET /api/v1/jobs/:id': ['job.read'],
  'POST /api/v1/jobs/:id/cancel': ['job.read'],
  'GET /api/v1/ai/budget': ['ai.configure'],
  'GET /api/v1/ai/usage': ['ai.configure'],
  'GET /api/v1/ai/brand-budget': ['ai.configure'],
  'PUT /api/v1/ai/brand-budget/:brandId': ['ai.configure'],
  'GET /api/v1/ai/runs': ['ai.configure'],
  'POST /api/v1/ai/runs': ['ai.propose.strategy'],
  'GET /api/v1/ai/runs/:id': ['ai.propose.strategy'],
  'POST /api/v1/ai/runs/:id/cancel': ['ai.propose.strategy'],
  'POST /api/v1/ai/runs/:id/accept': ['ai.propose.strategy'],
  'POST /api/v1/ai/runs/:id/reject': ['ai.propose.strategy'],
  'GET /api/v1/brands': ['brand.read'],
  'POST /api/v1/brands': ['brand.create'],
  'GET /api/v1/brands/:brandId': ['brand.read'],
  'PATCH /api/v1/brands/:brandId': ['brand.create'],
  'POST /api/v1/brands/:brandId/archive': ['brand.archive'],
  'POST /api/v1/brands/:brandId/unarchive': ['brand.archive'],
  'DELETE /api/v1/brands/:brandId': ['brand.archive'],
  'POST /api/v1/brands/:brandId/restore': ['brand.archive', 'tenant.manage'],
  'POST /api/v1/brands/:brandId/purge': ['brand.archive', 'tenant.manage'],
  'GET /api/v1/brands/-/deleted': ['brand.archive', 'tenant.manage'],
  'GET /api/v1/brands/:brandId/members': ['brand.read'],
  'POST /api/v1/brands/:brandId/members': ['membership.manage'],
  'PATCH /api/v1/brands/:brandId/members/:userId': ['membership.manage'],
  'DELETE /api/v1/brands/:brandId/members/:userId': ['membership.manage'],
  'GET /api/v1/brands/:brandId/social-pages': ['brand.read'],
  'POST /api/v1/brands/:brandId/social-pages/oauth/:network/start': ['brand.website.connect'],
  'PUT /api/v1/brands/:brandId/social-handles/:network': ['brand.website.connect'],
  'DELETE /api/v1/social-pages/:pageId': ['brand.website.connect'],
  'POST /api/v1/content/:contentId/publish-target': ['content.schedule'],
  'GET /api/v1/content/:contentId/publish-target-options': ['content.read'],
  'PUT /api/v1/content/:contentId/publish-targets/:socialPageId/options': ['content.schedule'],
  'GET /api/v1/social-pages/:pageId/reddit/subreddits': ['content.schedule'],
  'GET /api/v1/social-pages/:pageId/reddit/flairs': ['content.schedule'],
  'POST /api/v1/brands/:brandId/website': ['brand.website.connect'],
  'GET /api/v1/brands/:brandId/website': ['brand.read'],
  'GET /api/v1/brands/:brandId/seo/health': ['brand.read'],
  'GET /api/v1/brands/:brandId/seo/analytics': ['brand.read'],
  'GET /api/v1/brands/:brandId/seo/strategy-proposals': ['brand.read'],
  'POST /api/v1/brands/:brandId/seo/search-console/connect-fixture': ['brand.website.connect'],
  'POST /api/v1/brands/:brandId/seo/search-console/oauth/start': ['brand.website.connect'],
  'POST /api/v1/brands/:brandId/seo/search-console/sync': ['brand.website.connect'],
  'POST /api/v1/brands/:brandId/seo/keywords/research': ['brand.read'],
  'GET /api/v1/brands/:brandId/seo/rank-tracking': ['brand.read'],
  'GET /api/v1/brands/:brandId/seo/gaps': ['brand.read'],
  'POST /api/v1/brands/:brandId/seo/gaps/brief': ['brief.create'],
  'POST /api/v1/brands/:brandId/scans': ['brand.scan.control'],
  'GET /api/v1/brands/:brandId/scans': ['brand.read'],
  'GET /api/v1/brands/:brandId/scans/config/defaults': ['brand.read'],
  'GET /api/v1/brands/:brandId/scans/:scanId': ['brand.read'],
  'POST /api/v1/brands/:brandId/scans/:scanId/cancel': ['brand.scan.control'],
  'POST /api/v1/brands/:brandId/scans/:scanId/retry': ['brand.scan.control'],
  'POST /api/v1/brands/:brandId/scans/:scanId/resume': ['brand.scan.control'],
  'POST /api/v1/brands/:brandId/scans/:scanId/analyze': ['brand.scan.control'],
  'GET /api/v1/brands/:brandId/scans/:scanId/pages': ['brand.read'],
  'GET /api/v1/brands/:brandId/scans/:scanId/products': ['brand.read'],
  'GET /api/v1/brands/:brandId/scans/:scanId/evidence': ['brand.read'],
  'GET /api/v1/brands/:brandId/evidence/:evidenceId': ['brand.read'],
  'GET /api/v1/brands/:brandId/profiles': ['brand.read'],
  'GET /api/v1/brands/:brandId/profiles/:versionId': ['brand.read'],
  'GET /api/v1/brands/:brandId/profiles/:versionId/compare': ['brand.read'],
  'PATCH /api/v1/brands/:brandId/profiles/:versionId': ['brand.insight.edit'],
  'POST /api/v1/brands/:brandId/profiles/:versionId/catalog/merge-discovery': [
    'brand.insight.edit',
  ],
  'POST /api/v1/brands/:brandId/profiles/:versionId/catalog/refresh-from-scan': [
    'brand.insight.edit',
  ],
  'POST /api/v1/brands/:brandId/profiles/:versionId/insights/bulk-accept': ['brand.insight.decide'],
  'POST /api/v1/brands/:brandId/profiles/:versionId/approve': ['brand.version.approve'],
  'POST /api/v1/brands/:brandId/profiles/:versionId/reject': ['brand.version.approve'],
  'POST /api/v1/brands/:brandId/insights/:insightId/accept': ['brand.insight.decide'],
  'POST /api/v1/brands/:brandId/insights/:insightId/reject': ['brand.insight.decide'],
  'GET /api/v1/brands/:brandId/strategies': ['strategy.read'],
  'POST /api/v1/brands/:brandId/strategies': ['strategy.create'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId': ['strategy.read'],
  'PATCH /api/v1/brands/:brandId/strategies/:strategyId': ['strategy.edit'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/archive': ['strategy.archive'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions': ['strategy.read'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/compare': ['strategy.compare'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/from-approved': ['strategy.edit'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId': ['strategy.read'],
  'PATCH /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId': ['strategy.edit'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/link-profile': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/tracks/enablement': [
    'strategy.edit',
  ],
  'GET /api/v1/brands/:brandId/briefs': ['brief.read'],
  'POST /api/v1/brands/:brandId/briefs': ['brief.create'],
  'POST /api/v1/brands/:brandId/briefs/from-strategy': ['brief.create'],
  'GET /api/v1/brands/:brandId/briefs/:briefId': ['brief.read'],
  'PATCH /api/v1/brands/:brandId/briefs/:briefId': ['brief.edit'],
  'POST /api/v1/brands/:brandId/briefs/:briefId/submit': ['brief.submit'],
  'POST /api/v1/brands/:brandId/briefs/:briefId/approve': ['brief.approve'],
  'POST /api/v1/brands/:brandId/briefs/:briefId/request-changes': ['brief.approve'],
  'POST /api/v1/brands/:brandId/briefs/:briefId/revise': ['brief.edit'],
  'POST /api/v1/brands/:brandId/briefs/:briefId/cancel': ['brief.edit'],
  'POST /api/v1/brands/:brandId/briefs/:briefId/convert': ['brief.convert', 'task.create'],
  'POST /api/v1/brands/:brandId/briefs/:briefId/comments': ['brief.comment'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan': ['strategy.read'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan/ai/propose': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan/ai/accept': [
    'strategy.edit',
  ],
  'PUT /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan/organic': [
    'strategy.organic.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan/organic/merge-seo':
    ['strategy.organic.edit'],
  'PUT /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan/paid': [
    'strategy.paid.edit',
  ],
  'PATCH /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/organic': [
    'strategy.organic.edit',
  ],
  'PATCH /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/paid': [
    'strategy.paid.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/audiences': [
    'strategy.edit',
  ],
  'DELETE /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/audiences/:audienceId':
    ['strategy.edit'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/competitors': [
    'strategy.edit',
  ],
  'DELETE /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/competitors/:competitorId':
    ['strategy.edit'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/kpis': ['strategy.edit'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/kpis/:kpiId/target-mode':
    ['strategy.edit'],
  'DELETE /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/kpis/:kpiId': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/gaps': ['strategy.edit'],
  'DELETE /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/gaps/:gapId': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/evidence-links': [
    'strategy.evidence.link',
  ],
  'DELETE /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/evidence-links/:linkId':
    ['strategy.evidence.link'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/evidence-links/:linkId': [
    'strategy.read',
  ],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/readiness': [
    'strategy.read',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/submit': [
    'strategy.submit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/approve': [
    'strategy.approve',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/request-changes': [
    'strategy.approve',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/reject': [
    'strategy.approve',
  ],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan-to-requests/preview':
    ['strategy.read', 'request.create'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan-to-requests/preview':
    ['strategy.read', 'request.create'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan-to-requests/commit':
    ['strategy.read', 'request.create'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan-to-requests/undo': [
    'strategy.read',
    'request.write',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan-to-requests/convert-tasks':
    ['strategy.read', 'request.write'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/paid-execution': [
    'strategy.read',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/paid-flights/campaigns':
    ['strategy.read', 'campaign.create'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/experiments/:experimentId/status':
    ['strategy.paid.edit'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/experiments/:experimentId/history':
    ['strategy.read'],
  'GET /api/v1/brands/:brandId/paid-spend': ['analytics.read'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/monthly-review': [
    'strategy.read',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/monthly-review': [
    'strategy.edit',
  ],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/monthly-reviews': ['strategy.read'],
  'GET /api/v1/brands/:brandId/meta-ads': ['analytics.read'],
  'POST /api/v1/brands/:brandId/meta-ads/oauth/start': ['strategy.paid.edit'],
  'GET /api/v1/brands/:brandId/meta-ads/accounts': ['strategy.paid.edit'],
  'POST /api/v1/brands/:brandId/meta-ads/account': ['strategy.paid.edit'],
  'POST /api/v1/brands/:brandId/meta-ads/sync': ['strategy.paid.edit'],
  'POST /api/v1/brands/:brandId/meta-ads/disconnect': ['strategy.paid.edit'],
  'POST /api/v1/brands/:brandId/paid-spend': ['strategy.paid.edit'],
  'POST /api/v1/brands/:brandId/paid-spend/import': ['strategy.paid.edit'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/kpi-scorecard': [
    'strategy.read',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/kpi-scorecard/:kpiId/manual':
    ['strategy.edit'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/execution': [
    'strategy.read',
    'request.read',
  ],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan-to-requests/impact':
    ['strategy.read', 'request.read'],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan-to-requests/sync-requests':
    ['strategy.read', 'request.write'],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/comments': [
    'strategy.read',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/comments': [
    'strategy.comment',
  ],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/decisions': [
    'strategy.read',
  ],
  'GET /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/approval': [
    'strategy.read',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/revise': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/clone': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/ai/propose': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/ai/propose/accept': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/ai/propose/reject': [
    'strategy.edit',
  ],
  'GET /api/v1/brands/:brandId/current-strategy': ['strategy.read'],
  'POST /api/v1/brands/:brandId/current-strategy': ['strategy.set_current'],

  'GET /api/v1/brands/:brandId/campaigns': ['campaign.read'],
  'POST /api/v1/brands/:brandId/campaigns': ['campaign.create'],
  'GET /api/v1/campaigns/:campaignId': ['campaign.read'],
  'PATCH /api/v1/campaigns/:campaignId': ['campaign.update'],
  'POST /api/v1/campaigns/:campaignId/archive': ['campaign.archive'],
  'GET /api/v1/brands/:brandId/content': ['content.read'],
  'POST /api/v1/brands/:brandId/content': ['content.create'],
  'POST /api/v1/brands/:brandId/ai/generate': ['content.create'],
  'POST /api/v1/brands/:brandId/ai/captions': ['content.create'],
  'POST /api/v1/brands/:brandId/ai/captions/rewrite': ['content.create'],
  'POST /api/v1/brands/:brandId/ai/alt-text': ['content.create'],
  'POST /api/v1/brands/:brandId/ai/ideas': ['content.create'],
  'POST /api/v1/brands/:brandId/ai/hashtags': ['content.create'],
  'GET /api/v1/content/:contentId': ['content.read'],
  'GET /api/v1/content/:contentId/channel-analytics': ['content.read'],
  'GET /api/v1/content/:contentId/analytics': ['content.read'],
  'POST /api/v1/content/:contentId/analytics/refresh': ['content.update'],
  'GET /api/v1/content/:contentId/schedule-readiness': ['content.read'],
  'PATCH /api/v1/content/:contentId': ['content.update'],
  'POST /api/v1/content/:contentId/request-approval': ['content.request_approval'],
  'POST /api/v1/content/:contentId/approve': ['content.approve'],
  'POST /api/v1/content/:contentId/reject': ['content.approve'],
  'POST /api/v1/content/:contentId/ai-review': ['content.approve'],
  'POST /api/v1/content/:contentId/ai/generate-post': ['content.create'],
  'GET /api/v1/content/:contentId/ai/generation-context': ['content.read'],
  'POST /api/v1/content/:contentId/mark-published': ['content.update'],
  'GET /api/v1/content/:contentId/comments': ['content.read'],
  'POST /api/v1/content/:contentId/comments': ['content.update'],
  'PATCH /api/v1/content/:contentId/comments/:commentId': ['content.update'],
  'POST /api/v1/content/:contentId/comments/:commentId/resolve': ['content.update'],
  'POST /api/v1/content/:contentId/comments/:commentId/react': ['content.update'],
  'DELETE /api/v1/content/:contentId/comments/:commentId': ['content.update'],
  'GET /api/v1/brands/:brandId/requests': ['request.read'],
  'POST /api/v1/brands/:brandId/requests': ['request.create'],
  'GET /api/v1/requests/:requestId': ['request.read'],
  'PATCH /api/v1/requests/:requestId': ['request.write'],
  'POST /api/v1/requests/:requestId/convert-to-task': ['request.write'],
  'GET /api/v1/brands/:brandId/tasks': ['content.read'],
  'POST /api/v1/brands/:brandId/tasks': ['content.create'],
  'PATCH /api/v1/tasks/:taskId': ['content.update'],
  'POST /api/v1/tasks/:taskId/convert-to-deliverable': ['content.update'],
  'GET /api/v1/brands/:brandId/deliverables': ['deliverable.read'],
  'GET /api/v1/deliverables/:deliverableId': ['deliverable.read'],
  'PATCH /api/v1/deliverables/:deliverableId': ['deliverable.write'],
  // Action-specific caps enforced in OpsService.assertReviewCapability (submit→write, decide→review.decide).
  'POST /api/v1/deliverables/:deliverableId/review': [],
  'POST /api/v1/deliverables/:deliverableId/versions': ['deliverable.version.create'],
  'POST /api/v1/deliverables/:deliverableId/annotations': ['deliverable.annotate'],
  'PATCH /api/v1/deliverable-annotations/:annotationId': ['deliverable.annotate'],
  'POST /api/v1/deliverables/:deliverableId/comments': ['deliverable.annotate'],
  'GET /api/v1/tasks/:taskId': ['task.read'],
  'POST /api/v1/tasks/:taskId/checklist': ['task.write'],
  'PATCH /api/v1/tasks/:taskId/checklist/:itemId': ['task.write'],
  'POST /api/v1/tasks/:taskId/comments': ['task.write'],

  'POST /api/v1/content/:contentId/request-changes': ['content.approve'],
  'POST /api/v1/content/:contentId/reopen': ['content.approve'],
  'GET /api/v1/content/:contentId/approval': ['content.read'],
  'GET /api/v1/workspace/approval-levels': ['content.read'],
  'PUT /api/v1/workspace/approval-levels': ['tenant.manage'],
  'GET /api/v1/brands/:brandId/approval-levels': ['content.read'],
  'PUT /api/v1/brands/:brandId/approval-levels': ['tenant.manage'],
  'POST /api/v1/content/:contentId/schedule': ['content.schedule'],
  'POST /api/v1/content/:contentId/enqueue': ['content.schedule'],
  'GET /api/v1/workspace/publish-queues': ['content.schedule'],
  'PUT /api/v1/workspace/publish-queues': ['tenant.manage'],
  'POST /api/v1/content/:contentId/unschedule': ['content.schedule'],
  'POST /api/v1/content/:contentId/archive': ['content.archive'],
  // Post-card actions. These routes are protected by the global guard, so an
  // omitted mapping is a hard 403 even for COMPANY_OWNER/ADMIN memberships.
  'POST /api/v1/content/:contentId/ungroup': ['content.update'],
  'POST /api/v1/content/:contentId/detach': ['content.update'],
  'POST /api/v1/content/:contentId/copy-to': ['content.create'],
  'POST /api/v1/content/:contentId/duplicate': ['content.create'],
  'POST /api/v1/content/:contentId/publish-now': ['content.schedule'],
  'GET /api/v1/brands/:brandId/content-preferences': ['content.read'],
  'PATCH /api/v1/brands/:brandId/content-preferences': ['content.update'],

  'GET /api/v1/brands/:brandId/day-notes': ['content.read'],
  'POST /api/v1/brands/:brandId/day-notes': ['content.update'],
  'DELETE /api/v1/brands/:brandId/day-notes/:dayKey': ['content.update'],
  'GET /api/v1/brands/:brandId/content-labels': ['content.read'],
  'POST /api/v1/brands/:brandId/content-labels': ['content.update'],
  'DELETE /api/v1/brands/:brandId/content-labels/:labelId': ['content.update'],
  'POST /api/v1/content/:contentId/labels': ['content.update'],
  'POST /api/v1/content/:contentId/visibility': ['content.update'],
  'POST /api/v1/content/:contentId/preferred-audience': ['content.update'],
  'GET /api/v1/brands/:brandId/content-templates': ['content.read'],
  'POST /api/v1/brands/:brandId/content-templates': ['content.create'],
  'DELETE /api/v1/brands/:brandId/content-templates/:templateId': ['content.update'],
  'POST /api/v1/brands/:brandId/content-templates/:templateId/use': ['content.create'],
  // Unified Inbox
  'GET /api/v1/inbox/stats': ['content.read'],
  'GET /api/v1/inbox/connections': ['content.read'],
  'POST /api/v1/inbox/sync': ['content.update'],
  'POST /api/v1/inbox/conversations/:id/tags': ['content.update'],
  'POST /api/v1/inbox/conversations/:id/priority': ['content.update'],
  'POST /api/v1/inbox/conversations/bulk': ['content.update'],
  'GET /api/v1/inbox/conversations': ['content.read'],
  'GET /api/v1/inbox/conversations/:id': ['content.read'],
  'POST /api/v1/inbox/conversations/:id/reply': ['content.update'],
  'POST /api/v1/inbox/conversations/:id/ai/draft': ['content.update'],
  'POST /api/v1/inbox/conversations/:id/assign': ['content.update'],
  'POST /api/v1/inbox/conversations/:id/notes': ['content.update'],
  'POST /api/v1/inbox/conversations/:id/status': ['content.update'],
  'POST /api/v1/inbox/messages/:messageId/hide': ['content.update'],
  'POST /api/v1/inbox/messages/:messageId/delete': ['content.update'],
  'POST /api/v1/inbox/messages/:messageId/like': ['content.update'],
  // Social Listening
  'GET /api/v1/listening/sources': ['content.read'],
  'GET /api/v1/listening/rules': ['content.read'],
  'POST /api/v1/listening/rules': ['content.update'],
  'POST /api/v1/listening/rules/:id': ['content.update'],
  'DELETE /api/v1/listening/rules/:id': ['content.update'],
  'GET /api/v1/listening/hits': ['content.read'],
  'PATCH /api/v1/listening/hits/:id': ['content.update'],
  'GET /api/v1/listening/stats': ['content.read'],
  'GET /api/v1/listening/topics': ['content.read'],
  'GET /api/v1/listening/competitor-content': ['content.read'],
  'GET /api/v1/listening/source-health': ['content.read'],
  'GET /api/v1/listening/trends': ['content.read'],
  'POST /api/v1/listening/sync': ['content.update'],
  'GET /api/v1/listening/competitors': ['content.read'],
  'GET /api/v1/listening/alerts': ['content.read'],
  'POST /api/v1/listening/alerts': ['content.update'],
  'PATCH /api/v1/listening/alerts/:id': ['content.update'],
  'DELETE /api/v1/listening/alerts/:id': ['content.update'],
  'GET /api/v1/billing/plans': ['brand.read'],
  'GET /api/v1/billing/providers': ['brand.read'],
  'GET /api/v1/billing/subscription': ['brand.read'],
  'GET /api/v1/billing/invoices': ['brand.read'],
  'POST /api/v1/billing/upgrade-requests': ['brand.read'],
  'GET /api/v1/billing/upgrade-requests': ['billing.manage', 'platform.support.access'],
  'GET /api/v1/billing/entitlements': ['brand.read'],
  'POST /api/v1/billing/checkouts': ['billing.manage', 'platform.support.access'],
  'GET /api/v1/billing/checkouts': ['brand.read'],
  'POST /api/v1/billing/checkouts/:id/cancel': ['billing.manage', 'platform.support.access'],
  'POST /api/v1/billing/manual-orders/proof': ['billing.manage', 'platform.support.access'],
  'POST /api/v1/billing/portal': ['billing.manage', 'platform.support.access'],
  'POST /api/v1/billing/confirm': ['billing.manage', 'platform.support.access'],
  'POST /api/v1/billing/subscription/cancel': ['billing.manage', 'platform.support.access'],
  'POST /api/v1/billing/subscription/resume': ['billing.manage', 'platform.support.access'],
  // Global search (OMA-025): brand.read opens the route; each result group is
  // additionally filtered by its own read capability in SearchService.
  'GET /api/v1/search': ['brand.read'],
  // Exports (OMA-028): calendar follows content reads; the analytics report
  // follows analytics reads and the analytics plan feature.
  'GET /api/v1/exports/calendar': ['content.read'],
  'GET /api/v1/exports/analytics': ['analytics.read'],
  // SSO settings (OMA-019): GET is any active member so the Agency plan gate
  // answers before capability checks; form data/mutations require tenant.manage
  // (also enforced per-method in SsoSettingsController).
  'GET /api/v1/workspace/sso': [],
  'PUT /api/v1/workspace/sso': ['tenant.manage'],
  'POST /api/v1/workspace/sso/test': ['tenant.manage'],
  'POST /api/v1/workspace/sso/domain/verify': ['tenant.manage'],
  'POST /api/v1/workspace/sso/users/:userId/disable': ['tenant.manage'],
};

export function matchRequirements(method: string, path: string): string[] | null {
  const normalized = path
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/config\/defaults/,
      '/api/v1/brands/:brandId/scans/config/defaults',
    )
    .replace(
      /\/api\/v1\/billing\/checkouts\/[^/]+\/fulfill/,
      '/api/v1/billing/checkouts/:id/fulfill',
    )
    .replace(/\/api\/v1\/billing\/checkouts\/[^/]+\/cancel/, '/api/v1/billing/checkouts/:id/cancel')
    .replace(/\/api\/v1\/memberships\/[^/]+\//, '/api/v1/memberships/:id/')
    .replace(/\/api\/v1\/notifications\/[^/]+\/read/, '/api/v1/notifications/:id/read')
    .replace(/\/api\/v1\/jobs\/[^/]+/, '/api/v1/jobs/:id')
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/[^/]+\/cancel/,
      '/api/v1/brands/:brandId/scans/:scanId/cancel',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/[^/]+\/retry/,
      '/api/v1/brands/:brandId/scans/:scanId/retry',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/[^/]+\/analyze/,
      '/api/v1/brands/:brandId/scans/:scanId/analyze',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/[^/]+\/pages/,
      '/api/v1/brands/:brandId/scans/:scanId/pages',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/[^/]+\/products/,
      '/api/v1/brands/:brandId/scans/:scanId/products',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/[^/]+\/evidence/,
      '/api/v1/brands/:brandId/scans/:scanId/evidence',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/[^/]+\/catalog\/reimport-media/,
      '/api/v1/brands/:brandId/scans/:scanId/catalog/reimport-media',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/catalog\/products\/[^/]+\/generate/,
      '/api/v1/brands/:brandId/catalog/products/:productId/generate',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/catalog\/products\/[^/]+\/media/,
      '/api/v1/brands/:brandId/catalog/products/:productId/media',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/catalog\/media\/[^/]+\/review/,
      '/api/v1/brands/:brandId/catalog/media/:linkId/review',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/scans\/(?!config(?:\/|$))[^/]+/,
      '/api/v1/brands/:brandId/scans/:scanId',
    )
    .replace(/\/api\/v1\/brands\/[^/]+\/scans/, '/api/v1/brands/:brandId/scans')
    .replace(/\/api\/v1\/brands\/[^/]+\/website/, '/api/v1/brands/:brandId/website')
    .replace(/\/api\/v1\/brands\/[^/]+\/archive/, '/api/v1/brands/:brandId/archive')
    .replace(
      /\/api\/v1\/brands\/[^/]+\/profiles\/[^/]+\/catalog\/refresh-from-scan/,
      '/api/v1/brands/:brandId/profiles/:versionId/catalog/refresh-from-scan',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/profiles\/[^/]+\/catalog\/merge-discovery/,
      '/api/v1/brands/:brandId/profiles/:versionId/catalog/merge-discovery',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/profiles\/[^/]+\/insights\/bulk-accept/,
      '/api/v1/brands/:brandId/profiles/:versionId/insights/bulk-accept',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/profiles\/[^/]+\/compare/,
      '/api/v1/brands/:brandId/profiles/:versionId/compare',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/profiles\/[^/]+\/approve/,
      '/api/v1/brands/:brandId/profiles/:versionId/approve',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/profiles\/[^/]+\/reject/,
      '/api/v1/brands/:brandId/profiles/:versionId/reject',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/profiles\/[^/]+/,
      '/api/v1/brands/:brandId/profiles/:versionId',
    )
    .replace(/\/api\/v1\/brands\/[^/]+\/profiles/, '/api/v1/brands/:brandId/profiles')
    .replace(
      /\/api\/v1\/brands\/[^/]+\/insights\/[^/]+\/accept/,
      '/api/v1/brands/:brandId/insights/:insightId/accept',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/insights\/[^/]+\/reject/,
      '/api/v1/brands/:brandId/insights/:insightId/reject',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/compare/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/compare',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/from-approved/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/from-approved',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/link-profile/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/link-profile',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/tracks\/enablement/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/tracks/enablement',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/plan\/ai\/(propose|accept)$/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan/ai/$1',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/plan\/(organic|paid)$/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan/$1',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/plan$/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/plan',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/organic/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/organic',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/paid/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/paid',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/audiences\/[^/]+/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/audiences/:audienceId',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/audiences/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/audiences',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/competitors\/[^/]+/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/competitors/:competitorId',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/competitors/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/competitors',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/experiments\/[^/]+\/(status|history)$/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/experiments/:experimentId/$1',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/kpi-scorecard\/[^/]+\/manual$/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/kpi-scorecard/:kpiId/manual',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/kpis\/[^/]+/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/kpis/:kpiId',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/kpis/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/kpis',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/gaps\/[^/]+/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/gaps/:gapId',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/gaps/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/gaps',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/evidence-links\/[^/]+/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/evidence-links/:linkId',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/evidence-links/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/evidence-links',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/readiness/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/readiness',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/submit/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/submit',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/approve/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/approve',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/request-changes/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/request-changes',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/reject/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/reject',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/comments/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/comments',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/decisions/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/decisions',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/approval/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/approval',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/revise/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/revise',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/clone/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/clone',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/ai\/propose\/(accept|reject)/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/ai/propose/$1',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+\/ai\/propose/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId/ai/propose',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions\/[^/]+/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions/:versionId',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/versions/,
      '/api/v1/brands/:brandId/strategies/:strategyId/versions',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+\/archive/,
      '/api/v1/brands/:brandId/strategies/:strategyId/archive',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/strategies\/[^/]+/,
      '/api/v1/brands/:brandId/strategies/:strategyId',
    )
    .replace(/\/api\/v1\/brands\/[^/]+\/strategies/, '/api/v1/brands/:brandId/strategies')
    .replace(
      /\/api\/v1\/brands\/[^/]+\/day-notes\/[^/]+/,
      '/api/v1/brands/:brandId/day-notes/:dayKey',
    )
    .replace(/\/api\/v1\/brands\/[^/]+\/day-notes/, '/api/v1/brands/:brandId/day-notes')
    .replace(
      /\/api\/v1\/brands\/[^/]+\/content-labels\/[^/]+/,
      '/api/v1/brands/:brandId/content-labels/:labelId',
    )
    .replace(/\/api\/v1\/brands\/[^/]+\/content-labels/, '/api/v1/brands/:brandId/content-labels')
    .replace(
      /\/api\/v1\/brands\/[^/]+\/content-templates\/[^/]+\/use/,
      '/api/v1/brands/:brandId/content-templates/:templateId/use',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/content-templates\/[^/]+/,
      '/api/v1/brands/:brandId/content-templates/:templateId',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/content-templates/,
      '/api/v1/brands/:brandId/content-templates',
    )
    .replace(
      /\/api\/v1\/content\/[^/]+\/channel-analytics/,
      '/api/v1/content/:contentId/channel-analytics',
    )
    .replace(
      /\/api\/v1\/content\/[^/]+\/analytics\/refresh/,
      '/api/v1/content/:contentId/analytics/refresh',
    )
    .replace(/\/api\/v1\/content\/[^/]+\/analytics/, '/api/v1/content/:contentId/analytics')
    .replace(/\/api\/v1\/content\/[^/]+\/labels/, '/api/v1/content/:contentId/labels')
    .replace(/\/api\/v1\/content\/[^/]+\/visibility/, '/api/v1/content/:contentId/visibility')
    .replace(
      /\/api\/v1\/content\/[^/]+\/preferred-audience/,
      '/api/v1/content/:contentId/preferred-audience',
    )

    .replace(
      /\/api\/v1\/brands\/[^/]+\/current-strategy/,
      '/api/v1/brands/:brandId/current-strategy',
    )
    .replace(
      /\/api\/v1\/brands\/[^/]+\/evidence\/[^/]+/,
      '/api/v1/brands/:brandId/evidence/:evidenceId',
    )
    .replace(
      /\/api\/v1\/inbox\/conversations\/[^/]+\/ai\/draft/,
      '/api/v1/inbox/conversations/:id/ai/draft',
    )
    .replace(
      /\/api\/v1\/inbox\/conversations\/[^/]+\/(reply|assign|notes|status)/,
      '/api/v1/inbox/conversations/:id/$1',
    )
    .replace(
      /\/api\/v1\/inbox\/messages\/[^/]+\/(hide|delete|like)/,
      '/api/v1/inbox/messages/:messageId/$1',
    )
    .replace(/\/api\/v1\/inbox\/conversations\/[^/]+/, '/api/v1/inbox/conversations/:id')
    .replace(/\/api\/v1\/listening\/rules\/[^/]+/, '/api/v1/listening/rules/:id')
    .replace(/\/api\/v1\/listening\/hits\/[^/]+/, '/api/v1/listening/hits/:id')
    .replace(/\/api\/v1\/listening\/alerts\/[^/]+/, '/api/v1/listening/alerts/:id')

    .replace(
      /\/api\/v1\/brands\/[^/]+\/ai\/captions\/rewrite/,
      '/api/v1/brands/:brandId/ai/captions/rewrite',
    )
    .replace(/\/api\/v1\/brands\/[^/]+\/ai\/captions/, '/api/v1/brands/:brandId/ai/captions')
    .replace(/\/api\/v1\/brands\/[^/]+\/ai\/alt-text/, '/api/v1/brands/:brandId/ai/alt-text')
    .replace(/\/api\/v1\/brands\/[^/]+\/ai\/ideas/, '/api/v1/brands/:brandId/ai/ideas')
    .replace(/\/api\/v1\/brands\/[^/]+\/ai\/hashtags/, '/api/v1/brands/:brandId/ai/hashtags')
    .replace(/\/api\/v1\/brands\/[^/]+\/ai\/generate/, '/api/v1/brands/:brandId/ai/generate')
    .replace(/\/api\/v1\/brands\/[^/]+/, '/api/v1/brands/:brandId');
  const key = `${method.toUpperCase()} ${normalized}`;
  for (const [k, v] of Object.entries(routeRequirements)) {
    const pattern = k
      .replace(':id', '[^/]+')
      .replace(':brandId', '[^/]+')
      .replace(':scanId', '[^/]+')
      .replace(':strategyId', '[^/]+')
      .replace(':versionId', '[^/]+')
      .replace(':audienceId', '[^/]+')
      .replace(':competitorId', '[^/]+')
      .replace(':kpiId', '[^/]+')
      .replace(':gapId', '[^/]+')
      .replace(':linkId', '[^/]+')
      .replace(':insightId', '[^/]+')
      .replace(':campaignId', '[^/]+')
      .replace(':contentId', '[^/]+')
      .replace(':deliverableId', '[^/]+')
      .replace(':annotationId', '[^/]+')
      .replace(':taskId', '[^/]+')
      .replace(':itemId', '[^/]+')
      .replace(':requestId', '[^/]+')
      .replace(':briefId', '[^/]+')
      .replace(':commentId', '[^/]+')
      .replace(':dayKey', '[^/]+')
      .replace(':labelId', '[^/]+')
      .replace(':templateId', '[^/]+')
      .replace(':evidenceId', '[^/]+')
      .replace(':userId', '[^/]+')
      .replace(':network', '[^/]+')
      .replace(':pageId', '[^/]+')
      .replace(':assetId', '[^/]+')
      .replace(':messageId', '[^/]+');
    if (
      new RegExp('^' + pattern.replace(/\//g, '\\/') + '$').test(`${method.toUpperCase()} ${path}`)
    )
      return v;
    if (k === key) return v;
  }
  return routeRequirements[`${method.toUpperCase()} ${path}`] ?? null;
}

@Injectable()
export class CapabilitiesGuard implements CanActivate {
  constructor(@Optional() private readonly reflector?: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const declared = this.reflector?.getAllAndOverride<string[] | undefined>(
      REQUIRE_CAPABILITIES_KEY,
      [context.getHandler(), context.getClass()],
    );
    const required = declared ?? matchRequirements(req.method, req.path);
    // Deny by default: a route behind this guard with no mapping is a configuration bug,
    // never an open door. Use @RequireCapabilities() (empty) for "any active member".
    if (!required) {
      throw new DomainError(
        'PERMISSION_DENIED',
        'Route has no capability mapping',
        403,
        'errors.permission_denied',
      );
    }
    if (!req.oma?.userId)
      throw new DomainError(
        'UNAUTHENTICATED',
        'Authentication required',
        401,
        'errors.unauthenticated',
      );
    if (!req.oma.tenantId)
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );

    // A user may hold more than one ACTIVE membership row in a tenant, so the
    // effective capability set is the union across those rows.
    const tenantId = req.oma.tenantId;
    const userId = req.oma.userId;
    // Cached for a few seconds per tenant+user (see identity-cache).
    const memberships = await membershipGrantsCache.getOrLoad(`${tenantId}:${userId}`, () =>
      loadMembershipGrants(tenantId, userId),
    );
    const primary = memberships[0];
    if (!primary)
      throw new DomainError(
        'PERMISSION_DENIED',
        'No active membership',
        403,
        'errors.permission_denied',
      );
    let caps = [...new Set(memberships.flatMap((m) => m.grants.map((g) => g.capabilityCode)))];
    if (
      caps.length === 0 &&
      memberships.some((m) => (m.displayRole ?? '').toLowerCase() === 'owner')
    ) {
      caps = [...(SYSTEM_PROFILES.COMPANY_OWNER ?? [])];
    }
    if (memberships.some((m) => membershipIsWorkspaceAdmin(m))) {
      caps = [...new Set([...caps, ...(SYSTEM_PROFILES.COMPANY_OWNER ?? [])])];
    }
    const workspaceAdmin = hasCapability(caps, 'tenant.manage');
    // Per-brand access: when the request targets one brand, non-admins must be a member of it
    // and their brand role narrows their workspace capabilities.
    const access = req.brandAccess ?? (await resolveBrandAccess(req.oma.tenantId, req.oma.userId));
    if (!access.all && !workspaceAdmin) {
      const brandId = await targetBrandId(req, req.oma.tenantId);
      if (brandId) {
        const role = access.roles.get(brandId);
        // 404, not 403: do not reveal that a brand the user cannot see exists.
        if (!role) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
        caps = capabilitiesForBrandRole(caps, role);
      }
    }
    if (
      !caps.includes('billing.manage') &&
      memberships.some((m) => {
        const role = (m.displayRole ?? '').toLowerCase();
        if (role === 'owner') return true;
        return m.grants.some(
          (g) =>
            g.sourceProfileCode === 'COMPANY_OWNER' || g.sourceProfileCode === 'PLATFORM_OWNER',
        );
      })
    ) {
      caps.push('billing.manage');
    }
    req.oma.capabilities = caps;
    req.oma.membershipId = primary.id;
    req.oma.membershipKind = (primary as { membershipKind?: string }).membershipKind ?? 'team';
    const anyOf =
      required.includes('billing.manage') && required.includes('platform.support.access');
    if (required.length > 0 && !hasCapability(caps, required, anyOf ? 'any' : 'all')) {
      throw new DomainError(
        'PERMISSION_DENIED',
        'Missing capability',
        403,
        'errors.permission_denied',
      );
    }
    return true;
  }
}

const ENTITY_ROUTES: Array<[RegExp, (id: string, tenantId: string) => Promise<string | null>]> = [
  [
    /^\/api\/v1\/content\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().contentItem.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/campaigns\/([^/]+)/,
    async (id, tenantId) =>
      (await getPrisma().campaign.findFirst({ where: { id, tenantId }, select: { brandId: true } }))
        ?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/tasks\/([^/]+)/,
    async (id, tenantId) =>
      (await getPrisma().workTask.findFirst({ where: { id, tenantId }, select: { brandId: true } }))
        ?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/requests\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().workRequest.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/deliverables\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().workDeliverable.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/media\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().mediaAsset.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/social-pages\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().socialPage.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
];

/** The single brand a request targets (path, entity, query or body), if any. */
export async function targetBrandId(req: Request, tenantId: string): Promise<string | null> {
  const m = /^\/api\/v1\/brands\/([^/]+)/.exec(req.path);
  if (m) return decodeURIComponent(m[1]!);
  for (const [re, lookup] of ENTITY_ROUTES) {
    const e = re.exec(req.path);
    // Unscoped lookup so a brand the user cannot see resolves (and then 404s) instead of
    // falling through to "no brand".
    if (e) return withoutBrandScope(() => lookup(decodeURIComponent(e[1]!), tenantId));
  }
  const q = req.query?.brandId ?? req.query?.brand_id;
  if (typeof q === 'string' && q.trim()) return q.trim();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const b = body.brandId ?? body.brand_id;
  return typeof b === 'string' && b.trim() ? b.trim() : null;
}

export type { BrandAccess };
