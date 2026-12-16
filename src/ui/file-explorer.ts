import { h, clear } from './dom';
import { icon, fileIcon } from './icons';
import { contextMenu, type MenuItem } from './overlay';
import { parentOf, baseName, joinPath, validName, type FsEntry } from '../vm/workspace';
import { WORKSPACE } from '../vm/session';

interface Node {
  entry: FsEntry;
  children: Node[];
}

export interface ExplorerHooks {
  open: (path: string) => void;
  create: (dir: string, name: string, isDir: boolean) => Promise<boolean>;
  rename: (from: string, to: string) => Promise<boolean>;
  remove: (path: string, isDir: boolean) => void;
  download: (path: string, isDir: boolean) => void;
  upload: (dir: string) => void;
  dropFiles: (dir: string, data: DataTransfer) => void;
  cdHere: (dir: string) => void;
}

interface ViewState {
  expanded: Set<string>;
  selected: string | null;
}

export class FileExplorer {
  private entries: FsEntry[] = [];
  private byPath = new Map<string, FsEntry>();
  private state = new Map<string, ViewState>();
  private vmId: string | null = null;
  private editing: { kind: 'rename' | 'new-file' | 'new-dir'; path: string } | null = null;
  private status: 'idle' | 'loading' | 'offline' = 'offline';
  private truncated = false;
  private dropTarget: HTMLElement | null = null;

  constructor(private root: HTMLElement, private hooks: ExplorerHooks) {
    root.tabIndex = 0;
    root.addEventListener('keydown', (e) => this.onKey(e));
    root.addEventListener('contextmenu', (e) => {
      if ((e.target as HTMLElement).closest('.tree-row')) return;
      e.preventDefault();
      contextMenu(e.clientX, e.clientY, this.dirMenu(WORKSPACE));
    });
    root.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-row');
      const dir = row ? (row.dataset.dir === '1' ? row : (row.parentElement?.closest<HTMLElement>('.tree-group')?.previousElementSibling as HTMLElement | null)) : null;
      this.setDropTarget(dir && dir.classList.contains('tree-row') ? dir : root);
    });
    root.addEventListener('dragleave', (e) => {
      if (!root.contains(e.relatedTarget as globalThis.Node)) this.setDropTarget(null);
    });
    root.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      const target = this.dropTarget;
      this.setDropTarget(null);
      const dir = target && target !== root ? target.dataset.path! : WORKSPACE;
      this.hooks.dropFiles(dir, e.dataTransfer);
    });
  }

  private get view(): ViewState {
    const key = this.vmId || '';
    let s = this.state.get(key);
    if (!s) {
      s = { expanded: new Set(), selected: null };
      this.state.set(key, s);
    }
    return s;
  }

  setVM(vmId: string | null): void {
    this.vmId = vmId;
    this.entries = [];
    this.byPath.clear();
    this.status = vmId ? 'loading' : 'offline';
    this.render();
  }

  setStatus(status: 'idle' | 'loading' | 'offline'): void {
    this.status = status;
    if (status !== 'idle') this.render();
  }

  setEntries(entries: FsEntry[], truncated: boolean): void {
    this.entries = entries;
    this.truncated = truncated;
    this.byPath = new Map(entries.map((e) => [e.path, e]));
    this.status = 'idle';
    this.render();
  }

  forget(vmId: string): void {
    this.state.delete(vmId);
  }

  select(path: string | null): void {
    this.view.selected = path;
    if (path) {
      let p = parentOf(path);
      while (p.startsWith(WORKSPACE) && p !== WORKSPACE) {
        this.view.expanded.add(p);
        p = parentOf(p);
      }
    }
    this.render();
  }

  collapseAll(): void {
    this.view.expanded.clear();
    this.render();
  }

  startCreate(dir: string, isDir: boolean): void {
    if (dir !== WORKSPACE) this.view.expanded.add(dir);
    this.editing = { kind: isDir ? 'new-dir' : 'new-file', path: dir };
    this.render();
  }

  startRename(path: string): void {
    this.editing = { kind: 'rename', path };
    this.render();
  }

  get selectedDir(): string {
    const sel = this.view.selected;
    if (!sel) return WORKSPACE;
    const e = this.byPath.get(sel);
    return e?.isDir ? sel : parentOf(sel);
  }

  private build(): Node[] {
    const nodes = new Map<string, Node>();
    const roots: Node[] = [];
    const sorted = [...this.entries].sort((a, b) => a.path.length - b.path.length);
    for (const e of sorted) {
      const n: Node = { entry: e, children: [] };
      nodes.set(e.path, n);
      const parent = nodes.get(parentOf(e.path));
      if (parent) parent.children.push(n);
      else if (parentOf(e.path) === WORKSPACE) roots.push(n);
    }
    const sort = (list: Node[]) => {
      list.sort((a, b) => (a.entry.isDir !== b.entry.isDir ? (a.entry.isDir ? -1 : 1) : a.entry.name.localeCompare(b.entry.name, undefined, { numeric: true, sensitivity: 'base' })));
      list.forEach((n) => sort(n.children));
    };
    sort(roots);
    return roots;
  }

  private render(): void {
    const scroll = this.root.scrollTop;
    clear(this.root);
    if (this.status === 'offline') {
      this.root.append(h('div', { class: 'tree-empty' }, 'Start a VM to browse its files.'));
      return;
    }
    if (this.status === 'loading' && !this.entries.length) {
      this.root.append(h('div', { class: 'tree-skeleton' }, ...[62, 48, 70, 40, 55].map((w) => h('i', { style: `width:${w}%` }))));
      return;
    }
    const tree = this.build();
    const list = h('div', { class: 'tree', role: 'tree' });
    if (this.editing && this.editing.kind !== 'rename' && this.editing.path === WORKSPACE) list.append(this.editRow(0, this.editing.kind === 'new-dir'));
    for (const n of tree) list.append(...this.renderNode(n, 0));
    if (!tree.length && !this.editing) {
      list.append(
        h(
          'div',
          { class: 'tree-empty' },
          h('div', null, '/workspace is empty.'),
          h('div', { class: 'tree-empty-actions' },
            h('button', { class: 'link-btn', type: 'button', onclick: () => this.startCreate(WORKSPACE, false) }, 'New file'),
            h('span', null, '·'),
            h('button', { class: 'link-btn', type: 'button', onclick: () => this.hooks.upload(WORKSPACE) }, 'Upload'),
          ),
        ),
      );
    }
    if (this.truncated) list.append(h('div', { class: 'tree-note' }, 'Showing the first 4000 entries.'));
    this.root.append(list);
    this.root.scrollTop = scroll;
    const input = this.root.querySelector<HTMLInputElement>('.tree-input');
    if (input) {
      input.focus();
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    }
  }

  private renderNode(n: Node, depth: number): HTMLElement[] {
    const e = n.entry;
    const v = this.view;
    if (this.editing?.kind === 'rename' && this.editing.path === e.path) return [this.editRow(depth, e.isDir, e.name)];
    const expanded = e.isDir && v.expanded.has(e.path);
    const fi = fileIcon(e.name);
    const row = h(
      'div',
      {
        class: `tree-row${v.selected === e.path ? ' selected' : ''}${e.name.startsWith('.') ? ' hidden-file' : ''}`,
        style: `--depth:${depth}`,
        role: 'treeitem',
        'aria-expanded': e.isDir ? String(expanded) : undefined,
        'data-path': e.path,
        'data-dir': e.isDir ? '1' : '0',
        title: e.path,
      },
      h('span', { class: 'tree-chevron' }, e.isDir ? icon(expanded ? 'chevronDown' : 'chevronRight', 14) : null),
      h('span', { class: `tree-icon ${e.isDir ? 'tone-folder' : `tone-${fi.tone}`}` }, icon(e.isDir ? (expanded ? 'folderOpen' : 'folder') : fi.name, 15)),
      h('span', { class: 'tree-label' }, e.name),
    );
    row.addEventListener('click', () => {
      v.selected = e.path;
      if (e.isDir) {
        if (expanded) v.expanded.delete(e.path);
        else v.expanded.add(e.path);
        this.render();
      } else {
        this.render();
        this.hooks.open(e.path);
      }
    });
    row.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      v.selected = e.path;
      this.render();
      contextMenu(ev.clientX, ev.clientY, e.isDir ? this.dirMenu(e.path) : this.fileMenu(e.path));
    });
    const out = [row];
    if (e.isDir && expanded) {
      const group = h('div', { class: 'tree-group', role: 'group', style: `--depth:${depth + 1}` });
      if (this.editing && this.editing.kind !== 'rename' && this.editing.path === e.path) group.append(this.editRow(depth + 1, this.editing.kind === 'new-dir'));
      for (const c of n.children) group.append(...this.renderNode(c, depth + 1));
      if (!n.children.length && !(this.editing && this.editing.path === e.path)) group.append(h('div', { class: 'tree-row ghost', style: `--depth:${depth + 1}` }, h('span', { class: 'tree-label' }, 'empty')));
      out.push(group);
    }
    return out;
  }

  private editRow(depth: number, isDir: boolean, value = ''): HTMLElement {
    const editing = this.editing!;
    const input = h('input', { class: 'tree-input', value, spellcheck: 'false', autocomplete: 'off' });
    const err = h('div', { class: 'tree-input-error' });
    let done = false;
    const finish = async (commit: boolean) => {
      if (done) return;
      const name = input.value.trim();
      if (!commit || !name || name === value) {
        done = true;
        this.editing = null;
        this.render();
        return;
      }
      const problem = validName(name.replace(/\//g, 'x')) || (editing.kind === 'rename' && name.includes('/') ? 'Use the terminal to move files' : null);
      if (problem) {
        err.textContent = problem;
        input.focus();
        return;
      }
      done = true;
      input.disabled = true;
      let ok: boolean;
      if (editing.kind === 'rename') {
        const to = joinPath(parentOf(editing.path), name);
        ok = await this.hooks.rename(editing.path, to);
        if (ok) this.view.selected = to;
      } else {
        ok = await this.hooks.create(editing.path, name, editing.kind === 'new-dir');
        if (ok) this.view.selected = joinPath(editing.path, name.replace(/\/+$/, ''));
      }
      if (!ok) {
        done = false;
        input.disabled = false;
        input.focus();
        return;
      }
      this.editing = null;
      this.render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') void finish(true);
      if (e.key === 'Escape') void finish(false);
    });
    input.addEventListener('blur', () => setTimeout(() => {
      if (input.isConnected && !done) void finish(true);
    }, 0));
    input.addEventListener('input', () => (err.textContent = ''));
    return h(
      'div',
      { class: 'tree-row editing', style: `--depth:${depth}` },
      h('span', { class: 'tree-chevron' }),
      h('span', { class: `tree-icon ${isDir ? 'tone-folder' : 'tone-muted'}` }, icon(isDir ? 'folder' : 'file', 15)),
      h('div', { class: 'tree-input-wrap' }, input, err),
    );
  }

  private fileMenu(path: string): (MenuItem | 'sep')[] {
    return [
      { label: 'Open', icon: 'file', onClick: () => this.hooks.open(path) },
      { label: 'Download', icon: 'download', onClick: () => this.hooks.download(path, false) },
      'sep',
      { label: 'Rename', icon: 'pencil', hint: 'F2', onClick: () => this.startRename(path) },
      { label: 'Copy path', icon: 'copy', onClick: () => void navigator.clipboard.writeText(path) },
      'sep',
      { label: 'Delete', icon: 'trash', hint: 'Del', danger: true, onClick: () => this.hooks.remove(path, false) },
    ];
  }

  private dirMenu(path: string): (MenuItem | 'sep')[] {
    const isRoot = path === WORKSPACE;
    const items: (MenuItem | 'sep')[] = [
      { label: 'New file', icon: 'filePlus', onClick: () => this.startCreate(path, false) },
      { label: 'New folder', icon: 'folderPlus', onClick: () => this.startCreate(path, true) },
      { label: 'Upload files here', icon: 'upload', onClick: () => this.hooks.upload(path) },
      { label: 'Open in terminal', icon: 'terminal', onClick: () => this.hooks.cdHere(path) },
      'sep',
      { label: isRoot ? 'Download workspace' : 'Download as .tar.gz', icon: 'download', onClick: () => this.hooks.download(path, true) },
    ];
    if (!isRoot) {
      items.push(
        { label: 'Rename', icon: 'pencil', hint: 'F2', onClick: () => this.startRename(path) },
        { label: 'Copy path', icon: 'copy', onClick: () => void navigator.clipboard.writeText(path) },
        'sep',
        { label: 'Delete', icon: 'trash', hint: 'Del', danger: true, onClick: () => this.hooks.remove(path, true) },
      );
    }
    return items;
  }

  private onKey(e: KeyboardEvent): void {
    if (this.editing) return;
    const rows = Array.from(this.root.querySelectorAll<HTMLElement>('.tree-row[data-path]'));
    const sel = this.view.selected;
    const i = rows.findIndex((r) => r.dataset.path === sel);
    const entry = sel ? this.byPath.get(sel) : undefined;
    const go = (idx: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, idx))];
      if (!r) return;
      this.view.selected = r.dataset.path!;
      this.render();
      this.root.querySelector('.tree-row.selected')?.scrollIntoView({ block: 'nearest' });
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? 0 : i - 1);
    else if (e.key === 'ArrowRight' && entry?.isDir) {
      this.view.expanded.add(entry.path);
      this.render();
    } else if (e.key === 'ArrowLeft' && entry) {
      if (entry.isDir && this.view.expanded.has(entry.path)) this.view.expanded.delete(entry.path);
      else if (parentOf(entry.path) !== WORKSPACE) this.view.selected = parentOf(entry.path);
      this.render();
    } else if (e.key === 'Enter' && entry) {
      if (entry.isDir) {
        if (this.view.expanded.has(entry.path)) this.view.expanded.delete(entry.path);
        else this.view.expanded.add(entry.path);
        this.render();
      } else this.hooks.open(entry.path);
    } else if (e.key === 'F2' && entry) this.startRename(entry.path);
    else if (e.key === 'Delete' && entry) this.hooks.remove(entry.path, entry.isDir);
    else return;
    e.preventDefault();
  }

  private setDropTarget(el: HTMLElement | null): void {
    if (this.dropTarget === el) return;
    this.dropTarget?.classList.remove('drop-target');
    this.dropTarget = el;
    el?.classList.add('drop-target');
  }
}

export function displayName(path: string): string {
  return baseName(path);
}
