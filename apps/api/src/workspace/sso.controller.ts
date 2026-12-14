import { Body, Controller, Get, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { getPrisma } from '@oma/db';
import { DomainError, newId, normalizeSsoDomain, parseSsoRoleMapping } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { AuditService } from '../audit/audit.service';
import { billingService } from '../billing/billing.service';
import { authCallbackRedirectUri } from '../identity/oauth-providers.service';
import {
  disableSsoUser,
  encryptSsoSecret,
  getTenantSsoConfig,
  newDnsToken,
  serializeSsoConfig,
  testSsoConnection,
  verifySsoDomainDns,
  type SsoDraft,
} from '../identity/sso.service';

const audit = new AuditService();
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

type SsoBody = SsoDraft & {
  enabled?: boolean;
  enforce_sso?: boolean;
  jit_enabled?: boolean;
  client_id?: string;
  client_secret?: string;
  userinfo_url?: string;
  saml_certificate?: string;
  role_mapping?: Array<{ group: string; role: string }>;
  default_role?: string;
  break_glass_user_id?: string | null;
};

function tenantOf(req: Request): string {
  if (!req.oma?.tenantId) {
    throw new DomainError(
      'TENANT_REQUIRED',
      'Active tenant required',
      409,
      'errors.tenant_required',
    );
  }
  return req.oma.tenantId;
}

function spUrls() {
  const redirect = authCallbackRedirectUri('sso');
  const origin = redirect.replace(/\/api\/v1\/auth\/sso\/callback$/, '');
  return {
    acs_url: redirect,
    redirect_uri: redirect,
    sp_entity_id: `${origin}/api/v1/auth/sso/metadata`,
  };
}

// Global prefix is empty (main.ts), so the api/v1 segment belongs in the path like every
// other controller; without it GET /api/v1/workspace/sso 404s and the settings panel can
// only show the generic errors.http message instead of the Agency upgrade gate.
@Controller('api/v1/workspace/sso')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class SsoSettingsController {
  // Any active member may read: the plan gate must answer before any capability
  // check, otherwise a Starter workspace (even its owner, if the resolved
  // capability set lacks tenant.manage) sees a permission error instead of the
  // Agency upgrade gate. The Agency form below still requires tenant.manage,
  // and every mutation keeps the class-level requirement per-method.
  @Get()
  @RequireCapabilities()
  async get(@Req() req: Request) {
    const tenantId = tenantOf(req);
    // Plan gate first: a workspace without SSO (Starter/Pro) gets the upgrade-gate payload
    // with a 200, never a 402 or a config/members/activity read it cannot use. Mutations
    // below still assertFeature and answer 402 PLAN_FEATURE_REQUIRED.
    const { planCode, enabled } = await billingService.featureAccess(tenantId, 'sso');
    if (!enabled) {
      return {
        data: {
          config: null,
          plan_sso_enabled: false,
          plan_code: planCode,
          ...spUrls(),
          members: [],
          activity: [],
        },
      };
    }
    if (!(req.oma?.capabilities ?? []).includes('tenant.manage')) {
      throw new DomainError(
        'PERMISSION_DENIED',
        'Missing capability',
        403,
        'errors.permission_denied',
      );
    }
    const [config, members, activity] = await Promise.all([
      getTenantSsoConfig(tenantId),
      getPrisma().membership.findMany({
        where: { tenantId, status: 'ACTIVE', userId: { not: null } },
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      getPrisma().auditEvent.findMany({
        where: { tenantId, action: { startsWith: 'sso.' } },
        orderBy: { occurredAt: 'desc' },
        take: 30,
        include: { actorUser: { select: { email: true } } },
      }),
    ]);
    return {
      data: {
        config: serializeSsoConfig(config),
        plan_sso_enabled: true,
        plan_code: planCode,
        ...spUrls(),
        members: members
          .filter((m: { user: unknown }) => m.user)
          .map(
            (m: {
              user: { id: string; name: string; email: string } | null;
              displayRole: string | null;
            }) => ({
              user_id: m.user!.id,
              name: m.user!.name,
              email: m.user!.email,
              display_role: m.displayRole,
              is_owner: m.displayRole?.toLowerCase() === 'owner',
            }),
          ),
        activity: activity.map(
          (a: {
            id: string;
            occurredAt: Date;
            action: string;
            actorUser: { email: string } | null;
            afterRef: string | null;
          }) => ({
            id: a.id,
            occurred_at: a.occurredAt.toISOString(),
            action: a.action,
            actor_email: a.actorUser?.email ?? null,
            detail: a.afterRef,
          }),
        ),
      },
    };
  }

  @Put()
  @UseGuards(CsrfGuard)
  @RequireCapabilities('tenant.manage')
  async put(@Req() req: Request, @Body() body: SsoBody) {
    const tenantId = tenantOf(req);
    await billingService.assertFeature(tenantId, 'sso');
    const domain = normalizeSsoDomain(body.domain ?? '');
    if (!domain) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Enter a valid company domain',
        400,
        'errors.sso_domain_required',
      );
    }
    const existing = await getTenantSsoConfig(tenantId);
    const clash = await getPrisma().ssoDomainConfig.findUnique({ where: { domain } });
    if (clash && clash.tenantId !== tenantId) {
      throw new DomainError(
        'CONFLICT_STATE',
        'This domain is already claimed by another workspace',
        409,
        'errors.sso_domain_claimed',
      );
    }
    const protocol = body.protocol === 'saml' ? 'saml' : 'oidc';
    const domainChanged = existing?.domain !== domain;
    const data = {
      domain,
      tenantId,
      protocol,
      enabled: body.enabled ?? existing?.enabled ?? false,
      enforceSso: body.enforce_sso ?? existing?.enforceSso ?? false,
      jitEnabled: body.jit_enabled ?? existing?.jitEnabled ?? true,
      idpEntryUrl:
        (protocol === 'saml' ? body.saml_sso_url : body.authorization_endpoint)?.trim() ||
        existing?.idpEntryUrl ||
        '',
      idpIssuer: str(body.oidc_issuer) || null,
      oidcIssuer: str(body.oidc_issuer) || null,
      clientId: str(body.client_id) || null,
      clientSecret: str(body.client_secret)
        ? encryptSsoSecret(str(body.client_secret))
        : (existing?.clientSecret ?? null),
      authorizationEndpoint: str(body.authorization_endpoint) || null,
      tokenEndpoint: str(body.token_endpoint) || null,
      userInfoUrl: str(body.userinfo_url) || null,
      jwksUri: str(body.jwks_uri) || null,
      metadataUrl: str(body.saml_metadata_url) || null,
      entityId: str(body.saml_entity_id) || null,
      certificate: str(body.saml_certificate) || existing?.certificate || null,
      roleMappingJson: JSON.stringify(parseSsoRoleMapping(JSON.stringify(body.role_mapping ?? []))),
      defaultRole: str(body.default_role) || 'Guest',
      breakGlassUserId: body.break_glass_user_id ?? existing?.breakGlassUserId ?? null,
      dnsToken: domainChanged ? newDnsToken() : (existing?.dnsToken ?? newDnsToken()),
      domainVerifiedAt: domainChanged ? null : (existing?.domainVerifiedAt ?? null),
    };
    if (data.enforceSso && !data.domainVerifiedAt) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Verify domain ownership (DNS TXT) before enforcing SSO',
        409,
        'errors.sso_domain_unverified',
      );
    }
    const row = existing
      ? await getPrisma().ssoDomainConfig.update({ where: { id: existing.id }, data })
      : await getPrisma().ssoDomainConfig.create({ data: { id: newId(), ...data } });
    await audit.write({
      actorUserId: req.oma!.userId,
      tenantId,
      action: 'sso.config_updated',
      targetType: 'SsoDomainConfig',
      targetId: row.id,
      afterRef: `${domain} · ${protocol}${data.enforceSso ? ' · enforced' : ''}`,
    });
    return { data: { config: serializeSsoConfig(row as never) } };
  }

  @Post('test')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('tenant.manage')
  async test(@Req() req: Request, @Body() body: SsoDraft) {
    const tenantId = tenantOf(req);
    await billingService.assertFeature(tenantId, 'sso');
    const result = await testSsoConnection(body);
    const existing = await getTenantSsoConfig(tenantId);
    if (existing) {
      await getPrisma().ssoDomainConfig.update({
        where: { id: existing.id },
        data: {
          lastTestAt: new Date(),
          lastTestOk: result.ok,
          lastTestMessage: result.checks
            .map((c) => `${c.id}: ${c.message}`)
            .join(' | ')
            .slice(0, 1000),
        },
      });
    }
    return { data: result };
  }

  @Post('domain/verify')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('tenant.manage')
  async verifyDomain(@Req() req: Request) {
    const tenantId = tenantOf(req);
    await billingService.assertFeature(tenantId, 'sso');
    return { data: await verifySsoDomainDns(tenantId, req.oma!.userId ?? '') };
  }

  @Post('users/:userId/disable')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('tenant.manage')
  async disable(@Req() req: Request, @Param('userId') userId: string) {
    const tenantId = tenantOf(req);
    await billingService.assertFeature(tenantId, 'sso');
    return { data: await disableSsoUser(tenantId, req.oma!.userId ?? '', userId) };
  }
}
