import type { V86 } from 'v86';
import { createEmulator, type VMSpec } from './boot';
import { ControlChannel } from './control';
import { TerminalBridge } from '../terminal/bridge';

export type Phase = 'loading' | 'booting' | 'login' | 'init' | 'ready' | 'error';

export const WORKSPACE = '/workspace';

const INIT_SCRIPT = [
  'stty -echo',
  'export HOME=/root PATH=/bin:/sbin:/usr/bin:/usr/sbin',
  'mkdir -p /workspace /run/vb',
  "grep -q ' /workspace ' /proc/mounts || mount -t tmpfs -o mode=755 tmpfs /workspace",
  "grep -q ' /run/vb ' /proc/mounts || mount -t tmpfs tmpfs /run/vb",
  "(setsid sh -c 'exec </dev/ttyS1 >/dev/ttyS1 2>&1; stty raw -echo; cat | sh' &)",
  'cd /workspace',
  'stty echo',
  'echo VBX_""READY',
].join('; ');

type Listener = (s: VMSession) => void;

let seq = 0;

export class VMSession {
  readonly id = `vm${++seq}`;
  name: string;
  readonly spec: VMSpec;
  readonly term: TerminalBridge;
  emulator: V86 | null = null;
  control: ControlChannel | null = null;
  phase: Phase = 'loading';
  detail = 'Starting';
  progress = 0;
  error: string | null = null;
  startedAt = performance.now();
  readyAt = 0;
  boots = 0;
  fromSnapshot = false;
  consoleTail = '';
  private lineBuf = '';
  private listeners = new Set<Listener>();
  private loginOff: (() => void) | null = null;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(spec: VMSpec, termContainer: HTMLElement) {
    this.spec = spec;
    this.name = spec.name;
    this.term = new TerminalBridge(termContainer);
    this.term.onOutput((b) => this.trackConsole(b));
  }

  on(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  get ready(): boolean {
    return this.phase === 'ready' && !!this.control;
  }

  get bootMs(): number {
    return this.readyAt ? Math.round(this.readyAt - this.startedAt) : 0;
  }

  start(initialState?: ArrayBuffer): void {
    this.fromSnapshot = !!initialState;
    this.launch(initialState);
  }

  private launch(initialState?: ArrayBuffer): void {
    const emu = createEmulator(this.spec, initialState);
    this.emulator = emu;
    this.term.attach(emu);
    this.control = new ControlChannel(emu);

    emu.add_listener('download-progress', (e) => {
      if (this.phase !== 'loading' || this.emulator !== emu) return;
      const name = e.file_name.split('/').pop() || 'image';
      this.progress = e.lengthComputable && e.total ? e.loaded / e.total : 0;
      const last = e.file_index === e.file_count - 1 && this.progress >= 1;
      this.set('loading', last ? 'Starting emulator' : `Downloading ${name}`);
    });
    emu.add_listener('download-error', (e) => {
      if (this.emulator === emu) this.fail(`Could not download ${e.file_name.split('/').pop()}`);
    });

    let started = false;
    emu.add_listener('emulator-started', () => {
      if (started || this.emulator !== emu) return;
      started = true;
      this.progress = 1;
      if (initialState) {
        this.set('init', 'Resuming snapshot');
        void this.resume();
      } else {
        this.beginBoot();
      }
    });
  }

  async restart(): Promise<void> {
    const old = this.emulator;
    this.loginOff?.();
    this.loginOff = null;
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.control?.dispose();
    this.control = null;
    this.emulator = null;
    this.term.detach();
    this.term.unmute();
    this.term.reset();
    this.startedAt = performance.now();
    this.readyAt = 0;
    this.progress = 0;
    this.fromSnapshot = false;
    this.consoleTail = '';
    this.lineBuf = '';
    this.set('loading', 'Restarting');
    if (old) await old.destroy().catch(() => {});
    if (!this.disposed) this.launch();
  }

  private trackConsole(b: number): void {
    if (this.phase === 'ready') return;
    if (b === 10 || b === 13) {
      const line = this.lineBuf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x1f\x7f]/g, '').trim();
      if (line) this.consoleTail = line.slice(0, 160);
      this.lineBuf = '';
    } else if (this.lineBuf.length < 400) {
      this.lineBuf += String.fromCharCode(b);
    }
  }

  async saveState(): Promise<ArrayBuffer> {
    if (!this.emulator) throw new Error('VM is not running');
    if (this.control) await this.control.run(':', 10000).catch(() => {});
    return this.emulator.save_state();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.loginOff?.();
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.control?.dispose();
    this.term.dispose();
    const emu = this.emulator;
    this.emulator = null;
    this.control = null;
    if (emu) await emu.destroy().catch(() => {});
    this.listeners.clear();
  }

  private beginBoot(): void {
    this.boots++;
    this.set('booting', 'Booting kernel');
    this.watchLogin();
  }

  private watchLogin(): void {
    this.loginOff?.();
    let tail = '';
    let loginSent = 0;
    let nudged = false;
    const check = () => {
      if (this.disposed) return;
      if (/login:\s*$/i.test(tail) && loginSent < 3) {
        loginSent++;
        this.set('login', 'Logging in');
        tail = '';
        this.term.send('root\n');
        return;
      }
      if (/password:\s*$/i.test(tail)) {
        tail = '';
        this.term.send('\n');
        return;
      }
      if (/press enter/i.test(tail)) {
        tail = '';
        this.term.send('\n');
        return;
      }
      if (/[#$%>]\s?$/.test(tail)) {
        this.loginOff?.();
        this.loginOff = null;
        void this.runInit();
        return;
      }
      if (!nudged) {
        nudged = true;
        this.quietTimer = setTimeout(() => {
          if (this.phase === 'booting' || this.phase === 'login') this.term.send('\n');
        }, 6000);
      }
    };
    this.loginOff = this.term.onOutput((b) => {
      tail = (tail + String.fromCharCode(b)).slice(-200);
      if (this.quietTimer) clearTimeout(this.quietTimer);
      nudged = false;
      this.quietTimer = setTimeout(check, 350);
    });
  }

  private async runInit(): Promise<void> {
    this.set('init', 'Preparing workspace');
    const ok = await this.runHiddenInit();
    if (!ok) return this.fail('Shell did not respond during setup');
    const alive = await this.waitForControl();
    if (!alive) return this.fail('Control channel did not start');
    await this.detectSharedFolder();
    if (this.spec.network) {
      void this.control!.run(
        '(ip link set eth0 up; udhcpc -i eth0 -q -n -t 4 -T 2) </dev/null >/dev/null 2>&1 &',
        5000,
      ).catch(() => {});
    }
    this.readyAt = performance.now();
    this.set('ready', 'Running');
  }

  private runHiddenInit(): Promise<boolean> {
    return new Promise((resolve) => {
      let tail = '';
      let seen = false;
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        this.term.unmute();
        if (ok) {
          this.term.reset();
          this.term.write(banner(this));
        }
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 20000);
      this.term.mute((b) => {
        tail = (tail + String.fromCharCode(b)).slice(-64);
        if (!seen && tail.includes('VBX_READY')) seen = true;
        if (seen && b === 10) finish(true);
      });
      this.term.send(`${INIT_SCRIPT}\n`);
    });
  }

  private async detectSharedFolder(): Promise<void> {
    if (!this.spec.image.ninep || !this.control) return;
    const r = await this.control.run("grep -q ' /mnt 9p ' /proc/mounts || mount -t 9p -o trans=virtio,version=9p2000.L host9p /mnt", 8000).catch(() => null);
    if (r && r.code === 0) await this.control.enableSharedFolder('/mnt');
  }

  private async waitForControl(): Promise<boolean> {
    for (let i = 0; i < 6; i++) {
      if (await this.control!.ping(1500)) return true;
    }
    return false;
  }

  private async resume(): Promise<void> {
    if (await this.waitForControl()) {
      await this.detectSharedFolder();
      this.readyAt = performance.now();
      this.term.write('\r\n\x1b[2m[restored snapshot - press enter]\x1b[0m\r\n');
      this.set('ready', 'Running');
      return;
    }
    this.term.send('\x03');
    await new Promise((r) => setTimeout(r, 300));
    await this.runInit();
  }

  private set(phase: Phase, detail: string): void {
    if (this.disposed) return;
    this.phase = phase;
    this.detail = detail;
    if (phase !== 'error') this.error = null;
    this.listeners.forEach((cb) => cb(this));
  }

  private fail(msg: string): void {
    this.error = msg;
    this.term.unmute();
    this.set('error', msg);
  }
}

function banner(s: VMSession): string {
  const dim = '\x1b[38;5;242m';
  const acc = '\x1b[38;2;255;74;28m';
  const r = '\x1b[0m';
  const secs = ((performance.now() - s.startedAt) / 1000).toFixed(1);
  return (
    `${acc}●${r} ${s.name} ${dim}· ${s.spec.image.kernel} · ${s.spec.memoryMB} MB · booted in ${secs}s${r}\r\n` +
    `${dim}  files in /workspace live in RAM and sync to this browser${r}\r\n\r\n`
  );
}
