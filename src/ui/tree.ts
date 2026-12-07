import type { Node } from 'jsonc-parser';
import { formatPath, type PathSegment } from '../core/path.ts';

export interface TreeSelection {
  path: string;
  from: number;
  to: number;
}

/** Nodes rendered eagerly when the tree first opens; everything else renders on expand. */
const AUTO_EXPAND_BUDGET = 300;
/** Children rendered per batch; a "show more" row loads the rest. */
const PAGE_SIZE = 500;
const PREVIEW_CHARS = 140;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function summary(node: Node): string {
  const n = node.children?.length ?? 0;
  if (node.type === 'object') return n === 0 ? '{}' : `{${n} ${n === 1 ? 'key' : 'keys'}}`;
  return n === 0 ? '[]' : `[${n} ${n === 1 ? 'item' : 'items'}]`;
}

export class TreeView {
  private container: HTMLElement;
  private onSelect: (sel: TreeSelection) => void;
  private text = '';
  private selected: HTMLElement | null = null;

  constructor(container: HTMLElement, onSelect: (sel: TreeSelection) => void) {
    this.container = container;
    this.onSelect = onSelect;
    container.addEventListener('keydown', (ev) => this.onKey(ev));
  }

  render(text: string, root: Node | undefined, message?: string): void {
    this.text = text;
    this.selected = null;
    this.container.replaceChildren();
    if (!root) {
      this.container.append(el('p', 'tree-empty', message ?? 'Enter valid JSON to see its tree.'));
      return;
    }
    const list = el('ul', 'tree');
    list.setAttribute('role', 'tree');
    const budget = { left: AUTO_EXPAND_BUDGET };
    list.append(this.row(root, null, [], 0, budget));
    this.container.append(list);
  }

  private row(node: Node, key: string | number | null, path: PathSegment[], depth: number, budget: { left: number }): HTMLLIElement {
    const li = el('li');
    li.setAttribute('role', 'treeitem');
    const line = el('div', 'tree-row');
    line.tabIndex = -1;
    line.style.setProperty('--depth', String(depth));
    const container = node.type === 'object' || node.type === 'array';
    const hasChildren = container && (node.children?.length ?? 0) > 0;

    const toggle = el('span', 'tree-toggle');
    toggle.setAttribute('aria-hidden', 'true');
    line.append(toggle);

    if (key !== null) {
      line.append(el('span', typeof key === 'number' ? 'tree-index' : 'tree-key', typeof key === 'number' ? String(key) : key));
      line.append(el('span', 'tree-colon', ':'));
    }

    if (container) {
      line.append(el('span', 'tree-summary', summary(node)));
    } else {
      let raw = this.text.slice(node.offset, node.offset + node.length);
      if (raw.length > PREVIEW_CHARS) raw = `${raw.slice(0, PREVIEW_CHARS - 1)}…`;
      line.append(el('span', `tree-value tree-${node.type}`, raw));
    }

    const select = (): void => {
      this.selected?.classList.remove('selected');
      line.classList.add('selected');
      this.selected = line;
      line.focus({ preventScroll: true });
      this.onSelect({ path: formatPath(path), from: node.offset, to: node.offset + node.length });
    };

    li.append(line);
    if (hasChildren) {
      li.setAttribute('aria-expanded', 'false');
      const children = el('ul');
      children.setAttribute('role', 'group');
      let rendered = 0;
      const renderMore = (): void => {
        const kids = node.children!;
        const end = Math.min(kids.length, rendered + PAGE_SIZE);
        for (let i = rendered; i < end; i++) {
          const child = kids[i]!;
          if (node.type === 'object') {
            const [k, v] = child.children ?? [];
            if (k && v) children.append(this.row(v, String(k.value), [...path, String(k.value)], depth + 1, budget));
          } else {
            children.append(this.row(child, i, [...path, i], depth + 1, budget));
          }
        }
        rendered = end;
        if (rendered < kids.length) {
          const more = el('li');
          const button = el('button', 'tree-more', `Show ${Math.min(PAGE_SIZE, kids.length - rendered)} more of ${kids.length - rendered}`);
          button.type = 'button';
          button.style.setProperty('--depth', String(depth + 1));
          button.addEventListener('click', () => {
            more.remove();
            renderMore();
          });
          more.append(button);
          children.append(more);
        }
      };
      const setOpen = (open: boolean): void => {
        if (open && rendered === 0) renderMore();
        li.setAttribute('aria-expanded', String(open));
        children.hidden = !open;
      };
      children.hidden = true;
      li.append(children);
      toggle.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setOpen(li.getAttribute('aria-expanded') !== 'true');
      });
      line.addEventListener('dblclick', () => setOpen(li.getAttribute('aria-expanded') !== 'true'));
      (li as HTMLLIElement & { setOpen?: (o: boolean) => void }).setOpen = setOpen;
      const size = node.children!.length;
      if (depth < 2 && budget.left >= size) {
        budget.left -= size;
        setOpen(true);
      }
    }
    line.addEventListener('click', select);
    return li;
  }

  private onKey(ev: KeyboardEvent): void {
    const current = this.selected;
    if (!current) return;
    const rows = [...this.container.querySelectorAll<HTMLElement>('.tree-row')].filter((r) => r.offsetParent !== null);
    const index = rows.indexOf(current);
    const li = current.parentElement as HTMLLIElement & { setOpen?: (o: boolean) => void };
    const move = (i: number): void => {
      const target = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (target) {
        target.click();
        target.scrollIntoView({ block: 'nearest' });
      }
    };
    switch (ev.key) {
      case 'ArrowDown':
        move(index + 1);
        break;
      case 'ArrowUp':
        move(index - 1);
        break;
      case 'ArrowRight':
        if (li.setOpen && li.getAttribute('aria-expanded') === 'false') li.setOpen(true);
        else move(index + 1);
        break;
      case 'ArrowLeft':
        if (li.setOpen && li.getAttribute('aria-expanded') === 'true') li.setOpen(false);
        else (li.parentElement?.closest('li')?.querySelector(':scope > .tree-row') as HTMLElement | null)?.click();
        break;
      default:
        return;
    }
    ev.preventDefault();
  }
}
