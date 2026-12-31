import { IdentityCacheMiddleware } from './common/middleware/identity-cache.middleware';
import { SocialController } from './social/social.controller';
import { MediaController, WorkDriveController } from './media/media.controller';
import { WorkDriveWebhookController } from './media/workdrive-webhook.controller';
import { BrandScopeMiddleware } from './common/middleware/brand-scope.middleware';
import { PlatformAdminSupportMiddleware } from './common/middleware/platform-admin-support.middleware';
import { ActivityController, HomeController } from './home/home.controller';
import { HomeBrandsController } from './home/home-brands.controller';
import { WorkspaceSettingsController } from './workspace/workspace-settings.controller';
import { SsoSettingsController } from './workspace/sso.controller';
import { PublishQueuesController } from './workspace/publish-queues.controller';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DomainExceptionFilter } from './common/filters/domain-exception.filter';
import { CorrelationMiddleware } from './common/middleware/correlation.middleware';
import { RateLimitGuard } from './common/guards/rate-limit.guard';
import { CapabilitiesGuard } from './common/guards/capabilities.guard';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor';
import { AnalyticsInvalidationInterceptor } from './common/interceptors/analytics-invalidation.interceptor';
import { HealthController } from './health/health.controller';
import { AuthController } from './identity/auth.controller';
import { RecoveryController } from './identity/recovery.controller';
import { EmailVerificationController } from './identity/email-verification.controller';
import { AuditController } from './audit/audit.controller';
import { TenantController } from './tenant/tenant.controller';
import { MembershipController } from './tenant/membership.controller';
import { CapabilityController } from './tenant/capability.controller';
import { JobsController } from './jobs/jobs.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { AnalyticsController } from './analytics/analytics.controller';
import { BrandPerformanceController } from './analytics/brand-performance.controller';
import { CompetitorAnalyticsController } from './competitor-analytics/competitor-analytics.controller';
import { AccountController } from './account/account.controller';
import { BrandController } from './brand/brand.controller';
import { WebsiteController } from './brand/website.controller';
import { ScanController } from './brand/scan.controller';
import { SeoController } from './brand/seo.controller';
import { DiscoveryController } from './discovery/discovery.controller';
import { CatalogController } from './catalog/catalog.controller';
import { WeeklyPicksController } from './catalog/weekly-picks.controller';
import { ProfileController } from './intelligence/profile.controller';
import { StrategyController } from './strategy/strategy.controller';
import { PaidExecutionController } from './strategy/paid-execution.controller';
import { StrategyMonthlyReviewController } from './strategy/strategy-monthly-review.controller';
import { AdaptiveStrategyController } from './strategy/adaptive-strategy.controller';
import { PublishTimingController } from './analytics/publish-timing.controller';
import {
  AgentApiController,
  AgentKeysController,
  SchedulerController,
} from './scheduler/scheduler.controller';
import { ContentGapsController } from './strategy/content-gaps.controller';
import { MetaAdsController } from './strategy/meta-ads.controller';
import { BriefController } from './brief/brief.controller';
import { DemoController } from './demo/demo.controller';
import { CampaignController } from './content/campaign.controller';
import { ContentController } from './content/content.controller';
import { OpsController } from './content/ops.controller';
import { ContentExtrasController } from './content/content-extras.controller';
import { AiController } from './ai/ai.controller';
import { ContentGenerationController } from './ai/content-generation.controller';
import { AbTestController } from './content/ab-test.controller';
import { BillingController } from './billing/billing.controller';
import { BillingAdminController } from './billing/billing-admin.controller';
import { BillingWebhookController } from './billing/billing-webhook.controller';
import { InboxController } from './inbox/inbox.controller';
import { ListeningController } from './listening/listening.controller';
import { WebhooksController } from './webhooks/webhooks.controller';
import { PlatformAdminController } from './platform/platform-admin.controller';
import { PlatformHealthController } from './platform/platform-health.controller';
import { HelpdeskController } from './helpdesk/helpdesk.controller';
import { AutomationController } from './automation/automation.controller';
import { AdsController } from './ads/ads.controller';
import { AdsAiController } from './ads/ads-ai.controller';
import {
  MeasurementController,
  TrackedLinkRedirectController,
} from './ads/measurement.controller';
import { SupportController } from './platform/support.controller';
import { SearchController } from './search/search.controller';
import { ExportController } from './export/export.controller';

@Module({
  controllers: [
    HealthController,
    AuthController,
    RecoveryController,
    EmailVerificationController,
    AuditController,
    TenantController,
    MembershipController,
    CapabilityController,
    JobsController,
    NotificationsController,
    AnalyticsController,
    BrandPerformanceController,
    CompetitorAnalyticsController,
    AccountController,
    BrandController,
    WebsiteController,
    ScanController,
    SeoController,
    DiscoveryController,
    CatalogController,
    WeeklyPicksController,
    ProfileController,
    StrategyController,
    PaidExecutionController,
    StrategyMonthlyReviewController,
    AdaptiveStrategyController,
    PublishTimingController,
    SchedulerController,
    AgentKeysController,
    AgentApiController,
    ContentGapsController,
    MetaAdsController,
    BriefController,
    DemoController,
    CampaignController,
    ContentController,
    ContentExtrasController,
    OpsController,
    AiController,
    ContentGenerationController,
    AbTestController,
    WorkspaceSettingsController,
    SsoSettingsController,
    PublishQueuesController,
    HomeController,
    HomeBrandsController,
    ActivityController,
    SocialController,
    WorkDriveController,
    MediaController,
    BillingController,
    BillingAdminController,
    BillingWebhookController,
    WorkDriveWebhookController,
    InboxController,
    ListeningController,
    WebhooksController,
    PlatformAdminController,
    PlatformHealthController,
    SupportController,
    HelpdeskController,
    AutomationController,
    AdsController,
    AdsAiController,
    MeasurementController,
    TrackedLinkRedirectController,
    SearchController,
    ExportController,
  ],
  providers: [
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    // Registered so @UseGuards(CapabilitiesGuard) resolves with a real
    // Reflector and @RequireCapabilities metadata is actually read.
    CapabilitiesGuard,
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AnalyticsInvalidationInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(
        CorrelationMiddleware,
        IdentityCacheMiddleware,
        BrandScopeMiddleware,
        PlatformAdminSupportMiddleware,
      )
      .forRoutes('*');
  }
}
