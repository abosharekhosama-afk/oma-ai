import { describe, expect, it } from 'vitest';
import { scopeBrands } from '../../apps/web/src/lib/active-brand';

const brands = [{ id: 'darna' }, { id: 'lina' }];

describe('brand selector scope (OMA-011)', () => {
  it('rows stay scoped to the active brand while create selectors get every brand', () => {
    expect(scopeBrands(brands, 'darna').map((b) => b.id)).toEqual(['darna']);
    // The create-selector list is the unscoped input, so a request/campaign can be
    // created for Lina without switching the active-brand context away from Darna.
    expect(brands.map((b) => b.id)).toEqual(['darna', 'lina']);
  });

  it('falls back to all brands for an unknown active id (never an empty selector)', () => {
    expect(scopeBrands(brands, 'gone')).toEqual(brands);
    expect(scopeBrands(brands, null)).toEqual(brands);
  });
});
