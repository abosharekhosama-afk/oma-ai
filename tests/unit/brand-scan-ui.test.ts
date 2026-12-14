import { describe, expect, it } from 'vitest';
import {
  brandConnectPrefillPath,
  groupInsightsByFieldAndValue,
  likelySpaShell,
  normalizeWebsiteInput,
} from '../../apps/web/src/lib/brand-scan-ui';
import type { InsightItem } from '../../apps/web/src/lib/brand-types';

const insight = (id: string, field: string, text: string): InsightItem => ({
  id,
  field_key: field,
  text_value: text,
  info_state: 'OBSERVED',
  review_status: 'ACCEPTED',
  discovery_tier: 'SUPPORTING',
  evidence_id: id,
  value_json: null,
  row_version: 1,
});

describe('brand-scan-ui', () => {
  it('groups duplicate field values', () => {
    const groups = groupInsightsByFieldAndValue([
      insight('1', 'brand.name', 'VELVET'),
      insight('2', 'brand.name', 'VELVET'),
      insight('3', 'brand.description', 'Desc'),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.duplicates).toHaveLength(1);
  });

  it('detects likely SPA shells from page titles', () => {
    const pages = Array.from({ length: 8 }, () => ({ title: 'Same title' }));
    expect(likelySpaShell(pages)).toBe(true);
    expect(likelySpaShell([{ title: 'A' }, { title: 'B' }, { title: 'C' }])).toBe(false);
  });
});

describe('website carried from brand creation to connect (OMA-012)', () => {
  it('normalizes bare hosts and keeps explicit schemes', () => {
    expect(normalizeWebsiteInput('example.com')).toBe('https://example.com/');
    expect(normalizeWebsiteInput(' http://shop.example.com/menu ')).toBe(
      'http://shop.example.com/menu',
    );
    expect(normalizeWebsiteInput('')).toBeNull();
    expect(normalizeWebsiteInput('not a host')).toBeNull();
  });

  it('routes creation with a website to the prefilled connect step', () => {
    expect(brandConnectPrefillPath('b1', 'example.com')).toBe(
      '/app/brands/b1/connect?url=https%3A%2F%2Fexample.com%2F',
    );
    expect(brandConnectPrefillPath('b1', '')).toBe('/app/brands/b1');
  });
});
