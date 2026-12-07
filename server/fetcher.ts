import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline, type Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { FetchLimits } from './config.ts';
import { BlockedAddressError, guardedLookup, isPublicAddress, type AddressPolicy } from './netpolicy.ts';

export class FetchError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface FetchResult {
  status: number;
  contentType: string;
  finalUrl: string;
  body: string;
}

export interface FetchOptions extends FetchLimits {
  policy?: AddressPolicy;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export function parseTarget(input: string, opts: FetchOptions): URL {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new FetchError(400, 'Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new FetchError(400, 'Only http and https URLs can be loaded');
  if (url.username || url.password) throw new FetchError(400, 'URLs with credentials are not supported');
  if (!url.hostname) throw new FetchError(400, 'Invalid URL');
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (opts.allowedPorts && !opts.allowedPorts.has(port)) throw new FetchError(400, `Port ${port} is not allowed`);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !(opts.policy ?? isPublicAddress)(host)) {
    throw new FetchError(403, 'That address is not allowed');
  }
  return url;
}

function requestOnce(url: URL, opts: FetchOptions, signal: AbortSignal): Promise<http.IncomingMessage> {
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, {
      method: 'GET',
      agent: false, // a fresh socket per request, so every connection goes through the guarded lookup
      lookup: guardedLookup(opts.policy ?? isPublicAddress),
      signal,
      headers: {
        'user-agent': 'json.wtf-fetch/2.0 (+https://json.wtf)',
        accept: 'application/json, application/xml;q=0.9, text/*;q=0.8, */*;q=0.5',
        'accept-encoding': 'gzip, deflate, br',
      },
    });
    req.on('response', resolve);
    req.on('error', reject);
    req.end();
  });
}

function decoderFor(encoding: string | undefined): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null {
  switch ((encoding || '').toLowerCase().trim()) {
    case 'gzip':
    case 'x-gzip':
      return zlib.createGunzip();
    case 'deflate':
      return zlib.createInflate();
    case 'br':
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

function charsetOf(contentType: string): string {
  const match = contentType.match(/charset=["']?([\w-]+)/i);
  return match ? match[1]!.toLowerCase() : 'utf-8';
}

async function readBody(res: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = Number(res.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    res.destroy();
    throw new FetchError(413, `The response is larger than the ${formatBytes(maxBytes)} limit`);
  }
  const decoder = decoderFor(res.headers['content-encoding']);
  const stream: Readable = decoder ? pipeline(res, decoder, () => {}) : res;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > maxBytes) {
      res.destroy();
      decoder?.destroy();
      throw new FetchError(413, `The response is larger than the ${formatBytes(maxBytes)} limit`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${Math.round(n / 1024)} KB`;
}

function mapError(err: unknown, signal: AbortSignal): FetchError {
  if (err instanceof FetchError) return err;
  if (signal.aborted) return new FetchError(504, 'The remote server took too long to respond');
  if (err instanceof BlockedAddressError) return new FetchError(403, 'That address is not allowed');
  const code = (err as NodeJS.ErrnoException)?.code ?? '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new FetchError(502, 'Could not resolve the host name');
  if (code === 'ECONNREFUSED') return new FetchError(502, 'The remote server refused the connection');
  if (code === 'ECONNRESET') return new FetchError(502, 'The remote server closed the connection');
  if (code.startsWith('ERR_TLS') || code.includes('CERT') || code.startsWith('ERR_SSL')) {
    return new FetchError(502, 'The remote server has an invalid TLS certificate');
  }
  if (code.startsWith('Z_') || code.startsWith('ERR__ERROR_FORMAT')) return new FetchError(502, 'The response could not be decompressed');
  return new FetchError(502, 'Could not load the URL');
}

/** Fetch a public http(s) URL with redirect re-validation, size and time limits. */
export async function fetchPublicUrl(input: string, opts: FetchOptions): Promise<FetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    let url = parseTarget(input, opts);
    for (let hop = 0; ; hop++) {
      const res = await requestOnce(url, opts, controller.signal);
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (REDIRECTS.has(status) && location) {
        res.resume();
        if (hop >= opts.maxRedirects) throw new FetchError(502, 'Too many redirects');
        url = parseTarget(new URL(location, url).toString(), opts);
        continue;
      }
      const contentType = String(res.headers['content-type'] ?? '');
      const bytes = await readBody(res, opts.maxBytes);
      let body: string;
      try {
        body = new TextDecoder(charsetOf(contentType)).decode(bytes);
      } catch {
        body = new TextDecoder().decode(bytes);
      }
      return { status, contentType, finalUrl: url.toString(), body };
    }
  } catch (err) {
    throw mapError(err, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
