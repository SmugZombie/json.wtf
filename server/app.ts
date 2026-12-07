import type http from 'node:http';
import type { Config } from './config.ts';
import { FetchError, fetchPublicUrl, type FetchOptions } from './fetcher.ts';
import { RateLimiter } from './ratelimit.ts';

export type Middleware = (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;

export interface AppOptions {
  config: Config;
  /** Serves the client (sirv in production, Vite in development). */
  staticHandler: Middleware;
  /** Send security headers including CSP (off in development, where Vite injects inline scripts). */
  securityHeaders: boolean;
  /** Override the fetcher's address policy (tests). */
  fetchOverrides?: Partial<FetchOptions>;
}

const MAX_REQUEST_BYTES = 16 * 1024;

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // CodeMirror injects its styles at runtime
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        reject(new FetchError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new FetchError(400, 'Request body must be JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function clientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export function createApp(opts: AppOptions): http.RequestListener {
  const { config } = opts;
  const limiter = new RateLimiter(config.rateLimitPerMinute);
  const fetchOptions: FetchOptions = { ...config.fetch, ...opts.fetchOverrides };

  async function handleFetch(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Use POST' }, { allow: 'POST' });
    // Cross-site pages must not be able to use this server as a proxy. Requiring a JSON
    // content type forces a CORS preflight, which fails because no CORS headers are sent.
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json' });
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      return sendJson(res, 403, { ok: false, error: 'Cross-site requests are not allowed' });
    }
    const retryAfter = limiter.take(clientIp(req, config.trustProxy));
    if (retryAfter > 0) {
      return sendJson(res, 429, { ok: false, error: 'Too many requests, slow down' }, { 'retry-after': String(retryAfter) });
    }
    try {
      const body = (await readJsonBody(req)) as { url?: unknown };
      if (typeof body?.url !== 'string' || body.url.length > 4096) throw new FetchError(400, 'Missing url');
      const result = await fetchPublicUrl(body.url, fetchOptions);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const status = err instanceof FetchError ? err.status : 500;
      const message = err instanceof FetchError ? err.message : 'Internal error';
      if (!(err instanceof FetchError)) console.error('fetch failed:', err);
      sendJson(res, status, { ok: false, error: message });
    }
  }

  return (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    if (opts.securityHeaders) {
      res.setHeader('content-security-policy', CSP);
      res.setHeader('x-frame-options', 'DENY');
      res.setHeader('cross-origin-opener-policy', 'same-origin');
      res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    }
    if (path === '/healthz') return sendJson(res, 200, { ok: true });
    if (path === '/api/fetch') {
      handleFetch(req, res).catch((err) => {
        console.error(err);
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Internal error' });
      });
      return;
    }
    if (path?.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'Not found' });
    opts.staticHandler(req, res, () => {
      res.statusCode = 404;
      res.end('Not found');
    });
  };
}
