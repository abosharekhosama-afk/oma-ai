import { resolveJsRenderMode, type JsRenderMode } from './js-render-heuristic';

/**
 * smart (default): scrape first, JS-render only pages whose static HTML
 * cannot carry the catalog (SPA/JS shells, catalog/menu pages with zero
 * extracted products) within the per-scan render budget.
 * scrape-first: HTTP scrape only, never Playwright (explicit opt-out).
 * legacy-js-auto: prior behaviour, honours BRAND_SCANNER_JS_RENDER_MODE.
 */
export type ScanRenderEngine = 'smart' | 'scrape-first' | 'legacy-js-auto';

const VALID_ENGINES = new Set<ScanRenderEngine>(['smart', 'scrape-first', 'legacy-js-auto']);

export function resolveScanRenderEngine(env: NodeJS.ProcessEnv = process.env): ScanRenderEngine {
  const raw = env.BRAND_SCAN_ENGINE?.trim().toLowerCase();
  if (raw && VALID_ENGINES.has(raw as ScanRenderEngine)) {
    return raw as ScanRenderEngine;
  }
  return 'smart';
}

/** JS render mode actually used for a scan after applying the scan engine policy. */
export function resolveEffectiveJsRenderMode(env: NodeJS.ProcessEnv = process.env): JsRenderMode {
  const engine = resolveScanRenderEngine(env);
  if (engine === 'scrape-first') {
    return 'off';
  }
  if (engine === 'smart') {
    // Explicit off still wins; anything else is gated by shouldUseJsRender.
    return env.BRAND_SCANNER_JS_RENDER_MODE?.trim().toLowerCase() === 'off' ? 'off' : 'auto';
  }
  return resolveJsRenderMode(env.BRAND_SCANNER_JS_RENDER_MODE);
}

export function scanEngineCoverageLabel(
  engine: ScanRenderEngine,
): 'SCRAPE' | 'LEGACY_JS' | 'SMART_JS' {
  if (engine === 'scrape-first') return 'SCRAPE';
  if (engine === 'legacy-js-auto') return 'LEGACY_JS';
  return 'SMART_JS';
}
