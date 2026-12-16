export interface TarEntry {
  path: string;
  data?: Uint8Array;
  dir?: boolean;
  mode?: number;
}

const enc = new TextEncoder();

function writeString(buf: Uint8Array, off: number, len: number, s: string | Uint8Array): void {
  const bytes = typeof s === 'string' ? enc.encode(s) : s;
  buf.set(bytes.subarray(0, len), off);
}

function writeOctal(buf: Uint8Array, off: number, len: number, n: number): void {
  writeString(buf, off, len, n.toString(8).padStart(len - 1, '0') + '\0');
}

function header(name: Uint8Array, prefix: Uint8Array, size: number, type: string, mode: number, mtime: number): Uint8Array {
  const h = new Uint8Array(512);
  writeString(h, 0, 100, name);
  writeOctal(h, 100, 8, mode);
  writeOctal(h, 108, 8, 0);
  writeOctal(h, 116, 8, 0);
  writeOctal(h, 124, 12, size);
  writeOctal(h, 136, 12, mtime);
  h.fill(32, 148, 156);
  writeString(h, 156, 1, type);
  writeString(h, 257, 6, 'ustar\0');
  writeString(h, 263, 2, '00');
  writeString(h, 265, 32, 'root');
  writeString(h, 297, 32, 'root');
  writeString(h, 345, 155, prefix);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  writeString(h, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
  return h;
}

function splitName(full: Uint8Array): [Uint8Array, Uint8Array] | null {
  if (full.length <= 100) return [full, new Uint8Array(0)];
  for (let i = full.length - 101; i < full.length; i++) {
    if (i < 0) continue;
    if (full[i] === 47 && i <= 155 && full.length - i - 1 <= 100 && full.length - i - 1 > 0) {
      return [full.subarray(i + 1), full.subarray(0, i)];
    }
  }
  return null;
}

export function createTar(entries: TarEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const mtime = Math.floor(Date.now() / 1000);
  for (const e of entries) {
    const path = e.dir && !e.path.endsWith('/') ? `${e.path}/` : e.path;
    const full = enc.encode(path);
    const size = e.dir ? 0 : e.data?.length || 0;
    const type = e.dir ? '5' : '0';
    const mode = e.mode ?? (e.dir ? 0o755 : 0o644);
    const split = splitName(full);
    if (split) {
      parts.push(header(split[0], split[1], size, type, mode, mtime));
    } else {
      const longData = new Uint8Array(full.length + 1);
      longData.set(full);
      parts.push(header(enc.encode('././@LongLink'), new Uint8Array(0), longData.length, 'L', 0o644, mtime));
      parts.push(pad(longData));
      parts.push(header(full.subarray(0, 100), new Uint8Array(0), size, type, mode, mtime));
    }
    if (!e.dir && e.data && e.data.length) parts.push(pad(e.data));
  }
  parts.push(new Uint8Array(1024));
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function pad(data: Uint8Array): Uint8Array {
  const rem = data.length % 512;
  if (rem === 0) return data;
  const out = new Uint8Array(data.length + 512 - rem);
  out.set(data);
  return out;
}

export async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
