import { SYSTEM_PROFILES } from './capabilities';

/**
 * Route → required capabilities table for the API capabilities guard.
 * Lives in domain (pure, testable without a generated Prisma client).
 * The guard denies unmapped routes by default, so every controller route
 * behind it MUST appear here — decorator metadata alone left ads and
 * adaptive-strategy routes returning 403 even for the workspace owner.
 */
export const ROUTE_REQUIREMENTS: Record<string, string[]> = {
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
  // Brand analytics sections on the analytics page (BrandPerformanceController)
  // and the A/B tests list beside them (AbTestController). These were
  // decorator-only, so the guard denied them by default — stacked 403
  // overlays for the workspace owner (live QA 2026-12-23).
  'GET /api/v1/brands/:brandId/analytics/performance': ['analytics.read'],
  'GET /api/v1/brands/:brandId/analytics/hooks': ['analytics.read'],
  'GET /api/v1/brands/:brandId/analytics/evidence-pack': ['analytics.read'],
  'GET /api/v1/brands/:brandId/ab-tests': ['content.read'],
  'GET /api/v1/content/:contentId/ab-test': ['content.read'],
  'POST /api/v1/content/:contentId/ab-test': ['content.create'],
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
  'GET /api/v1/brands/:brandId/meta-ads': ['ads.manage'],
  'POST /api/v1/brands/:brandId/meta-ads/oauth/start': ['ads.manage'],
  'GET /api/v1/brands/:brandId/meta-ads/accounts': ['ads.manage'],
  'POST /api/v1/brands/:brandId/meta-ads/account': ['ads.manage'],
  'POST /api/v1/brands/:brandId/meta-ads/sync': ['ads.manage'],
  'POST /api/v1/brands/:brandId/meta-ads/disconnect': ['ads.manage'],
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
  // Ads & Promotion + AI intelligence: every route requires the separate
  // ads.manage grant (owner/admin by default; approver/editor only when
  // explicitly granted). These MUST live in this table: the guard denies
  // unmapped routes by default, and decorator metadata alone left the
  // workspace owner with a live 403 on every ads screen.
  'GET /api/v1/ads/campaigns': ['ads.manage'],
  'POST /api/v1/ads/campaigns': ['ads.manage'],
  'GET /api/v1/ads/summary': ['ads.manage'],
  'GET /api/v1/ads/campaigns/:id': ['ads.manage'],
  'PATCH /api/v1/ads/campaigns/:id': ['ads.manage'],
  'POST /api/v1/ads/campaigns/:id/transition': ['ads.manage'],
  'POST /api/v1/ads/campaigns/:id/metrics/sync': ['ads.manage'],
  'GET /api/v1/ads/connections': ['ads.manage'],
  'POST /api/v1/ads/connections/:platform/connect': ['ads.manage'],
  'GET /api/v1/ads/connections/:platform/accounts': ['ads.manage'],
  'GET /api/v1/ads/connections/:platform/assets': ['ads.manage'],
  'POST /api/v1/ads/connections/:platform/select': ['ads.manage'],
  'POST /api/v1/ads/connections/:platform/disconnect': ['ads.manage'],
  'POST /api/v1/ads/connections/:platform/sync': ['ads.manage'],
  'POST /api/v1/ads/campaigns/:id/sync-now': ['ads.manage'],
  'POST /api/v1/ads/campaigns/:id/manage': ['ads.manage'],
  'POST /api/v1/ads/estimate': ['ads.manage'],
  'POST /api/v1/ads/kill-switch': ['ads.manage'],
  'GET /api/v1/ads/campaigns/:id/export.csv': ['ads.manage'],
  'GET /api/v1/ads/ai/suggestions': ['ads.manage'],
  'POST /api/v1/ads/ai/suggestions/:id/dismiss': ['ads.manage'],
  'POST /api/v1/ads/ai/suggestions/:id/snooze': ['ads.manage'],
  'GET /api/v1/ads/ai/warnings': ['ads.manage'],
  'POST /api/v1/ads/ai/warnings/:id/acknowledge': ['ads.manage'],
  'POST /api/v1/ads/ai/warnings/:id/apply': ['ads.manage'],
  'GET /api/v1/ads/ai/insights': ['ads.manage'],
  'GET /api/v1/ads/ai/listening-alerts': ['ads.manage'],
  'POST /api/v1/ads/ai/recompute': ['ads.manage'],
  'GET /api/v1/ads/campaigns/:id/ai-analysis': ['ads.manage'],
  'POST /api/v1/ads/campaigns/:id/variants/generate': ['ads.manage'],
  'GET /api/v1/ads/campaigns/:id/variants': ['ads.manage'],
  // Measurement centre (Meta Pixel/CAPI, tracked links, spend-vs-conversion):
  // same ads.manage grant. GET /r/:slug is intentionally public (no guard)
  // and therefore absent here — it only redirects to a pre-registered
  // http(s) destination and counts the click.
  'GET /api/v1/ads/measurement': ['ads.manage'],
  'PUT /api/v1/ads/measurement/config': ['ads.manage'],
  'POST /api/v1/ads/measurement/events': ['ads.manage'],
  'POST /api/v1/ads/measurement/test-event': ['ads.manage'],
  'POST /api/v1/ads/measurement/links': ['ads.manage'],
  'GET /api/v1/ads/measurement/links': ['ads.manage'],
  'GET /api/v1/ads/measurement/summary': ['ads.manage'],
  // Adaptive (self-adjusting) strategy: same deny-by-default lesson.
  'GET /api/v1/brands/:brandId/adaptive-strategy': ['strategy.read'],
  'POST /api/v1/brands/:brandId/adaptive-strategy/recompute': ['strategy.edit'],
  'POST /api/v1/brands/:brandId/adaptive-strategy/proposals/:proposalId/decide': [
    'strategy.approve',
  ],
  'POST /api/v1/brands/:brandId/adaptive-strategy/suggestions/:suggestionId/decide': [
    'strategy.edit',
  ],
  'POST /api/v1/brands/:brandId/adaptive-strategy/predict/:itemId': ['strategy.edit'],
  // Publish & promotion timing intelligence: same deny-by-default lesson.
  'GET /api/v1/brands/:brandId/publish-timing': ['strategy.read'],
  'POST /api/v1/brands/:brandId/publish-timing/recompute': ['strategy.edit'],
  // Scheduler intelligence + agent API: same deny-by-default lesson.
  // Agent routes are authenticated by scoped API key (draft/propose/read
  // only, never publish/spend); the capability listed is the human
  // equivalent enforced as a key scope, and they are registered here so
  // the route-matching test covers every path.
  'GET /api/v1/brands/:brandId/scheduler': ['strategy.read'],
  'POST /api/v1/brands/:brandId/scheduler/slots': ['content.schedule'],
  'DELETE /api/v1/brands/:brandId/scheduler/slots/:slotId': ['content.schedule'],
  'POST /api/v1/brands/:brandId/scheduler/fill/apply': ['content.schedule'],
  'POST /api/v1/brands/:brandId/scheduler/reschedule/propose': ['content.schedule'],
  'POST /api/v1/brands/:brandId/scheduler/reschedule/:proposalId/decide': ['content.schedule'],
  'POST /api/v1/brands/:brandId/scheduler/copy': ['content.create'],
  'POST /api/v1/brands/:brandId/scheduler/evergreen': ['content.update'],
  'POST /api/v1/brands/:brandId/scheduler/evergreen/:evergreenId/recycle': ['content.create'],
  'GET /api/v1/brands/:brandId/scheduler/export.csv': ['analytics.read'],
  'POST /api/v1/brands/:brandId/scheduler/templates': ['content.create'],
  'POST /api/v1/brands/:brandId/scheduler/hashtag-groups': ['content.update'],
  'GET /api/v1/agent-keys': ['tenant.manage'],
  'POST /api/v1/agent-keys': ['tenant.manage'],
  'DELETE /api/v1/agent-keys/:keyId': ['tenant.manage'],
  'POST /api/v1/agent/brands/:brandId/drafts': ['content.create'],
  'POST /api/v1/agent/brands/:brandId/schedule-proposals': ['content.schedule'],
  'GET /api/v1/agent/brands/:brandId/analytics': ['analytics.read'],
  // Automation rules: tenant.manage, same table requirement.
  'GET /api/v1/automation/rules': ['tenant.manage'],
  'POST /api/v1/automation/rules': ['tenant.manage'],
  'PATCH /api/v1/automation/rules/:ruleId': ['tenant.manage'],
  'DELETE /api/v1/automation/rules/:ruleId': ['tenant.manage'],
  'GET /api/v1/automation/runs': ['tenant.manage'],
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
  for (const [k, v] of Object.entries(ROUTE_REQUIREMENTS)) {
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
      .replace(':messageId', '[^/]+')
      .replace(':platform', '[^/]+')
      .replace(':proposalId', '[^/]+')
      .replace(':suggestionId', '[^/]+')
      .replace(':slotId', '[^/]+')
      .replace(':evergreenId', '[^/]+')
      .replace(':keyId', '[^/]+')
      .replace(':ruleId', '[^/]+');
    if (
      new RegExp('^' + pattern.replace(/\//g, '\\/') + '$').test(`${method.toUpperCase()} ${path}`)
    )
      return v;
    if (k === key) return v;
  }
  return ROUTE_REQUIREMENTS[`${method.toUpperCase()} ${path}`] ?? null;
}

/**
 * Effective workspace capabilities for a user's ACTIVE memberships in ONE
 * tenant (the caller scopes the membership query by tenantId, so grants
 * from another tenant can never leak in).
 *
 * Owner/admin memberships expand to the full current COMPANY_OWNER profile,
 * so capabilities added after the workspace was created (strategy.read,
 * ads.manage, …) reach the owner even when the stored grant snapshot
 * predates them. Approver/editor memberships get NO such expansion:
 * ads.manage stays a separate explicit grant for them.
 */
export function resolveEffectiveCapabilities(
  memberships: Array<{
    displayRole: string | null;
    grants: Array<{ capabilityCode: string; sourceProfileCode: string | null }>;
  }>,
): string[] {
  let caps = [...new Set(memberships.flatMap((m) => m.grants.map((g) => g.capabilityCode)))];
  if (
    caps.length === 0 &&
    memberships.some((m) => (m.displayRole ?? '').trim().toLowerCase() === 'owner')
  ) {
    caps = [...(SYSTEM_PROFILES.COMPANY_OWNER ?? [])];
  }
  if (memberships.some((m) => isWorkspaceAdminMembership(m))) {
    caps = [...new Set([...caps, ...(SYSTEM_PROFILES.COMPANY_OWNER ?? [])])];
  }
  return caps;
}

/** Workspace-wide admin shape: owner/admin role or tenant.manage/owner/admin profile grant. */
export function isWorkspaceAdminMembership(m: {
  displayRole: string | null;
  grants: Array<{ capabilityCode: string; sourceProfileCode: string | null }>;
}): boolean {
  const role = (m.displayRole ?? '').trim().toLowerCase();
  if (
    role === 'owner' ||
    role === 'company_owner' ||
    role === 'platform_owner' ||
    role === 'administrator' ||
    role === 'admin'
  )
    return true;
  return m.grants.some(
    (g) =>
      g.capabilityCode === 'tenant.manage' ||
      g.sourceProfileCode === 'COMPANY_OWNER' ||
      g.sourceProfileCode === 'PLATFORM_OWNER' ||
      g.sourceProfileCode === 'ADMIN',
  );
}
