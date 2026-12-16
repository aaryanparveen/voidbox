import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor, rectangularSelection, crosshairCursor, highlightSpecialChars } from '@codemirror/view';
import { EditorState, Compartment, type Extension } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting, indentOnInput, bracketMatching, foldGutter, foldKeymap, StreamLanguage, LanguageSupport } from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { c, cpp } from '@codemirror/legacy-modes/mode/clike';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { diff } from '@codemirror/legacy-modes/mode/diff';
import { properties } from '@codemirror/legacy-modes/mode/properties';

const chrome = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: 'var(--editor-bg)', color: 'var(--text)', fontSize: 'var(--editor-font-size, 13px)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.65' },
    '.cm-content': { caretColor: 'var(--accent)', padding: '10px 0 40vh' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
    '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.025)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'rgba(255,74,28,0.22) !important' },
    '.cm-gutters': { backgroundColor: 'var(--editor-bg)', color: 'var(--text-faint)', border: 'none', paddingLeft: '6px' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 14px 0 8px', minWidth: '36px', fontSize: '12px' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-muted)' },
    '.cm-foldGutter .cm-gutterElement': { color: 'var(--text-faint)', padding: '0 4px' },
    '.cm-foldPlaceholder': { background: 'var(--surface-3)', border: 'none', color: 'var(--text-muted)', padding: '0 6px', borderRadius: '4px' },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'rgba(255,255,255,0.08)', outline: '1px solid rgba(255,255,255,0.18)', borderRadius: '2px' },
    '.cm-selectionMatch': { backgroundColor: 'rgba(255,255,255,0.07)' },
    '.cm-searchMatch': { backgroundColor: 'rgba(245,196,81,0.18)', outline: '1px solid rgba(245,196,81,0.4)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgba(255,74,28,0.3)' },
    '.cm-tooltip': { backgroundColor: 'var(--surface-2)', border: '1px solid var(--border-strong)', borderRadius: '8px', boxShadow: 'var(--shadow-lg)', overflow: 'hidden' },
    '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-mono)', fontSize: '12px', maxHeight: '240px' },
    '.cm-tooltip-autocomplete > ul > li': { padding: '3px 10px' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent-soft)', color: 'var(--text)' },
    '.cm-panels': { backgroundColor: 'var(--surface-1)', color: 'var(--text)' },
    '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
    '.cm-panel.cm-search': { padding: '8px 12px', fontFamily: 'var(--font-ui)', fontSize: '12px' },
    '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontFamily: 'var(--font-ui)', fontSize: '12px' },
    '.cm-textfield': { background: 'var(--surface-2)', border: '1px solid var(--border-strong)', borderRadius: '6px', color: 'var(--text)', padding: '4px 8px' },
    '.cm-button': { background: 'var(--surface-3)', backgroundImage: 'none', border: '1px solid var(--border-strong)', borderRadius: '6px', color: 'var(--text)', padding: '4px 10px' },
  },
  { dark: true },
);

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: '#ff7a59' },
  { tag: [t.definitionKeyword, t.modifier], color: '#ff7a59' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#a5d6a7' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#f5c451' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#62626b', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#7cb7ff' },
  { tag: [t.definition(t.variableName), t.definition(t.function(t.variableName))], color: '#e8e8ea' },
  { tag: [t.typeName, t.className, t.namespace], color: '#c9a2ff' },
  { tag: [t.propertyName, t.attributeName], color: '#9fd8e6' },
  { tag: [t.variableName], color: '#e8e8ea' },
  { tag: [t.tagName], color: '#ff8f73' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: '#9a9aa2' },
  { tag: [t.heading], color: '#ffffff', fontWeight: '700' },
  { tag: [t.strong], fontWeight: '700' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.link, t.url], color: '#7cb7ff', textDecoration: 'underline' },
  { tag: [t.monospace], color: '#f5c451' },
  { tag: [t.quote], color: '#8c8c95', fontStyle: 'italic' },
  { tag: [t.meta, t.processingInstruction], color: '#9a9aa2' },
  { tag: [t.inserted], color: '#86efac' },
  { tag: [t.deleted], color: '#ff8a78' },
  { tag: [t.invalid], color: '#ff6b57' },
]);

function legacy(mode: Parameters<typeof StreamLanguage.define>[0]): LanguageSupport {
  return new LanguageSupport(StreamLanguage.define(mode));
}

export function languageFor(filename: string): { ext: Extension; name: string } {
  const lower = filename.toLowerCase();
  const ext = lower.includes('.') ? lower.split('.').pop()! : '';
  if (lower === 'dockerfile') return { ext: legacy(dockerFile), name: 'Dockerfile' };
  if (lower === 'makefile') return { ext: legacy(shell), name: 'Makefile' };
  if (lower.startsWith('readme')) return { ext: markdown(), name: 'Markdown' };
  if (['.profile', '.bashrc', '.ashrc', '.zshrc'].includes(lower)) return { ext: legacy(shell), name: 'Shell' };
  switch (ext) {
    case 'md': case 'markdown': case 'mdx': return { ext: markdown(), name: 'Markdown' };
    case 'js': case 'mjs': case 'cjs': return { ext: javascript(), name: 'JavaScript' };
    case 'jsx': return { ext: javascript({ jsx: true }), name: 'JSX' };
    case 'ts': case 'mts': case 'cts': return { ext: javascript({ typescript: true }), name: 'TypeScript' };
    case 'tsx': return { ext: javascript({ jsx: true, typescript: true }), name: 'TSX' };
    case 'py': case 'pyw': return { ext: python(), name: 'Python' };
    case 'html': case 'htm': case 'svelte': case 'vue': return { ext: html(), name: 'HTML' };
    case 'css': case 'scss': case 'less': return { ext: css(), name: 'CSS' };
    case 'json': case 'jsonc': return { ext: json(), name: 'JSON' };
    case 'sh': case 'bash': case 'zsh': case 'ash': return { ext: legacy(shell), name: 'Shell' };
    case 'lua': return { ext: legacy(lua), name: 'Lua' };
    case 'c': case 'h': return { ext: legacy(c), name: 'C' };
    case 'cc': case 'cpp': case 'cxx': case 'hpp': return { ext: legacy(cpp), name: 'C++' };
    case 'yaml': case 'yml': return { ext: legacy(yaml), name: 'YAML' };
    case 'toml': return { ext: legacy(toml), name: 'TOML' };
    case 'diff': case 'patch': return { ext: legacy(diff), name: 'Diff' };
    case 'ini': case 'conf': case 'cfg': case 'properties': case 'env': return { ext: legacy(properties), name: 'Config' };
    default: return { ext: [], name: 'Plain text' };
  }
}

export interface EditorHooks {
  onChange: () => void;
  onSave: () => void;
  onCursor: (line: number, col: number, sel: number) => void;
}

export const wrapCompartment = new Compartment();

export function createDocState(content: string, filename: string, hooks: EditorHooks, wrap: boolean): EditorState {
  const lang = languageFor(filename);
  return EditorState.create({
    doc: content,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter({ openText: '▾', closedText: '▸' }),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxHighlighting(highlight),
      bracketMatching(),
      closeBrackets(),
      autocompletion({ icons: false }),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      keymap.of([
        { key: 'Mod-s', preventDefault: true, run: () => (hooks.onSave(), true) },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab,
      ]),
      lang.ext,
      chrome,
      wrapCompartment.of(wrap ? EditorView.lineWrapping : []),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) hooks.onChange();
        if (u.selectionSet || u.docChanged) {
          const sel = u.state.selection.main;
          const line = u.state.doc.lineAt(sel.head);
          hooks.onCursor(line.number, sel.head - line.from + 1, Math.abs(sel.to - sel.from));
        }
      }),
    ],
  });
}

export function createView(parent: HTMLElement, state: EditorState): EditorView {
  return new EditorView({ state, parent });
}
