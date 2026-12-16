import { q } from './control';
import { WORKSPACE, type VMSession } from './session';
import { createTar, gzip, type TarEntry } from '../fs/tar';

export interface FsEntry {
  path: string;
  name: string;
  isDir: boolean;
}

const LIST_LIMIT = 4000;
const PRUNE = `\\( -name .git -o -name node_modules -o -name __pycache__ \\) -type d -prune`;

export function parentOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function joinPath(dir: string, name: string): string {
  return `${dir.replace(/\/+$/, '')}/${name.replace(/^\/+/, '')}`;
}

export function relPath(path: string): string {
  return path === WORKSPACE ? '' : path.startsWith(`${WORKSPACE}/`) ? path.slice(WORKSPACE.length + 1) : path;
}

export function validName(name: string): string | null {
  if (!name.trim()) return 'Name cannot be empty';
  if (name.includes('\0')) return 'Invalid character';
  if (name === '.' || name === '..') return 'Reserved name';
  return null;
}

export class Workspace {
  private uploads = 0;

  constructor(private s: VMSession) {}

  private get c() {
    if (!this.s.control || !this.s.ready) throw new Error(`${this.s.name} is not running`);
    return this.s.control;
  }

  async list(): Promise<{ entries: FsEntry[]; truncated: boolean }> {
    const out = await this.c.exec(
      `cd ${WORKSPACE} && { find . -mindepth 1 ${PRUNE} -print -o -type d -print | sed 's|$|/|'; find . -mindepth 1 ${PRUNE} -o ! -type d -print; } | head -n ${LIST_LIMIT + 1}`,
      30000,
    );
    const lines = out.split('\n').filter(Boolean);
    const truncated = lines.length > LIST_LIMIT;
    const entries: FsEntry[] = [];
    for (const line of lines.slice(0, LIST_LIMIT)) {
      const isDir = line.endsWith('/');
      const rel = line.replace(/^\.\//, '').replace(/\/$/, '');
      if (!rel) continue;
      entries.push({ path: joinPath(WORKSPACE, rel), name: baseName(rel), isDir });
    }
    return { entries, truncated };
  }

  async changed(): Promise<boolean> {
    const out = await this.c.exec(
      `touch /run/vb/stamp.next; if [ -f /run/vb/stamp ]; then find ${WORKSPACE} -newer /run/vb/stamp 2>/dev/null | head -n 1; else echo x; fi; mv /run/vb/stamp.next /run/vb/stamp`,
      10000,
    );
    return out.trim().length > 0;
  }

  readFile(path: string): Promise<Uint8Array> {
    return this.c.readFile(path);
  }

  async size(path: string): Promise<number> {
    const out = await this.c.exec(`wc -c < ${q(path)}`);
    return Number(out.trim()) || 0;
  }

  writeFile(path: string, data: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<void> {
    return this.c.writeFile(path, data, onProgress);
  }

  async createFile(path: string): Promise<void> {
    await this.c.exec(`[ ! -e ${q(path)} ] || { echo 'Already exists'; false; } && mkdir -p ${q(parentOf(path))} && : > ${q(path)}`);
  }

  async mkdir(path: string): Promise<void> {
    await this.c.exec(`[ ! -e ${q(path)} ] || { echo 'Already exists'; false; } && mkdir -p ${q(path)}`);
  }

  async rename(from: string, to: string): Promise<void> {
    await this.c.exec(`[ ! -e ${q(to)} ] || { echo 'Already exists'; false; } && mv ${q(from)} ${q(to)}`);
  }

  async remove(path: string): Promise<void> {
    await this.c.exec(`rm -rf ${q(path)}`, 60000);
  }

  async extractArchive(dir: string, tgz: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<void> {
    const tmp = `/run/vb/in-${++this.uploads}.tgz`;
    await this.c.writeFile(tmp, tgz, onProgress);
    await this.c.exec(`mkdir -p ${q(dir)} && gunzip -c ${tmp} | tar xf - -C ${q(dir)}; r=$?; rm -f ${tmp}; [ $r -eq 0 ]`, 300000);
  }

  async upload(dir: string, entries: TarEntry[], onProgress?: (done: number, total: number) => void): Promise<void> {
    const tgz = await gzip(createTar(entries));
    await this.extractArchive(dir, tgz, onProgress);
  }

  downloadDir(path: string): Promise<Uint8Array> {
    return this.c.readStream(`cd ${q(parentOf(path))} && tar cf - ${q(baseName(path))} | gzip -c`);
  }

  async pack(): Promise<Uint8Array | null> {
    const count = await this.c.exec(`ls -A ${WORKSPACE} | head -n 1`);
    if (!count.trim()) return null;
    return this.c.readStream(`cd ${WORKSPACE} && tar cf - . | gzip -c`);
  }

  async usage(): Promise<number> {
    const out = await this.c.exec(`du -sk ${WORKSPACE} | cut -f1`);
    return (Number(out.trim()) || 0) * 1024;
  }

  async wipe(): Promise<void> {
    await this.c.exec(`find ${WORKSPACE} -mindepth 1 -maxdepth 1 -exec rm -rf {} \\;`, 60000);
  }
}
