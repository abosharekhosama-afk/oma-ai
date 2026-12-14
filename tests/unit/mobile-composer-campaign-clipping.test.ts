import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const css = readFileSync(join(ROOT, 'apps/web/src/styles/oma-mobile-cascade-final.css'), 'utf8');
const campaigns = readFileSync(
  join(ROOT, 'apps/web/src/app/(app)/app/campaigns/page.tsx'),
  'utf8',
);

describe('mobile clipping guards (OMA-016)', () => {
  it('composer date menu opens upward, viewport-clamped and scrollable on mobile', () => {
    const block = css.slice(css.indexOf('OMA-016'));
    expect(block).toContain('.oma-compose-date-menu');
    expect(block).toContain('bottom: calc(100% + 8px)');
    expect(block).toContain('width: min(280px, calc(100vw - 24px))');
    expect(block).toContain('overflow-y: auto');
    expect(block).toContain('.oma-compose-footer');
    expect(block).toContain('flex-wrap: wrap');
  });

  it('campaign creation is reachable in flow on mobile, not only via the header icon', () => {
    expect(campaigns).toContain('data-testid="demo-create-campaign-mobile"');
    const block = css.slice(css.indexOf('OMA-016'));
    expect(block).toContain('.oma-campaign-create-mobile');
    expect(block).toContain('min-height: 44px');
  });
});
