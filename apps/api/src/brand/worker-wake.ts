/**
 * Wake the worker when it runs as a Render WEB service.
 *
 * Free web instances spin down after 15 minutes without inbound traffic,
 * and nothing in the scan flow ever sends the worker an HTTP request —
 * the API enqueues into Redis and the (asleep) worker never consumes.
 * Live 2026-12-28: Allbirds deep crawl froze ~15 minutes after start and
 * resume clicks changed nothing, because resume only touched Redis.
 *
 * A user-initiated scan start/resume therefore also pings the worker's
 * public health URL (WORKER_WAKE_URL, e.g. https://<worker>.onrender.com/)
 * so the platform spins it up to consume the queued job. This is a real
 * request tied to a real user action, not a periodic keep-alive: between
 * scans the instance may sleep, and checkpoint resume covers restarts.
 * Unset/invalid URL = no-op (background-worker deployments need no wake).
 */
export function wakeWorkerService(fetchImpl: typeof fetch = fetch): boolean {
  const raw = process.env.WORKER_WAKE_URL?.trim();
  if (!raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    return false;
  }
  // Fire-and-forget: spin-up can take ~a minute; the scan request must not
  // wait for it. The platform has received the inbound request either way.
  void fetchImpl(url.toString(), {
    method: 'GET',
    headers: { 'x-oma-worker-wake': 'scan' },
    signal: AbortSignal.timeout(90_000),
  }).catch(() => undefined);
  return true;
}
