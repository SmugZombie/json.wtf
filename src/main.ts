import type { MergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView, type KeyBinding } from '@codemirror/view';
import { json } from '@codemirror/lang-json';
import { syntaxHighlighting } from '@codemirror/language';
import { basicSetup } from 'codemirror';
import { diffJson } from './core/diff.ts';
import { analyze, formatJson, minifyJson, printTree, type Analysis, type JsonIssue } from './core/json.ts';
import { decodeShareHash, encodeShareHash, urlFromLegacyHash } from './core/share.ts';
import { baseTheme, highlightStyle, JsonEditor, LIVE_CHECK_LIMIT, type DocKind } from './editor.ts';
import { fetchRemote } from './remote.ts';
import { TreeView } from './ui/tree.ts';
import './styles.css';

type View = 'edit' | 'tree' | 'compare';
type Theme = 'system' | 'light' | 'dark';
type StatusKind = 'idle' | 'ok' | 'warn' | 'error' | 'busy' | 'info';

interface StatusAction {
  label: string;
  run: () => void;
}

const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing element ${selector}`);
  return node;
};

const INDENTS: Record<string, string> = { '2': '  ', '4': '    ', tab: '\t' };
const THEMES: Theme[] = ['system', 'light', 'dark'];
const SHARE_WARN_LENGTH = 32_000;

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(`jsonwtf.${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(`jsonwtf.${key}`, value);
    } catch {
      // storage unavailable (private mode); settings just won't persist
    }
  },
};

const settings = {
  indentKey: store.get('indent') ?? '2',
  theme: (store.get('theme') as Theme | null) ?? 'system',
  formatOnValidate: store.get('formatOnValidate') !== '0',
  ignoreOrder: store.get('ignoreOrder') !== '0',
  get indent(): string {
    return INDENTS[this.indentKey] ?? '  ';
  },
};

const workspace = $('#workspace');
const statusEl = $('#status');
const statsEl = $('#stats');
const cursorEl = $('#cursor');
const toastEl = $('#toast');

let currentView: View = 'edit';
let active: JsonEditor;
let merge: MergeView | null = null;
let busy: AbortController | null = null;
const analyses = new Map<JsonEditor, { analysis: Analysis | null; kind: DocKind }>();

// ---------------------------------------------------------------- status

function setStatus(kind: StatusKind, message: string, actions: StatusAction[] = []): void {
  statusEl.dataset.kind = kind;
  statusEl.replaceChildren();
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'status-text';
  text.textContent = message;
  text.title = message;
  statusEl.append(dot, text);
  for (const action of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.textContent = action.label;
    button.addEventListener('click', action.run);
    statusEl.append(button);
  }
}

let toastTimer = 0;
function toast(message: string): void {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), 2400);
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function sideLabel(editor: JsonEditor): string {
  return currentView === 'compare' ? `${editor.name}: ` : '';
}

function issueActions(editor: JsonEditor, issues: JsonIssue[]): StatusAction[] {
  const first = issues[0];
  return first ? [{ label: 'Go to', run: () => editor.select(first.from, first.to) }] : [];
}

function reportAnalysis(editor: JsonEditor, analysis: Analysis | null, kind: DocKind, explicit = false): void {
  if (editor !== active) return;
  if (workspace.classList.contains('diffing') && !explicit) return; // the diff owns the status line
  const prefix = sideLabel(editor);
  if (kind === 'empty') {
    setStatus('idle', 'Paste JSON, XML or a URL, then press Validate.');
    statsEl.textContent = '';
    return;
  }
  if (kind === 'xml') {
    setStatus('info', `${prefix}XML document. Use XML → JSON to convert it.`);
    statsEl.textContent = '';
    return;
  }
  if (!analysis) {
    setStatus('info', `${prefix}Large document: press Validate to check it.`);
    return;
  }
  if (analysis.valid) {
    const warnings = analysis.warnings.length;
    const message = warnings
      ? `${prefix}Valid JSON, with ${warnings} warning${warnings > 1 ? 's' : ''}: ${analysis.warnings[0]!.message}`
      : `${prefix}Valid JSON`;
    setStatus(warnings ? 'warn' : 'ok', message, warnings ? issueActions(editor, analysis.warnings) : []);
    const s = analysis.stats!;
    statsEl.textContent = `${s.type} · ${s.values.toLocaleString()} values · depth ${s.depth}`;
  } else {
    const first = analysis.errors[0]!;
    const more = analysis.errors.length - 1;
    const where = first.message === 'Nothing to validate' ? '' : `Line ${first.line}, column ${first.column}: `;
    setStatus('error', `${prefix}${where}${first.message}${more > 0 ? ` (+${more} more)` : ''}`, issueActions(editor, analysis.errors));
    statsEl.textContent = '';
    if (explicit) editor.select(first.from, first.to);
  }
}

function updateCursor(editor: JsonEditor): void {
  if (editor !== active) return;
  const { line, column, selected } = editor.cursorInfo();
  const size = formatBytes(new TextEncoder().encode(editor.getText()).length);
  cursorEl.textContent = `Ln ${line}, Col ${column}${selected ? ` (${selected} selected)` : ''} · ${size}`;
}

// The byte count above encodes the whole document; throttle it for big files.
let cursorFrame = 0;
function scheduleCursor(editor: JsonEditor): void {
  cancelAnimationFrame(cursorFrame);
  cursorFrame = requestAnimationFrame(() => updateCursor(editor));
}

// ---------------------------------------------------------------- editors

function keyBindings(): KeyBinding[] {
  const withEditor = (fn: (editor: JsonEditor) => void) => (view: EditorView) => {
    const editor = view === editorB.view ? editorB : editorA;
    fn(editor);
    return true;
  };
  return [
    { key: 'Mod-Enter', run: withEditor((e) => void validate(e)) },
    { key: 'Shift-Alt-f', run: withEditor(format) },
    { key: 'Mod-s', run: withEditor(save), preventDefault: true },
    { key: 'Mod-o', run: () => (openFile(), true), preventDefault: true },
  ];
}

const events = {
  onAnalysis(editor: JsonEditor, analysis: Analysis | null, kind: DocKind) {
    analyses.set(editor, { analysis, kind });
    reportAnalysis(editor, analysis, kind);
    if (editor === editorA && currentView === 'tree') renderTree();
  },
  onCursor: scheduleCursor,
  onFocus(editor: JsonEditor) {
    setActive(editor);
  },
  keys: keyBindings(),
};

const placeholderText = 'Paste JSON, XML or a URL here, then press Validate (Ctrl/⌘ + Enter)';
const editorA = new JsonEditor($('#editorA'), 'Left', events, placeholderText);
const editorB = new JsonEditor($('#editorB'), 'Right', events, 'Paste the JSON to compare against');
active = editorA;

function setActive(editor: JsonEditor): void {
  if (active === editor) return;
  active = editor;
  $('#paneA').classList.toggle('active', editor === editorA);
  $('#paneB').classList.toggle('active', editor === editorB);
  const state = analyses.get(editor);
  reportAnalysis(editor, state?.analysis ?? null, state?.kind ?? editor.kind);
  updateCursor(editor);
}

function setFileName(editor: JsonEditor, name: string | null): void {
  editor.fileName = name;
  (editor === editorA ? $('#fileA') : $('#fileB')).textContent = name ?? '';
}

// ---------------------------------------------------------------- actions

function isUrl(text: string): boolean {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

async function validate(editor: JsonEditor, { allowUrl = true } = {}): Promise<void> {
  setActive(editor);
  const source = editor.getText();
  if (allowUrl && isUrl(source)) return loadUrl(editor, source.trim());
  if (editor.kind === 'xml') {
    setStatus('info', `${sideLabel(editor)}This looks like XML. Use XML → JSON to convert it.`);
    return;
  }
  let text = source;
  let analysis = analyze(text);
  if (analysis.valid && settings.formatOnValidate) {
    const pretty = printTree(text, analysis.root!, { indent: settings.indent });
    if (pretty !== text) {
      editor.setText(pretty);
      text = pretty;
      analysis = analyze(text);
    }
  } else if (!analysis.valid && settings.formatOnValidate && !text.trim().includes('\n') && text.length > 80) {
    // A single long line gives useless line numbers: spread it out first, then point at the error.
    const spread = formatJson(text, { indent: settings.indent }).text;
    if (spread !== text) {
      editor.setText(spread);
      text = spread;
      analysis = analyze(text);
    }
  }
  editor.showIssues([...analysis.errors, ...analysis.warnings]);
  analyses.set(editor, { analysis, kind: editor.kind });
  reportAnalysis(editor, analysis, editor.kind, true);
  if (editor === editorA && currentView === 'tree') renderTree();
}

async function loadUrl(editor: JsonEditor, url: string): Promise<void> {
  busy?.abort();
  const controller = new AbortController();
  busy = controller;
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // keep the raw text
  }
  setStatus('busy', `Loading ${host}…`, [{ label: 'Cancel', run: () => controller.abort() }]);
  document.body.classList.add('is-busy');
  try {
    const result = await fetchRemote(url, controller.signal);
    if (controller.signal.aborted) return;
    editor.setText(result.body);
    setFileName(editor, fileNameFromUrl(result.finalUrl));
    await validate(editor, { allowUrl: false });
    if (result.status >= 400) {
      setStatus('warn', `${host} answered with HTTP ${result.status}. Showing the response body.`);
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') setStatus('idle', 'Cancelled.');
    else setStatus('error', (err as Error).message);
  } finally {
    if (busy === controller) busy = null;
    document.body.classList.remove('is-busy');
  }
}

function fileNameFromUrl(url: string): string | null {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop();
    return last && /\.\w+$/.test(last) ? decodeURIComponent(last) : null;
  } catch {
    return null;
  }
}

function requireJson(editor: JsonEditor, what: string): boolean {
  if (editor.kind === 'xml') {
    setStatus('info', `${what} works on JSON. Convert the XML first with XML → JSON.`);
    return false;
  }
  if (editor.kind === 'empty') {
    setStatus('info', 'Nothing here yet.');
    return false;
  }
  return true;
}

function format(editor: JsonEditor): void {
  if (!requireJson(editor, 'Format')) return;
  const result = formatJson(editor.getText(), { indent: settings.indent });
  editor.setText(result.text);
  if (!result.valid) setStatus('warn', 'Formatted as well as possible, but the JSON has errors.');
}

function minify(editor: JsonEditor): void {
  if (!requireJson(editor, 'Minify')) return;
  const before = editor.getText().length;
  const out = minifyJson(editor.getText());
  editor.setText(out);
  toast(`Minified: ${formatBytes(before)} → ${formatBytes(out.length)}`);
}

function sortKeys(editor: JsonEditor): void {
  if (!requireJson(editor, 'Sort keys')) return;
  const text = editor.getText();
  const analysis = analyze(text);
  if (!analysis.valid) {
    reportAnalysis(editor, analysis, 'json', true);
    return;
  }
  editor.setText(printTree(text, analysis.root!, { indent: settings.indent, sortKeys: true }));
  toast('Keys sorted');
}

async function convert(editor: JsonEditor, direction: 'json2xml' | 'xml2json'): Promise<void> {
  const text = editor.getText();
  if (text.trim() === '') return setStatus('info', 'Nothing to convert.');
  const { ConversionError, jsonToXml, xmlToJson } = await import('./core/xml.ts');
  try {
    if (direction === 'json2xml') {
      editor.setText(jsonToXml(text, settings.indent));
      setStatus('ok', 'Converted to XML.');
    } else {
      editor.setText(xmlToJson(text, settings.indent));
      setStatus('ok', 'Converted to JSON.');
    }
    if (editor.fileName) setFileName(editor, editor.fileName.replace(/\.\w+$/, direction === 'json2xml' ? '.xml' : '.json'));
  } catch (err) {
    setStatus('error', err instanceof ConversionError ? err.message : `Conversion failed: ${(err as Error).message}`);
  }
}

const fileInput = $<HTMLInputElement>('#fileInput');
let fileTarget: JsonEditor = editorA;

function openFile(target: JsonEditor = active): void {
  fileTarget = target;
  fileInput.value = '';
  fileInput.click();
}

async function loadFile(editor: JsonEditor, file: File): Promise<void> {
  if (file.size > 200 * 1024 * 1024) {
    setStatus('error', `${file.name} is too large (${formatBytes(file.size)}).`);
    return;
  }
  setStatus('busy', `Opening ${file.name}…`);
  const text = await file.text();
  editor.setText(text);
  setFileName(editor, file.name);
  setActive(editor);
  if (text.length > LIVE_CHECK_LIMIT) await validate(editor, { allowUrl: false });
  else setStatus('info', `Opened ${file.name} (${formatBytes(file.size)}).`);
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void loadFile(fileTarget, file);
});

function save(editor: JsonEditor): void {
  const text = editor.getText();
  if (text === '') return setStatus('info', 'Nothing to save.');
  const xmlDoc = editor.kind === 'xml';
  const name = editor.fileName ?? (xmlDoc ? 'data.xml' : 'data.json');
  const blob = new Blob([text], { type: xmlDoc ? 'application/xml' : 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copy(editor: JsonEditor): Promise<void> {
  try {
    await navigator.clipboard.writeText(editor.getText());
    toast('Copied to clipboard');
  } catch {
    setStatus('error', 'The browser blocked clipboard access.');
  }
}

async function share(): Promise<void> {
  const a = editorA.getText();
  if (a.trim() === '' && (currentView !== 'compare' || editorB.getText().trim() === '')) {
    return setStatus('info', 'Nothing to share yet.');
  }
  const hash = await encodeShareHash(
    currentView === 'compare' ? { a, b: editorB.getText(), view: 'compare' } : { a, view: currentView === 'tree' ? 'tree' : undefined },
  );
  history.replaceState(null, '', hash);
  const link = location.href;
  try {
    await navigator.clipboard.writeText(link);
    toast(link.length > SHARE_WARN_LENGTH ? `Link copied (${formatBytes(link.length)}). Long links may get cut off.` : 'Share link copied');
  } catch {
    setStatus('info', 'Share link is in the address bar.');
  }
}

function clear(editor: JsonEditor): void {
  editor.setText('');
  setFileName(editor, null);
  editor.showIssues([]);
  editor.focus();
}

function swap(): void {
  const a = editorA.getText();
  const nameA = editorA.fileName;
  editorA.setText(editorB.getText());
  setFileName(editorA, editorB.fileName);
  editorB.setText(a);
  setFileName(editorB, nameA);
}

// ---------------------------------------------------------------- views

const tree = new TreeView($('#treeHost'), (sel) => {
  editorA.select(sel.from, sel.to, false);
  setStatus('info', sel.path, [
    {
      label: 'Copy path',
      run: () => void navigator.clipboard.writeText(sel.path).then(() => toast('Path copied')),
    },
  ]);
});

function renderTree(): void {
  const state = analyses.get(editorA);
  const text = editorA.getText();
  if (editorA.kind === 'empty') return tree.render(text, undefined, 'Nothing to show yet. Paste some JSON on the left.');
  if (editorA.kind === 'xml') return tree.render(text, undefined, 'Convert the XML to JSON to see a tree.');
  let analysis = state?.analysis ?? null;
  if (!analysis) analysis = analyze(text);
  if (!analysis.valid) {
    const n = analysis.errors.length;
    return tree.render(text, undefined, `Fix ${n} error${n > 1 ? 's' : ''} to see the tree.`);
  }
  tree.render(text, analysis.root);
}

function setView(view: View): void {
  currentView = view;
  closeDiff();
  workspace.dataset.view = view;
  document.body.dataset.view = view;
  for (const tab of document.querySelectorAll<HTMLButtonElement>('.views [role=tab]')) {
    tab.setAttribute('aria-selected', String(tab.dataset.view === view));
  }
  if (view !== 'compare') setActive(editorA);
  $('#paneA').classList.toggle('active', view === 'compare' && active === editorA);
  if (view === 'tree') renderTree();
  if (view === 'compare' && editorB.getText() === '') editorB.focus();
}

function closeDiff(): void {
  merge?.destroy();
  merge = null;
  workspace.classList.remove('diffing');
}

async function runDiff(): Promise<void> {
  const left = editorA.getText();
  const right = editorB.getText();
  for (const [editor, text] of [
    [editorA, left],
    [editorB, right],
  ] as const) {
    const analysis = analyze(text);
    if (!analysis.valid) {
      editor.showIssues(analysis.errors);
      setActive(editor);
      reportAnalysis(editor, analysis, editor.kind === 'empty' ? 'empty' : 'json', true);
      if (editor.kind === 'empty') setStatus('info', `${editor.name} side is empty.`);
      return;
    }
  }
  const a = analyze(left);
  const b = analyze(right);
  const opts = { indent: settings.indent, sortKeys: settings.ignoreOrder };
  const normA = printTree(left, a.root!, opts);
  const normB = printTree(right, b.root!, opts);
  const result = diffJson(left, a.root!, right, b.root!);

  const { MergeView } = await import('@codemirror/merge');
  merge?.destroy();
  const readOnly = [
    basicSetup,
    json(),
    syntaxHighlighting(highlightStyle),
    baseTheme,
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
  ];
  merge = new MergeView({
    a: { doc: normA, extensions: readOnly },
    b: { doc: normB, extensions: readOnly },
    parent: $('#mergeHost'),
    collapseUnchanged: { margin: 3, minSize: 6 },
    gutter: true,
  });
  workspace.classList.add('diffing');

  const changes = $('#changes');
  changes.replaceChildren();
  const n = result.changes.length;
  $('#diffTitle').textContent = n === 0 ? 'No differences' : `${n}${result.truncated ? '+' : ''} difference${n === 1 ? '' : 's'}`;
  if (n === 0) {
    const p = document.createElement('p');
    p.className = 'changes-empty';
    p.textContent = settings.ignoreOrder ? 'The documents are equivalent (ignoring key order and formatting).' : 'The documents are equivalent.';
    changes.append(p);
  }
  const list = document.createElement('ol');
  for (const change of result.changes) {
    const li = document.createElement('li');
    li.className = `change change-${change.kind}`;
    const head = document.createElement('div');
    head.className = 'change-head';
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = change.kind;
    const path = document.createElement('code');
    path.textContent = change.path;
    head.append(badge, path);
    li.append(head);
    if (change.before !== undefined) li.append(valueLine('−', change.before, 'before'));
    if (change.after !== undefined) li.append(valueLine('+', change.after, 'after'));
    list.append(li);
  }
  changes.append(list);
  setStatus(n === 0 ? 'ok' : 'info', n === 0 ? 'No differences' : `${n}${result.truncated ? '+' : ''} difference${n === 1 ? '' : 's'} found`);
  statsEl.textContent = '';
}

function valueLine(sign: string, value: string, cls: string): HTMLElement {
  const div = document.createElement('div');
  div.className = `change-value ${cls}`;
  const s = document.createElement('span');
  s.className = 'sign';
  s.textContent = sign;
  const code = document.createElement('code');
  code.textContent = value;
  div.append(s, code);
  return div;
}

// ---------------------------------------------------------------- settings

function applyTheme(): void {
  if (settings.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = settings.theme;
  const label = { system: 'Theme: Auto', light: 'Theme: Light', dark: 'Theme: Dark' }[settings.theme];
  $('#themeBtn').textContent = label;
}

const indentSelect = $<HTMLSelectElement>('#indent');
indentSelect.value = settings.indentKey;
indentSelect.addEventListener('change', () => {
  settings.indentKey = indentSelect.value;
  store.set('indent', settings.indentKey);
  editorA.setIndentUnit(settings.indent);
  editorB.setIndentUnit(settings.indent);
});
editorA.setIndentUnit(settings.indent);
editorB.setIndentUnit(settings.indent);

const formatToggle = $<HTMLInputElement>('#formatOnValidate');
formatToggle.checked = settings.formatOnValidate;
formatToggle.addEventListener('change', () => {
  settings.formatOnValidate = formatToggle.checked;
  store.set('formatOnValidate', formatToggle.checked ? '1' : '0');
});

const orderToggle = $<HTMLInputElement>('#ignoreOrder');
orderToggle.checked = settings.ignoreOrder;
orderToggle.addEventListener('change', () => {
  settings.ignoreOrder = orderToggle.checked;
  store.set('ignoreOrder', orderToggle.checked ? '1' : '0');
  void runDiff();
});

$('#themeBtn').addEventListener('click', () => {
  settings.theme = THEMES[(THEMES.indexOf(settings.theme) + 1) % THEMES.length]!;
  store.set('theme', settings.theme);
  applyTheme();
});
applyTheme();

const helpDialog = $<HTMLDialogElement>('#helpDialog');
$('#helpBtn').addEventListener('click', () => helpDialog.showModal());
helpDialog.addEventListener('click', (ev) => {
  if (ev.target === helpDialog) helpDialog.close(); // click on the backdrop
});

// ---------------------------------------------------------------- wiring

const actions: Record<string, () => void> = {
  validate: () => void validate(active),
  format: () => format(active),
  minify: () => minify(active),
  sort: () => sortKeys(active),
  json2xml: () => void convert(active, 'json2xml'),
  xml2json: () => void convert(active, 'xml2json'),
  open: () => openFile(),
  save: () => save(active),
  copy: () => void copy(active),
  share: () => void share(),
  clear: () => clear(active),
  diff: () => void runDiff(),
  swap,
};

$('.toolbar').addEventListener('click', (ev) => {
  const button = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (button) actions[button.dataset.action!]?.();
});

// Keep focus in the editor after clicking a toolbar button.
$('.toolbar').addEventListener('mousedown', (ev) => {
  if ((ev.target as HTMLElement).closest('button')) ev.preventDefault();
});

for (const tab of document.querySelectorAll<HTMLButtonElement>('.views [role=tab]')) {
  tab.addEventListener('click', () => setView(tab.dataset.view as View));
}
$('#diffBack').addEventListener('click', closeDiff);

// Shortcuts when focus is outside the editors (tree, toolbar, page).
document.addEventListener('keydown', (ev) => {
  if (ev.defaultPrevented || !(ev.ctrlKey || ev.metaKey)) return;
  const key = ev.key.toLowerCase();
  if (key === 'enter') void validate(active);
  else if (key === 's') save(active);
  else if (key === 'o') openFile();
  else return;
  ev.preventDefault();
});

// File drag and drop: intercept before CodeMirror inserts the file at the drop point.
const overlay = $('#dropOverlay');
let dragDepth = 0;
const hasFiles = (ev: DragEvent): boolean => [...(ev.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragenter', (ev) => {
  if (!hasFiles(ev)) return;
  dragDepth++;
  overlay.hidden = false;
});
window.addEventListener('dragleave', (ev) => {
  if (!hasFiles(ev)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    overlay.hidden = true;
  }
});
window.addEventListener('dragover', (ev) => {
  if (hasFiles(ev)) ev.preventDefault();
});
window.addEventListener(
  'drop',
  (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    dragDepth = 0;
    overlay.hidden = true;
    const file = ev.dataTransfer?.files[0];
    if (!file) return;
    const onRight = currentView === 'compare' && (ev.target as HTMLElement).closest?.('#paneB');
    void loadFile(onRight ? editorB : editorA, file);
  },
  true,
);

// ---------------------------------------------------------------- startup

async function loadFromHash(): Promise<void> {
  const hash = location.hash;
  if (!hash || hash === '#') return;
  try {
    const shared = await decodeShareHash(hash);
    if (shared) {
      editorA.setText(shared.a);
      if (shared.b !== undefined) editorB.setText(shared.b);
      setView(shared.view === 'compare' || shared.view === 'tree' ? shared.view : 'edit');
      if (shared.view === 'compare') void runDiff();
      else void validate(editorA, { allowUrl: false });
      return;
    }
  } catch {
    setStatus('error', 'This share link is damaged or incomplete.');
    return;
  }
  const url = urlFromLegacyHash(hash);
  if (url) {
    editorA.setText(url);
    void loadUrl(editorA, url);
  }
}

// Footer company link: the URL is set at build time (VITE_COMPANY_URL); without one the name shows as plain text.
const companyUrl = import.meta.env.VITE_COMPANY_URL as string | undefined;
if (companyUrl && /^https?:\/\//.test(companyUrl)) $<HTMLAnchorElement>('#companyLink').href = companyUrl;

window.addEventListener('hashchange', () => void loadFromHash());
setStatus('idle', 'Paste JSON, XML or a URL, then press Validate.');
updateCursor(editorA);
editorA.focus();
void loadFromHash();
