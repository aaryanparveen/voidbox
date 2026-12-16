import type { V86 } from 'v86';
import { bytesToBase64, base64ToBytes, binaryStringToBytes } from '../fs/b64';

export interface RunResult {
  out: string;
  code: number;
}

interface Job {
  id: number;
  cmd: string;
  timeoutMs: number;
  resolve: (r: RunResult) => void;
  reject: (e: Error) => void;
}

const WRITE_CHUNK = 2400;
const NEWLINE = new Uint8Array([10]);

export function q(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export class CommandError extends Error {
  constructor(public code: number, public output: string) {
    super(output.trim().split('\n').pop() || `exit ${code}`);
  }
}

export class ControlChannel {
  private queue: Job[] = [];
  private current: Job | null = null;
  private buf = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nudger: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
  private listener = (byte: number) => this.onByte(byte);
  private activityListeners = new Set<(busy: boolean) => void>();
  private shared: string | null = null;
  private xfer = 0;

  constructor(private emulator: V86) {
    emulator.add_listener('serial1-output-byte', this.listener);
  }

  get busy(): boolean {
    return this.current !== null || this.queue.length > 0;
  }

  onActivity(cb: (busy: boolean) => void): () => void {
    this.activityListeners.add(cb);
    return () => this.activityListeners.delete(cb);
  }

  run(cmd: string, timeoutMs = 20000): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      this.queue.push({ id: ++this.seq, cmd, timeoutMs, resolve, reject });
      this.pump();
    });
  }

  async exec(cmd: string, timeoutMs?: number): Promise<string> {
    const r = await this.run(cmd, timeoutMs);
    if (r.code !== 0) throw new CommandError(r.code, decodeText(r.out));
    return decodeText(r.out);
  }

  async ping(timeoutMs = 2500): Promise<boolean> {
    try {
      const r = await this.run('echo pong', timeoutMs);
      return r.out.includes('pong');
    } catch {
      return false;
    }
  }

  get fastTransfer(): boolean {
    return this.shared !== null;
  }

  async enableSharedFolder(mount: string): Promise<boolean> {
    this.shared = mount;
    try {
      const [host, guest] = this.sharedName();
      await this.emulator.create_file(host, new TextEncoder().encode('vbx-in'));
      const back = await this.exec(`cat ${q(guest)}; rm -f ${q(guest)}`, 8000);
      const out = new TextDecoder().decode(await this.readShared('printf vbx-out', 8000));
      if (back !== 'vbx-in' || out !== 'vbx-out') throw new Error('9p probe mismatch');
      return true;
    } catch (e) {
      console.warn('voidbox: 9p share unusable, using serial transfers', e);
      this.shared = null;
      return false;
    }
  }

  private sharedName(): [string, string] {
    const name = `.vbx-${Date.now().toString(36)}-${++this.xfer}`;
    return [`/${name}`, `${this.shared}/${name}`];
  }

  private async withFallback<T>(fast: () => Promise<T>, slow: () => Promise<T>): Promise<T> {
    if (!this.shared) return slow();
    try {
      return await fast();
    } catch (fastErr) {
      const result = await slow();
      console.warn('voidbox: 9p transfer failed, switching to serial', fastErr);
      this.shared = null;
      return result;
    }
  }

  async writeFile(path: string, data: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<void> {
    if (data.length === 0) {
      await this.exec(`: > ${q(path)}`);
      onProgress?.(0, 0);
      return;
    }
    await this.withFallback(
      async () => {
        const [host, guest] = this.sharedName();
        await this.emulator.create_file(host, data);
        await this.exec(`cat ${q(guest)} > ${q(path)} && rm -f ${q(guest)} || { rm -f ${q(guest)}; false; }`, 120000);
        onProgress?.(data.length, data.length);
      },
      async () => {
        for (let i = 0; i < data.length; i += WRITE_CHUNK) {
          const b64 = bytesToBase64(data.subarray(i, i + WRITE_CHUNK));
          const op = i === 0 ? '>' : '>>';
          await this.exec(`printf '%s\\n' 'begin-base64 644 -' '${b64}' '====' | uudecode -o - ${op} ${q(path)}`);
          onProgress?.(Math.min(i + WRITE_CHUNK, data.length), data.length);
        }
      },
    );
  }

  readFile(path: string, timeoutMs = 120000): Promise<Uint8Array> {
    return this.readStream(`cat ${q(path)}`, timeoutMs);
  }

  readStream(cmd: string, timeoutMs = 300000): Promise<Uint8Array> {
    return this.withFallback(
      () => this.readShared(cmd, timeoutMs),
      async () => {
        const r = await this.run(`{ ${cmd}\n} | uuencode -m f`, timeoutMs);
        if (r.code !== 0) throw new CommandError(r.code, decodeText(r.out));
        return decodeUuencoded(r.out);
      },
    );
  }

  private async readShared(cmd: string, timeoutMs: number): Promise<Uint8Array> {
    const [host, guest] = this.sharedName();
    try {
      await this.exec(`{ ${cmd}\n} > ${q(guest)} && sync`, timeoutMs);
      return await this.emulator.read_file(host);
    } finally {
      void this.run(`rm -f ${q(guest)}`).catch(() => {});
    }
  }

  dispose(): void {
    this.emulator.remove_listener('serial1-output-byte', this.listener);
    this.failAll(new Error('Control channel closed'));
  }

  failAll(err: Error): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stopNudging();
    const jobs = this.current ? [this.current, ...this.queue] : [...this.queue];
    this.current = null;
    this.queue = [];
    this.buf = '';
    for (const j of jobs) j.reject(err);
    this.emitActivity();
  }

  private pump(): void {
    if (this.current || this.queue.length === 0) {
      this.emitActivity();
      return;
    }
    const job = this.queue.shift()!;
    this.current = job;
    this.buf = '';
    this.emitActivity();
    const line = `printf '\\001B${job.id}\\002'; { ${job.cmd}\n} </dev/null 2>&1; printf '\\001E${job.id}:%d\\002' $?\n`;
    this.emulator.serial_send_bytes(1, new TextEncoder().encode(line));
    this.startNudging();
    this.timer = setTimeout(() => {
      if (this.current !== job) return;
      this.stopNudging();
      this.current = null;
      this.buf = '';
      job.reject(new Error(`Timed out: ${job.cmd.slice(0, 60)}`));
      this.pump();
    }, job.timeoutMs);
  }

  private onByte(byte: number): void {
    const job = this.current;
    if (!job) return;
    this.buf += String.fromCharCode(byte);
    if (byte !== 2) return;
    const m = /\x01E(\d+):(\d+)\x02$/.exec(this.buf.slice(-24));
    if (!m || Number(m[1]) !== job.id) return;
    const start = `\x01B${job.id}\x02`;
    const s = this.buf.indexOf(start);
    const e = this.buf.length - m[0].length;
    const out = s >= 0 ? this.buf.slice(s + start.length, e) : this.buf.slice(0, e);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stopNudging();
    this.current = null;
    this.buf = '';
    job.resolve({ out, code: Number(m[2]) });
    this.pump();
  }

  private startNudging(): void {
    this.stopNudging();
    this.nudger = setInterval(() => this.emulator.serial_send_bytes(1, NEWLINE), 15);
  }

  private stopNudging(): void {
    if (this.nudger) clearInterval(this.nudger);
    this.nudger = null;
  }

  private emitActivity(): void {
    const b = this.busy;
    this.activityListeners.forEach((cb) => cb(b));
  }
}

export function decodeText(binary: string): string {
  return new TextDecoder().decode(binaryStringToBytes(binary));
}

function decodeUuencoded(out: string): Uint8Array {
  const lines = out.split('\n');
  const begin = lines.findIndex((l) => l.startsWith('begin-base64'));
  if (begin < 0) throw new Error('Malformed transfer');
  const body: string[] = [];
  for (let i = begin + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l === '====') break;
    body.push(l);
  }
  return base64ToBytes(body.join(''));
}
