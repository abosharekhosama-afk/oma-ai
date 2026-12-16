import { describe, expect, it } from 'vitest';
import { aiMissingConfig, resolveAiEngineStatus } from '../ai/availability';
import { decideJsRender, shouldAdoptRenderedExtraction } from './js-render-heuristic';
import {
  SCAN_EXTRACTOR_VERSION,
  canCopyForwardUnchangedPage,
  extractorVersionFromCoverage,
} from './smart-scan';

const SHELL =
  '<html><body><div id="js-content"></div><p>This site requires JavaScript</p></body></html>';

describe('extractor version copy-forward gate (rescan #3)', () => {
  it('old or unstamped scans never copy-forward unchanged pages', () => {
    expect(canCopyForwardUnchangedPage(null)).toBe(false);
    expect(canCopyForwardUnchangedPage(SCAN_EXTRACTOR_VERSION - 1)).toBe(false);
    expect(canCopyForwardUnchangedPage(SCAN_EXTRACTOR_VERSION)).toBe(true);
  });
  it('reads the stamp from coverageJson and tolerates junk', () => {
    expect(extractorVersionFromCoverage({ extractor_version: 3 })).toBe(3);
    expect(extractorVersionFromCoverage({})).toBeNull();
    expect(extractorVersionFromCoverage(null)).toBeNull();
    expect(extractorVersionFromCoverage('x')).toBeNull();
  });
});

describe('decideJsRender reasons', () => {
  const base = {
    html: SHELL,
    pageUrl: 'https://example.com/menu',
    productCount: 0,
    staticSufficient: false,
    budgetRemaining: 10,
  };
  it('shell page renders with reason', () => {
    expect(decideJsRender({ ...base, mode: 'auto' })).toEqual({
      render: true,
      reason: 'render_shell',
    });
  });
  it('mode off is named, not silent', () => {
    expect(decideJsRender({ ...base, mode: 'off' }).reason).toBe('skip_mode_off');
  });
  it('budget exhaustion is named', () => {
    expect(decideJsRender({ ...base, mode: 'auto', budgetRemaining: 0 }).reason).toBe(
      'skip_budget_exhausted',
    );
  });
  it('store locator never burns budget', () => {
    expect(
      decideJsRender({ ...base, mode: 'auto', pageUrl: 'https://example.com/store-locator' })
        .reason,
    ).toBe('skip_store_locator');
  });
  it('static sufficient skips', () => {
    expect(decideJsRender({ ...base, mode: 'auto', staticSufficient: true }).reason).toBe(
      'skip_static_sufficient',
    );
  });
});

describe('rendered adoption for shells', () => {
  it('adopts rendered extraction when shell gains links even with zero products', () => {
    expect(
      shouldAdoptRenderedExtraction('auto', 0, 1, 0, 0, 1, 0, {
        staticIsShell: true,
        staticLinkCount: 2,
        renderedLinkCount: 40,
      }),
    ).toBe(true);
    expect(
      shouldAdoptRenderedExtraction('auto', 0, 1, 0, 0, 1, 0, {
        staticIsShell: false,
        staticLinkCount: 2,
        renderedLinkCount: 40,
      }),
    ).toBe(false);
  });
});

describe('AI missing config naming', () => {
  it('names env vars, never values', () => {
    expect(aiMissingConfig({})).toEqual(['OPENAI_API_KEY', 'AI_LIVE_ENABLED=true']);
    expect(aiMissingConfig({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'x' })).toEqual([
      'AI_LIVE_ENABLED=true',
    ]);
    expect(aiMissingConfig({ OPENAI_API_KEY: 'x', AI_LIVE_ENABLED: 'true' })).toEqual([]);
    expect(resolveAiEngineStatus({}).missingConfig).toContain('OPENAI_API_KEY');
  });
});
