import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FetchOptions } from '../../server/fetcher.ts';
import { isPublicAddress } from '../../server/netpolicy.ts';

export async function listen(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Lets tests reach the loopback test server while every other address uses the real policy. */
export const testOptions = (overrides: Partial<FetchOptions> = {}): FetchOptions => ({
  maxBytes: 1024,
  timeoutMs: 2000,
  maxRedirects: 3,
  allowedPorts: null,
  policy: (ip) => ip === '127.0.0.1' || isPublicAddress(ip),
  ...overrides,
});
