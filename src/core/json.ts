import {
  createScanner,
  format as tolerantFormatEdits,
  applyEdits,
  parseTree,
  type Node,
  type ParseError,
} from 'jsonc-parser';

// jsonc-parser declares these as ambient const enums, which cannot be imported under
// verbatimModuleSyntax. The values are pinned here and checked against the library in tests.
export const ParseErrorCode = {
  InvalidSymbol: 1,
  InvalidNumberFormat: 2,
  PropertyNameExpected: 3,
  ValueExpected: 4,
  ColonExpected: 5,
  CommaExpected: 6,
  CloseBraceExpected: 7,
  CloseBracketExpected: 8,
  EndOfFileExpected: 9,
  InvalidCommentToken: 10,
  UnexpectedEndOfComment: 11,
  UnexpectedEndOfString: 12,
  UnexpectedEndOfNumber: 13,
  InvalidUnicode: 14,
  InvalidEscapeCharacter: 15,
  InvalidCharacter: 16,
} as const;

export const SyntaxKind = {
  LineCommentTrivia: 12,
  BlockCommentTrivia: 13,
  LineBreakTrivia: 14,
  Trivia: 15,
  EOF: 17,
} as const;

export type Severity = 'error' | 'warning';

export interface JsonIssue {
  severity: Severity;
  message: string;
  from: number;
  to: number;
  line: number;
  column: number;
}

export interface JsonStats {
  type: string;
  values: number;
  depth: number;
}

export interface Analysis {
  /** True when the text is strict, standards-compliant JSON. */
  valid: boolean;
  root?: Node;
  errors: JsonIssue[];
  warnings: JsonIssue[];
  stats?: JsonStats;
}

export type Indent = string;

const ERROR_MESSAGES: Record<number, string> = {
  [ParseErrorCode.InvalidSymbol]: 'Unexpected character',
  [ParseErrorCode.InvalidNumberFormat]: 'Invalid number',
  [ParseErrorCode.PropertyNameExpected]: 'Expected a property name in double quotes',
  [ParseErrorCode.ValueExpected]: 'Expected a value',
  [ParseErrorCode.ColonExpected]: "Expected ':' after the property name",
  [ParseErrorCode.CommaExpected]: "Expected ',' or a closing bracket",
  [ParseErrorCode.CloseBraceExpected]: "Expected '}'",
  [ParseErrorCode.CloseBracketExpected]: "Expected ']'",
  [ParseErrorCode.EndOfFileExpected]: 'Unexpected content after the end of the JSON value',
  [ParseErrorCode.InvalidCommentToken]: 'Comments are not allowed in JSON',
  [ParseErrorCode.UnexpectedEndOfComment]: 'Unterminated comment',
  [ParseErrorCode.UnexpectedEndOfString]: 'Unterminated string',
  [ParseErrorCode.UnexpectedEndOfNumber]: 'Unexpected end of number',
  [ParseErrorCode.InvalidUnicode]: 'Invalid \\u escape sequence',
  [ParseErrorCode.InvalidEscapeCharacter]: 'Invalid escape sequence in string',
  [ParseErrorCode.InvalidCharacter]: 'Control characters in strings must be escaped',
};

/** 1-based line and column for an offset. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: end - lineStart + 1 };
}

function issue(text: string, severity: Severity, message: string, from: number, length: number): JsonIssue {
  const { line, column } = lineColumn(text, from);
  return { severity, message, from, to: from + Math.max(length, 0), line, column };
}

function prevSignificantChar(text: string, offset: number): string {
  for (let i = offset - 1; i >= 0; i--) {
    const ch = text[i]!;
    if (!/\s/.test(ch)) return ch;
  }
  return '';
}

function describeError(text: string, err: ParseError): string {
  const ch = text[err.offset];
  if (
    (err.error === ParseErrorCode.PropertyNameExpected || err.error === ParseErrorCode.ValueExpected) &&
    (ch === '}' || ch === ']') &&
    prevSignificantChar(text, err.offset) === ','
  ) {
    return 'Trailing commas are not allowed in JSON';
  }
  if (ch === "'" && (err.error === ParseErrorCode.InvalidSymbol || err.error === ParseErrorCode.PropertyNameExpected || err.error === ParseErrorCode.ValueExpected)) {
    return 'Strings must use double quotes, not single quotes';
  }
  if (err.error === ParseErrorCode.InvalidSymbol || err.error === ParseErrorCode.ValueExpected || err.error === ParseErrorCode.PropertyNameExpected) {
    const token = text.slice(err.offset, err.offset + Math.max(err.length, 1)).slice(0, 20);
    if (/^(NaN|-?Infinity|undefined)\b/.test(token)) return `${token.match(/^-?\w+/)![0]} is not a valid JSON value`;
    if (/^[A-Za-z_$][\w$]*\s*:/.test(text.slice(err.offset, err.offset + 200))) {
      return 'Property names must be wrapped in double quotes';
    }
  }
  return ERROR_MESSAGES[err.error] ?? 'Invalid JSON';
}

function walkStats(root: Node): JsonStats {
  let values = 0;
  let depth = 0;
  const stack: Array<[Node, number]> = [[root, 1]];
  while (stack.length) {
    const [node, d] = stack.pop()!;
    if (node.type === 'property') {
      if (node.children?.[1]) stack.push([node.children[1], d]);
      continue;
    }
    values++;
    if (d > depth) depth = d;
    for (const child of node.children ?? []) stack.push([child, d + 1]);
  }
  return { type: root.type, values, depth };
}

function findDuplicateKeys(text: string, root: Node): JsonIssue[] {
  const out: JsonIssue[] = [];
  const stack: Node[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === 'object') {
      const seen = new Set<string>();
      for (const prop of node.children ?? []) {
        const key = prop.children?.[0];
        if (!key) continue;
        const name = String(key.value);
        if (seen.has(name)) {
          out.push(issue(text, 'warning', `Duplicate key "${name}" (the last value wins)`, key.offset, key.length));
        }
        seen.add(name);
      }
    }
    for (const child of node.children ?? []) stack.push(child);
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Strictly validate JSON text, locating every error the parser can recover from. */
export function analyze(text: string): Analysis {
  if (text.trim() === '') {
    return { valid: false, errors: [issue(text, 'error', 'Nothing to validate', 0, 0)], warnings: [] };
  }
  const parseErrors: ParseError[] = [];
  const root = parseTree(text, parseErrors, {
    disallowComments: true,
    allowTrailingComma: false,
    allowEmptyContent: false,
  });
  const errors = parseErrors.map((e) => {
    if (e.error === ParseErrorCode.InvalidCharacter) {
      // The scanner reports the whole string; point at the offending character instead.
      for (let i = e.offset; i < e.offset + e.length; i++) {
        if (text.charCodeAt(i) < 0x20) return issue(text, 'error', describeError(text, e), i, 1);
      }
    }
    return issue(text, 'error', describeError(text, e), e.offset, e.length);
  });

  if (errors.length === 0) {
    // Belt and braces: the platform parser is the reference implementation.
    try {
      JSON.parse(text);
    } catch (e) {
      errors.push(issue(text, 'error', (e as Error).message, 0, 0));
    }
  }
  if (errors.length > 0 || !root) {
    return { valid: false, root, errors, warnings: [] };
  }
  return { valid: true, root, errors, warnings: findDuplicateKeys(text, root), stats: walkStats(root) };
}

function rawText(text: string, node: Node): string {
  return text.slice(node.offset, node.offset + node.length);
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface PrintOptions {
  /** Indentation unit; '' prints compact (minified) output. */
  indent: Indent;
  sortKeys?: boolean;
}

/**
 * Print a parsed tree. Literals (numbers, strings) are copied verbatim from the
 * source, so large integers and exotic number formats never lose precision.
 */
export function printTree(text: string, root: Node, opts: PrintOptions): string {
  const { indent, sortKeys = false } = opts;
  const pretty = indent !== '';
  const nl = pretty ? '\n' : '';
  const colon = pretty ? ': ' : ':';
  const parts: string[] = [];

  const print = (node: Node, level: number): void => {
    switch (node.type) {
      case 'object': {
        let props = node.children ?? [];
        if (props.length === 0) {
          parts.push('{}');
          return;
        }
        if (sortKeys) {
          props = [...props].sort((a, b) => compareKeys(String(a.children![0]!.value), String(b.children![0]!.value)));
        }
        const inner = indent.repeat(level + 1);
        parts.push('{', nl);
        props.forEach((prop, i) => {
          const [key, value] = prop.children!;
          parts.push(inner, rawText(text, key!), colon);
          if (value) print(value, level + 1);
          else parts.push('null');
          parts.push(i < props.length - 1 ? ',' : '', nl);
        });
        parts.push(indent.repeat(level), '}');
        return;
      }
      case 'array': {
        const items = node.children ?? [];
        if (items.length === 0) {
          parts.push('[]');
          return;
        }
        const inner = indent.repeat(level + 1);
        parts.push('[', nl);
        items.forEach((item, i) => {
          parts.push(inner);
          print(item, level + 1);
          parts.push(i < items.length - 1 ? ',' : '', nl);
        });
        parts.push(indent.repeat(level), ']');
        return;
      }
      default:
        parts.push(rawText(text, node));
    }
  };

  print(root, 0);
  return parts.join('');
}

export interface FormatResult {
  text: string;
  /** False when the input was invalid and a best-effort reformat was applied. */
  valid: boolean;
}

/** Pretty-print JSON. Invalid input is reformatted on a best-effort basis (no key sorting). */
export function formatJson(text: string, opts: { indent: Indent; sortKeys?: boolean }): FormatResult {
  const analysis = analyze(text);
  if (analysis.valid && analysis.root) {
    return { text: printTree(text, analysis.root, opts), valid: true };
  }
  const useTabs = opts.indent === '\t';
  const edits = tolerantFormatEdits(text, undefined, {
    insertSpaces: !useTabs,
    tabSize: useTabs ? 4 : opts.indent.length || 2,
    eol: '\n',
  });
  return { text: applyEdits(text, edits), valid: false };
}

/**
 * Remove all insignificant whitespace and comments. Works token by token, so it
 * also minifies invalid or commented JSON (JSONC) without changing any literal.
 */
export function minifyJson(text: string): string {
  const scanner = createScanner(text, false);
  const out: string[] = [];
  let kind: number = scanner.scan();
  while (kind !== SyntaxKind.EOF) {
    if (
      kind !== SyntaxKind.Trivia &&
      kind !== SyntaxKind.LineBreakTrivia &&
      kind !== SyntaxKind.LineCommentTrivia &&
      kind !== SyntaxKind.BlockCommentTrivia
    ) {
      out.push(text.slice(scanner.getTokenOffset(), scanner.getTokenOffset() + scanner.getTokenLength()));
    }
    kind = scanner.scan();
  }
  return out.join('');
}

/** Rough check used to decide which language mode and converter to use. */
export function looksLikeXml(text: string): boolean {
  const head = text.slice(0, 512).trimStart();
  return head.startsWith('<');
}
