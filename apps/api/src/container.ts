import { AuditService } from './audit/audit.service';
import { IdentityService } from './identity/identity.service';
import { EmailVerificationService } from './identity/email-verification.service';
import { TenantService } from './tenant/tenant.service';
import { BrandService } from './brand/brand.service';
import { BrandAdminService } from './brand/brand-admin.service';
import { SocialService } from './social/social.service';
import { WebsiteSourceService } from './brand/website-source.service';
import { ScanService } from './brand/scan.service';
import { DiscoveryService } from './discovery/discovery.service';
import { CatalogService } from './catalog/catalog.service';
import { WeeklyPicksService } from './catalog/weekly-picks.service';
import { EvidenceService } from './discovery/evidence.service';
import { ProfileService } from './intelligence/profile.service';
import { InsightService } from './intelligence/insight.service';
import { ApprovalService } from './intelligence/approval.service';
import { StrategyService } from './strategy/strategy.service';
import { PaidExecutionService } from './strategy/paid-execution.service';
import { MetaAdsService } from './strategy/meta-ads.service';
import { StrategyKpiScorecardService } from './strategy/strategy-kpi-scorecard.service';
import { StrategyPlanService } from './strategy/strategy-plan.service';
import { StrategyMonthlyReviewService } from './strategy/strategy-monthly-review.service';
import { StrategyReviewApplyService } from './strategy/strategy-review-apply.service';
import { ContentGapsService } from './strategy/content-gaps.service';
import { BriefService } from './brief/brief.service';
import { StrategyPlanRequestsService } from './strategy/strategy-plan-requests.service';
import { CampaignService } from './content/campaign.service';
import { ContentService } from './content/content.service';
import { ContentExtrasService } from './content/content-extras.service';
import { OpsService } from './content/ops.service';
import { WorkDriveService } from './media/workdrive.service';
import { MediaService } from './media/media.service';
import { PlatformAdminService } from './platform/platform-admin.service';
import { SupportCaseService } from './platform/support-case.service';
import { SupportService } from './platform/support.service';
import { SeoService } from './brand/seo.service';

export const auditService = new AuditService();
export const identityService = new IdentityService(auditService);
export const emailVerificationService = new EmailVerificationService(auditService);
export const platformAdminService = new PlatformAdminService(auditService);
export const supportCaseService = new SupportCaseService(auditService);
export const supportService = new SupportService(auditService, identityService);
export const tenantService = new TenantService(auditService);
export const brandService = new BrandService(auditService);
export const brandAdminService = new BrandAdminService(auditService);
export const socialService = new SocialService(auditService);
export const websiteSourceService = new WebsiteSourceService(auditService, brandService);
export const scanService = new ScanService(auditService, brandService);
export const discoveryService = new DiscoveryService();
export const catalogService = new CatalogService();
export const weeklyPicksService = new WeeklyPicksService(auditService);
export const evidenceService = new EvidenceService();
export const profileService = new ProfileService(auditService);
export const insightService = new InsightService(auditService);
export const approvalService = new ApprovalService(auditService, profileService);
export const strategyService = new StrategyService(auditService);
export const paidExecutionService = new PaidExecutionService(auditService);
export const metaAdsService = new MetaAdsService(auditService);
export const strategyKpiScorecardService = new StrategyKpiScorecardService(auditService);
export const strategyPlanService = new StrategyPlanService(auditService);
export const strategyMonthlyReviewService = new StrategyMonthlyReviewService(
  auditService,
  strategyService,
  strategyPlanService,
  strategyKpiScorecardService,
  paidExecutionService,
);
export const strategyReviewApplyService = new StrategyReviewApplyService(auditService);
export const contentGapsService = new ContentGapsService(auditService);
export const briefService = new BriefService(auditService);
export const seoService = new SeoService(auditService, briefService);
export const campaignService = new CampaignService(auditService);
export const contentService = new ContentService(auditService);
export const contentExtrasService = new ContentExtrasService(auditService, contentService);
export const opsService = new OpsService(auditService);
export const strategyPlanRequestsService = new StrategyPlanRequestsService(
  auditService,
  opsService,
  briefService,
);
export const workDriveService = new WorkDriveService(auditService);
export const mediaService = new MediaService(auditService, workDriveService);
