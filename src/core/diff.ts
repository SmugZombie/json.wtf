import type { Node } from 'jsonc-parser';
import { printTree } from './json.ts';
import { formatPath, type PathSegment } from './path.ts';

export type ChangeKind = 'added' | 'removed' | 'changed';

export interface Change {
  kind: ChangeKind;
  path: string;
  before?: string;
  after?: string;
}

export interface DiffOptions {
  /** Stop collecting after this many changes. */
  limit?: number;
}

export interface DiffResult {
  changes: Change[];
  truncated: boolean;
}

const PREVIEW_LENGTH = 120;

function preview(text: string, node: Node): string {
  const compact = printTree(text, node, { indent: '' });
  return compact.length > PREVIEW_LENGTH ? `${compact.slice(0, PREVIEW_LENGTH - 1)}…` : compact;
}

function raw(text: string, node: Node): string {
  return text.slice(node.offset, node.offset + node.length);
}

function significantDigits(numText: string): number {
  const mantissa = numText.replace(/^-/, '').split(/[eE]/)[0]!.replace('.', '').replace(/^0+/, '');
  return mantissa.length;
}

function sameLiteral(aText: string, a: Node, bText: string, b: Node): boolean {
  const ra = raw(aText, a);
  const rb = raw(bText, b);
  if (ra === rb) return true;
  if (a.type === 'string') return a.value === b.value; // same string, different escapes
  if (a.type === 'number') {
    // 1.0 vs 1 or 1e2 vs 100 are equal; beyond double precision only the exact text counts.
    if (significantDigits(ra) <= 15 && significantDigits(rb) <= 15) return Number(ra) === Number(rb);
    return false;
  }
  return false;
}

/** Structural diff of two parsed JSON documents. Object key order is ignored. */
export function diffJson(aText: string, a: Node, bText: string, b: Node, opts: DiffOptions = {}): DiffResult {
  const limit = opts.limit ?? 1000;
  const changes: Change[] = [];
  let truncated = false;

  const push = (change: Change): boolean => {
    if (changes.length >= limit) {
      truncated = true;
      return false;
    }
    changes.push(change);
    return true;
  };

  const visit = (x: Node, y: Node, path: PathSegment[]): boolean => {
    if (x.type !== y.type) {
      return push({ kind: 'changed', path: formatPath(path), before: preview(aText, x), after: preview(bText, y) });
    }
    if (x.type === 'object') {
      const left = new Map<string, Node>();
      const right = new Map<string, Node>();
      for (const p of x.children ?? []) if (p.children?.[1]) left.set(String(p.children[0]!.value), p.children[1]);
      for (const p of y.children ?? []) if (p.children?.[1]) right.set(String(p.children[0]!.value), p.children[1]);
      for (const [key, lv] of left) {
        const rv = right.get(key);
        const childPath = [...path, key];
        if (rv === undefined) {
          if (!push({ kind: 'removed', path: formatPath(childPath), before: preview(aText, lv) })) return false;
        } else if (!visit(lv, rv, childPath)) return false;
      }
      for (const [key, rv] of right) {
        if (!left.has(key) && !push({ kind: 'added', path: formatPath([...path, key]), after: preview(bText, rv) })) return false;
      }
      return true;
    }
    if (x.type === 'array') {
      const xs = x.children ?? [];
      const ys = y.children ?? [];
      const shared = Math.min(xs.length, ys.length);
      for (let i = 0; i < shared; i++) if (!visit(xs[i]!, ys[i]!, [...path, i])) return false;
      for (let i = shared; i < xs.length; i++) {
        if (!push({ kind: 'removed', path: formatPath([...path, i]), before: preview(aText, xs[i]!) })) return false;
      }
      for (let i = shared; i < ys.length; i++) {
        if (!push({ kind: 'added', path: formatPath([...path, i]), after: preview(bText, ys[i]!) })) return false;
      }
      return true;
    }
    if (!sameLiteral(aText, x, bText, y)) {
      return push({ kind: 'changed', path: formatPath(path), before: preview(aText, x), after: preview(bText, y) });
    }
    return true;
  };

  visit(a, b, []);
  return { changes, truncated };
}
