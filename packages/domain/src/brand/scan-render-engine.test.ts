import { describe, expect, it } from 'vitest';
import {
  resolveEffectiveJsRenderMode,
  resolveScanRenderEngine,
  scanEngineCoverageLabel,
} from './scan-render-engine';

describe('scan-render-engine', () => {
  it('defaults to smart: scrape first, render JS shells within budget', () => {
    expect(resolveScanRenderEngine({})).toBe('smart');
    expect(resolveEffectiveJsRenderMode({})).toBe('auto');
    expect(resolveEffectiveJsRenderMode({ BRAND_SCANNER_JS_RENDER_MODE: 'off' })).toBe('off');
    expect(scanEngineCoverageLabel('smart')).toBe('SMART_JS');
  });

  it('scrape-first opt-out never renders', () => {
    const env = { BRAND_SCAN_ENGINE: 'scrape-first', BRAND_SCANNER_JS_RENDER_MODE: 'always' };
    expect(resolveScanRenderEngine(env)).toBe('scrape-first');
    expect(resolveEffectiveJsRenderMode(env)).toBe('off');
    expect(scanEngineCoverageLabel('scrape-first')).toBe('SCRAPE');
  });

  it('legacy-js-auto honors JS render mode', () => {
    const env = {
      BRAND_SCAN_ENGINE: 'legacy-js-auto',
      BRAND_SCANNER_JS_RENDER_MODE: 'auto',
    };
    expect(resolveScanRenderEngine(env)).toBe('legacy-js-auto');
    expect(resolveEffectiveJsRenderMode(env)).toBe('auto');
    expect(scanEngineCoverageLabel('legacy-js-auto')).toBe('LEGACY_JS');
  });
});
