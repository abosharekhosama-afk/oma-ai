import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { emailVerificationService } from '../container';

function userIdOf(req: Request): string {
  const id = req.oma?.userId;
  if (!id) {
    throw new DomainError(
      'UNAUTHENTICATED',
      'Authentication required',
      401,
      'errors.unauthenticated',
    );
  }
  return id;
}

/** All routes are reachable by a signed-in but not yet verified user (see AuthGuard). */
@Controller('api/v1/auth/verify-email')
export class EmailVerificationController {
  @Get('status')
  @UseGuards(AuthGuard)
  async status(@Req() req: Request) {
    return { data: await emailVerificationService.status(userIdOf(req)) };
  }

  /** Send a new code (also the "resend" button). */
  @Post('send')
  @HttpCode(200)
  @UseGuards(AuthGuard, CsrfGuard)
  async send(@Req() req: Request, @Body() body?: { locale?: string }) {
    return { data: await emailVerificationService.send(userIdOf(req), { locale: body?.locale }) };
  }

  @Post('confirm')
  @HttpCode(200)
  @UseGuards(AuthGuard, CsrfGuard)
  async confirm(@Req() req: Request, @Body() body: { code?: string }) {
    return { data: await emailVerificationService.confirm(userIdOf(req), body?.code) };
  }

  /** Wrong address? Switch to another one and receive a new code there. */
  @Post('change-email')
  @HttpCode(200)
  @UseGuards(AuthGuard, CsrfGuard)
  async changeEmail(@Req() req: Request, @Body() body: { email?: string; locale?: string }) {
    return {
      data: await emailVerificationService.changeEmail(userIdOf(req), body?.email, {
        locale: body?.locale,
      }),
    };
  }
}
