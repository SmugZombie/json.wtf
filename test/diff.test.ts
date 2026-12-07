import { describe, expect, it } from 'vitest';
import { diffJson } from '../src/core/diff.ts';
import { analyze } from '../src/core/json.ts';

const diff = (a: string, b: string, limit?: number) => diffJson(a, analyze(a).root!, b, analyze(b).root!, { limit });

describe('diffJson', () => {
  it('finds nothing between equal documents with different key order and formatting', () => {
    expect(diff('{"a":1,"b":[1,2]}', '{\n "b": [1, 2],\n "a": 1.0\n}').changes).toEqual([]);
  });

  it('reports added, removed and changed values with paths', () => {
    const { changes } = diff('{"a":1,"gone":true,"list":[1,2,3],"o":{"x":"y"}}', '{"a":2,"new":null,"list":[1,2],"o":{"x":{"z":1}}}');
    expect(changes).toEqual([
      { kind: 'changed', path: '$.a', before: '1', after: '2' },
      { kind: 'removed', path: '$.gone', before: 'true' },
      { kind: 'removed', path: '$.list[2]', before: '3' },
      { kind: 'changed', path: '$.o.x', before: '"y"', after: '{"z":1}' },
      { kind: 'added', path: '$.new', after: 'null' },
    ]);
  });

  it('quotes keys that are not identifiers', () => {
    expect(diff('{"a b":1}', '{"a b":2}').changes[0]!.path).toBe('$["a b"]');
  });

  it('compares big integers by their exact text', () => {
    expect(diff('[12345678901234567890]', '[12345678901234567891]').changes).toHaveLength(1);
  });

  it('stops at the limit', () => {
    const r = diff('[1,2,3,4]', '[5,6,7,8]', 2);
    expect(r.changes).toHaveLength(2);
    expect(r.truncated).toBe(true);
  });
});
