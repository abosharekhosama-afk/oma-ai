import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), 'utf8');

function zIndexOf(css: string, selector: string): number {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const value = /z-index:\s*(\d+)/.exec(block)?.[1];
  if (!value) throw new Error(`No z-index found for ${selector}`);
  return Number(value);
}

describe('media picker layering (OMA-007)', () => {
  it('renders the library picker above the composer overlay that opens it', () => {
    const picker = zIndexOf(read('apps/web/src/styles/inbox-listening.css'), '.oma-ml-overlay');
    const compose = zIndexOf(
      read('apps/web/src/styles/stage3/20-content-views.css'),
      '.oma-compose-overlay',
    );
    // Below the composer, clicks meant for an asset hit the compose overlay
    // and close the composer instead of attaching the asset.
    expect(picker).toBeGreaterThan(compose);
  });
});
