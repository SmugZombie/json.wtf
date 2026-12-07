import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server/app.ts';
import type { Config } from '../../server/config.ts';
import { listen, testOptions } from './helpers.ts';

let upstream: Awaited<ReturnType<typeof listen>>;
let app: http.Server;
let base: string;

const config: Config = {
  host: '127.0.0.1',
  port: 0,
  trustProxy: false,
  rateLimitPerMinute: 5,
  fetch: testOptions(),
};

beforeAll(async () => {
  upstream = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('[1,2,3]');
  });
  app = http.createServer(
    createApp({
      config,
      securityHeaders: true,
      fetchOverrides: { policy: testOptions().policy },
      staticHandler: (_req, res) => res.end('<!doctype html>'),
    }),
  );
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await upstream.close();
  await new Promise((resolve) => app.close(resolve));
});

const post = (body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  fetch(`${base}/api/fetch`, { method: 'POST', headers, body: JSON.stringify(body) });

describe('app', () => {
  it('serves the client with security headers', async () => {
    const res = await fetch(base);
    expect(await res.text()).toBe('<!doctype html>');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('answers health checks', async () => {
    expect(await (await fetch(`${base}/healthz`)).json()).toEqual({ ok: true });
  });

  it('proxies a URL', async () => {
    const res = await post({ url: `${upstream.url}/data` });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: 200, body: '[1,2,3]' });
  });

  it('rejects requests without a JSON content type and cross-site requests', async () => {
    expect((await post({ url: upstream.url }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post({ url: upstream.url }, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });

  it('rejects bad bodies and blocked targets', async () => {
    expect((await post({})).status).toBe(400);
    const res = await post({ url: 'http://169.254.169.254/' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: 'That address is not allowed' });
  });

  it('rate limits', async () => {
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await post({ url: `${upstream.url}/x` })).status;
    expect(last).toBe(429);
  });
});
