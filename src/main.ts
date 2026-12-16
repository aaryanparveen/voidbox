import '@xterm/xterm/css/xterm.css';
import './styles.css';
import { VMSession, WORKSPACE, type Phase } from './vm/session';
import { Workspace, baseName, joinPath, parentOf, relPath, type FsEntry } from './vm/workspace';
import { CommandError, q } from './vm/control';
import { IMAGES, DEFAULT_IMAGE_ID, findImage } from './vm/images';
import type { VMSpec } from './vm/boot';
import { storage, type SnapshotMeta } from './storage/idb';
import { EditorPane, type Doc } from './ui/editor-pane';
import { FileExplorer } from './ui/file-explorer';
import { h, $, clear, download, pickFiles, timeAgo } from './ui/dom';
import { icon, type IconName } from './ui/icons';
import { toast, confirmDialog, promptDialog, contextMenu, isModalOpen } from './ui/overlay';
import { newVmDialog, snapshotsDialog, settingsDialog, importHintsDialog, type LastSpec, type Settings } from './ui/dialogs';
import { isProbablyText, formatBytes } from './fs/b64';
import type { TarEntry } from './fs/tar';
import { parseRepo, fetchRepo } from './github/import';
import { suggestCommands, stripControl } from './github/readme';

const MAX_VMS = 4;
const MAX_OPEN = 5 * 1024 * 1024;
const MAX_PERSIST = 32 * 1024 * 1024;

const sessions: VMSession[] = [];
const workspaces = new Map<string, Workspace>();
const readyHandled = new Set<string>();
let active: VMSession | null = null;
let settings: Settings = { autosave: true, wrap: false };
let lastSpec: LastSpec = { imageId: DEFAULT_IMAGE_ID, memoryMB: 128, network: true, keepWorkspace: true };
let cursor = { line: 1, col: 1, sel: 0 };
let importAbort: AbortController | null = null;
const sync = { saving: false, savedAt: 0, bytes: 0, pending: null as ReturnType<typeof setTimeout> | null, error: '', tooBig: false };
const autosaveTimers = new Map<Doc, ReturnType<typeof setTimeout>>();

const editor = new EditorPane(
  { tabs: $('#tabs'), crumb: $('#crumb'), host: $('#editor-host'), empty: $('#editor-empty'), binary: $('#editor-binary') },
  {
    onSave: (doc) => void saveDoc(doc),
    onDownload: (doc) => void downloadPath(doc.vmId, doc.path, false),
    onReload: (doc) => void reloadDoc(doc),
    onChange: (doc) => scheduleAutosave(doc),
    onActive: () => renderStatus(),
    onCursor: (line, col, sel) => {
      cursor = { line, col, sel };
      renderStatus();
    },
  },
);

const explorer = new FileExplorer($('#file-tree'), {
  open: (path) => void openFile(path),
  create: (dir, name, isDir) => createEntry(dir, name, isDir),
  rename: (from, to) => renameEntry(from, to),
  remove: (path, isDir) => void removeEntry(path, isDir),
  download: (path, isDir) => active && void downloadPath(active.id, path, isDir),
  upload: (dir) => void uploadPicker(dir),
  dropFiles: (dir, dt) => void uploadDropped(dir, dt),
  cdHere: (dir) => {
    if (active) cdTerminal(active, dir);
  },
});

function cdTerminal(s: VMSession, dir: string, then = ''): void {
  if (/[\x00-\x1f\x7f-\x9f]/.test(dir)) {
    toast('That path contains control characters, so it was not typed into the terminal', 'error');
    return;
  }
  s.term.send(`cd ${q(dir)}${then ? ` && ${stripControl(then)}` : '\n'}`);
  s.term.focus();
}

function ws(s: VMSession | null = active): Workspace | null {
  if (!s || !s.ready) return null;
  let w = workspaces.get(s.id);
  if (!w) {
    w = new Workspace(s);
    workspaces.set(s.id, w);
  }
  return w;
}

function sessionById(id: string): VMSession | undefined {
  return sessions.find((s) => s.id === id);
}

function errText(e: unknown): string {
  if (e instanceof CommandError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

function nextName(): string {
  for (let i = 1; ; i++) {
    const n = i === 1 ? 'sandbox' : `sandbox-${i}`;
    if (!sessions.some((s) => s.name === n)) return n;
  }
}

function bootSession(spec: VMSpec, state?: ArrayBuffer): VMSession | null {
  if (sessions.length >= MAX_VMS) {
    toast(`You can run up to ${MAX_VMS} VMs at once. Remove one first.`, 'error');
    return null;
  }
  const s = new VMSession(spec, $('#terminals'));
  sessions.push(s);
  s.on(onSessionUpdate);
  s.start(state);
  activate(s);
  return s;
}

function onSessionUpdate(s: VMSession): void {
  if (s.phase === 'ready') {
    const key = `${s.id}:${s.readyAt}`;
    if (!readyHandled.has(key)) {
      readyHandled.add(key);
      void onReady(s);
    }
  }
  if (s.phase !== 'ready') workspaces.delete(s.id);
  renderVMList();
  if (s === active) {
    renderBoot();
    renderTermHead();
    renderStatus();
    if (s.phase !== 'ready') explorer.setStatus('loading');
  }
}

async function onReady(s: VMSession): Promise<void> {
  const w = ws(s);
  if (!w) return;
  if (!s.fromSnapshot && s.spec.restoreWorkspace) {
    const rec = await storage.loadWorkspace().catch(() => null);
    if (rec && rec.bytes > 0) {
      const t = toast('Restoring workspace', 'progress', { detail: formatBytes(rec.bytes) });
      try {
        await w.extractArchive(WORKSPACE, new Uint8Array(await rec.data.arrayBuffer()), (d, tot) => t.update('Restoring workspace', d / tot));
        await w.changed();
        t.done(`Restored workspace (${formatBytes(rec.bytes)}, saved ${timeAgo(rec.savedAt)})`);
        sync.savedAt = rec.savedAt;
        sync.bytes = rec.bytes;
      } catch (e) {
        t.done(`Could not restore workspace: ${errText(e)}`, 'error');
      }
    } else {
      await w.changed().catch(() => {});
    }
  } else {
    await w.changed().catch(() => {});
  }
  if (s === active) {
    await refreshTree();
    s.term.focus();
  }
  renderSync();
}

function activate(s: VMSession | null): void {
  active = s;
  for (const x of sessions) x.term.show(x === s);
  editor.setVM(s?.id ?? null);
  explorer.setVM(s?.id ?? null);
  renderVMList();
  renderBoot();
  renderTermHead();
  renderStatus();
  renderSync();
  if (s?.ready) {
    void refreshTree();
    s.term.focus();
  }
}

async function refreshTree(): Promise<void> {
  const s = active;
  const w = ws(s);
  if (!w || !s) return;
  try {
    const { entries, truncated } = await w.list();
    if (s === active) explorer.setEntries(entries, truncated);
  } catch (e) {
    if (s === active) toast(`Could not list files: ${errText(e)}`, 'error');
  }
}

let polling = false;
setInterval(async () => {
  if (polling || document.hidden) return;
  const s = active;
  const w = ws(s);
  if (!w || !s || s.control?.busy) return;
  polling = true;
  try {
    if (await w.changed()) {
      await refreshTree();
      if (s.spec.restoreWorkspace) schedulePersist(s);
    }
  } catch {
  } finally {
    polling = false;
  }
}, 2000);

function schedulePersist(s: VMSession, delay = 1500): void {
  if (!s.spec.restoreWorkspace) return;
  if (sync.pending) clearTimeout(sync.pending);
  sync.pending = setTimeout(() => void persistNow(s), delay);
  renderSync();
}

async function persistNow(s: VMSession): Promise<void> {
  if (sync.pending) clearTimeout(sync.pending);
  sync.pending = null;
  const w = ws(s);
  if (!w || !s.spec.restoreWorkspace) return;
  sync.saving = true;
  renderSync();
  try {
    const used = await w.usage();
    if (used > MAX_PERSIST * 4) {
      sync.tooBig = true;
      sync.error = `Workspace is ${formatBytes(used)}, too large to keep`;
      return;
    }
    const data = await w.pack();
    if (!data) {
      await storage.clearWorkspace();
      sync.bytes = 0;
    } else if (data.length > MAX_PERSIST) {
      sync.tooBig = true;
      sync.error = `Compressed workspace is ${formatBytes(data.length)}, over the ${formatBytes(MAX_PERSIST)} limit`;
      return;
    } else {
      const rec = await storage.saveWorkspace(data);
      sync.bytes = rec.bytes;
    }
    sync.tooBig = false;
    sync.error = '';
    sync.savedAt = Date.now();
  } catch (e) {
    sync.error = errText(e);
  } finally {
    sync.saving = false;
    renderSync();
  }
}

async function openFile(path: string): Promise<void> {
  const s = active;
  const w = ws(s);
  if (!w || !s) return;
  const existing = editor.find(s.id, path);
  if (existing) {
    editor.setVM(s.id);
    if (existing !== editor.current) editor.openText(s.id, path, editor.content(existing));
    return;
  }
  try {
    const size = await w.size(path);
    if (size > MAX_OPEN) {
      const d = editor.openBinary(s.id, path, size);
      d.language = 'Large';
      editor.setVM(s.id);
      return;
    }
    const slow = size > 64 * 1024 && !s.control?.fastTransfer ? toast(`Opening ${baseName(path)}`, 'progress', { detail: formatBytes(size) }) : null;
    const data = await w.readFile(path);
    slow?.close();
    if (isProbablyText(data)) editor.openText(s.id, path, new TextDecoder().decode(data));
    else editor.openBinary(s.id, path, data.length);
    explorer.select(path);
  } catch (e) {
    toast(`Could not open ${baseName(path)}: ${errText(e)}`, 'error');
  }
}

async function reloadDoc(doc: Doc): Promise<void> {
  const s = sessionById(doc.vmId);
  const w = ws(s || null);
  if (!w || !s) return;
  if (doc.dirty && !(await confirmDialog({ title: 'Reload from VM?', message: 'Your unsaved edits to this file will be replaced with the version on disk.', confirm: 'Reload', danger: true }))) return;
  try {
    const data = await w.readFile(doc.path);
    doc.dirty = false;
    editor.openText(s.id, doc.path, new TextDecoder().decode(data));
  } catch (e) {
    toast(`Reload failed: ${errText(e)}`, 'error');
  }
}

function scheduleAutosave(doc: Doc): void {
  const prev = autosaveTimers.get(doc);
  if (prev) clearTimeout(prev);
  if (!settings.autosave) return;
  autosaveTimers.set(doc, setTimeout(() => {
    autosaveTimers.delete(doc);
    if (doc.dirty) void saveDoc(doc);
  }, 900));
}

async function saveDoc(doc: Doc): Promise<void> {
  const s = sessionById(doc.vmId);
  const w = ws(s || null);
  if (!w || !s || !doc.state || doc.saving) return;
  const content = editor.content(doc);
  if (content === doc.saved && !doc.dirty) return;
  editor.markSaving(doc, true);
  try {
    await w.writeFile(doc.path, new TextEncoder().encode(content));
    editor.markSaved(doc, content);
    if (s.spec.restoreWorkspace) schedulePersist(s);
  } catch (e) {
    editor.markSaving(doc, false);
    toast(`Save failed: ${errText(e)}`, 'error');
  }
}

async function createEntry(dir: string, name: string, isDir: boolean): Promise<boolean> {
  const w = ws();
  if (!w || !active) return false;
  const clean = name.replace(/\/+$/, '');
  const path = joinPath(dir, clean);
  try {
    if (isDir || name.endsWith('/')) await w.mkdir(path);
    else await w.createFile(path);
    await refreshTree();
    if (!isDir && !name.endsWith('/')) editor.openText(active.id, path, '');
    schedulePersist(active);
    return true;
  } catch (e) {
    toast(errText(e), 'error');
    return false;
  }
}

async function renameEntry(from: string, to: string): Promise<boolean> {
  const w = ws();
  if (!w || !active) return false;
  try {
    await w.rename(from, to);
    editor.renamed(active.id, from, to);
    await refreshTree();
    schedulePersist(active);
    return true;
  } catch (e) {
    toast(errText(e), 'error');
    return false;
  }
}

async function removeEntry(path: string, isDir: boolean): Promise<void> {
  const w = ws();
  if (!w || !active) return;
  const ok = await confirmDialog({
    title: `Delete ${baseName(path)}?`,
    message: isDir ? 'The folder and everything inside it will be removed from the VM.' : 'The file will be removed from the VM.',
    confirm: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await w.remove(path);
    editor.removed(active.id, path);
    await refreshTree();
    schedulePersist(active);
  } catch (e) {
    toast(`Delete failed: ${errText(e)}`, 'error');
  }
}

async function downloadPath(vmId: string, path: string, isDir: boolean): Promise<void> {
  const s = sessionById(vmId);
  const w = ws(s || null);
  if (!w) return;
  const name = path === WORKSPACE ? 'workspace' : baseName(path);
  const t = toast(`Preparing ${name}${isDir ? '.tar.gz' : ''}`, 'progress');
  try {
    const data = isDir ? await w.downloadDir(path) : await w.readFile(path);
    download(data, isDir ? `${name}.tar.gz` : name);
    t.done(`Downloaded ${name}${isDir ? '.tar.gz' : ''} (${formatBytes(data.length)})`);
  } catch (e) {
    t.done(`Download failed: ${errText(e)}`, 'error');
  }
}

async function uploadEntries(dir: string, entries: TarEntry[]): Promise<void> {
  const w = ws();
  if (!w || !active || !entries.length) return;
  const files = entries.filter((e) => !e.dir);
  const bytes = files.reduce((n, e) => n + (e.data?.length || 0), 0);
  const label = files.length === 1 ? files[0].path : `${files.length} files`;
  const t = toast(`Uploading ${label}`, 'progress', { detail: `${formatBytes(bytes)} into ${dir}` });
  try {
    await w.upload(dir, entries, (d, tot) => t.update(`Uploading ${label}`, tot ? d / tot : 1));
    t.done(`Uploaded ${label} to ${relPath(dir) || 'workspace'}`);
    await refreshTree();
    if (files.length === 1) explorer.select(joinPath(dir, files[0].path));
    schedulePersist(active);
  } catch (e) {
    t.done(`Upload failed: ${errText(e)}`, 'error');
  }
}

async function uploadPicker(dir: string): Promise<void> {
  const files = await pickFiles({ multiple: true });
  if (!files.length) return;
  const entries: TarEntry[] = [];
  for (const f of files) entries.push({ path: f.name, data: new Uint8Array(await f.arrayBuffer()) });
  await uploadEntries(dir, entries);
}

async function uploadDropped(dir: string, dt: DataTransfer): Promise<void> {
  if (!active?.ready) {
    toast('Wait for the VM to finish booting before uploading', 'error');
    return;
  }
  const entries: TarEntry[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      entries.push({ path: prefix + file.name, data: new Uint8Array(await file.arrayBuffer()) });
    } else if (entry.isDirectory) {
      entries.push({ path: prefix + entry.name, dir: true });
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c, `${prefix}${entry.name}/`);
      }
    }
  };
  const roots = Array.from(dt.items || [])
    .filter((i) => i.kind === 'file')
    .map((i) => i.webkitGetAsEntry())
    .filter((e): e is FileSystemEntry => !!e);
  if (roots.length) {
    for (const r of roots) await walk(r, '');
  } else {
    for (const f of Array.from(dt.files)) entries.push({ path: f.name, data: new Uint8Array(await f.arrayBuffer()) });
  }
  await uploadEntries(dir, entries);
}

async function runImport(value: string): Promise<void> {
  const s = active;
  const w = ws(s);
  if (!w || !s) {
    toast('Start a VM before importing', 'error');
    return;
  }
  let repo;
  try {
    repo = parseRepo(value);
  } catch (e) {
    toast(errText(e), 'error');
    return;
  }
  importAbort = new AbortController();
  setImporting(true);
  const label = `${repo.owner}/${repo.name}`;
  const t = toast(`Importing ${label}`, 'progress');
  try {
    const fetched = await fetchRepo(repo, (msg, r) => t.update(msg, r), importAbort.signal);
    let dest = joinPath(WORKSPACE, repo.subdir ? baseName(repo.subdir) : repo.name);
    const existing = await w.list();
    const taken = new Set(existing.entries.map((e: FsEntry) => e.path));
    for (let i = 2; taken.has(dest); i++) dest = joinPath(WORKSPACE, `${repo.name}-${i}`);
    t.update(`Writing ${fetched.entries.length} files to the VM`, 0);
    await w.upload(dest, fetched.entries, (d, tot) => t.update(`Writing ${formatBytes(fetched.bytes)} to the VM`, tot ? d / tot : 1));
    await refreshTree();
    schedulePersist(s);
    const skipped = fetched.skipped.length ? `, ${fetched.skipped.length} skipped` : '';
    t.done(`Imported ${label}@${fetched.ref} (${fetched.entries.length} files${skipped})`);
    const readmeEntry = fetched.entries.find((e) => /^readme(\.md|\.markdown|\.txt)?$/i.test(e.path));
    if (readmeEntry && fetched.readme) editor.openText(s.id, joinPath(dest, readmeEntry.path), fetched.readme);
    explorer.select(dest);
    const cmds = fetched.readme ? suggestCommands(fetched.readme) : [];
    toast(`${label} is in ${relPath(dest)}`, 'info', {
      duration: 9000,
      action: cmds.length
        ? { label: `${cmds.length} setup hints`, onClick: () => importHintsDialog(label, cmds, (c) => cdTerminal(s, dest, c)) }
        : { label: 'Open in terminal', onClick: () => cdTerminal(s, dest) },
    });
    ($('#import-input') as HTMLInputElement).value = '';
  } catch (e) {
    t.done(`Import failed: ${errText(e)}`, 'error');
  } finally {
    importAbort = null;
    setImporting(false);
  }
}

function setImporting(on: boolean): void {
  const btn = $('#import-btn') as HTMLButtonElement;
  clear(btn);
  if (on) btn.append(icon('loader', 14, 'spin'), 'Cancel');
  else btn.append('Import');
  btn.classList.toggle('busy', on);
}

async function takeSnapshot(s: VMSession | null = active): Promise<void> {
  if (!s?.ready) return;
  const name = await promptDialog({
    title: 'Save snapshot',
    label: 'Name',
    value: `${s.name} · ${new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
    confirm: 'Save snapshot',
    hint: 'Captures memory, CPU and every running process. Usually a few dozen MB.',
  });
  if (!name) return;
  const t = toast(`Saving snapshot of ${s.name}`, 'progress');
  try {
    for (const d of editor.dirtyDocs(s.id)) await saveDoc(d);
    const state = await s.saveState();
    const meta: SnapshotMeta = { id: crypto.randomUUID(), name, image: s.spec.image, memoryMB: s.spec.memoryMB, network: s.spec.network, createdAt: Date.now(), size: state.byteLength };
    await storage.saveSnapshot(meta, state);
    void navigator.storage?.persist?.();
    t.done(`Saved "${name}" (${formatBytes(state.byteLength)})`);
  } catch (e) {
    t.done(`Snapshot failed: ${errText(e)}`, 'error');
  }
}

async function restoreSnapshot(meta: SnapshotMeta): Promise<void> {
  if (sessions.length >= MAX_VMS) {
    toast(`You can run up to ${MAX_VMS} VMs at once. Remove one first.`, 'error');
    return;
  }
  const state = await storage.loadSnapshot(meta.id);
  if (!state) {
    toast('Snapshot data is missing', 'error');
    return;
  }
  const image = findImage(meta.image.id) || meta.image;
  bootSession({ name: meta.name.slice(0, 32), image, memoryMB: meta.memoryMB, network: meta.network, restoreWorkspace: false }, state);
}

async function restartVM(s: VMSession | null = active): Promise<void> {
  if (!s) return;
  const dirty = editor.dirtyDocs(s.id);
  const ok = await confirmDialog({
    title: `Restart ${s.name}?`,
    message: s.spec.restoreWorkspace
      ? `Running programs stop and the VM reboots. ${dirty.length ? 'Unsaved editor changes are saved first, and ' : ''}/workspace is restored from your last sync.`
      : 'Running programs stop and the VM reboots. Files in /workspace live in RAM and will be lost.',
    confirm: 'Restart',
    danger: !s.spec.restoreWorkspace,
  });
  if (!ok) return;
  if (s.ready) {
    for (const d of dirty) await saveDoc(d);
    if (s.spec.restoreWorkspace) await persistNow(s);
  }
  if (s === active) explorer.setStatus('loading');
  s.restart();
}

async function removeVM(s: VMSession): Promise<void> {
  const dirty = editor.dirtyDocs(s.id);
  const ok = await confirmDialog({
    title: `Remove ${s.name}?`,
    message: dirty.length
      ? `${dirty.length} file${dirty.length > 1 ? 's have' : ' has'} unsaved changes. The VM and its memory are discarded.`
      : s.spec.restoreWorkspace
        ? 'The VM is shut down and discarded. Your synced workspace stays in this browser.'
        : 'The VM is shut down and everything in it is discarded.',
    confirm: 'Remove',
    danger: true,
  });
  if (!ok) return;
  if (s.ready && s.spec.restoreWorkspace && !dirty.length) await persistNow(s).catch(() => {});
  const idx = sessions.indexOf(s);
  sessions.splice(idx, 1);
  workspaces.delete(s.id);
  editor.closeVM(s.id);
  explorer.forget(s.id);
  await s.dispose();
  if (active === s) activate(sessions[Math.max(0, idx - 1)] || null);
  else renderVMList();
}

async function renameVM(s: VMSession): Promise<void> {
  const n = await promptDialog({ title: 'Rename VM', value: s.name, confirm: 'Rename', validate: (v) => (v.length > 32 ? 'Keep it under 32 characters' : v ? null : 'Required') });
  if (!n) return;
  s.name = n;
  renderVMList();
  renderTermHead();
  renderStatus();
}

async function wipeWorkspace(): Promise<void> {
  const s = active;
  const w = ws(s);
  if (!w || !s) return;
  const ok = await confirmDialog({
    title: 'Wipe workspace?',
    message: 'Deletes everything in /workspace on this VM and the saved copy in this browser. Snapshots are not affected.',
    confirm: 'Wipe',
    danger: true,
  });
  if (!ok) return;
  try {
    await w.wipe();
    await storage.clearWorkspace();
    editor.removed(s.id, WORKSPACE);
    sync.bytes = 0;
    sync.savedAt = Date.now();
    await refreshTree();
    toast('Workspace wiped', 'success');
  } catch (e) {
    toast(`Wipe failed: ${errText(e)}`, 'error');
  }
}

async function openNewVM(): Promise<void> {
  const res = await newVmDialog({ defaultName: nextName(), last: lastSpec, atLimit: sessions.length >= MAX_VMS });
  if (!res) return;
  lastSpec = res.last;
  void storage.setPref('lastSpec', lastSpec);
  bootSession(res.spec);
}

const PHASES: { key: Phase; label: string }[] = [
  { key: 'loading', label: 'Load image' },
  { key: 'booting', label: 'Boot kernel' },
  { key: 'login', label: 'Log in' },
  { key: 'init', label: 'Prepare workspace' },
];

function renderBoot(): void {
  const el = $('#boot');
  const noVm = $('#no-vm');
  const s = active;
  noVm.hidden = !!s;
  if (!s) {
    el.hidden = true;
    clear(noVm);
    noVm.append(
      h(
        'div',
        { class: 'no-vm-card' },
        h('div', { class: 'empty-mark' }, icon('cpu', 22)),
        h('div', { class: 'empty-title' }, 'No machine running'),
        h('div', { class: 'empty-sub' }, 'Start a fresh VM or restore one from a snapshot.'),
        h('div', { class: 'row-gap' },
          h('button', { class: 'btn primary sm', type: 'button', onclick: () => void openNewVM() }, icon('plus', 14), 'New VM'),
          h('button', { class: 'btn ghost sm', type: 'button', onclick: () => openSnapshots() }, icon('history', 14), 'Snapshots'),
        ),
      ),
    );
    return;
  }
  const show = s.phase !== 'ready';
  el.hidden = !show;
  el.classList.toggle('error', s.phase === 'error');
  if (!show) return;
  clear(el);
  const order = PHASES.map((p) => p.key);
  const cur = s.phase === 'error' ? -1 : order.indexOf(s.phase === 'login' && s.spec.image.id === 'buildroot-6.8' ? 'login' : s.phase);
  const secs = ((performance.now() - s.startedAt) / 1000).toFixed(1);
  const steps = h('ol', { class: 'boot-steps' });
  PHASES.forEach((p, i) => {
    const state = s.phase === 'error' ? (i === 0 ? 'done' : '') : i < cur ? 'done' : i === cur ? 'now' : '';
    steps.append(h('li', { class: `boot-step ${state}` }, h('span', { class: 'boot-dot' }, state === 'done' ? icon('check', 11) : null), p.label));
  });
  const pct = s.phase === 'loading' ? Math.round(s.progress * 100) : null;
  el.append(
    h(
      'div',
      { class: 'boot-card' },
      h('div', { class: 'boot-head' },
        h('span', { class: `boot-led ${s.phase === 'error' ? 'err' : ''}` }),
        h('span', { class: 'boot-name' }, s.name),
        h('span', { class: 'boot-time', 'data-boot-timer': '1' }, `${secs}s`),
      ),
      h('div', { class: 'boot-detail' }, s.phase === 'error' ? s.error || 'Something went wrong' : `${s.detail}${pct !== null && pct > 0 ? ` · ${pct}%` : ''}`),
      h('div', { class: 'boot-progress' }, h('i', { style: `transform:scaleX(${s.phase === 'error' ? 1 : Math.max(0.04, (cur + (pct !== null ? s.progress : 0.5)) / PHASES.length)})` })),
      s.phase === 'error'
        ? h('div', { class: 'row-gap' },
            h('button', { class: 'btn primary xs', type: 'button', onclick: () => s.restart() }, icon('restart', 12), 'Retry'),
            h('button', { class: 'btn ghost xs', type: 'button', onclick: () => void removeVM(s) }, 'Remove'),
          )
        : steps,
    ),
  );
}

setInterval(() => {
  const s = active;
  if (!s || s.phase === 'ready' || s.phase === 'error') return;
  const t = document.querySelector<HTMLElement>('[data-boot-timer]');
  if (t) t.textContent = `${((performance.now() - s.startedAt) / 1000).toFixed(1)}s`;
}, 100);

function phaseLabel(s: VMSession): string {
  switch (s.phase) {
    case 'ready': return 'Running';
    case 'error': return 'Error';
    case 'loading': return 'Loading';
    default: return 'Booting';
  }
}

function renderVMList(): void {
  const el = $('#vm-list');
  clear(el);
  if (!sessions.length) {
    el.append(h('button', { class: 'vm-empty', type: 'button', onclick: () => void openNewVM() }, icon('plus', 14), 'Start a VM'));
  }
  for (const s of sessions) {
    const item = h(
      'div',
      { class: `vm${s === active ? ' active' : ''}`, role: 'button', tabindex: '0', title: `${s.name} · ${s.spec.image.kernel}` },
      h('span', { class: `vm-led ${s.phase}` }),
      h('div', { class: 'vm-text' }, h('div', { class: 'vm-name' }, s.name), h('div', { class: 'vm-meta' }, `${s.spec.image.name} · ${s.spec.memoryMB} MB${s.fromSnapshot ? ' · snapshot' : ''}`)),
      h('span', { class: 'vm-state' }, phaseLabel(s)),
      h('button', { class: 'icon-btn sm vm-more', type: 'button', 'aria-label': 'VM actions' }, icon('more', 15)),
    );
    item.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.vm-more')) {
        const r = (e.target as HTMLElement).closest('.vm-more')!.getBoundingClientRect();
        vmMenu(s, r.left, r.bottom + 4);
        return;
      }
      if (s !== active) activate(s);
    });
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && s !== active) activate(s);
    });
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      vmMenu(s, e.clientX, e.clientY);
    });
    el.append(item);
  }
}

function vmMenu(s: VMSession, x: number, y: number): void {
  contextMenu(x, y, [
    { label: 'Snapshot', icon: 'camera', disabled: !s.ready, onClick: () => void takeSnapshot(s) },
    { label: 'Restart', icon: 'restart', onClick: () => void restartVM(s) },
    { label: 'Rename', icon: 'pencil', onClick: () => void renameVM(s) },
    'sep',
    { label: 'Remove', icon: 'trash', danger: true, onClick: () => void removeVM(s) },
  ]);
}

function renderTermHead(): void {
  const chip = $('#term-chip');
  clear(chip);
  const s = active;
  if (s) chip.append(h('span', { class: `vm-led ${s.phase}` }), s.name);
  for (const id of ['#term-clear', '#term-snapshot', '#term-restart']) ($(id) as HTMLButtonElement).disabled = !s;
  ($('#term-snapshot') as HTMLButtonElement).disabled = !s?.ready;
}

function chip(ic: IconName, text: string, title: string, cls = ''): HTMLElement {
  return h('span', { class: `sb-item ${cls}`, title }, icon(ic, 13), text);
}

function renderStatus(): void {
  const left = $('#sb-left');
  const right = $('#sb-right');
  clear(left);
  clear(right);
  const s = active;
  if (s) {
    left.append(h('span', { class: 'sb-item strong' }, h('span', { class: `vm-led ${s.phase}` }), s.name, h('span', { class: 'sb-dim' }, s.ready ? `booted in ${(s.bootMs / 1000).toFixed(1)}s` : s.detail)));
    left.append(chip('cpu', `${s.spec.image.kernel} · ${s.spec.memoryMB} MB`, 'Kernel and memory'));
    left.append(s.spec.network ? chip('wifi', 'fetch', 'Networking via the browser (HTTP, CORS sites)') : chip('wifiOff', 'offline', 'No networking for this VM', 'dim'));
    if (s.ready) left.append(chip('zap', s.control?.fastTransfer ? '9p' : 'serial', s.control?.fastTransfer ? 'Files move through a virtio 9p share' : 'Files move as base64 over a second serial port'));
  } else {
    left.append(h('span', { class: 'sb-item dim' }, 'No VM'));
  }
  const doc = editor.current;
  if (doc?.state) {
    right.append(h('span', { class: 'sb-item' }, `Ln ${cursor.line}, Col ${cursor.col}${cursor.sel ? ` (${cursor.sel} selected)` : ''}`));
    right.append(h('span', { class: 'sb-item' }, doc.language));
  }
  right.append(h('button', { class: 'sb-item sb-btn', type: 'button', title: 'Toggle autosave', onclick: () => applySettings({ ...settings, autosave: !settings.autosave }) }, icon(settings.autosave ? 'check' : 'x', 13), `Autosave ${settings.autosave ? 'on' : 'off'}`));
}

function renderSync(): void {
  const el = $('#sync-status');
  clear(el);
  const s = active;
  if (!s) return;
  let ic: IconName = 'cloudCheck';
  let text: string;
  let cls = '';
  if (!s.spec.restoreWorkspace) {
    ic = 'cloud';
    text = 'Not kept: files vanish with this VM';
    cls = 'dim';
  } else if (sync.saving) {
    ic = 'loader';
    text = 'Saving workspace';
  } else if (sync.error) {
    ic = 'alert';
    text = sync.error;
    cls = 'warn';
  } else if (sync.pending) {
    ic = 'cloud';
    text = 'Changes pending';
  } else if (sync.savedAt) {
    text = `Kept in browser · ${formatBytes(sync.bytes)} · ${timeAgo(sync.savedAt)}`;
  } else {
    text = 'Workspace will be kept in this browser';
    cls = 'dim';
  }
  el.className = `sync ${cls}`;
  el.append(icon(ic, 14, ic === 'loader' ? 'spin' : ''), h('span', { class: 'sync-text', title: text }, text));
}
setInterval(renderSync, 15000);

function openSnapshots(): void {
  snapshotsDialog({
    canSave: !!active?.ready,
    activeName: active?.name ?? null,
    onSave: () => takeSnapshot(active),
    onRestore: (m) => void restoreSnapshot(m),
  });
}

function applySettings(next: Settings): void {
  settings = next;
  editor.setWrap(settings.wrap);
  void storage.setPref('settings', settings);
  renderStatus();
}

function hydrateIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    const name = el.dataset.icon as IconName;
    el.replaceWith(icon(name, el.closest('.icon-btn') ? 16 : 15));
  });
}

function initLayout(): void {
  const app = $('#app');
  const savedSide = Number(localStorage.getItem('vb.side')) || 260;
  const savedSplit = Number(localStorage.getItem('vb.split')) || 0.42;
  app.style.setProperty('--side-w', `${savedSide}px`);
  app.style.setProperty('--split', String(savedSplit));

  const drag = (handle: HTMLElement, axis: 'x' | 'y', apply: (e: PointerEvent) => void, done: () => void) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add(axis === 'x' ? 'resizing-x' : 'resizing-y');
      const move = (ev: PointerEvent) => {
        apply(ev);
        active?.term.resize();
        editor.measure();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        document.body.classList.remove('resizing-x', 'resizing-y');
        done();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  };
  drag($('#side-resizer'), 'x', (e) => {
    const w = Math.max(200, Math.min(480, e.clientX));
    app.style.setProperty('--side-w', `${w}px`);
  }, () => localStorage.setItem('vb.side', String(parseInt(app.style.getPropertyValue('--side-w')))));
  drag($('#split'), 'y', (e) => {
    const r = $('#main').getBoundingClientRect();
    const ratio = Math.max(0.12, Math.min(0.85, (e.clientY - r.top) / r.height));
    app.style.setProperty('--split', ratio.toFixed(3));
  }, () => localStorage.setItem('vb.split', app.style.getPropertyValue('--split')));

  let rt: ReturnType<typeof setTimeout>;
  new ResizeObserver(() => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      active?.term.resize();
      editor.measure();
    }, 30);
  }).observe($('#terminals'));
}

function initDropzone(): void {
  const zone = $('#dropzone');
  let depth = 0;
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    $('#dropzone-target').textContent = `into ${explorer.selectedDir}`;
    zone.hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) zone.hidden = true;
  });
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    depth = 0;
    zone.hidden = true;
    if (!hasFiles(e) || !e.dataTransfer) return;
    e.preventDefault();
    void uploadDropped(explorer.selectedDir, e.dataTransfer);
  });
  $('#file-tree').addEventListener('drop', () => {
    depth = 0;
    zone.hidden = true;
  });
}

function initKeys(): void {
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (isModalOpen()) return;
    if (mod && e.key === '`') {
      e.preventDefault();
      active?.term.focus();
    } else if (mod && e.shiftKey && (e.key === 'E' || e.key === 'e')) {
      e.preventDefault();
      editor.focus();
    } else if (mod && !e.shiftKey && (e.key === 's' || e.key === 'S')) {
      const inTerm = (e.target as HTMLElement)?.closest?.('.terminals');
      if (inTerm) return;
      e.preventDefault();
      const d = editor.current;
      if (d) void saveDoc(d);
    }
  });
}

function wire(): void {
  hydrateIcons();
  $('#new-vm-btn').addEventListener('click', () => void openNewVM());
  $('#side-new-vm').addEventListener('click', () => void openNewVM());
  $('#snapshots-btn').addEventListener('click', () => openSnapshots());
  $('#settings-btn').addEventListener('click', () =>
    settingsDialog(settings, applySettings, async () => {
      await storage.clearAll();
      localStorage.removeItem('github_token');
      sync.savedAt = 0;
      sync.bytes = 0;
      renderSync();
    }),
  );
  $('#import-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (importAbort) {
      importAbort.abort();
      return;
    }
    const v = ($('#import-input') as HTMLInputElement).value;
    if (v.trim()) void runImport(v);
    else ($('#import-input') as HTMLInputElement).focus();
  });
  $('#tree-new-file').addEventListener('click', () => active?.ready && explorer.startCreate(explorer.selectedDir, false));
  $('#tree-new-dir').addEventListener('click', () => active?.ready && explorer.startCreate(explorer.selectedDir, true));
  $('#tree-upload').addEventListener('click', () => active?.ready && void uploadPicker(explorer.selectedDir));
  $('#tree-refresh').addEventListener('click', () => void refreshTree());
  $('#tree-more').addEventListener('click', (e) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu(r.right - 200, r.bottom + 4, [
      { label: 'Collapse all', icon: 'collapse', onClick: () => explorer.collapseAll() },
      { label: 'Download workspace', icon: 'download', disabled: !active?.ready, onClick: () => active && void downloadPath(active.id, WORKSPACE, true) },
      { label: 'Save workspace now', icon: 'cloudCheck', disabled: !active?.ready || !active.spec.restoreWorkspace, onClick: () => active && void persistNow(active) },
      'sep',
      { label: 'Wipe workspace', icon: 'trash', danger: true, disabled: !active?.ready, onClick: () => void wipeWorkspace() },
    ]);
  });
  $('#term-clear').addEventListener('click', () => {
    active?.term.terminal.clear();
    active?.term.focus();
  });
  $('#term-snapshot').addEventListener('click', () => void takeSnapshot());
  $('#term-restart').addEventListener('click', () => void restartVM());
  window.addEventListener('beforeunload', (e) => {
    if (editor.dirtyDocs().length || sync.pending || sync.saving) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && active?.ready && sync.pending) void persistNow(active);
  });
}

async function init(): Promise<void> {
  wire();
  initLayout();
  initDropzone();
  initKeys();
  settings = await storage.getPref('settings', settings);
  lastSpec = { ...lastSpec, ...(await storage.getPref<Partial<LastSpec>>('lastSpec', {})) };
  editor.setWrap(settings.wrap);
  const rec = await storage.loadWorkspace().catch(() => null);
  if (rec) {
    sync.savedAt = rec.savedAt;
    sync.bytes = rec.bytes;
  }
  const image = (lastSpec.imageId !== 'custom' && findImage(lastSpec.imageId)) || IMAGES[0];
  bootSession({ name: nextName(), image, memoryMB: lastSpec.memoryMB, network: lastSpec.network && image.network, restoreWorkspace: lastSpec.keepWorkspace });
  if (import.meta.env.DEV) Object.assign(window, { __vb: { sessions, get active() { return active; }, editor, explorer, workspaces, parentOf } });
}

void init();
