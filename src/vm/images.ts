export type ImageKind = 'cdrom' | 'bzimage';

export interface ImageDef {
  id: string;
  name: string;
  kernel: string;
  detail: string;
  size: string;
  kind: ImageKind;
  url: string;
  cmdline?: string;
  nic: 'ne2k' | 'virtio';
  network: boolean;
  ninep: boolean;
}

export const IMAGES: ImageDef[] = [
  {
    id: 'buildroot-6.8',
    name: 'Buildroot 6.8',
    kernel: 'Linux 6.8',
    detail: 'Modern kernel, virtio networking, busybox 1.36 and lua.',
    size: '10 MB',
    kind: 'bzimage',
    url: '/v86/buildroot-bzimage68.bin',
    cmdline: 'console=ttyS0 tsc=reliable mitigations=off random.trust_cpu=on',
    nic: 'virtio',
    network: true,
    ninep: true,
  },
  {
    id: 'buildroot-2.6',
    name: 'Buildroot 2.6',
    kernel: 'Linux 2.6.34',
    detail: 'The original tiny image. No PCI, so no networking.',
    size: '5.4 MB',
    kind: 'cdrom',
    url: '/v86/linux.iso',
    nic: 'ne2k',
    network: false,
    ninep: false,
  },
];

export const DEFAULT_IMAGE_ID = IMAGES[0].id;

export function findImage(id: string): ImageDef | undefined {
  return IMAGES.find((i) => i.id === id);
}

export function customImage(url: string, kind: ImageKind): ImageDef {
  const name = decodeURIComponent(url.split('/').pop() || 'custom').slice(0, 40);
  return {
    id: 'custom',
    name,
    kernel: 'Custom',
    detail: url,
    size: '?',
    kind,
    url,
    cmdline: kind === 'bzimage' ? 'console=ttyS0' : undefined,
    nic: 'ne2k',
    network: true,
    ninep: false,
  };
}
