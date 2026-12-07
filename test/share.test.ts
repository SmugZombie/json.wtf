import { describe, expect, it } from 'vitest';
import { compress, decodeShareHash, decompress, encodeShareHash, urlFromLegacyHash } from '../src/core/share.ts';

describe('share links', () => {
  it('round-trips unicode text', async () => {
    const text = JSON.stringify({ emoji: '🦄', accents: 'éàü', big: 'x'.repeat(100_000) });
    const packed = await compress(text);
    expect(packed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(packed.length).toBeLessThan(text.length / 10);
    expect(await decompress(packed)).toBe(text);
  });

  it('encodes one or two documents and the view', async () => {
    const hash = await encodeShareHash({ a: '{"a":1}', b: '{"a":2}', view: 'compare' });
    expect(await decodeShareHash(hash)).toEqual({ a: '{"a":1}', b: '{"a":2}', view: 'compare' });
    expect(await decodeShareHash('#https://example.com')).toBeNull();
  });
});

describe('legacy #url links', () => {
  it('returns plain URLs', () => {
    expect(urlFromLegacyHash('#https://api.example.com/x.json')).toBe('https://api.example.com/x.json');
    expect(urlFromLegacyHash('#https%3A%2F%2Fexample.com%2Fa')).toBe('https://example.com/a');
  });

  it('asks clip.wtf for JSON', () => {
    expect(urlFromLegacyHash('#https://clip.wtf/abc123?edit')).toBe('https://clip.wtf/abc123?format=json');
  });

  it('ignores other hashes', () => {
    expect(urlFromLegacyHash('#s=abc')).toBeNull();
    expect(urlFromLegacyHash('')).toBeNull();
  });
});
