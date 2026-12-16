import { V86, type V86Options } from 'v86';
import wasmUrl from 'v86/build/v86.wasm?url';
import type { ImageDef } from './images';

export interface VMSpec {
  name: string;
  image: ImageDef;
  memoryMB: number;
  network: boolean;
  restoreWorkspace: boolean;
}

export function createEmulator(spec: VMSpec, initialState?: ArrayBuffer): V86 {
  const options: V86Options = {
    wasm_path: wasmUrl,
    memory_size: spec.memoryMB * 1024 * 1024,
    vga_memory_size: 2 * 1024 * 1024,
    bios: { url: '/v86/seabios.bin' },
    vga_bios: { url: '/v86/vgabios.bin' },
    autostart: true,
    disable_keyboard: true,
    disable_mouse: true,
    disable_speaker: true,
    acpi: false,
    fastboot: true,
    uart1: true,
  };

  if (spec.image.kind === 'bzimage') {
    options.bzimage = { url: spec.image.url };
    options.cmdline = spec.image.cmdline;
  } else {
    options.cdrom = { url: spec.image.url };
  }

  if (spec.image.ninep) {
    options.filesystem = {};
  }

  if (spec.network && spec.image.network) {
    options.net_device = { type: spec.image.nic, relay_url: 'fetch' };
  }

  if (initialState) {
    options.initial_state = { buffer: initialState };
  }

  return new V86(options);
}
