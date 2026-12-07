import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import type { Node } from 'jsonc-parser';
import { analyze } from './json.ts';

const ATTR_PREFIX = '@';
const TEXT_KEY = '#text';

export class ConversionError extends Error {}

/** Convert XML to JSON. Attributes become "@name" keys; values stay strings so nothing is lost. */
export function xmlToJson(xml: string, indent: string): string {
  const result = XMLValidator.validate(xml);
  if (result !== true) {
    throw new ConversionError(`Invalid XML at line ${result.err.line}, column ${result.err.col}: ${result.err.msg}`);
  }
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: ATTR_PREFIX,
    textNodeName: TEXT_KEY,
    ignoreDeclaration: true,
    ignorePiTags: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
  });
  const value: unknown = parser.parse(xml);
  return JSON.stringify(value, null, indent);
}

function xmlName(key: string): string {
  if (key.startsWith(ATTR_PREFIX) || key === TEXT_KEY) return key;
  let name = key.replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!/^[A-Za-z_]/.test(name)) name = `_${name}`;
  return name;
}

/** Build a plain value from the tree, keeping numbers as their exact source text. */
function toXmlValue(text: string, node: Node): unknown {
  switch (node.type) {
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const prop of node.children ?? []) {
        const [key, value] = prop.children ?? [];
        if (key && value) out[xmlName(String(key.value))] = toXmlValue(text, value);
      }
      return out;
    }
    case 'array':
      return (node.children ?? []).map((child) => toXmlValue(text, child));
    case 'number':
      return text.slice(node.offset, node.offset + node.length);
    case 'null':
      return '';
    default:
      return String(node.value);
  }
}

/** Convert JSON to XML. Multiple top-level keys or arrays are wrapped in <root>. */
export function jsonToXml(json: string, indent: string): string {
  const analysis = analyze(json);
  if (!analysis.valid || !analysis.root) {
    const first = analysis.errors[0];
    throw new ConversionError(first ? `Fix the JSON first: line ${first.line}: ${first.message}` : 'Invalid JSON');
  }
  let value = toXmlValue(json, analysis.root);
  const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (Array.isArray(value)) {
    value = { root: { item: value } };
  } else if (!isPlainObject(value)) {
    value = { root: value };
  } else {
    const keys = Object.keys(value);
    if (keys.length !== 1 || Array.isArray(value[keys[0]!]) || keys[0]!.startsWith(ATTR_PREFIX)) value = { root: value };
  }
  const builder = new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: ATTR_PREFIX,
    textNodeName: TEXT_KEY,
    format: true,
    indentBy: indent || '  ',
    suppressEmptyNode: true,
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${String(builder.build(value)).trimEnd()}\n`;
}
