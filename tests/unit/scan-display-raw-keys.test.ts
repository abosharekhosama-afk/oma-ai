import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Live defect 2026-12-23 (Darna rescan): coverage lines truncated mid-sentence,
 * strategy showed "— · 0%" beside 76 clean-text pages, and raw programmatic
 * values (PARTIAL, Http 404, Canonical duplicate, SCRAPE, Off, skip_mode_off,
 * JAVASCRIPT, Loading, deliverable-handoff, visible/hidden/blocked/scheduled/
 * failed) leaked into the Arabic UI. These guards keep them out.
 */
const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const ar = JSON.parse(read('packages/i18n/messages/ar.json')) as Record<string, string>;
const en = JSON.parse(read('packages/i18n/messages/en.json')) as Record<string, string>;

const coverage = read('apps/web/src/components/brand/coverage-disclosure.tsx');
const brandPage = read('apps/web/src/app/(app)/app/brands/[brandId]/page-client.tsx');
const inbox = read('apps/web/src/app/(app)/app/inbox/inbox-client.tsx');

describe('scan display raw-key guard', () => {
  it('every scan/coverage code has an Arabic and English label', () => {
    const required = [
      'status.enum.PARTIAL',
      'status.enum.HTTP_ERROR',
      'status.enum.CANONICAL_DUPLICATE',
      'status.enum.CDN_CGI',
      'status.enum.ROBOTS',
      'status.enum.MARKETING_SEED_MISS',
      'status.enum.HTTP_429_RATE_LIMIT',
      'status.enum.VISIBLE',
      'status.enum.HIDDEN',
      'status.enum.BLOCKED',
      'status.enum.SCHEDULED',
      'status.enum.FAILED',
      'content.label.deliverableHandoff',
      'brand.coverage.engine.SCRAPE',
      'brand.coverage.engine.LEGACY_JS',
      'brand.coverage.engine.SMART_JS',
      'brand.coverage.renderMode.off',
      'brand.coverage.renderMode.auto',
      'brand.coverage.renderMode.always',
      'brand.coverage.renderDecision.render_shell',
      'brand.coverage.renderDecision.render_catalog_empty',
      'brand.coverage.renderDecision.render_always',
      'brand.coverage.renderDecision.skip_mode_off',
      'brand.coverage.renderDecision.skip_static_sufficient',
      'brand.coverage.renderDecision.skip_store_locator',
      'brand.coverage.renderDecision.skip_low_value',
      'brand.coverage.renderDecision.skip_heuristic',
      'brand.coverage.renderDecision.skip_budget_exhausted',
      'brand.coverage.strategy.CLEAN_TEXT',
      'brand.coverage.confidenceNone',
      'brand.coverage.strategiesNone',
    ];
    for (const key of required) {
      expect(ar[key], `ar ${key}`).toBeTruthy();
      expect(en[key], `en ${key}`).toBeTruthy();
      expect(ar[key], `ar ${key} must not be the raw code`).not.toMatch(
        /PARTIAL|SCRAPE|skip_|CANONICAL|deliverable-handoff|JavaScript/,
      );
    }
  });

  it('coverage renders structured wrapping lists, never one truncated line', () => {
    expect(coverage).toContain('oma-coverage-stats');
    expect(coverage).toContain('StatList');
    expect(coverage).toContain('ChipList');
    // No raw code interpolation into visible text.
    expect(coverage).not.toMatch(/\$\{source\}|\$\{reason\}|\$\{strategy\}/);
    expect(coverage).not.toContain("join(' · ')");
    expect(coverage).not.toContain("join(', ')");
    expect(coverage).not.toContain("|| '—'");
    // Engine/mode/decisions/errors go through translated code labels.
    expect(coverage).toMatch(/codeLabel\(\s*t,\s*'brand\.coverage\.engine'/);
    expect(coverage).toMatch(/codeLabel\(\s*t,\s*'brand\.coverage\.renderMode'/);
    expect(coverage).toMatch(/codeLabel\(\s*t,\s*'brand.coverage.renderDecision'/);
    expect(coverage).toMatch(/codeLabel\(\s*t,\s*'brand.coverage.renderError'/);
    expect(coverage).toMatch(/codeLabel\(\s*t,\s*'brand.coverage.strategy'/);
    // Clean-text pages from older scans still name the strategy + confidence.
    expect(coverage).toContain('counts.CLEAN_TEXT');
    expect(coverage).toContain('STRATEGY_CONFIDENCE');
  });

  it('brand page and inbox never render raw status / Loading text', () => {
    expect(brandPage).not.toContain('>{scan.status}</Link>');
    expect(brandPage).toContain('statusLabel(t, scan.status)');
    expect(inbox).not.toContain('>Loading…</div>');
    expect(inbox).toContain("t('common.loading')");
  });

  it('system content labels are localized where tags render', () => {
    const label = read('apps/web/src/components/content/content-label.ts');
    for (const raw of [
      'deliverable-handoff',
      'visible',
      'hidden',
      'blocked',
      'scheduled',
      'failed',
    ]) {
      expect(label).toContain(raw);
    }
    expect(read('apps/web/src/components/content/feed-post.tsx')).toContain('contentLabel(t, lab)');
    expect(read('apps/web/src/components/content/planable-views.tsx')).toContain(
      'contentLabel(t, l)',
    );
  });

  it('coverage CSS wraps fully with no horizontal overflow', () => {
    const css = read('apps/web/src/styles/brand-intel.css');
    expect(css).toContain('.oma-coverage-stats');
    expect(css).toMatch(
      /\.oma-coverage-disclosure \.oma-detail-dl dd \{[^}]*overflow-wrap: anywhere/,
    );
    expect(css).toMatch(/\.oma-coverage-stats \{[^}]*flex-wrap: wrap/);
  });
});
