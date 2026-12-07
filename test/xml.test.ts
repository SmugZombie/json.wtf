import { describe, expect, it } from 'vitest';
import { ConversionError, jsonToXml, xmlToJson } from '../src/core/xml.ts';

describe('xmlToJson', () => {
  it('converts elements, attributes and repeated tags', () => {
    const json = xmlToJson('<?xml version="1.0"?><root id="7"><item>a</item><item>b</item><n>007</n></root>', '');
    expect(JSON.parse(json)).toEqual({ root: { '@id': '7', item: ['a', 'b'], n: '007' } });
  });

  it('reports invalid XML with a position', () => {
    expect(() => xmlToJson('<a><b></a>', '')).toThrow(ConversionError);
    expect(() => xmlToJson('<a><b></a>', '')).toThrow(/line 1/);
  });
});

describe('jsonToXml', () => {
  it('uses a single top-level key as the root element', () => {
    const xml = jsonToXml('{"note":{"@lang":"en","to":"Tove","n":12345678901234567890}}', '  ');
    expect(xml).toContain('<note lang="en">');
    expect(xml).toContain('<to>Tove</to>');
    expect(xml).toContain('<n>12345678901234567890</n>');
  });

  it('wraps arrays and multi-key objects in <root>', () => {
    expect(jsonToXml('[1,2]', '  ')).toContain('<root>');
    expect(jsonToXml('{"a":1,"b":2}', '  ')).toMatch(/<root>\s*<a>1<\/a>\s*<b>2<\/b>\s*<\/root>/);
  });

  it('sanitises keys that are not valid XML names', () => {
    expect(jsonToXml('{"r":{"first name":"x","1st":"y"}}', '  ')).toMatch(/<first_name>x<\/first_name>[\s\S]*<_1st>y<\/_1st>/);
  });

  it('round-trips through xmlToJson', () => {
    const xml = jsonToXml('{"cfg":{"@v":"2","item":["a","b"]}}', '  ');
    expect(JSON.parse(xmlToJson(xml, ''))).toEqual({ cfg: { '@v': '2', item: ['a', 'b'] } });
  });

  it('refuses invalid JSON', () => {
    expect(() => jsonToXml('{"a":', '  ')).toThrow(/Fix the JSON first/);
  });
});
