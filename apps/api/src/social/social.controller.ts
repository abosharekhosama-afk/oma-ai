import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { socialService } from '../container';

function ctx(req: Request) {
  if (!req.oma?.tenantId) {
    throw new DomainError(
      'TENANT_REQUIRED',
      'Active tenant required',
      409,
      'errors.tenant_required',
    );
  }
  return { tenantId: req.oma.tenantId, userId: req.oma.userId! };
}

@Controller()
export class SocialController {
  @Get('api/v1/brands/:brandId/social-pages')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  list(@Req() req: Request, @Param('brandId') brandId: string) {
    return socialService.list(ctx(req).tenantId, brandId);
  }

  @Put('api/v1/brands/:brandId/social-handles/:network')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  setHandle(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Param('network') network: string,
    @Body() body: { handle?: unknown },
  ) {
    const c = ctx(req);
    return socialService.setHandle(
      c.tenantId,
      c.userId,
      brandId,
      network,
      body?.handle,
      req.oma?.correlationId,
    );
  }

  @Post('api/v1/brands/:brandId/social-pages/oauth/:network/start')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  start(@Req() req: Request, @Param('brandId') brandId: string, @Param('network') network: string) {
    const c = ctx(req);
    return socialService.start(c.tenantId, c.userId, brandId, network);
  }

  /** Browser lands here from the network; validated by the single-use state + session user. */
  @Get('api/v1/social/oauth/:network/callback')
  @UseGuards(AuthGuard)
  async callback(
    @Req() req: Request,
    @Res() res: Response,
    @Param('network') network: string,
    @Query() q: { code?: string; state?: string; error?: string },
  ) {
    const url = await socialService.callback(
      { tenantId: req.oma?.tenantId, userId: req.oma?.userId },
      network,
      q,
    );
    res.redirect(302, url);
  }

  @Get('api/v1/social-pages/:pageId/reddit/subreddits')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  redditSubreddits(@Req() req: Request, @Param('pageId') pageId: string) {
    return socialService.redditSubreddits(ctx(req).tenantId, pageId);
  }

  @Get('api/v1/social-pages/:pageId/reddit/flairs')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  redditFlairs(
    @Req() req: Request,
    @Param('pageId') pageId: string,
    @Query('subreddit') subreddit: string,
  ) {
    return socialService.redditFlairs(ctx(req).tenantId, pageId, String(subreddit ?? ''));
  }

  @Get('api/v1/content/:contentId/publish-target-options')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  targetOptions(@Req() req: Request, @Param('contentId') contentId: string) {
    return socialService.getTargetOptions(ctx(req).tenantId, contentId);
  }

  @Put('api/v1/content/:contentId/publish-targets/:socialPageId/options')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  setTargetOptions(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Param('socialPageId') socialPageId: string,
    @Body() body: unknown,
  ) {
    const c = ctx(req);
    return socialService.setTargetOptions(c.tenantId, contentId, socialPageId, body, c.userId);
  }

  @Delete('api/v1/social-pages/:pageId')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  disconnect(@Req() req: Request, @Param('pageId') pageId: string) {
    const c = ctx(req);
    return socialService.disconnect(c.tenantId, c.userId, pageId);
  }

  @Post('api/v1/content/:contentId/publish-target')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  target(@Req() req: Request, @Param('contentId') contentId: string, @Body() body: unknown) {
    const c = ctx(req);
    return socialService.setPublishTarget(
      c.tenantId,
      contentId,
      body,
      c.userId,
      req.oma?.correlationId,
    );
  }
}
