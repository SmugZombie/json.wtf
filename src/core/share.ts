/**
 * Share links keep the document in the URL fragment (after #). Browsers never send
 * the fragment to a server, so shared data stays between the people holding the link.
 */

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Uint8Array {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function pipeBytes(bytes: Uint8Array, transform: GenericTransformStream): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function compress(text: string): Promise<string> {
  const deflated = await pipeBytes(new TextEncoder().encode(text), new CompressionStream('deflate-raw'));
  return toBase64Url(deflated);
}

export async function decompress(payload: string): Promise<string> {
  const inflated = await pipeBytes(fromBase64Url(payload), new DecompressionStream('deflate-raw'));
  return new TextDecoder().decode(inflated);
}

export interface SharedState {
  a: string;
  b?: string;
  view?: string;
}

export async function encodeShareHash(state: SharedState): Promise<string> {
  const params = new URLSearchParams();
  params.set('s', await compress(state.a));
  if (state.b !== undefined) params.set('b', await compress(state.b));
  if (state.view) params.set('v', state.view);
  return `#${params.toString()}`;
}

/** Returns null when the hash is not a share link. */
export async function decodeShareHash(hash: string): Promise<SharedState | null> {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const a = params.get('s');
  if (!a) return null;
  const b = params.get('b');
  return {
    a: await decompress(a),
    b: b ? await decompress(b) : undefined,
    view: params.get('v') ?? undefined,
  };
}

/**
 * Legacy links: json.wtf/#https://example.com/data.json loads that URL.
 * clip.wtf links get ?format=json so the raw clip is returned.
 */
export function urlFromLegacyHash(hash: string): string | null {
  let value = hash.replace(/^#/, '');
  try {
    value = decodeURIComponent(value);
  } catch {
    // keep the raw value
  }
  if (!/^https?:\/\//i.test(value)) return null;
  const clip = value.match(/^https:\/\/clip\.wtf\/(.*)$/i);
  if (clip) {
    const target = new URL(value.replace(/\?edit$/, ''));
    target.searchParams.delete('edit');
    target.searchParams.set('format', 'json');
    return target.toString();
  }
  return value;
}
