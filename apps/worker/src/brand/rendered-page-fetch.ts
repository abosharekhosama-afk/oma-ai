import { existsSync } from 'node:fs';
import type { Browser, Route } from 'playwright';
import { classifyJsRenderError, contentHasSettled, type SettleSample } from '@oma/domain';
import { RenderedPageFetchError } from './rendered-page-fetch.errors';

export { RenderedPageFetchError } from './rendered-page-fetch.errors';

let sharedBrowser: Browser | null = null;

/** Every browser await is bounded: one poison page must not freeze the crawl. */
async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new RenderedPageFetchError('RENDER_TIMEOUT', `${label} timed out`)),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
let browserPromise: Promise<Browser> | null = null;
let browserInitError: string | null = null;

async function resolveChromiumExecutable(): Promise<string | undefined> {
  const fromEnv =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() ||
    process.env.CHROME_PATH?.trim() ||
    process.env.GOOGLE_CHROME_SHIM?.trim();
  if (fromEnv) {
    if (!existsSync(fromEnv)) {
      browserInitError = `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH does not exist: ${fromEnv}`;
      return undefined;
    }
    return fromEnv;
  }
  try {
    const pw = await import('playwright');
    const path = pw.chromium.executablePath();
    if (path && existsSync(path)) return path;
    browserInitError =
      'Chromium binary not found in Playwright cache; on the worker host run: pnpm --filter @oma/worker run setup:chromium';
    return undefined;
  } catch {
    browserInitError = 'playwright package failed to resolve chromium.executablePath()';
    return undefined;
  }
}

export function lastBrowserInitError(): string | null {
  return browserInitError;
}

async function getBrowser(): Promise<Browser> {
  if (sharedBrowser) return sharedBrowser;
  if (!browserPromise) {
    browserPromise = (async () => {
      const { chromium } = await import('playwright');
      const executablePath = await resolveChromiumExecutable();
      if (!executablePath) {
        const hint =
          browserInitError ??
          'no Chromium binary; run pnpm --filter @oma/worker run setup:chromium on the worker host';
        browserInitError = hint;
        throw new RenderedPageFetchError('PLAYWRIGHT_LAUNCH_FAILED', hint);
      }
      try {
        sharedBrowser = await chromium.launch({
          headless: true,
          timeout: 30_000,
          executablePath,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        });
        browserInitError = null;
        return sharedBrowser;
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : String(cause);
        browserInitError = `launch failed (${executablePath}): ${msg}`;
        throw new RenderedPageFetchError('PLAYWRIGHT_LAUNCH_FAILED', browserInitError);
      }
    })();
  }
  // A failed launch must not poison every later render in this process.
  browserPromise.catch(() => {
    browserPromise = null;
    sharedBrowser = null;
  });
  return browserPromise;
}

export async function shutdownRenderedFetchBrowser(): Promise<void> {
  if (sharedBrowser) {
    await withTimeout(sharedBrowser.close(), 5_000, 'browser close').catch(() => undefined);
    sharedBrowser = null;
    browserPromise = null;
  }
}

export async function fetchRenderedPageHtml(url: string): Promise<string> {
  const timeoutMs = Number(process.env.BRAND_SCANNER_JS_RENDER_TIMEOUT_MS ?? 30_000);
  const blockHeavy =
    process.env.BRAND_SCANNER_JS_BLOCK_HEAVY_RESOURCES === undefined ||
    process.env.BRAND_SCANNER_JS_BLOCK_HEAVY_RESOURCES === '1' ||
    process.env.BRAND_SCANNER_JS_BLOCK_HEAVY_RESOURCES === 'true';
  const blockImages =
    process.env.BRAND_SCANNER_JS_BLOCK_IMAGES === '1' ||
    process.env.BRAND_SCANNER_JS_BLOCK_IMAGES === 'true';

  const browser = await getBrowser();

  const context = await withTimeout(
    browser.newContext({
      userAgent: process.env.BRAND_SCANNER_USER_AGENT,
      locale: 'en-US',
      extraHTTPHeaders: {
        'Accept-Language': process.env.BRAND_SCANNER_ACCEPT_LANGUAGE ?? 'ar,en;q=0.8',
      },
    }),
    15_000,
    'browser context',
  );
  const page = await withTimeout(context.newPage(), 15_000, 'browser page');

  try {
    if (blockHeavy) {
      await page.route('**/*', (route: Route) => {
        const type = route.request().resourceType();
        if (type === 'image' ? blockImages : blockHeavy && (type === 'font' || type === 'media')) {
          void route.abort();
          return;
        }
        void route.continue();
      });
    }

    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: timeoutMs,
    });
    if (!response) {
      throw new RenderedPageFetchError(
        'RENDER_NO_RESPONSE',
        'No response from rendered navigation',
      );
    }
    if (response.status() >= 400) {
      throw new RenderedPageFetchError(
        `RENDER_HTTP_${response.status()}`,
        `Rendered fetch HTTP ${response.status()}`,
      );
    }

    const networkIdleMs = Number(process.env.BRAND_SCANNER_JS_NETWORK_IDLE_MS ?? 6_000);
    if (networkIdleMs > 0) {
      try {
        await page.waitForLoadState('networkidle', {
          timeout: Math.min(networkIdleMs, Math.max(2_000, Math.floor(timeoutMs / 2))),
        });
      } catch {
        // SPAs may never reach networkidle; continue with a short settle delay.
      }
    }
    const waitSelector = process.env.BRAND_SCANNER_JS_WAIT_SELECTOR?.trim();
    if (waitSelector) {
      try {
        await page.waitForSelector(waitSelector, {
          timeout: Math.min(12_000, Math.max(2_000, Math.floor(timeoutMs / 3))),
        });
      } catch {
        // Grid selectors vary by site; settle delay still applies.
      }
    }
    // Adaptive settle: sample content size until it stops changing (light
    // pages exit in ~one sample window, heavy SPAs get their full budget).
    // BRAND_SCANNER_JS_SETTLE_MS is now the maximum settle wait, not a fixed sleep.
    const maxSettleMs = Number(process.env.BRAND_SCANNER_JS_SETTLE_MS ?? 4_000);
    if (maxSettleMs > 0) {
      const settleDeadline =
        Date.now() + Math.min(maxSettleMs, Math.max(800, Math.floor(timeoutMs / 3)));
      const samples: SettleSample[] = [];
      while (Date.now() < settleDeadline) {
        const sample = await page
          .evaluate(() => {
            const doc = (
              globalThis as {
                document?: {
                  documentElement?: { outerHTML: string };
                  body?: { innerText?: string };
                };
              }
            ).document;
            return {
              contentLength: doc?.documentElement?.outerHTML.length ?? 0,
              textLength: doc?.body?.innerText?.length ?? 0,
            };
          })
          .catch(() => null);
        if (!sample) break;
        samples.push({ atMs: Date.now(), ...sample });
        if (contentHasSettled(samples)) break;
        await page.waitForTimeout(400);
      }
    }

    const html = await withTimeout(page.content(), 15_000, 'page content');
    if (html.length > Number(process.env.BRAND_MAX_BYTES ?? 1_000_000)) {
      throw new RenderedPageFetchError('RENDER_TOO_LARGE', 'Rendered HTML exceeds BRAND_MAX_BYTES');
    }
    return html;
  } catch (err) {
    if (err instanceof RenderedPageFetchError) throw err;
    const classified = classifyJsRenderError(err);
    throw new RenderedPageFetchError(classified.code, classified.message);
  } finally {
    await withTimeout(page.close(), 5_000, 'page close').catch(() => undefined);
    await withTimeout(context.close(), 5_000, 'context close').catch(() => undefined);
  }
}
