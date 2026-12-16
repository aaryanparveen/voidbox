import { h, clear, timeAgo, pickFiles, download } from './dom';
import { icon } from './icons';
import { openModal, confirmDialog, promptDialog, toast } from './overlay';
import { IMAGES, customImage, findImage, type ImageDef, type ImageKind } from '../vm/images';
import type { VMSpec } from '../vm/boot';
import { storage, type SnapshotMeta } from '../storage/idb';
import { formatBytes } from '../fs/b64';

export interface LastSpec {
  imageId: string;
  memoryMB: number;
  network: boolean;
  keepWorkspace: boolean;
  customUrl?: string;
  customKind?: ImageKind;
}

function toggle(checked: boolean, disabled = false): [HTMLLabelElement, HTMLInputElement] {
  const input = h('input', { type: 'checkbox', checked, disabled });
  return [h('label', { class: `switch${disabled ? ' disabled' : ''}` }, input, h('span', { class: 'switch-track' }, h('span', { class: 'switch-thumb' }))), input];
}

function row(title: string, desc: string, control: Node): HTMLElement {
  return h('div', { class: 'opt-row' }, h('div', { class: 'opt-text' }, h('div', { class: 'opt-title' }, title), h('div', { class: 'opt-desc' }, desc)), control);
}

export function newVmDialog(opts: { defaultName: string; last: LastSpec; atLimit: boolean }): Promise<{ spec: VMSpec; last: LastSpec } | null> {
  return new Promise((resolve) => {
    let result: { spec: VMSpec; last: LastSpec } | null = null;
    let imageId = opts.last.imageId === 'custom' || findImage(opts.last.imageId) ? opts.last.imageId : IMAGES[0].id;
    let memory = opts.last.memoryMB;

    const name = h('input', { class: 'input', value: opts.defaultName, spellcheck: 'false', autocomplete: 'off', maxlength: '32' });
    const url = h('input', { class: 'input mono', value: opts.last.customUrl || '', placeholder: 'https://example.com/linux.iso', spellcheck: 'false' });
    const kind = h('select', { class: 'input' }, h('option', { value: 'cdrom' }, 'ISO (cdrom)'), h('option', { value: 'bzimage' }, 'bzImage kernel'));
    kind.value = opts.last.customKind || 'cdrom';
    const custom = h(
      'div',
      { class: 'custom-fields' },
      h('div', { class: 'custom-grid' }, h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Image URL'), url), h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Type'), kind)),
      h('p', { class: 'note' }, icon('info', 14), h('span', null, 'The image must allow cross-origin requests and run a shell on serial ttyS0. Images that only use a VGA console will boot but show nothing.')),
    );

    const [netToggle, net] = toggle(opts.last.network);
    const [keepToggle, keep] = toggle(opts.last.keepWorkspace);
    const netRow = row('Networking', 'HTTP through your browser via v86 fetch. CORS-enabled sites only.', netToggle);

    const cards = h('div', { class: 'image-cards', role: 'radiogroup' });
    const renderCards = () => {
      clear(cards);
      const all: { id: string; title: string; kernel: string; detail: string; size: string }[] = [
        ...IMAGES.map((i) => ({ id: i.id, title: i.name, kernel: i.kernel, detail: i.detail, size: i.size })),
        { id: 'custom', title: 'Custom image', kernel: 'Any x86', detail: 'Boot an ISO or bzImage from a URL.', size: 'URL' },
      ];
      for (const it of all) {
        const selected = it.id === imageId;
        const card = h(
          'button',
          { class: `image-card${selected ? ' selected' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(selected) },
          h('div', { class: 'image-card-top' }, h('span', { class: 'image-radio' }), h('span', { class: 'image-title' }, it.title)),
          h('div', { class: 'image-kernel' }, `${it.kernel} \u00b7 ${it.size}`),
          h('div', { class: 'image-detail' }, it.detail),
        );
        card.addEventListener('click', () => {
          imageId = it.id;
          renderCards();
          sync();
        });
        cards.append(card);
      }
    };

    const memSeg = h('div', { class: 'segmented', role: 'radiogroup' });
    const renderMem = () => {
      clear(memSeg);
      for (const m of [64, 128, 256, 512]) {
        const b = h('button', { class: `seg${m === memory ? ' on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(m === memory) }, `${m} MB`);
        b.addEventListener('click', () => {
          memory = m;
          renderMem();
        });
        memSeg.append(b);
      }
    };

    const sync = () => {
      custom.hidden = imageId !== 'custom';
      const img = imageId === 'custom' ? null : findImage(imageId)!;
      const supported = !img || img.network;
      net.disabled = !supported;
      netToggle.classList.toggle('disabled', !supported);
      (netRow.querySelector('.opt-desc') as HTMLElement).textContent = supported
        ? 'HTTP through your browser via v86 fetch. CORS-enabled sites only.'
        : 'Not available: this kernel has no network driver.';
    };

    renderCards();
    renderMem();
    sync();

    const body = h(
      'div',
      { class: 'form' },
      opts.atLimit ? h('p', { class: 'note warn' }, icon('alert', 14), h('span', null, 'You already have 4 VMs running. Remove one to start another.')) : null,
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Name'), name),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Image'), cards, custom),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Memory'), memSeg),
      h('div', { class: 'opt-list' }, netRow, row('Keep workspace', 'Restore /workspace from this browser on boot and keep saving it.', keepToggle)),
    );

    openModal({
      title: 'New virtual machine',
      subtitle: 'Boots in a few seconds, entirely inside this tab.',
      body,
      width: 560,
      initialFocus: name,
      actions: [
        { label: 'Cancel', variant: 'ghost' },
        {
          label: 'Start VM',
          variant: 'primary',
          disabled: opts.atLimit,
          onClick: () => {
            let image: ImageDef;
            if (imageId === 'custom') {
              const u = url.value.trim();
              if (!/^https?:\/\//.test(u) && !u.startsWith('/')) {
                url.focus();
                toast('Enter an http(s) URL for the image', 'error');
                return true;
              }
              image = customImage(u, kind.value as ImageKind);
            } else image = findImage(imageId)!;
            const spec: VMSpec = {
              name: name.value.trim() || opts.defaultName,
              image,
              memoryMB: memory,
              network: net.checked && image.network,
              restoreWorkspace: keep.checked,
            };
            result = {
              spec,
              last: { imageId, memoryMB: memory, network: net.checked, keepWorkspace: keep.checked, customUrl: url.value.trim() || undefined, customKind: kind.value as ImageKind },
            };
          },
        },
      ],
      onClose: () => resolve(result),
    });
  });
}

const MAGIC = new TextEncoder().encode('VBXSNAP1');

export async function exportSnapshot(meta: SnapshotMeta): Promise<void> {
  const blob = await storage.snapshotBlob(meta.id);
  if (!blob) throw new Error('Snapshot data missing');
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, json.length);
  const safe = meta.name.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'snapshot';
  download(new Blob([MAGIC, len, json, blob]), `${safe}.voidbox`);
}

export async function importSnapshotFile(file: File): Promise<SnapshotMeta> {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (head.length < 12 || !MAGIC.every((b, i) => head[i] === b)) throw new Error('Not a voidbox snapshot file');
  const len = new DataView(head.buffer).getUint32(8);
  const meta = JSON.parse(new TextDecoder().decode(await file.slice(12, 12 + len).arrayBuffer())) as SnapshotMeta;
  const data = file.slice(12 + len);
  meta.id = crypto.randomUUID();
  meta.size = data.size;
  await storage.saveSnapshot(meta, data);
  return meta;
}

export function snapshotsDialog(opts: {
  canSave: boolean;
  activeName: string | null;
  onSave: () => Promise<void>;
  onRestore: (meta: SnapshotMeta) => void;
}): void {
  const list = h('div', { class: 'snap-list' });
  const usage = h('div', { class: 'snap-usage' });

  const render = async () => {
    const snaps = await storage.listSnapshots();
    clear(list);
    if (!snaps.length) {
      list.append(
        h(
          'div',
          { class: 'snap-empty' },
          h('div', { class: 'empty-mark' }, icon('camera', 20)),
          h('div', { class: 'empty-title' }, 'No snapshots yet'),
          h('div', { class: 'empty-sub' }, 'A snapshot freezes the whole machine: memory, CPU, running programs and files. Restore it later exactly as it was.'),
        ),
      );
    }
    for (const s of snaps) {
      const item = h(
        'div',
        { class: 'snap' },
        h('div', { class: 'snap-icon' }, icon('cpu', 16)),
        h(
          'div',
          { class: 'snap-main' },
          h('div', { class: 'snap-name' }, s.name),
          h('div', { class: 'snap-meta' }, `${s.image.name} · ${s.memoryMB} MB · ${formatBytes(s.size)} · ${timeAgo(s.createdAt)}`),
        ),
        h(
          'div',
          { class: 'snap-actions' },
          h('button', { class: 'btn primary xs', type: 'button', onclick: () => { modal.close(); opts.onRestore(s); } }, icon('play', 12), 'Restore'),
          h('button', { class: 'icon-btn', type: 'button', title: 'Export', 'aria-label': 'Export', onclick: () => void exportSnapshot(s).catch((e) => toast(String(e.message || e), 'error')) }, icon('download', 15)),
          h('button', {
            class: 'icon-btn', type: 'button', title: 'Rename', 'aria-label': 'Rename',
            onclick: async () => {
              const n = await promptDialog({ title: 'Rename snapshot', value: s.name, confirm: 'Rename' });
              if (n) {
                await storage.renameSnapshot(s.id, n);
                void render();
              }
            },
          }, icon('pencil', 15)),
          h('button', {
            class: 'icon-btn danger', type: 'button', title: 'Delete', 'aria-label': 'Delete',
            onclick: async () => {
              if (await confirmDialog({ title: `Delete "${s.name}"?`, message: `This frees ${formatBytes(s.size)} and cannot be undone.`, confirm: 'Delete', danger: true })) {
                await storage.deleteSnapshot(s.id);
                void render();
              }
            },
          }, icon('trash', 15)),
        ),
      );
      list.append(item);
    }
    const u = await storage.usage();
    usage.textContent = u.quota ? `${formatBytes(u.used)} of ${formatBytes(u.quota)} browser storage used` : '';
  };

  const saveBtn = h('button', { class: 'btn primary sm', type: 'button', disabled: !opts.canSave }, icon('camera', 14), opts.activeName ? `Snapshot ${opts.activeName}` : 'Snapshot');
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      await opts.onSave();
      await render();
    } finally {
      saveBtn.disabled = !opts.canSave;
    }
  });
  const importBtn = h('button', { class: 'btn ghost sm', type: 'button' }, icon('upload', 14), 'Import');
  importBtn.addEventListener('click', async () => {
    const [file] = await pickFiles({ accept: '.voidbox' });
    if (!file) return;
    try {
      const meta = await importSnapshotFile(file);
      toast(`Imported ${meta.name}`, 'success');
      void render();
    } catch (e) {
      toast(String((e as Error).message || e), 'error');
    }
  });

  const modal = openModal({
    title: 'Snapshots',
    subtitle: 'Full machine state, stored in this browser.',
    width: 620,
    body: h('div', { class: 'snaps' }, h('div', { class: 'snap-toolbar' }, saveBtn, importBtn), list, usage),
  });
  void render();
}

export interface Settings {
  autosave: boolean;
  wrap: boolean;
}

export function settingsDialog(current: Settings, onChange: (s: Settings) => void, onClearAll: () => Promise<void>): void {
  const s = { ...current };
  const [autoT, auto] = toggle(s.autosave);
  const [wrapT, wrap] = toggle(s.wrap);
  auto.addEventListener('change', () => {
    s.autosave = auto.checked;
    onChange({ ...s });
  });
  wrap.addEventListener('change', () => {
    s.wrap = wrap.checked;
    onChange({ ...s });
  });
  const token = h('input', { class: 'input mono', type: 'password', value: localStorage.getItem('github_token') || '', placeholder: 'ghp_...', spellcheck: 'false', autocomplete: 'off' });
  token.addEventListener('change', () => {
    const v = token.value.trim();
    if (v) localStorage.setItem('github_token', v);
    else localStorage.removeItem('github_token');
    toast(v ? 'GitHub token saved in this browser' : 'GitHub token removed', 'success');
  });
  const usage = h('span', { class: 'opt-desc' }, 'Calculating...');
  void storage.usage().then((u) => (usage.textContent = `${formatBytes(u.used)} used by snapshots, workspace and settings.`));
  const clearBtn = h('button', { class: 'btn danger-ghost sm', type: 'button' }, 'Clear all data');
  clearBtn.addEventListener('click', async () => {
    if (await confirmDialog({ title: 'Clear all voidbox data?', message: 'Deletes every snapshot, the saved workspace and your settings from this browser. Running VMs are not affected.', confirm: 'Clear everything', danger: true })) {
      await onClearAll();
      usage.textContent = 'Cleared.';
    }
  });

  openModal({
    title: 'Settings',
    width: 520,
    body: h(
      'div',
      { class: 'form' },
      h('div', { class: 'section-label' }, 'Editor'),
      h('div', { class: 'opt-list' }, row('Autosave', 'Write files to the VM about a second after you stop typing.', autoT), row('Word wrap', 'Wrap long lines instead of scrolling sideways.', wrapT)),
      h('div', { class: 'section-label' }, 'GitHub'),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Personal access token'), token, h('span', { class: 'field-hint' }, 'Optional. Raises the API limit from 60 to 5000 requests an hour and allows private repos. Stored only in this browser.')),
      h('div', { class: 'section-label' }, 'Storage'),
      h('div', { class: 'opt-list' }, h('div', { class: 'opt-row' }, h('div', { class: 'opt-text' }, h('div', { class: 'opt-title' }, 'Browser storage'), usage), clearBtn)),
    ),
  });
}

export function importHintsDialog(repo: string, commands: string[], onPaste: (cmd: string) => void): void {
  const list = h('div', { class: 'cmd-list' });
  for (const c of commands) {
    const item = h('div', { class: 'cmd' }, h('code', null, c), h('button', { class: 'btn ghost xs', type: 'button' }, icon('terminal', 12), 'Paste'));
    item.querySelector('button')!.addEventListener('click', () => {
      onPaste(c);
      modal.close();
    });
    list.append(item);
  }
  const modal = openModal({
    title: `Commands from ${repo}`,
    subtitle: 'Found in the README. Nothing runs until you press Enter in the terminal. This VM has busybox and lua, so many will not work.',
    width: 600,
    body: list,
  });
}
