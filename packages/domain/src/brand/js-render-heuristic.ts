import { parse as parseHtml } from 'node-html-parser';
import { isCatalogLikePath, isLowValueCrawlPath, isProductLikePathname } from './crawl-seeds';
import type { ExtractedProduct } from './extractors';
import { isProductDetailUrl } from './product-detection';

export type JsRenderMode = 'off' | 'auto' | 'always';

export function resolveJsRenderMode(raw?: string | null): JsRenderMode {
  // Auto-render only when static HTML looks like an SPA/catalog shell or lacks product media.
  // This keeps ordinary pages cheap while preventing client-rendered stores from yielding empty rows.
  const value = (raw ?? process.env.BRAND_SCANNER_JS_RENDER_MODE ?? 'off').toLowerCase();
  if (value === 'force') return 'always';
  if (value === 'auto' || value === 'always') return value;
  return 'off';
}

/** Detect client-rendered shells where static HTML carries little catalog content. */
export function looksLikeSpaShell(html: string): boolean {
  const trimmed = html.trim();
  if (trimmed.length === 0) return false;
  const root = parseHtml(trimmed, { lowerCaseTagName: true });
  const bodyText = (root.querySelector('body')?.text ?? '').replace(/\s+/g, ' ').trim();
  // Explicit JS-required shells (Starbucks-style: skeleton + "requires
  // JavaScript", zero catalog links/images in static HTML).
  if (/requires javascript|enable javascript|javascript is (required|disabled)/i.test(bodyText)) {
    return true;
  }
  if (
    root.querySelector('#js-content') &&
    root.querySelectorAll('a[href]').length < 5 &&
    root.querySelectorAll('img').length === 0
  ) {
    return true;
  }
  const mount =
    root.querySelector('#root') ??
    root.querySelector('#app') ??
    root.querySelector('[data-reactroot]');
  if (!mount) return false;
  const mountText = mount.text.replace(/\s+/g, ' ').trim();
  if (mountText.length > 200) return false;
  const hasModuleScript = Boolean(root.querySelector('script[type="module"]'));
  const hasReactHelmet = /react|vite|__NEXT_DATA__|ng-version/i.test(trimmed);
  return hasModuleScript || hasReactHelmet;
}

const STORE_LOCATOR_PATH =
  /\/(store-?locator|find-?a-?store|stores?|locations?|branch(es)?)(\/|$)/i;

export function shouldUseJsRender(input: {
  mode: JsRenderMode;
  html: string;
  pageUrl: string;
  productCount: number;
  productMediaCount?: number;
  knownFieldCount?: number;
}): boolean {
  if (input.mode === 'off') return false;
  if (input.mode === 'always') return true;
  let path = '/';
  try {
    path = new URL(input.pageUrl).pathname;
  } catch {
    return looksLikeSpaShell(input.html);
  }
  const mediaCount = input.productMediaCount ?? 0;
  const knownFields = input.knownFieldCount ?? 0;
  // Store-locator pages never yield products; don't burn render budget.
  if (STORE_LOCATOR_PATH.test(path)) return false;
  if (looksLikeSpaShell(input.html)) return true;
  if (input.mode === 'auto' && isLowValueCrawlPath(path)) return false;
  const productLike = isProductLikePathname(path) || isCatalogLikePath(path);
  const detailUrl = isProductDetailUrl(input.pageUrl);
  if (productLike && input.productCount === 0) return true;
  if (detailUrl && input.productCount === 0) return true;
  if ((productLike || detailUrl) && input.productCount > 0 && mediaCount === 0) return true;
  if (detailUrl && input.productCount > 0 && knownFields < 2) return true;
  return false;
}

export function productMediaUrlCount(products: ExtractedProduct[]): number {
  return products.reduce((n, p) => n + (p.media?.length ?? 0), 0);
}

export function renderedExtractImprovesStatic(input: {
  staticProductCount: number;
  staticKnownFieldCount: number;
  staticProductMediaCount: number;
  renderedProductCount: number;
  renderedKnownFieldCount: number;
  renderedProductMediaCount: number;
}): boolean {
  return (
    input.renderedProductCount > input.staticProductCount ||
    input.renderedProductMediaCount > input.staticProductMediaCount ||
    input.renderedKnownFieldCount > input.staticKnownFieldCount
  );
}

export type JsRenderDecisionReason =
  | 'render_shell'
  | 'render_catalog_empty'
  | 'render_always'
  | 'skip_mode_off'
  | 'skip_static_sufficient'
  | 'skip_store_locator'
  | 'skip_low_value'
  | 'skip_heuristic'
  | 'skip_budget_exhausted';

/** Single render decision with its reason, so coverage can report why pages
 * were or were not JS-rendered instead of a bare rendered count. */
export function decideJsRender(input: {
  mode: JsRenderMode;
  html: string;
  pageUrl: string;
  productCount: number;
  productMediaCount?: number;
  knownFieldCount?: number;
  staticSufficient: boolean;
  budgetRemaining: number;
}): { render: boolean; reason: JsRenderDecisionReason } {
  if (input.mode === 'off') return { render: false, reason: 'skip_mode_off' };
  if (input.staticSufficient && input.mode !== 'always') {
    return { render: false, reason: 'skip_static_sufficient' };
  }
  let path = '/';
  try {
    path = new URL(input.pageUrl).pathname;
  } catch {
    /* shell check below */
  }
  if (input.mode !== 'always' && STORE_LOCATOR_PATH.test(path)) {
    return { render: false, reason: 'skip_store_locator' };
  }
  const shell = looksLikeSpaShell(input.html);
  const wants =
    input.mode === 'always' ||
    shell ||
    shouldUseJsRender({
      mode: input.mode,
      html: input.html,
      pageUrl: input.pageUrl,
      productCount: input.productCount,
      productMediaCount: input.productMediaCount,
      knownFieldCount: input.knownFieldCount,
    });
  if (!wants) {
    return {
      render: false,
      reason: isLowValueCrawlPath(path) ? 'skip_low_value' : 'skip_heuristic',
    };
  }
  if (input.mode !== 'always' && input.budgetRemaining <= 0) {
    return { render: false, reason: 'skip_budget_exhausted' };
  }
  return {
    render: true,
    reason:
      input.mode === 'always' ? 'render_always' : shell ? 'render_shell' : 'render_catalog_empty',
  };
}

export function shouldAdoptRenderedExtraction(
  mode: JsRenderMode,
  staticProductCount: number,
  staticKnownFieldCount: number,
  staticProductMediaCount: number,
  renderedProductCount: number,
  renderedKnownFieldCount: number,
  renderedProductMediaCount: number,
  extra?: { staticIsShell?: boolean; staticLinkCount?: number; renderedLinkCount?: number },
): boolean {
  if (mode === 'always') return true;
  // A JS shell's static extraction is near-empty; adopting the rendered
  // extraction when it carries more links is what lets the frontier reach
  // menu/product detail pages at all, even before any product is found.
  if (extra?.staticIsShell && (extra.renderedLinkCount ?? 0) > (extra.staticLinkCount ?? 0)) {
    return true;
  }
  return renderedExtractImprovesStatic({
    staticProductCount,
    staticKnownFieldCount,
    staticProductMediaCount,
    renderedProductCount,
    renderedKnownFieldCount,
    renderedProductMediaCount,
  });
}
