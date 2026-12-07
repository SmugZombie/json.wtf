import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FetchError, fetchPublicUrl, parseTarget } from '../../server/fetcher.ts';
import { listen, testOptions } from './helpers.ts';

let server: Awaited<ReturnType<typeof listen>>;

beforeAll(async () => {
  server = await listen((req, res) => {
    switch (req.url) {
      case '/json':
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"ok":true}');
      case '/gzip':
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
        return res.end(zlib.gzipSync('{"zipped":true}'));
      case '/bomb':
        res.writeHead(200, { 'content-encoding': 'gzip' });
        return res.end(zlib.gzipSync(Buffer.alloc(1024 * 1024, 32)));
      case '/big':
        res.writeHead(200);
        return res.end('x'.repeat(5000));
      case '/redirect':
        res.writeHead(302, { location: '/json' });
        return res.end();
      case '/loop':
        res.writeHead(302, { location: '/loop' });
        return res.end();
      case '/metadata':
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      case '/localhost':
        res.writeHead(302, { location: 'http://localhost:1/' });
        return res.end();
      case '/slow':
        return setTimeout(() => res.end('late'), 1000);
      case '/latin1':
        res.writeHead(200, { 'content-type': 'text/plain; charset=iso-8859-1' });
        return res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
      default:
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end('{"error":"nope"}');
    }
  });
});

afterAll(() => server.close());

const status = async (p: Promise<unknown>): Promise<number> => {
  try {
    await p;
    return 0;
  } catch (err) {
    expect(err).toBeInstanceOf(FetchError);
    return (err as FetchError).status;
  }
};

describe('fetchPublicUrl', () => {
  it('returns the body, status and content type', async () => {
    const r = await fetchPublicUrl(`${server.url}/json`, testOptions());
    expect(r).toMatchObject({ status: 200, body: '{"ok":true}', contentType: 'application/json' });
  });

  it('passes through upstream error statuses with their body', async () => {
    const r = await fetchPublicUrl(`${server.url}/missing`, testOptions());
    expect(r).toMatchObject({ status: 404, body: '{"error":"nope"}' });
  });

  it('decompresses gzip', async () => {
    expect((await fetchPublicUrl(`${server.url}/gzip`, testOptions())).body).toBe('{"zipped":true}');
  });

  it('decodes the declared charset', async () => {
    expect((await fetchPublicUrl(`${server.url}/latin1`, testOptions())).body).toBe('café');
  });

  it('follows redirects and reports the final URL', async () => {
    const r = await fetchPublicUrl(`${server.url}/redirect`, testOptions());
    expect(r.finalUrl).toBe(`${server.url}/json`);
  });

  it('limits redirects', async () => {
    expect(await status(fetchPublicUrl(`${server.url}/loop`, testOptions()))).toBe(502);
  });

  it('blocks redirects to internal addresses', async () => {
    expect(await status(fetchPublicUrl(`${server.url}/metadata`, testOptions()))).toBe(403);
    expect(await status(fetchPublicUrl(`${server.url}/localhost`, testOptions()))).toBe(403);
  });

  it('enforces the size limit before and after decompression', async () => {
    expect(await status(fetchPublicUrl(`${server.url}/big`, testOptions()))).toBe(413);
    expect(await status(fetchPublicUrl(`${server.url}/bomb`, testOptions()))).toBe(413);
  });

  it('times out', async () => {
    expect(await status(fetchPublicUrl(`${server.url}/slow`, testOptions({ timeoutMs: 100 })))).toBe(504);
  });

  it('blocks loopback with the default policy, including via DNS', async () => {
    const opts = testOptions({ policy: undefined });
    expect(await status(fetchPublicUrl(`${server.url}/json`, opts))).toBe(403);
    expect(await status(fetchPublicUrl(server.url.replace('127.0.0.1', 'localhost') + '/json', opts))).toBe(403);
  });
});

describe('parseTarget', () => {
  const opts = testOptions({ policy: undefined, allowedPorts: new Set([80, 443]) });

  it.each([
    ['ftp://example.com/', 400],
    ['file:///etc/passwd', 400],
    ['not a url', 400],
    ['https://user:pass@example.com/', 400],
    ['https://example.com:22/', 400],
    ['http://127.0.0.1/', 403],
    ['http://2130706433/', 403],
    ['http://0x7f.1/', 403],
    ['http://[::1]/', 403],
    ['http://[::ffff:169.254.169.254]/', 403],
    ['http://169.254.169.254/latest/meta-data/', 403],
  ])('rejects %s', (url, code) => {
    try {
      parseTarget(url, opts);
      expect.unreachable();
    } catch (err) {
      expect((err as FetchError).status).toBe(code);
    }
  });

  it('accepts public URLs', () => {
    expect(parseTarget('https://example.com/data.json', opts).hostname).toBe('example.com');
  });
});
