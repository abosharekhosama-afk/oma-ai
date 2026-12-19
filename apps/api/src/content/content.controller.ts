import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { DomainError } from '@oma/domain';
import { contentService } from '../container';
import { resolveBrandAccess } from '../brand/brand-access';
import { loadPostAnalytics, queuePostInsightsRefresh } from './post-analytics';

@Controller()
@UseGuards(AuthGuard, CapabilitiesGuard)
export class ContentController {
  private requireTenant(req: Request) {
    if (!req.oma?.tenantId) {
      throw new DomainError('TENANT_REQUIRED', 'Tenant required', 403, 'errors.tenant_required');
    }
  }

  /** Clients (membershipKind) and brand VIEWER guests must not see hide-from-clients posts. */
  private async isClientAudience(req: Request, brandId?: string): Promise<boolean> {
    if ((req.oma!.membershipKind ?? 'team') === 'client') return true;
    const caps = req.oma!.capabilities ?? [];
    // Guest/client capability profiles have content.read but not content.update.
    if (
      caps.includes('content.read') &&
      !caps.includes('content.update') &&
      !caps.includes('tenant.manage')
    ) {
      return true;
    }
    if (!brandId) return false;
    const access =
      req.brandAccess ?? (await resolveBrandAccess(req.oma!.tenantId!, req.oma!.userId!));
    if (access.all) return false;
    return access.roles.get(brandId) === 'VIEWER';
  }

  @Get('api/v1/brands/:brandId/content')
  async list(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Query('campaignId') campaignId?: string,
    @Query('status') status?: string,
    @Query('track') track?: string,
    @Query('channel') channel?: string,
    @Query('q') q?: string,
    @Query('includeArchived') includeArchived?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('calendar_state') calendarState?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('include_undated') includeUndated?: string,
  ) {
    this.requireTenant(req);
    return contentService.list(req.oma!.tenantId!, brandId, {
      calendarState,
      from,
      to,
      includeUndated: includeUndated === 'true' || includeUndated === '1',
      campaignId,
      status,
      track,
      channel,
      q,
      includeArchived: includeArchived === 'true' || includeArchived === '1',
      cursor,
      limit: limit ? Number(limit) : undefined,
      clientAudience: await this.isClientAudience(req, brandId),
    });
  }

  @Post('api/v1/brands/:brandId/content')
  @UseGuards(CsrfGuard)
  async create(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    this.requireTenant(req);
    return contentService.create(
      req.oma!.tenantId!,
      req.oma!.userId!,
      brandId,
      body as never,
      req.oma!.correlationId,
    );
  }

  @Get('api/v1/content/:contentId/schedule-readiness')
  async scheduleReadiness(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.scheduleReadiness(req.oma!.tenantId!, contentId);
  }

  /** Per-level approval progress for the stepper (DEC-026). */
  @Get('api/v1/content/:contentId/approval')
  async approvalProgress(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.approvalProgress(req.oma!.tenantId!, contentId);
  }

  /** Workspace default multi-level approval plan (DEC-026). */
  @Get('api/v1/workspace/approval-levels')
  async workspaceLevels(@Req() req: Request) {
    this.requireTenant(req);
    return contentService.getApprovalLevels(req.oma!.tenantId!, null);
  }

  @Put('api/v1/workspace/approval-levels')
  @UseGuards(CsrfGuard)
  async putWorkspaceLevels(@Req() req: Request, @Body() body: unknown) {
    this.requireTenant(req);
    return contentService.setApprovalLevels(
      req.oma!.tenantId!,
      req.oma!.userId!,
      null,
      body,
      req.oma!.correlationId,
    );
  }

  /** Brand plan (used when the brand overrides approvals with mode multi_level). */
  @Get('api/v1/brands/:brandId/approval-levels')
  async brandLevels(@Req() req: Request, @Param('brandId') brandId: string) {
    this.requireTenant(req);
    return contentService.getApprovalLevels(req.oma!.tenantId!, brandId);
  }

  @Put('api/v1/brands/:brandId/approval-levels')
  @UseGuards(CsrfGuard)
  async putBrandLevels(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: unknown,
  ) {
    this.requireTenant(req);
    return contentService.setApprovalLevels(
      req.oma!.tenantId!,
      req.oma!.userId!,
      brandId,
      body,
      req.oma!.correlationId,
    );
  }

  @Get('api/v1/content/:contentId/channel-analytics')
  async channelAnalytics(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Query('channel') channel?: string,
    @Query('refresh') refresh?: string,
  ) {
    this.requireTenant(req);
    const shouldRefresh = refresh === '1' || refresh === 'true';
    return contentService.channelAnalytics(req.oma!.tenantId!, contentId, channel, shouldRefresh);
  }

  /** Per-post Analytics & Engagement (post card tab): per-target metrics, history, comparison. */
  @Get('api/v1/content/:contentId/analytics')
  async postAnalytics(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    const data = await loadPostAnalytics(req.oma!.tenantId!, contentId, {
      isClientAudience: (brandId) => this.isClientAudience(req, brandId),
    });
    return { data };
  }

  /** Queue an immediate insights fetch (worker insights queue) for this post's targets. */
  @Post('api/v1/content/:contentId/analytics/refresh')
  @UseGuards(CsrfGuard)
  async refreshPostAnalytics(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { target_id?: unknown } | undefined,
  ) {
    this.requireTenant(req);
    const targetId = typeof body?.target_id === 'string' && body.target_id ? body.target_id : null;
    const result = await queuePostInsightsRefresh(req.oma!.tenantId!, req.oma!.userId!, contentId, {
      targetId,
    });
    return { data: result };
  }

  @Get('api/v1/content/:contentId')
  async get(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    const full = await contentService.get(req.oma!.tenantId!, contentId);
    const data = (full as { data?: { brand_id?: string; client_visible?: boolean } }).data;
    if (
      data &&
      data.client_visible === false &&
      (await this.isClientAudience(req, data.brand_id))
    ) {
      // Same 404 as a missing post — do not reveal hidden items to clients/VIEWER guests.
      // DomainError already imported
      throw new DomainError('NOT_FOUND', 'Content not found', 404, 'errors.not_found');
    }
    return full;
  }

  @Patch('api/v1/content/:contentId')
  @UseGuards(CsrfGuard)
  async update(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: Record<string, unknown>,
  ) {
    this.requireTenant(req);
    return contentService.update(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body as never,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/request-approval')
  @UseGuards(CsrfGuard)
  async requestApproval(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { note?: { en: string; ar?: string } | string },
  ) {
    this.requireTenant(req);
    return contentService.requestApproval(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body?.note,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/approve')
  @UseGuards(CsrfGuard)
  async approve(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { note?: { en: string; ar?: string } | string; level?: number },
  ) {
    this.requireTenant(req);
    return contentService.approve(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body?.note,
      req.oma!.correlationId,
      typeof body?.level === 'number' ? body.level : null,
    );
  }

  @Post('api/v1/content/:contentId/request-changes')
  @UseGuards(CsrfGuard)
  async requestChanges(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { note: { en: string; ar?: string } | string },
  ) {
    this.requireTenant(req);
    return contentService.requestChanges(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body.note,
      req.oma!.correlationId,
    );
  }

  /** Explicit unlock of approved content (DEC-025). Body: `{ reason }` (required). */
  @Post('api/v1/content/:contentId/reopen')
  @UseGuards(CsrfGuard)
  async reopen(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { reason?: string } | undefined,
  ) {
    this.requireTenant(req);
    return contentService.reopen(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body?.reason,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/reject')
  @UseGuards(CsrfGuard)
  async reject(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { note?: { en: string; ar?: string } | string },
  ) {
    this.requireTenant(req);
    return contentService.reject(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body?.note,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/mark-published')
  @UseGuards(CsrfGuard)
  async markPublished(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.markPublishedSample(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/publish-now')
  @UseGuards(CsrfGuard)
  async publishNow(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.publishNow(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/ungroup')
  @UseGuards(CsrfGuard)
  async ungroup(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.ungroup(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/detach')
  @UseGuards(CsrfGuard)
  async detach(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { socialPageId?: string; social_page_id?: string },
  ) {
    this.requireTenant(req);
    const socialPageId = body.socialPageId ?? body.social_page_id;
    if (!socialPageId) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'socialPageId required',
        400,
        'errors.validation_failed',
      );
    }
    return contentService.detachPublishTarget(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      socialPageId,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/copy-to')
  @UseGuards(CsrfGuard)
  async copyTo(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body()
    body: { brandId?: string; brand_id?: string; socialPageId?: string; social_page_id?: string },
  ) {
    this.requireTenant(req);
    const brandId = body.brandId ?? body.brand_id;
    if (!brandId) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'brandId required',
        400,
        'errors.validation_failed',
      );
    }
    return contentService.copyTo(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      { brandId, socialPageId: body.socialPageId ?? body.social_page_id ?? null },
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/preferred-audience')
  @UseGuards(CsrfGuard)
  async preferredAudience(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { audience?: string | null },
  ) {
    this.requireTenant(req);
    return contentService.setPreferredAudience(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body.audience ?? null,
      req.oma!.correlationId,
    );
  }

  @Patch('api/v1/content/:contentId/comments/:commentId')
  @UseGuards(CsrfGuard)
  async updateComment(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Param('commentId') commentId: string,
    @Body() body: { body: { en: string; ar?: string } | string },
  ) {
    this.requireTenant(req);
    return contentService.updateComment(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      commentId,
      body.body,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/comments/:commentId/resolve')
  @UseGuards(CsrfGuard)
  async resolveComment(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Param('commentId') commentId: string,
    @Body() body: { resolved?: boolean },
  ) {
    this.requireTenant(req);
    return contentService.resolveComment(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      commentId,
      body?.resolved !== false,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/comments/:commentId/react')
  @UseGuards(CsrfGuard)
  async reactComment(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Param('commentId') commentId: string,
    @Body() body: { emoji: string },
  ) {
    this.requireTenant(req);
    return contentService.reactToComment(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      commentId,
      body.emoji,
      req.oma!.correlationId,
    );
  }

  @Get('api/v1/content/:contentId/comments')
  async listComments(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.listComments(req.oma!.tenantId!, contentId);
  }

  @Post('api/v1/content/:contentId/comments')
  @UseGuards(CsrfGuard)
  async addComment(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body()
    body: {
      body: { en: string; ar?: string } | string;
      internal?: boolean;
      parent_id?: string | null;
      attachment_media_ids?: string[];
    },
  ) {
    this.requireTenant(req);
    return contentService.addComment(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body.body,
      req.oma!.correlationId,
      {
        internal: body.internal,
        parentId: body.parent_id,
        attachmentMediaIds: body.attachment_media_ids,
      },
    );
  }

  @Delete('api/v1/content/:contentId/comments/:commentId')
  @UseGuards(CsrfGuard)
  async deleteComment(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Param('commentId') commentId: string,
  ) {
    this.requireTenant(req);
    return contentService.deleteComment(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      commentId,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/enqueue')
  @UseGuards(CsrfGuard)
  async enqueue(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.enqueue(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/ai-review')
  @UseGuards(CsrfGuard)
  async confirmAiReview(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { note?: { en: string; ar?: string } | string },
  ) {
    this.requireTenant(req);
    return contentService.confirmAiReview(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body?.note,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/schedule')
  @UseGuards(CsrfGuard)
  async schedule(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { scheduledAt: string; timezone?: string },
  ) {
    this.requireTenant(req);
    return contentService.schedule(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      body,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/unschedule')
  @UseGuards(CsrfGuard)
  async unschedule(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.unschedule(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/archive')
  @UseGuards(CsrfGuard)
  async archive(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.archive(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      req.oma!.correlationId,
    );
  }

  @Post('api/v1/content/:contentId/duplicate')
  @UseGuards(CsrfGuard)
  async duplicate(@Req() req: Request, @Param('contentId') contentId: string) {
    this.requireTenant(req);
    return contentService.duplicate(
      req.oma!.tenantId!,
      req.oma!.userId!,
      contentId,
      req.oma!.correlationId,
    );
  }

  @Get('api/v1/brands/:brandId/content-preferences')
  async getPrefs(@Req() req: Request, @Param('brandId') brandId: string) {
    this.requireTenant(req);
    return contentService.getPreferences(req.oma!.tenantId!, brandId);
  }

  @Patch('api/v1/brands/:brandId/content-preferences')
  @UseGuards(CsrfGuard)
  async patchPrefs(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body()
    body: {
      approvalPolicy?: 'NONE' | 'OPTIONAL' | 'REQUIRED' | null;
      approvalMode?: 'none' | 'optional' | 'required' | 'multi_level' | null;
      requiredApprovers?: number;
      scheduleOnApproval?: boolean;
      lockAfterApproval?: boolean;
      reminderPendingApprovals?: boolean;
      defaultTimezone?: string;
      previewStyle?: string;
      accentColor?: string | null;
    },
  ) {
    this.requireTenant(req);
    return contentService.updatePreferences(req.oma!.tenantId!, brandId, body);
  }
}
