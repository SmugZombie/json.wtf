import { indentWithTab } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { linter, lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { Compartment, EditorSelection, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder, type KeyBinding } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { analyze, looksLikeXml, type Analysis, type JsonIssue } from './core/json.ts';

/** Documents larger than this are only checked when the user presses Validate. */
export const LIVE_CHECK_LIMIT = 2 * 1024 * 1024;

export type DocKind = 'json' | 'xml' | 'empty';

export interface EditorEvents {
  /** Live analysis result; null when the document is empty, XML or too large to check live. */
  onAnalysis(editor: JsonEditor, analysis: Analysis | null, kind: DocKind): void;
  onCursor(editor: JsonEditor): void;
  onFocus(editor: JsonEditor): void;
  keys: KeyBinding[];
}

export const highlightStyle = HighlightStyle.define([
  { tag: t.propertyName, color: 'var(--syn-key)' },
  { tag: t.string, color: 'var(--syn-string)' },
  { tag: t.number, color: 'var(--syn-number)' },
  { tag: [t.bool, t.null], color: 'var(--syn-bool)' },
  { tag: [t.punctuation, t.separator, t.bracket], color: 'var(--syn-punct)' },
  { tag: t.tagName, color: 'var(--syn-key)' },
  { tag: t.attributeName, color: 'var(--syn-number)' },
  { tag: t.attributeValue, color: 'var(--syn-string)' },
  { tag: [t.comment, t.meta, t.processingInstruction], color: 'var(--muted)', fontStyle: 'italic' },
  { tag: t.invalid, color: 'var(--error)' },
]);

export const baseTheme = EditorView.theme({
  '&': { height: '100%', fontSize: 'var(--editor-font-size)', backgroundColor: 'var(--surface)', color: 'var(--text)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.55' },
  '.cm-content': { caretColor: 'var(--accent)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
  '.cm-gutters': { backgroundColor: 'var(--gutter)', color: 'var(--muted)', borderRight: '1px solid var(--border)' },
  '.cm-activeLine': { backgroundColor: 'var(--active-line)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--active-line)', color: 'var(--text)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--selection) !important' },
  '.cm-selectionMatch': { backgroundColor: 'var(--selection-match)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--selection-match)', outline: '1px solid var(--muted)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--chip)', border: 'none', color: 'var(--muted)', padding: '0 6px' },
  '.cm-tooltip': { backgroundColor: 'var(--surface-raised)', border: '1px solid var(--border)', color: 'var(--text)' },
  '.cm-panels': { backgroundColor: 'var(--surface-raised)', color: 'var(--text)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-searchMatch': { backgroundColor: 'var(--search-match)' },
  '.cm-placeholder': { color: 'var(--muted)' },
});

function docKind(state: EditorState): DocKind {
  const head = state.doc.sliceString(0, 512);
  if (head.trim() === '' && state.doc.length < 512) return 'empty';
  return looksLikeXml(head) ? 'xml' : 'json';
}

function toDiagnostics(issues: JsonIssue[], docLength: number): Diagnostic[] {
  return issues.map((i) => {
    const from = Math.min(i.from, docLength);
    let to = Math.min(Math.max(i.to, from), docLength);
    if (to === from && to < docLength) to = from + 1;
    return { from, to, severity: i.severity, message: i.message };
  });
}

export class JsonEditor {
  readonly view: EditorView;
  readonly name: string;
  kind: DocKind = 'empty';
  /** File name used when saving; set when a file is opened. */
  fileName: string | null = null;
  private language = new Compartment();
  private indent = new Compartment();

  constructor(parent: HTMLElement, name: string, events: EditorEvents, placeholderText: string, extra: Extension[] = []) {
    this.name = name;
    const liveLint = linter(
      (view) => {
        const kind = docKind(view.state);
        if (kind !== 'json' || view.state.doc.length > LIVE_CHECK_LIMIT) {
          events.onAnalysis(this, null, kind);
          return [];
        }
        const text = view.state.doc.toString();
        const analysis = analyze(text);
        events.onAnalysis(this, analysis, kind);
        return toDiagnostics([...analysis.errors, ...analysis.warnings], text.length);
      },
      { delay: 350 },
    );

    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: '',
        extensions: [
          Prec.highest(keymap.of(events.keys)),
          basicSetup,
          keymap.of([indentWithTab]),
          this.language.of(json()),
          this.indent.of(indentUnit.of('  ')),
          syntaxHighlighting(highlightStyle),
          baseTheme,
          liveLint,
          lintGutter(),
          placeholder(placeholderText),
          EditorView.contentAttributes.of({ 'aria-label': `${name} editor`, spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const kind = docKind(update.state);
              if (kind !== this.kind) {
                const switchLang = (kind === 'xml') !== (this.kind === 'xml');
                this.kind = kind;
                if (switchLang) {
                  queueMicrotask(() => this.view.dispatch({ effects: this.language.reconfigure(kind === 'xml' ? xml() : json()) }));
                }
              }
            }
            if (update.selectionSet || update.docChanged) events.onCursor(this);
            if (update.focusChanged && update.view.hasFocus) events.onFocus(this);
          }),
          ...extra,
        ],
      }),
    });
  }

  getText(): string {
    return this.view.state.doc.toString();
  }

  /** Replace the whole document as one undoable change. */
  setText(text: string): void {
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: text },
      selection: EditorSelection.cursor(0),
      scrollIntoView: true,
    });
  }

  showIssues(issues: JsonIssue[]): void {
    this.view.dispatch(setDiagnostics(this.view.state, toDiagnostics(issues, this.view.state.doc.length)));
  }

  select(from: number, to: number = from, focus = true): void {
    const len = this.view.state.doc.length;
    this.view.dispatch({
      selection: EditorSelection.range(Math.min(from, len), Math.min(to, len)),
      effects: EditorView.scrollIntoView(Math.min(from, len), { y: 'center' }),
    });
    if (focus) this.view.focus();
  }

  setIndentUnit(unit: string): void {
    this.view.dispatch({ effects: this.indent.reconfigure(indentUnit.of(unit)) });
  }

  focus(): void {
    this.view.focus();
  }

  cursorInfo(): { line: number; column: number; selected: number } {
    const { state } = this.view;
    const range = state.selection.main;
    const line = state.doc.lineAt(range.head);
    return { line: line.number, column: range.head - line.from + 1, selected: Math.abs(range.to - range.from) };
  }
}
