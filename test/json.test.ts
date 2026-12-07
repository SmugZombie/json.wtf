import * as jsonc from 'jsonc-parser';
import { describe, expect, it } from 'vitest';
import { analyze, formatJson, minifyJson, ParseErrorCode, SyntaxKind, looksLikeXml, lineColumn } from '../src/core/json.ts';

describe('enum mirrors', () => {
  it('match jsonc-parser runtime values', () => {
    const lib = jsonc as unknown as { ParseErrorCode: Record<string, number>; SyntaxKind: Record<string, number> };
    for (const [k, v] of Object.entries(ParseErrorCode)) expect(lib.ParseErrorCode[k]).toBe(v);
    for (const [k, v] of Object.entries(SyntaxKind)) expect(lib.SyntaxKind[k]).toBe(v);
  });
});

describe('analyze', () => {
  it('accepts valid JSON and reports stats', () => {
    const r = analyze('{"a": [1, 2, {"b": null}]}');
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.stats).toEqual({ type: 'object', values: 6, depth: 4 });
  });

  it.each([
    ['{"a": 1,}', 'Trailing commas are not allowed in JSON', 1, 9],
    ["{'a': 1}", 'Strings must use double quotes, not single quotes', 1, 2],
    ['{a: 1}', 'Property names must be wrapped in double quotes', 1, 2],
    ['{"a": 1 // hi\n}', 'Comments are not allowed in JSON', 1, 9],
    ['[1, NaN]', 'NaN is not a valid JSON value', 1, 5],
    ['{"a": 1}\n{"b": 2}', 'Unexpected content after the end of the JSON value', 2, 1],
    ['{\n  "a": 1\n  "b": 2\n}', "Expected ',' or a closing bracket", 3, 3],
    ['"tab\there"', 'Control characters in strings must be escaped', 1, 5],
  ])('rejects %j with a helpful message', (text, message, line, column) => {
    const r = analyze(text);
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatchObject({ message, line, column });
  });

  it('rejects empty input', () => {
    expect(analyze('   ').errors[0]!.message).toBe('Nothing to validate');
  });

  it('agrees with JSON.parse on edge cases', () => {
    for (const text of ['01', '1.', '.5', '+1', '"\\x41"', '[1,,2]', 'true false', '"\\u12"', '-', '1e', '0x10']) {
      let native = true;
      try {
        JSON.parse(text);
      } catch {
        native = false;
      }
      expect(analyze(text).valid, text).toBe(native);
    }
  });

  it('warns about duplicate keys', () => {
    const r = analyze('{"a": 1, "b": {"c": 1, "c": 2}, "a": 3}');
    expect(r.valid).toBe(true);
    expect(r.warnings.map((w) => w.message)).toEqual([
      'Duplicate key "c" (the last value wins)',
      'Duplicate key "a" (the last value wins)',
    ]);
  });
});

describe('formatJson', () => {
  it('pretty prints with the chosen indent', () => {
    expect(formatJson('{"a":[1,{}],"b":[]}', { indent: '  ' }).text).toBe('{\n  "a": [\n    1,\n    {}\n  ],\n  "b": []\n}');
    expect(formatJson('[1]', { indent: '\t' }).text).toBe('[\n\t1\n]');
  });

  it('matches JSON.stringify for ordinary documents', () => {
    const value = { name: 'x', list: [1, 2.5, -3e-7, true, null, 'é '], nested: { deep: [[{}]] } };
    const text = JSON.stringify(value);
    expect(formatJson(text, { indent: '    ' }).text).toBe(JSON.stringify(value, null, '    '));
  });

  it('keeps big numbers and string escapes exactly', () => {
    const text = '{"id":12345678901234567890123,"f":1.10,"s":"\\u00e9\\n"}';
    expect(formatJson(text, { indent: '' }).text).toBe(text);
  });

  it('sorts keys recursively when asked', () => {
    expect(formatJson('{"b":1,"a":{"d":1,"c":2}}', { indent: '', sortKeys: true }).text).toBe('{"a":{"c":2,"d":1},"b":1}');
  });

  it('reformats invalid JSON on a best-effort basis', () => {
    const r = formatJson('{"a":1,"b":[1,2',  { indent: '  ' });
    expect(r.valid).toBe(false);
    expect(r.text).toContain('\n');
  });
});

describe('minifyJson', () => {
  it('strips whitespace and comments without touching literals', () => {
    const text = '{\n  // comment\n  "a b": "x  y", /* c */ "n": 1.50\n}';
    expect(minifyJson(text)).toBe('{"a b":"x  y","n":1.50}');
  });

  it('minifies invalid JSON too', () => {
    expect(minifyJson('{ "a": 1, }')).toBe('{"a":1,}');
  });
});

describe('helpers', () => {
  it('detects XML', () => {
    expect(looksLikeXml('  \n<root/>')).toBe(true);
    expect(looksLikeXml('{"a":1}')).toBe(false);
  });

  it('computes line and column', () => {
    expect(lineColumn('ab\ncd', 4)).toEqual({ line: 2, column: 2 });
  });
});
