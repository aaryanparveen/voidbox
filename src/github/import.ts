import type { TarEntry } from '../fs/tar';

export interface RepoRef {
  owner: string;
  name: string;
  ref: string | null;
  subdir: string;
}

export interface FetchedRepo {
  ref: string;
  entries: TarEntry[];
  bytes: number;
  skipped: string[];
  readme: string | null;
}

const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';
const MAX_FILE = 4 * 1024 * 1024;
const MAX_TOTAL = 40 * 1024 * 1024;
const MAX_FILES = 3000;
const CONCURRENCY = 8;

export function parseRepo(input: string): RepoRef {
  let s = input.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  s = s.replace(/^git@github\.com:/, '').replace(/^(https?:\/\/)?(www\.)?github\.com\//, '');
  const parts = s.split('/').filter(Boolean);
  if (parts.length < 2 || !/^[\w.-]+$/.test(parts[0]) || !/^[\w.-]+$/.test(parts[1])) {
    throw new Error('Use owner/repo or a github.com URL');
  }
  const ref: RepoRef = { owner: parts[0], name: parts[1], ref: null, subdir: '' };
  if ((parts[2] === 'tree' || parts[2] === 'blob') && parts[3]) {
    ref.ref = parts[3];
    ref.subdir = parts.slice(4).join('/');
  }
  return ref;
}

function headers(): HeadersInit {
  const token = localStorage.getItem('github_token');
  return token ? { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` } : { Accept: 'application/vnd.github+json' };
}

async function api<T>(path: string): Promise<T> {
  const r = await fetch(`${API}${path}`, { headers: headers() });
  if (r.status === 403 || r.status === 429) {
    const reset = Number(r.headers.get('x-ratelimit-reset')) * 1000;
    const mins = reset ? Math.max(1, Math.round((reset - Date.now()) / 60000)) : null;
    throw new Error(`GitHub rate limit reached${mins ? `, resets in ${mins} min` : ''}. Add a token in Settings.`);
  }
  if (r.status === 404) throw new Error('Repository or branch not found (private repos need a token)');
  if (!r.ok) throw new Error(`GitHub API error ${r.status}`);
  return r.json() as Promise<T>;
}

export async function fetchRepo(repo: RepoRef, onProgress: (msg: string, ratio?: number) => void, signal?: AbortSignal): Promise<FetchedRepo> {
  onProgress(`Resolving ${repo.owner}/${repo.name}`);
  let ref = repo.ref;
  let subdir = repo.subdir;
  if (!ref) {
    const meta = await api<{ default_branch: string }>(`/repos/${repo.owner}/${repo.name}`);
    ref = meta.default_branch;
  }
  type Tree = { tree: { path: string; type: string; size?: number; mode: string }[]; truncated: boolean };
  let tree: Tree;
  try {
    tree = await api<Tree>(`/repos/${repo.owner}/${repo.name}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  } catch (e) {
    const segs = [ref, ...subdir.split('/').filter(Boolean)];
    let found: Tree | null = null;
    for (let i = 2; i <= segs.length && !found; i++) {
      const tryRef = segs.slice(0, i).join('/');
      try {
        found = await api<Tree>(`/repos/${repo.owner}/${repo.name}/git/trees/${encodeURIComponent(tryRef)}?recursive=1`);
        ref = tryRef;
        subdir = segs.slice(i).join('/');
      } catch {}
    }
    if (!found) throw e;
    tree = found;
  }

  const prefix = subdir ? `${subdir}/` : '';
  const skipped: string[] = [];
  const blobs = tree.tree.filter((t) => t.type === 'blob' && (!prefix || t.path.startsWith(prefix)) && t.mode !== '160000');
  if (!blobs.length) throw new Error(subdir ? `Nothing found under ${subdir}` : 'Repository is empty');
  const wanted: typeof blobs = [];
  let total = 0;
  for (const b of blobs) {
    const size = b.size || 0;
    if (size > MAX_FILE) {
      skipped.push(`${b.path} (too large)`);
      continue;
    }
    if (total + size > MAX_TOTAL || wanted.length >= MAX_FILES) {
      skipped.push(b.path);
      continue;
    }
    total += size;
    wanted.push(b);
  }

  const entries: TarEntry[] = [];
  let readme: string | null = null;
  let done = 0;
  let bytes = 0;
  const queue = [...wanted];
  const worker = async () => {
    while (queue.length) {
      if (signal?.aborted) throw new Error('Cancelled');
      const b = queue.shift()!;
      const url = `${RAW}/${repo.owner}/${repo.name}/${encodeURIComponent(ref!).replace(/%2F/g, '/')}/${b.path.split('/').map(encodeURIComponent).join('/')}`;
      try {
        const r = await fetch(url, { signal });
        if (!r.ok) throw new Error(String(r.status));
        const data = new Uint8Array(await r.arrayBuffer());
        const rel = prefix ? b.path.slice(prefix.length) : b.path;
        entries.push({ path: rel, data, mode: b.mode === '100755' ? 0o755 : 0o644 });
        bytes += data.length;
        if (!readme && /^readme(\.md|\.markdown|\.txt)?$/i.test(rel)) readme = new TextDecoder().decode(data);
      } catch {
        skipped.push(b.path);
      }
      done++;
      onProgress(`Downloading ${done}/${wanted.length} files`, done / wanted.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, wanted.length) }, worker));
  entries.sort((a, b) => a.path.localeCompare(b.path));
  if (tree.truncated) skipped.push('(GitHub truncated the file list for this very large repo)');
  return { ref: ref!, entries, bytes, skipped, readme };
}
