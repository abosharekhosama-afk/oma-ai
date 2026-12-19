import { resolveLocale } from '@oma/i18n';
import { i18nCatalogScript } from '../../../../lib/i18n-catalog-script';

/** Immutable, hashed locale catalog script; see lib/i18n-catalog-script. */
export function GET(_request: Request, { params }: { params: Promise<{ locale: string }> }) {
  return params.then(({ locale: raw }) => {
    const locale = resolveLocale(raw.replace(/\.js$/, ''));
    const { hash, body } = i18nCatalogScript(locale);
    return new Response(body, {
      headers: {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'public, max-age=31536000, immutable',
        etag: `"${hash}"`,
      },
    });
  });
}
