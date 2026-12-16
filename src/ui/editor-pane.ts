import type { EditorView } from '@codemirror/view';
import type { EditorState } from '@codemirror/state';
import { EditorView as EV } from '@codemirror/view';
import { createDocState, createView, languageFor, wrapCompartment } from '../editor/editor';
import { h, clear, modKey } from './dom';
import { icon, fileIcon } from './icons';
import { contextMenu, confirmDialog } from './overlay';
import { formatBytes } from '../fs/b64';
import { relPath } from '../vm/workspace';

export interface Doc {
  vmId: string;
  path: string;
  state: EditorState | null;
  saved: string;
  dirty: boolean;
  binarySize: number | null;
  language: string;
  saving: boolean;
  savedAt: number;
}

export interface EditorPaneHooks {
  onSave: (doc: Doc) => void;
  onDownload: (doc: Doc) => void;
  onReload: (doc: Doc) => void;
  onChange: (doc: Doc) => void;
  onActive: (doc: Doc | null) => void;
  onCursor: (line: number, col: number, sel: number) => void;
}

export class EditorPane {
  private docs: Doc[] = [];
  private active: Doc | null = null;
  private vmId: string | null = null;
  private view: EditorView;
  private wrap = false;
  private placeholder: EditorState;

  constructor(
    private els: { tabs: HTMLElement; crumb: HTMLElement; host: HTMLElement; empty: HTMLElement; binary: HTMLElement },
    private hooks: EditorPaneHooks,
  ) {
    this.placeholder = createDocState('', 'x.txt', this.hookFor(null), false);
    this.view = createView(els.host, this.placeholder);
    els.tabs.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        els.tabs.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    this.render();
  }

  get current(): Doc | null {
    return this.active;
  }

  get editorView(): EditorView {
    return this.view;
  }

  setVM(vmId: string | null): void {
    this.stash();
    this.vmId = vmId;
    const mine = this.visible();
    this.show(mine.find((d) => d === this.active) || mine[mine.length - 1] || null);
  }

  find(vmId: string, path: string): Doc | undefined {
    return this.docs.find((d) => d.vmId === vmId && d.path === path);
  }

  openText(vmId: string, path: string, content: string): Doc {
    let doc = this.find(vmId, path);
    if (doc && doc.state && !doc.dirty) {
      doc.state = createDocState(content, path, this.hookFor(doc), this.wrap);
      doc.saved = content;
    } else if (!doc) {
      doc = { vmId, path, state: null, saved: content, dirty: false, binarySize: null, language: languageFor(path).name, saving: false, savedAt: 0 };
      doc.state = createDocState(content, path, this.hookFor(doc), this.wrap);
      this.docs.push(doc);
    }
    if (vmId === this.vmId) this.show(doc);
    return doc;
  }

  openBinary(vmId: string, path: string, size: number): Doc {
    let doc = this.find(vmId, path);
    if (!doc) {
      doc = { vmId, path, state: null, saved: '', dirty: false, binarySize: size, language: 'Binary', saving: false, savedAt: 0 };
      this.docs.push(doc);
    }
    doc.binarySize = size;
    if (vmId === this.vmId) this.show(doc);
    return doc;
  }

  content(doc: Doc): string {
    if (doc === this.active) return this.view.state.doc.toString();
    return doc.state?.doc.toString() ?? '';
  }

  markSaving(doc: Doc, saving: boolean): void {
    doc.saving = saving;
    this.render();
  }

  markSaved(doc: Doc, content: string): void {
    doc.saved = content;
    doc.saving = false;
    doc.savedAt = Date.now();
    doc.dirty = this.content(doc) !== content;
    this.render();
  }

  async close(doc: Doc, force = false): Promise<boolean> {
    if (doc.dirty && !force) {
      const ok = await confirmDialog({
        title: `Discard changes to ${baseName(doc.path)}?`,
        message: 'This file has unsaved edits. Closing it will throw them away.',
        confirm: 'Discard',
        danger: true,
      });
      if (!ok) return false;
    }
    const mine = this.visible();
    const idx = mine.indexOf(doc);
    this.docs = this.docs.filter((d) => d !== doc);
    if (this.active === doc) {
      this.active = null;
      const rest = this.visible();
      this.show(rest[Math.min(idx, rest.length - 1)] || null);
    } else this.render();
    return true;
  }

  closeVM(vmId: string): void {
    this.docs = this.docs.filter((d) => d.vmId !== vmId);
    if (this.active?.vmId === vmId) this.show(null);
  }

  renamed(vmId: string, from: string, to: string): void {
    for (const d of this.docs) {
      if (d.vmId !== vmId) continue;
      if (d.path === from) d.path = to;
      else if (d.path.startsWith(`${from}/`)) d.path = to + d.path.slice(from.length);
    }
    this.render();
  }

  removed(vmId: string, path: string): void {
    const gone = this.docs.filter((d) => d.vmId === vmId && (d.path === path || d.path.startsWith(`${path}/`)));
    for (const d of gone) void this.close(d, true);
  }

  dirtyDocs(vmId?: string): Doc[] {
    this.stash();
    return this.docs.filter((d) => d.dirty && (!vmId || d.vmId === vmId));
  }

  setWrap(wrap: boolean): void {
    this.wrap = wrap;
    this.view.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EV.lineWrapping : []) });
    for (const d of this.docs) {
      if (d.state && d !== this.active) d.state = d.state.update({ effects: wrapCompartment.reconfigure(wrap ? EV.lineWrapping : []) }).state;
    }
  }

  focus(): void {
    if (this.active?.state) this.view.focus();
  }

  measure(): void {
    this.view.requestMeasure();
  }

  private visible(): Doc[] {
    return this.docs.filter((d) => d.vmId === this.vmId);
  }

  private stash(): void {
    if (this.active?.state) this.active.state = this.view.state;
  }

  private show(doc: Doc | null): void {
    this.stash();
    this.active = doc;
    if (doc?.state) {
      this.view.setState(doc.state);
      const sel = doc.state.selection.main;
      const line = doc.state.doc.lineAt(sel.head);
      this.hooks.onCursor(line.number, sel.head - line.from + 1, 0);
    } else {
      this.view.setState(this.placeholder);
    }
    this.hooks.onActive(doc);
    this.render();
  }

  private hookFor(docRef: Doc | null) {
    return {
      onChange: () => {
        const doc = docRef;
        if (!doc || doc !== this.active) return;
        const dirty = this.view.state.doc.toString() !== doc.saved;
        if (dirty !== doc.dirty) {
          doc.dirty = dirty;
          this.renderTabs();
          this.renderCrumb();
        }
        this.hooks.onChange(doc);
      },
      onSave: () => {
        if (docRef && docRef === this.active) this.hooks.onSave(docRef);
      },
      onCursor: (l: number, c: number, s: number) => {
        if (docRef && docRef === this.active) this.hooks.onCursor(l, c, s);
      },
    };
  }

  private render(): void {
    this.renderTabs();
    this.renderCrumb();
    const doc = this.active;
    this.els.empty.hidden = !!doc;
    this.els.host.hidden = !doc || !doc.state;
    this.els.binary.hidden = !doc || !!doc.state;
    if (doc && !doc.state) this.renderBinary(doc);
    if (!doc) this.renderEmpty();
  }

  private renderTabs(): void {
    const el = this.els.tabs;
    clear(el);
    for (const doc of this.visible()) {
      const fi = fileIcon(baseName(doc.path));
      const tab = h(
        'div',
        { class: `tab${doc === this.active ? ' active' : ''}${doc.dirty ? ' dirty' : ''}`, title: doc.path, role: 'tab', tabindex: '0' },
        h('span', { class: `tab-icon tone-${fi.tone}` }, icon(fi.name, 14)),
        h('span', { class: 'tab-name' }, baseName(doc.path)),
        h('button', { class: 'tab-close', type: 'button', 'aria-label': 'Close tab' }, h('span', { class: 'tab-dot' }), icon('x', 13)),
      );
      tab.addEventListener('mousedown', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          void this.close(doc);
        }
      });
      tab.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.tab-close')) void this.close(doc);
        else this.show(doc);
      });
      tab.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.show(doc);
      });
      tab.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        contextMenu(e.clientX, e.clientY, [
          { label: 'Close', icon: 'x', onClick: () => void this.close(doc) },
          { label: 'Close others', onClick: () => this.visible().filter((d) => d !== doc).forEach((d) => void this.close(d)) },
          'sep',
          { label: 'Reload from VM', icon: 'refresh', disabled: !doc.state, onClick: () => this.hooks.onReload(doc) },
          { label: 'Download', icon: 'download', onClick: () => this.hooks.onDownload(doc) },
          { label: 'Copy path', icon: 'copy', onClick: () => void navigator.clipboard.writeText(doc.path) },
        ]);
      });
      el.append(tab);
      if (doc === this.active) requestAnimationFrame(() => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    }
  }

  private renderCrumb(): void {
    const el = this.els.crumb;
    clear(el);
    const doc = this.active;
    el.hidden = !doc;
    if (!doc) return;
    const parts = relPath(doc.path).split('/');
    const trail = h('div', { class: 'crumb-trail' }, h('span', { class: 'crumb-root' }, 'workspace'));
    parts.forEach((p, i) => {
      trail.append(h('span', { class: 'crumb-sep' }, icon('chevronRight', 12)));
      trail.append(h('span', { class: i === parts.length - 1 ? 'crumb-leaf' : 'crumb-part' }, p));
    });
    const status = doc.saving
      ? h('span', { class: 'save-state saving' }, icon('loader', 12, 'spin'), 'Saving')
      : doc.dirty
        ? h('span', { class: 'save-state dirty' }, h('i'), 'Unsaved')
        : doc.savedAt
          ? h('span', { class: 'save-state saved' }, icon('check', 12), 'Saved')
          : null;
    const saveBtn = doc.state
      ? h('button', { class: 'btn ghost xs', type: 'button', disabled: !doc.dirty || doc.saving, title: `Save (${modKey()}+S)`, onclick: () => this.hooks.onSave(doc) }, 'Save')
      : null;
    el.append(trail, h('div', { class: 'crumb-actions' }, status, saveBtn));
  }

  private renderBinary(doc: Doc): void {
    const el = this.els.binary;
    clear(el);
    const fi = fileIcon(baseName(doc.path));
    const big = (doc.binarySize ?? 0) > 0 && doc.language !== 'Binary';
    el.append(
      h(
        'div',
        { class: 'binary-card' },
        h('div', { class: `binary-icon tone-${fi.tone}` }, icon(fi.name, 28)),
        h('div', { class: 'binary-name' }, baseName(doc.path)),
        h('div', { class: 'binary-meta' }, `${formatBytes(doc.binarySize ?? 0)} · ${big ? 'too large to edit here' : 'binary file'}`),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => this.hooks.onDownload(doc) }, icon('download', 14), 'Download'),
      ),
    );
  }

  private renderEmpty(): void {
    const el = this.els.empty;
    if (el.childElementCount) return;
    const k = modKey();
    const row = (keys: string[], label: string) =>
      h('div', { class: 'hint-row' }, h('span', { class: 'hint-label' }, label), h('span', { class: 'hint-keys' }, ...keys.map((x) => h('kbd', null, x))));
    el.append(
      h(
        'div',
        { class: 'empty-inner' },
        h('div', { class: 'empty-mark' }, icon('box', 22)),
        h('div', { class: 'empty-title' }, 'No file open'),
        h('div', { class: 'empty-sub' }, 'Pick a file in the explorer, or drop files anywhere to upload them into /workspace.'),
        h('div', { class: 'hints' }, row([k, 'S'], 'Save file'), row([k, '`'], 'Focus terminal'), row([k, 'Shift', 'E'], 'Focus editor'), row(['F2'], 'Rename in explorer')),
      ),
    );
  }
}

function baseName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}
