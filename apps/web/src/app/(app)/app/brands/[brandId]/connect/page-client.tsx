'use client';
import { DetailShimmer } from '../../../../../../components/ui/shimmer';

import { Button, CheckboxField, Input } from '@oma/ui/controls';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { api } from '../../../../../../lib/api';
import {
  apiMutate,
  getApiError,
  isPermissionDenied,
  newIdempotencyKey,
} from '../../../../../../lib/brand-api';
import type { BrandDetail } from '../../../../../../lib/brand-types';
import { BrandWorkspaceShell } from '../../../../../../components/brand/brand-workspace-shell';
import { BrandPlxSection } from '../../../../../../components/brand/brand-plx-section';
import { ConnectorModeBanner } from '../../../../../../components/brand/connector-mode-banner';
import { PermissionDenied } from '../../../../../../components/shell/permission-denied';
import { useT } from '../../../../../../lib/use-locale';
import { normalizeWebsiteInput } from '../../../../../../lib/brand-scan-ui';

export default function ConnectWebsitePage() {
  const t = useT();
  const router = useRouter();
  const params = useParams<{ brandId: string }>();
  const brandId = params.brandId;
  const [brand, setBrand] = useState<BrandDetail | null>(null);
  const [url, setUrl] = useState('');
  const [attested, setAttested] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    api<{ data: BrandDetail }>(`/api/v1/brands/${brandId}`)
      .then((res) => {
        setBrand(res.data);
        if (res.data.website) {
          setUrl(res.data.website.normalized_url);
        } else {
          // Prefill from brand creation (?url=…) so the typed website is not re-entered.
          const fromCreate = normalizeWebsiteInput(
            new URLSearchParams(window.location.search).get('url') ?? '',
          );
          if (fromCreate) setUrl(fromCreate);
        }
      })
      .catch((err) => {
        if (isPermissionDenied(err)) setDenied(true);
        else setError(getApiError(err).message);
      })
      .finally(() => setLoading(false));
  }, [brandId]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!brand) return;
    setBusy(true);
    setError(null);
    try {
      await apiMutate(`/api/v1/brands/${brandId}/website`, {
        method: 'POST',
        body: JSON.stringify({
          url: url.trim(),
          authorization_attested: attested,
          version: brand.version,
        }),
        idempotencyKey: newIdempotencyKey('brand:website'),
      });
      router.push(`/app/brands/${brandId}`);
    } catch (err) {
      if (isPermissionDenied(err)) setDenied(true);
      else setError(getApiError(err).message);
    } finally {
      setBusy(false);
    }
  }

  if (denied) return <PermissionDenied message={t('errors.permission')} />;
  if (loading) return <DetailShimmer />;
  if (!brand) {
    return (
      <div className="oma-card" role="alert">
        <p style={{ color: 'var(--status-danger)' }}>{error ?? t('common.notFound')}</p>
      </div>
    );
  }

  return (
    <BrandWorkspaceShell
      brandId={brandId}
      brandName={brand.name}
      brandStatus={brand.status}
      websiteUrl={brand.website?.normalized_url}
    >
      <BrandPlxSection
        title={t('brand.connect.title')}
        description={t('brand.connect.hint')}
        testId="brand-connect-form"
      >
        <ConnectorModeBanner mode={brand.next_scan_connector_mode} />
        <form onSubmit={onSubmit} className="oma-plx-brand-form" style={{ maxWidth: 520 }}>
          <label htmlFor="website-url">{t('brand.connect.urlLabel')}</label>
          <Input
            id="website-url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com"
            required
            autoFocus
            type="url"
          />
          <label htmlFor="attestation" className="oma-checkbox-label">
            <CheckboxField
              id="attestation"
              checked={attested}
              onChange={(e) => setAttested(e.target.checked)}
            />{' '}
            {t('brand.connect.attestation')}
          </label>
          {error ? (
            <p role="alert" style={{ color: 'var(--status-danger)' }}>
              {error}
            </p>
          ) : null}
          <div className="oma-form-actions">
            <Button type="primary" disabled={busy || !attested || !url.trim()} htmlType="submit">
              {t('brand.connect.submit')}
            </Button>
            <Link href={`/app/brands/${brandId}`}>{t('common.cancel')}</Link>
          </div>
        </form>
      </BrandPlxSection>
    </BrandWorkspaceShell>
  );
}
