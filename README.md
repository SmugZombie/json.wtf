# json.wtf

Validate, format, minify, diff and convert JSON in the browser.

A single-page app written in TypeScript (Vite and CodeMirror 6), served by a small Node server that also lets the app load JSON from URLs that don't allow cross-origin requests from the browser.

## Features

- **Validate** with clear messages and exact line and column numbers, for example "Trailing commas are not allowed in JSON". Errors are underlined in the editor as you type.
- **Format** with 2 spaces, 4 spaces or tabs. Numbers are copied exactly as written, so 64-bit IDs and values like `1.10` are never rounded or rewritten.
- **Minify**, which also strips `//` and `/* */` comments.
- **Sort keys** alphabetically at every level.
- **Duplicate key warnings.**
- **Tree view** with lazy rendering for large documents. Click a node to see its JSONPath (`$.users[0].name`) and jump to it in the editor.
- **Compare** two documents: a side-by-side text diff plus a list of changes by path, with an option to ignore key order.
- **JSON ↔ XML** conversion.
- **Load from a URL**: paste a URL and press Validate, or link to `json.wtf/#https://example.com/data.json`.
- **Open, save, drag and drop** files; **copy**; **share links** that hold the document compressed in the URL fragment, which is never sent to the server.
- Light and dark themes (follows the system by default), and keyboard shortcuts (click `?` in the app to see them).

## Development

Requires Node 22.18 or newer. The server runs TypeScript directly, with no compile step.

```sh
npm install
npm run dev        # http://localhost:8080 with hot reload (Vite runs inside the Node server)
npm test           # unit tests for the core logic and the URL proxy
npm run check      # typecheck + tests + production build
```

Production:

```sh
npm run build
npm start          # serves dist/ and the /api/fetch proxy
```

### Docker Compose

```sh
cp .env.example .env      # set COMPANY_URL, PUBLISH_PORT, TRUST_PROXY
docker compose up -d --build
```

The container runs as a non-root user with a read-only filesystem, all Linux capabilities dropped, a 256 MB memory limit and a health check on `/healthz`. Behind a reverse proxy, set `TRUST_PROXY=1` and publish the port only to the proxy.

`COMPANY_URL` is the link for "OmniLabs LLC" in the footer. It is baked into the client at build time, so rebuild after changing it (`docker compose up -d --build`). If empty, the name is shown without a link.

Plain Docker:

```sh
docker build --build-arg VITE_COMPANY_URL=https://… -t json-wtf .
docker run -p 8080:8080 json-wtf
```

The client also works as plain static files (`dist/`) without the server. URL loading then falls back to fetching from the browser, which only works for sites that send CORS headers.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Listen port |
| `VITE_COMPANY_URL` | empty | Footer link for OmniLabs LLC (build time) |
| `HOST` | `0.0.0.0` | Listen address |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy so rate limiting uses `X-Forwarded-For` |
| `RATE_LIMIT_PER_MIN` | `30` | URL fetches per client IP per minute (`0` disables) |
| `FETCH_MAX_BYTES` | `10485760` | Largest response accepted (after decompression) |
| `FETCH_TIMEOUT_MS` | `10000` | Total time allowed for a fetch, redirects included |
| `FETCH_MAX_REDIRECTS` | `5` | Redirects followed |
| `FETCH_ALLOWED_PORTS` | `80,443,8080,8443` | Comma-separated list of allowed ports, or `*` for any |

## URL proxy security

`POST /api/fetch` fetches a URL on the user's behalf. To keep it from being used to reach internal systems (server-side request forgery):

- Only `http` and `https` are allowed, without credentials in the URL, on the allowed ports.
- Every resolved address must be a public unicast address. Loopback, private (RFC 1918), link-local (including cloud metadata at `169.254.169.254`), CGNAT, multicast, reserved, unique-local IPv6, IPv4-mapped IPv6 and IPv6 transition ranges are refused.
- The check runs inside the socket's DNS lookup, so a DNS answer cannot change between the check and the connection (DNS rebinding). IP literals are checked before connecting.
- Each redirect is checked again. Size limits apply after decompression, which stops compression bombs. TLS certificates are verified.
- The endpoint only accepts `application/json` POSTs and rejects `Sec-Fetch-Site: cross-site`, so other websites cannot use it from their visitors' browsers. Requests are rate limited per IP.
- Target URLs are not logged.

## Project layout

```
src/core/     framework-free logic: parse/format/minify, diff, XML, share links (unit tested)
src/          editor wrapper, tree view, app wiring and styles
server/       Node server: static files, /api/fetch proxy, address policy, rate limiter
test/         Vitest tests
```

## History

json.wtf started as a fork of Arc90's JSON Lint. Version 2 is a complete rewrite; the previous PHP and jQuery version is in the git history.
