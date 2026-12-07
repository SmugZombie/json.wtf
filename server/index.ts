import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sirv from 'sirv';
import { createApp, type Middleware } from './app.ts';
import { loadConfig } from './config.ts';

const dev = process.argv.includes('--dev');
const config = loadConfig();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = http.createServer();

let staticHandler: Middleware;
if (dev) {
  const { createServer } = await import('vite');
  const vite = await createServer({
    root,
    appType: 'spa',
    server: { middlewareMode: true, hmr: { server } },
  });
  staticHandler = vite.middlewares as unknown as Middleware;
} else {
  staticHandler = sirv(path.join(root, 'dist'), {
    single: true,
    etag: true,
    setHeaders(res, pathname) {
      res.setHeader('cache-control', pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
}

server.on('request', createApp({ config, staticHandler, securityHeaders: !dev }));
server.listen(config.port, config.host, () => {
  console.log(`json.wtf ${dev ? '(dev) ' : ''}listening on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
