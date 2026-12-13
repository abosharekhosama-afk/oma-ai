/**
 * Link-only scan media: the product image was not downloaded into workspace storage, only the
 * store's URL is kept on the catalog link (`mediaAssetId` null, `sourceUrl` set).
 */

/** Only absolute https URLs are ever handed to the browser or fetched server-side. */
export function safeRemoteMediaUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Best-effort mime for a remote media URL (extension), falling back on the catalog role. */
export function remoteMediaMime(url: string | null | undefined, role?: string | null): string {
  const path = (url ?? '').split(/[?#]/)[0]?.toLowerCase() ?? '';
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg';
  if (path.endsWith('.webp')) return 'image/webp';
  if (path.endsWith('.gif')) return 'image/gif';
  if (path.endsWith('.avif')) return 'image/avif';
  if (path.endsWith('.mp4')) return 'video/mp4';
  if (path.endsWith('.webm')) return 'video/webm';
  if (path.endsWith('.mov')) return 'video/quicktime';
  return role === 'SCAN_VIDEO' ? 'video/mp4' : 'image/jpeg';
}
