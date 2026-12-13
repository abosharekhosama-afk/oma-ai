import {
  extractExploreWidgets,
  parseRelatedQueries,
  parseSerpApiRelated,
  parseSerpApiTimeline,
  parseTimeline,
  parseTrendsJson,
  safeSourceError,
  type RisingQuery,
  type TrendPoint,
} from '@oma/domain';

/**
 * Google Trends client for the weekly category-trends job. Free path: the public explore /
 * widgetdata JSON endpoints (cookie, rate limited, exponential backoff). Optional path: SerpAPI
 * (google_trends engine) when SERPAPI_KEY is set. Both are best effort and never throw anything
 * that contains a URL or key.
 */

export type TrendsResponse = {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  headers: { get(name: string): string | null; getSetCookie?: () => string[] };
};
export type TrendsFetch = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<TrendsResponse>;

export type TrendsDeps = {
  fetch?: TrendsFetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
};

export type TrendsFetchResult = {
  provider: 'google_explore' | 'serpapi';
  points: TrendPoint[];
  rising: RisingQuery[];
};

/** Google keeps answering 429: stop the whole tick instead of hammering. */
export class TrendsRateLimitedError extends Error {
  constructor() {
    super('google_trends_rate_limited');
    this.name = 'TrendsRateLimitedError';
  }
}

export const TRENDS_WINDOW = 'today 12-m';
const BASE = 'https://trends.google.com/trends';
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const BACKOFF_MS = [4_000, 15_000, 45_000];

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Spaces requests at least minIntervalMs apart (process-wide). */
export class RequestSpacer {
  private nextAt = 0;
  constructor(
    private readonly minIntervalMs: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep,
  ) {}
  async wait() {
    const t = this.now();
    const at = Math.max(t, this.nextAt);
    this.nextAt = at + this.minIntervalMs;
    if (at > t) await this.sleep(at - t);
  }
}

export class GoogleTrendsClient {
  private cookie: { value: string; at: number } | null = null;
  private readonly fetchImpl: TrendsFetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly spacer: RequestSpacer;

  constructor(deps: TrendsDeps & { minIntervalMs?: number } = {}) {
    this.fetchImpl =
      deps.fetch ?? ((url, init) => fetch(url, init) as unknown as Promise<TrendsResponse>);
    this.sleep = deps.sleep ?? defaultSleep;
    this.now = deps.now ?? Date.now;
    this.env = deps.env ?? process.env;
    this.spacer = new RequestSpacer(deps.minIntervalMs ?? 2500, this.now, this.sleep);
  }

  /** GET with spacing and exponential backoff on 429 / 5xx. */
  private async get(url: string, headers: Record<string, string> = {}): Promise<TrendsResponse> {
    let last = 0;
    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
      await this.spacer.wait();
      const res = await this.fetchImpl(url, { headers: { 'user-agent': UA, ...headers } });
      last = res.status;
      if (res.ok) return res;
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt === BACKOFF_MS.length) break;
      await this.sleep(BACKOFF_MS[attempt]!);
    }
    if (last === 429) throw new TrendsRateLimitedError();
    throw new Error('google_trends_http_' + last);
  }

  private async cookieHeader(): Promise<Record<string, string>> {
    if (this.cookie && this.now() - this.cookie.at < 3_600_000)
      return { cookie: this.cookie.value };
    const res = await this.get(BASE + '/?hl=en-US');
    const raw = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
    const value = raw
      .flatMap((c) => c.split(/,(?=\s*[A-Za-z0-9_-]+=)/))
      .map((c) => c.split(';')[0]!.trim())
      .filter(Boolean)
      .join('; ');
    this.cookie = { value, at: this.now() };
    return value ? { cookie: value } : {};
  }

  private async publicExplore(term: string, geo: string, hl: string): Promise<TrendsFetchResult> {
    const headers = { ...(await this.cookieHeader()), 'accept-language': hl };
    const req = JSON.stringify({
      comparisonItem: [{ keyword: term, geo, time: TRENDS_WINDOW }],
      category: 0,
      property: '',
    });
    const exploreRes = await this.get(
      BASE + '/api/explore?hl=' + encodeURIComponent(hl) + '&tz=0&req=' + encodeURIComponent(req),
      headers,
    );
    const widgets = extractExploreWidgets(parseTrendsJson(await exploreRes.text()));
    if (!widgets.timeseries) throw new Error('google_trends_no_widgets');
    const widgetUrl = (kind: string, w: { token: string; request: unknown }) =>
      BASE +
      '/api/widgetdata/' +
      kind +
      '?hl=' +
      encodeURIComponent(hl) +
      '&tz=0&req=' +
      encodeURIComponent(JSON.stringify(w.request)) +
      '&token=' +
      encodeURIComponent(w.token);
    const tsRes = await this.get(widgetUrl('multiline', widgets.timeseries), headers);
    const points = parseTimeline(parseTrendsJson(await tsRes.text()));
    let rising: RisingQuery[] = [];
    if (widgets.related && points.length) {
      // Related queries are a bonus: their failure must not lose the interest curve.
      try {
        const relRes = await this.get(widgetUrl('relatedsearches', widgets.related), headers);
        rising = parseRelatedQueries(parseTrendsJson(await relRes.text())).rising;
      } catch (err) {
        if (err instanceof TrendsRateLimitedError) throw err;
      }
    }
    return { provider: 'google_explore', points, rising };
  }

  private async serpApi(term: string, geo: string, hl: string): Promise<TrendsFetchResult> {
    const key = this.env.SERPAPI_KEY?.trim();
    if (!key) throw new Error('SERPAPI_KEY_missing');
    const call = async (dataType: 'TIMESERIES' | 'RELATED_QUERIES') => {
      const params = new URLSearchParams({
        engine: 'google_trends',
        q: term,
        data_type: dataType,
        date: TRENDS_WINDOW,
        hl: hl.split('-')[0]!,
        api_key: key,
      });
      if (geo) params.set('geo', geo);
      await this.spacer.wait();
      const res = await this.fetchImpl('https://serpapi.com/search.json?' + params);
      if (!res.ok) throw new Error('serpapi_http_' + res.status);
      return parseTrendsJson(await res.text());
    };
    const points = parseSerpApiTimeline(await call('TIMESERIES'));
    let rising: RisingQuery[] = [];
    if (points.length) {
      try {
        rising = parseSerpApiRelated(await call('RELATED_QUERIES')).rising;
      } catch {
        /* optional */
      }
    }
    return { provider: 'serpapi', points, rising };
  }

  /** Interest-over-time + rising related queries for one term in one country ('' = worldwide). */
  async fetchTerm(term: string, geo: string, hl = 'en-US'): Promise<TrendsFetchResult> {
    if (this.env.SERPAPI_KEY?.trim()) {
      try {
        return await this.serpApi(term, geo, hl);
      } catch (err) {
        // A broken / exhausted SerpAPI key must not stop the free path from working.
        void safeSourceError(err);
      }
    }
    return this.publicExplore(term, geo, hl);
  }
}
