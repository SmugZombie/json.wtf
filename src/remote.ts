export interface RemoteResult {
  body: string;
  status: number;
  contentType: string;
  finalUrl: string;
}

interface ProxyResponse extends Partial<RemoteResult> {
  ok: boolean;
  error?: string;
}

async function direct(url: string): Promise<RemoteResult> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error('Could not load the URL. The site may not allow cross-origin requests from the browser.');
  }
  return { body: await res.text(), status: res.status, contentType: res.headers.get('content-type') ?? '', finalUrl: res.url || url };
}

/**
 * Load a URL through the json.wtf server, which can reach sites that do not send
 * CORS headers. When the app is hosted without the server, fall back to fetching
 * directly from the browser.
 */
export async function fetchRemote(url: string, signal?: AbortSignal): Promise<RemoteResult> {
  let res: Response;
  try {
    res = await fetch('/api/fetch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    return direct(url);
  }
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return direct(url);
  const data = (await res.json()) as ProxyResponse;
  if (!data.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return {
    body: data.body ?? '',
    status: data.status ?? 0,
    contentType: data.contentType ?? '',
    finalUrl: data.finalUrl ?? url,
  };
}
