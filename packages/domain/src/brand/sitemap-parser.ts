const LOC_RE = /<loc\s*>\s*([^<]+)\s*<\/loc\s*>/gi;

function decodeLoc(raw: string): string | null {
  const value = raw
    .trim()
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

export type SitemapEntry = { url: string; lastmod?: string };

export type ParsedSitemap = {
  kind: 'urlset' | 'index' | 'unknown';
  urls: string[];
  sitemaps: string[];
  /** URL entries with optional <lastmod> (drives differential rescans). */
  entries: SitemapEntry[];
};

const ENTRY_RE = /<(?:url|sitemap)\s*>[\s\S]*?<\/\s*(?:url|sitemap)\s*>/gi;
const LASTMOD_RE = /<lastmod\s*>\s*([^<]+)\s*<\/lastmod\s*>/i;

/** True for sitemap document URLs (…/sitemap-menu.xml, sitemap.xml.gz). */
export function isSitemapDocumentUrl(raw: string): boolean {
  try {
    return /\.xml(\.gz)?$/i.test(new URL(raw).pathname);
  } catch {
    return /\.xml(\.gz)?($|\?)/i.test(raw);
  }
}

export function parseSitemapXml(xml: string, limit = 500): ParsedSitemap {
  const entries: SitemapEntry[] = [];
  let block: RegExpExecArray | null;
  const entryRe = new RegExp(ENTRY_RE);
  while ((block = entryRe.exec(xml)) && entries.length < limit) {
    const loc = new RegExp(LOC_RE).exec(block[0]);
    const decoded = loc ? decodeLoc(loc[1] ?? '') : null;
    if (!decoded) continue;
    const lastmod = LASTMOD_RE.exec(block[0])?.[1]?.trim();
    entries.push(lastmod ? { url: decoded, lastmod } : { url: decoded });
  }
  if (entries.length === 0) {
    // Bare <loc> list without url/sitemap wrappers.
    let match: RegExpExecArray | null;
    const re = new RegExp(LOC_RE);
    while ((match = re.exec(xml)) && entries.length < limit) {
      const decoded = decodeLoc(match[1] ?? '');
      if (decoded) entries.push({ url: decoded });
    }
  }
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const isUrlset = /<urlset[\s>]/i.test(xml);
  if (isIndex) {
    return { kind: 'index', urls: [], sitemaps: entries.map((e) => e.url), entries: [] };
  }
  // Some sites (Starbucks) list child sitemaps as plain <url> entries inside a
  // urlset. Route .xml documents to the sitemap queue, never the page frontier
  // (fetching them as HTML failed with "Unexpected content type application/xml").
  const pageEntries = entries.filter((e) => !isSitemapDocumentUrl(e.url));
  const sitemapEntries = entries.filter((e) => isSitemapDocumentUrl(e.url));
  return {
    kind: isUrlset ? 'urlset' : 'unknown',
    urls: pageEntries.map((e) => e.url),
    sitemaps: sitemapEntries.map((e) => e.url),
    entries: pageEntries,
  };
}
