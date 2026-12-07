export interface Config {
  host: string;
  port: number;
  /** Trust X-Forwarded-For for the client IP (set when running behind a reverse proxy). */
  trustProxy: boolean;
  fetch: FetchLimits;
  rateLimitPerMinute: number;
}

export interface FetchLimits {
  maxBytes: number;
  timeoutMs: number;
  maxRedirects: number;
  /** null allows any port. */
  allowedPorts: ReadonlySet<number> | null;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

function ports(raw: string | undefined): ReadonlySet<number> | null {
  if (raw === '*') return null;
  const list = (raw || '80,443,8080,8443').split(',').map((p) => Number.parseInt(p.trim(), 10));
  if (list.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) throw new Error('FETCH_ALLOWED_PORTS is invalid');
  return new Set(list);
}

export function loadConfig(): Config {
  return {
    host: process.env.HOST || '0.0.0.0',
    port: int('PORT', 8080),
    trustProxy: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
    rateLimitPerMinute: int('RATE_LIMIT_PER_MIN', 30),
    fetch: {
      maxBytes: int('FETCH_MAX_BYTES', 10 * 1024 * 1024),
      timeoutMs: int('FETCH_TIMEOUT_MS', 10_000),
      maxRedirects: int('FETCH_MAX_REDIRECTS', 5),
      allowedPorts: ports(process.env.FETCH_ALLOWED_PORTS),
    },
  };
}
