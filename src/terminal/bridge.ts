import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { V86 } from 'v86';

const THEME = {
  background: '#0c0c0d',
  foreground: '#e8e8ea',
  cursor: '#ff4a1c',
  cursorAccent: '#0c0c0d',
  selectionBackground: '#ff4a1c40',
  selectionForeground: '#ffffff',
  black: '#1b1b1e',
  red: '#ff6b57',
  green: '#4ade80',
  yellow: '#f5c451',
  blue: '#6aa7ff',
  magenta: '#c792ff',
  cyan: '#5fd4e6',
  white: '#d4d4d8',
  brightBlack: '#6b6b73',
  brightRed: '#ff8a78',
  brightGreen: '#86efac',
  brightYellow: '#fde68a',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#99f6e4',
  brightWhite: '#ffffff',
};

export class TerminalBridge {
  readonly terminal: Terminal;
  readonly element: HTMLElement;
  private fit = new FitAddon();
  private emulator: V86 | null = null;
  private muted = false;
  private muteSink: ((byte: number) => void) | null = null;
  private pending: number[] = [];
  private flushQueued = false;
  private outputListeners = new Set<(byte: number) => void>();
  private listener = (byte: number) => this.onByte(byte);

  constructor(container: HTMLElement) {
    this.element = document.createElement('div');
    this.element.className = 'term-host';
    container.appendChild(this.element);

    this.terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontSize: 13,
      lineHeight: 1.35,
      theme: THEME,
      scrollback: 10000,
      allowProposedApi: true,
      drawBoldTextInBrightColors: false,
    });
    this.terminal.loadAddon(this.fit);
    this.terminal.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank', 'noopener')));
    this.terminal.open(this.element);
    import('@xterm/addon-webgl')
      .then(({ WebglAddon }) => {
        const gl = new WebglAddon();
        gl.onContextLoss(() => gl.dispose());
        this.terminal.loadAddon(gl);
      })
      .catch(() => {});

    this.terminal.onData((data) => {
      if (!this.emulator || this.muted) return;
      this.emulator.serial_send_bytes(0, new TextEncoder().encode(data));
    });
    this.terminal.onBinary((data) => {
      if (!this.emulator || this.muted) return;
      const bytes = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i) & 0xff;
      this.emulator.serial_send_bytes(0, bytes);
    });
    this.resize();
  }

  attach(emulator: V86): void {
    this.detach();
    this.emulator = emulator;
    emulator.add_listener('serial0-output-byte', this.listener);
  }

  detach(): void {
    if (this.emulator) this.emulator.remove_listener('serial0-output-byte', this.listener);
    this.emulator = null;
  }

  onOutput(cb: (byte: number) => void): () => void {
    this.outputListeners.add(cb);
    return () => this.outputListeners.delete(cb);
  }

  send(text: string): void {
    this.emulator?.serial_send_bytes(0, new TextEncoder().encode(text));
  }

  mute(sink: (byte: number) => void): void {
    this.muted = true;
    this.muteSink = sink;
  }

  unmute(): void {
    this.muted = false;
    this.muteSink = null;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  write(text: string): void {
    this.terminal.write(text);
  }

  reset(): void {
    this.pending = [];
    this.terminal.reset();
  }

  focus(): void {
    this.terminal.focus();
  }

  show(visible: boolean): void {
    this.element.style.display = visible ? '' : 'none';
    if (visible) requestAnimationFrame(() => this.resize());
  }

  resize(): void {
    try {
      this.fit.fit();
    } catch {}
  }

  dispose(): void {
    this.detach();
    this.terminal.dispose();
    this.element.remove();
  }

  private onByte(byte: number): void {
    this.outputListeners.forEach((cb) => cb(byte));
    if (this.muted) {
      this.muteSink?.(byte);
      return;
    }
    this.pending.push(byte);
    if (!this.flushQueued) {
      this.flushQueued = true;
      requestAnimationFrame(() => {
        this.flushQueued = false;
        if (this.pending.length === 0) return;
        const bytes = new Uint8Array(this.pending);
        this.pending = [];
        this.terminal.write(bytes);
      });
    }
  }
}
