import { api, ensureCsrfToken, friendlyApiMessage, invalidateApiCache } from './api';

export type WorkDriveStatus = {
  available: boolean;
  connected: boolean;
  default_url: string | null;
  max_video_mb: number;
  max_image_mb: number;
  connection: null | {
    base_url: string;
    key_prefix: string;
    org_name: string;
    root_folder: { id: string; name: string | null } | null;
    scopes: string[];
    status: 'CONNECTED' | 'ERROR';
    last_checked_at: string | null;
    last_error: string | null;
    connected_at: string;
  };
};

export type MediaKind = 'posts' | 'logos' | 'deliverables';
export type MediaAsset = {
  id: string;
  brand_id: string | null;
  kind: MediaKind;
  name: string;
  mime: string;
  size: number;
  status: 'READY' | 'MISSING';
  missing: boolean;
  source: string;
  storage_provider?: 'OMA_INTERNAL' | 'USER_WORKDRIVE' | null;
  view_url: string;
  stream_url: string | null;
  created_at: string;
};
export type StorageMode = 'OMA_INTERNAL' | 'USER_WORKDRIVE' | 'SYNC_BACKUP';

export type WorkspaceStorage = {
  mode: StorageMode;
  used_bytes: number;
  limit_bytes: number | null;
  byos_connected: boolean;
  byos_status: 'CONNECTED' | 'ERROR' | null;
  internal_available: boolean;
  backup_available: boolean;
  can_upload: boolean;
  /** Store (download) scanned product images into workspace storage. Default false: links only. */
  store_scan_product_images?: boolean;
  /** Per-product cap on scan images (BRAND_MAX_PRODUCT_MEDIA_DOWNLOADS, default 4). */
  max_scan_product_media?: number;
  last_quota_reconcile?: {
    at: string;
    oma_internal_bytes: number;
    platform_used_bytes: number | null;
    platform_limit_bytes: number | null;
    drift_bytes: number | null;
    tenants_scanned: number;
    notes: string | null;
  } | null;
};

export type WorkspaceBackup = {
  counts: {
    pending: number;
    running: number;
    done: number;
    failed: number;
    skipped: number;
  };
  last_success_at: string | null;
  last_error: {
    message: string | null;
    at: string;
    asset_id: string;
    status: string;
  } | null;
  paused: boolean;
  paused_reason: string | null;
  paused_at: string | null;
};

export type WorkspaceMigration = {
  migration: {
    id: string;
    status: 'PENDING' | 'RUNNING' | 'DONE' | 'CANCELLED' | 'FAILED';
    total: number;
    completed: number;
    failed: number;
    skipped: number;
    delete_source: boolean;
    last_error: string | null;
    started_at: string | null;
    finished_at: string | null;
  } | null;
  candidate_count: number;
  candidate_bytes: number;
  used_bytes: number;
  limit_bytes: number | null;
  can_start: boolean;
  quota_blocked: boolean;
};

export type MediaLibrary = {
  workdrive: {
    connected: boolean;
    available: boolean;
    max_video_mb: number;
    max_image_mb: number;
    org_name: string | null;
    can_upload?: boolean;
    internal_available?: boolean;
    byos_connected?: boolean;
    mode?: StorageMode;
    available_sources?: { oma: boolean; workdrive: boolean };
  };
  assets: MediaAsset[];
  next_cursor: string | null;
  storage_used_bytes?: number;
  storage_limit_bytes?: number | null;
  storage_mode?: StorageMode;
};
export type WorkDriveBrowseFile = {
  id: string;
  name: string;
  mime: string;
  size: number;
  updated_at: string | null;
  brand_id?: string | null;
  asset_id?: string | null;
  view_url?: string | null;
  stream_url?: string | null;
  usage_count?: number;
  campaign_ids?: string[];
  campaign_names?: string[];
  uploader_id?: string | null;
  uploader_name?: string | null;
  missing?: boolean;
  created_at?: string | null;
};

export type WorkDriveBrowse = {
  /** `name` is the storage folder name (slug/id); `label` is a display name (brand folders). */
  folder: { id: string; name: string; label?: string; parent_id: string | null };
  root_name: string | null;
  brand_folder?: { id: string; name: string } | null;
  path?: Array<{ id: string; name: string; label?: string }>;
  folders: Array<{ id: string; name: string; label?: string }>;
  files: WorkDriveBrowseFile[];
  filter_facets?: {
    campaigns: Array<{ id: string; name: string }>;
    uploaders: Array<{ id: string; name: string }>;
  };
  source?: 'oma' | 'workdrive';
  available_sources?: { oma: boolean; workdrive: boolean };
  mode?: StorageMode;
  files_total?: number;
  files_has_more?: boolean;
  file_offset?: number;
  file_limit?: number | null;
  storage_used_bytes?: number | null;
  storage_limit_bytes?: number | null;
};

const browseCache = new Map<string, { at: number; data: WorkDriveBrowse }>();
const BROWSE_TTL_MS = 45_000;

function browseKey(
  brandId: string,
  kind: MediaKind,
  folderId: string | undefined,
  scope: string,
  source?: string,
  page?: { offset?: number; limit?: number },
) {
  return `${brandId}:${kind}:${scope}:${folderId ?? ''}:${source ?? ''}:${page?.offset ?? 0}:${page?.limit ?? ''}`;
}

export function invalidateMediaCache(brandId?: string) {
  invalidateApiCache(brandId ? `/api/v1/brands/${brandId}/media` : '/api/v1/brands/');
  if (!brandId) {
    browseCache.clear();
    return;
  }
  for (const key of [...browseCache.keys()]) {
    if (key.startsWith(`${brandId}:`)) browseCache.delete(key);
  }
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export const workDriveApi = {
  status: () => api<{ data: WorkDriveStatus }>('/api/v1/workspace/workdrive'),
  storage: () => api<{ data: WorkspaceStorage }>('/api/v1/workspace/storage'),
  setMode: (mode: StorageMode) =>
    api<{ data: WorkspaceStorage }>('/api/v1/workspace/storage', json('PATCH', { mode })),
  setStoreScanProductImages: (enabled: boolean) =>
    api<{ data: WorkspaceStorage }>(
      '/api/v1/workspace/storage/scan-product-images',
      json('PATCH', { store_scan_product_images: enabled }),
    ),
  backup: () => api<{ data: WorkspaceBackup }>('/api/v1/workspace/storage/backup'),
  backfillBackup: () =>
    api<{ data: { enqueued: number; skipped: number } }>(
      '/api/v1/workspace/storage/backup/backfill',
      json('POST', {}),
    ),
  retryFailedBackup: () =>
    api<{ data: { retried: number } }>(
      '/api/v1/workspace/storage/backup/retry-failed',
      json('POST', {}),
    ),
  migrate: () => api<{ data: WorkspaceMigration }>('/api/v1/workspace/storage/migrate'),
  startMigrate: (delete_source = false) =>
    api<{ data: WorkspaceMigration }>(
      '/api/v1/workspace/storage/migrate',
      json('POST', { delete_source }),
    ),
  cancelMigrate: () =>
    api<{ data: WorkspaceMigration }>('/api/v1/workspace/storage/migrate/cancel', json('POST', {})),
  connect: (base_url: string, api_key: string) =>
    api<{ data: WorkDriveStatus }>(
      '/api/v1/workspace/workdrive',
      json('PUT', { base_url, api_key }),
    ),
  test: () => api<{ data: WorkDriveStatus }>('/api/v1/workspace/workdrive/test', json('POST', {})),
  disconnect: () => api<{ data: WorkDriveStatus }>('/api/v1/workspace/workdrive', json('DELETE')),
};

export const mediaApi = {
  list: (
    brandId: string,
    kind?: MediaKind,
    source?: 'oma' | 'workdrive',
    opts?: { limit?: number; cursor?: string | null; scope?: 'brand' | 'organization' | 'all' },
  ) => {
    const qs = new URLSearchParams();
    if (kind) qs.set('kind', kind);
    if (source) qs.set('source', source);
    if (opts?.scope) qs.set('scope', opts.scope);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    if (opts?.cursor) qs.set('cursor', opts.cursor);
    const q = qs.toString();
    return api<{ data: MediaLibrary }>(`/api/v1/brands/${brandId}/media${q ? `?${q}` : ''}`);
  },
  browse: (
    brandId: string,
    kind: MediaKind,
    folderId?: string,
    scope: 'brand' | 'organization' | 'all' = 'brand',
    source?: 'oma' | 'workdrive',
    opts?: { file_limit?: number; file_offset?: number; skipCache?: boolean },
  ) => {
    const key = browseKey(brandId, kind, folderId, scope, source, {
      offset: opts?.file_offset,
      limit: opts?.file_limit,
    });
    const hit = !opts?.skipCache ? browseCache.get(key) : undefined;
    if (hit && Date.now() - hit.at < BROWSE_TTL_MS) return Promise.resolve({ data: hit.data });
    const qs = new URLSearchParams({ kind, scope });
    if (folderId) qs.set('folder_id', folderId);
    if (source) qs.set('source', source);
    if (opts?.file_limit != null) qs.set('file_limit', String(opts.file_limit));
    if (opts?.file_offset != null) qs.set('file_offset', String(opts.file_offset));
    return api<{ data: WorkDriveBrowse }>(
      `/api/v1/brands/${brandId}/media/browse?${qs.toString()}`,
    ).then((r) => {
      browseCache.set(key, { at: Date.now(), data: r.data });
      return r;
    });
  },
  createFolder: (
    brandId: string,
    body: {
      name: string;
      parent_id?: string;
      scope?: 'brand' | 'organization';
      kind?: MediaKind;
      source?: 'oma' | 'workdrive';
    },
  ) =>
    api<{ data: { id: string; name: string; parent_id: string } }>(
      `/api/v1/brands/${brandId}/media/folders`,
      json('POST', body),
    ).then((r) => {
      invalidateMediaCache(brandId);
      return r;
    }),
  importFile: (brandId: string, kind: MediaKind, fileId: string, source?: 'oma' | 'workdrive') =>
    api<{ data: MediaAsset }>(
      `/api/v1/brands/${brandId}/media/import`,
      json('POST', { kind, file_id: fileId, ...(source ? { source } : {}) }),
    ),
  /**
   * Uploads straight from the browser to WorkDrive storage:
   * 1. OMA API issues a short-lived signed PUT URL + grant (the WorkDrive key stays server-side),
   * 2. the browser PUTs the bytes to that URL (no Vercel proxy, so no 4.5 MB cap),
   * 3. OMA confirms with WorkDrive and records the asset.
   * If the direct PUT cannot reach storage (e.g. storage CORS not configured yet) and the file is
   * small enough for the proxy, it falls back to the streamed upload through the OMA API.
   */
  async upload(
    brandId: string,
    kind: MediaKind,
    file: File,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
    folderId?: string | null,
    source?: 'oma' | 'workdrive',
  ): Promise<MediaAsset> {
    const mime = file.type || 'application/octet-stream';
    const sha256 = await sha256Hex(file);
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'ABORTED' });
    const grant = await api<{
      data: { upload_url: string; headers: Record<string, string>; grant: string };
    }>(
      `/api/v1/brands/${brandId}/media/upload-grant`,
      json('POST', {
        kind,
        name: file.name,
        mime,
        size: file.size,
        sha256,
        ...(folderId ? { folder_id: folderId } : {}),
        ...(source ? { source } : {}),
      }),
    );
    try {
      await xhrSend({
        url: grant.data.upload_url,
        method: 'PUT',
        headers: grant.data.headers,
        body: file,
        withCredentials: false,
        onProgress: (v) => onProgress?.(v * 0.97),
        signal,
      });
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'ABORTED' || file.size > PROXY_LIMIT) throw e;
      return mediaApi.uploadViaApi(brandId, kind, file, onProgress, signal, folderId, source);
    }
    const done = await api<{ data: MediaAsset }>(
      '/api/v1/media/upload-complete',
      json('POST', { grant: grant.data.grant }),
    );
    onProgress?.(1);
    invalidateMediaCache(brandId);
    return done.data;
  },

  /** Streams the file through the OMA API (limited by the Vercel proxy to ~4.5 MB). */
  async uploadViaApi(
    brandId: string,
    kind: MediaKind,
    file: File,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
    folderId?: string | null,
    source?: 'oma' | 'workdrive',
  ): Promise<MediaAsset> {
    const qs = new URLSearchParams({ kind, name: file.name });
    if (folderId) qs.set('folder_id', folderId);
    if (source) qs.set('source', source);
    const csrf = await ensureCsrfToken();
    const res = await xhrSend({
      url: `/api/v1/brands/${brandId}/media?${qs}`,
      method: 'POST',
      headers: {
        'content-type': file.type || 'application/octet-stream',
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
      },
      body: file,
      withCredentials: true,
      onProgress,
      signal,
    });
    const data = res as { data?: MediaAsset };
    if (!data.data) throw new Error(friendlyApiMessage(undefined, 500));
    invalidateMediaCache(brandId);
    return data.data;
  },
};

/** Bytes the Vercel /api proxy accepts in one request body (platform cap ~4.5 MB). */
const PROXY_LIMIT = 4 * 1024 * 1024;

async function sha256Hex(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function xhrSend(opts: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Blob;
  withCredentials: boolean;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(opts.method, opts.url);
    xhr.withCredentials = opts.withCredentials;
    for (const [k, v] of Object.entries(opts.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
    };
    opts.signal?.addEventListener('abort', () => xhr.abort());
    xhr.onabort = () => reject(Object.assign(new Error('aborted'), { code: 'ABORTED' }));
    xhr.onerror = () =>
      reject(
        Object.assign(new Error(friendlyApiMessage({ code: 'NETWORK' }, 0)), {
          status: 0,
          code: 'NETWORK',
        }),
      );
    xhr.onload = () => {
      let data: { error?: { code?: string; message_key?: string } } = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        /* storage responses may be empty or XML */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else
        reject(
          Object.assign(new Error(friendlyApiMessage(data.error, xhr.status)), {
            status: xhr.status,
            code: data.error?.code ?? 'HTTP',
          }),
        );
    };
    xhr.send(opts.body);
  });
}

export function formatBytes(n: number, locale: string) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: i ? 1 : 0 }).format(v)} ${units[i]}`;
}
