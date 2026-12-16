import '../styles.css';
import './demo.css';
import { icon, type IconName } from '../ui/icons';

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function hydrateIcons(): void {
  document.querySelectorAll<HTMLElement>('span[data-icon]').forEach((el) => {
    el.replaceWith(icon(el.dataset.icon as IconName, 15));
  });
}

const INTRO: { cmd: string; out: string[] }[] = [
  { cmd: 'uname -sr', out: ['Linux 6.8.12'] },
  { cmd: `lua -e 'print(("void"):rep(3))'`, out: ['voidvoidvoid'] },
  { cmd: 'ls', out: ['<span class="t-blue">src</span>  hello.lua  notes.md'] },
  { cmd: 'df -h /workspace | tail -1', out: ['tmpfs       51.2M   12.0K   51.2M   0% /workspace'] },
];

function introTerminal(): void {
  const el = $('#intro-term');
  const banner =
    '<span class="t-acc">●</span> sandbox <span class="t-dim">· Linux 6.8 · 128 MB · booted in 4.6s</span>\n' +
    '<span class="t-dim">  files in /workspace live in RAM and sync to this browser</span>\n\n';
  const prompt = 'workspace% ';
  let done = banner;
  const render = (typing: string) => {
    el.innerHTML = `${done}${prompt}${esc(typing)}<span class="t-cur"></span>`;
  };
  if (reduced) {
    for (const l of INTRO) done += `${prompt}${esc(l.cmd)}\n${l.out.join('\n')}\n`;
    render('');
    return;
  }
  let li = 0;
  let ci = 0;
  const step = () => {
    if (li >= INTRO.length) {
      setTimeout(() => {
        done = banner;
        li = 0;
        ci = 0;
        render('');
        setTimeout(step, 800);
      }, 3500);
      return;
    }
    const line = INTRO[li];
    if (ci <= line.cmd.length) {
      render(line.cmd.slice(0, ci));
      ci++;
      setTimeout(step, 40 + Math.random() * 55);
      return;
    }
    done += `${prompt}${esc(line.cmd)}\n${line.out.join('\n')}\n`;
    li++;
    ci = 0;
    render('');
    setTimeout(step, 700);
  };
  render('');
  setTimeout(step, 900);
}

const X86 = [
  ['55', 'push   ebp'],
  ['89 e5', 'mov    ebp, esp'],
  ['8b 55 08', 'mov    edx, [ebp+8]'],
  ['31 c0', 'xor    eax, eax'],
  ['80 3c 02 00', 'cmp    byte [edx+eax], 0'],
  ['74 03', 'je     done'],
  ['40', 'inc    eax'],
  ['eb f7', 'jmp    loop'],
  ['5d', 'pop    ebp'],
  ['c3', 'ret'],
];

const WASM = [
  'block $done',
  '  loop $loop',
  '    local.get $edx',
  '    local.get $eax',
  '    i32.add',
  '    call $read8',
  '    i32.eqz',
  '    br_if $done',
  '    local.get $eax',
  '    i32.const 1',
  '    i32.add',
  '    local.set $eax',
  '    br $loop',
];

const WASM_FOR: Record<number, number[]> = { 4: [2, 3, 4, 5, 6], 5: [7], 6: [8, 9, 10, 11], 7: [12] };

function buildJit(): () => void {
  const x = $('#x86');
  const w = $('#wasm');
  x.innerHTML = X86.map(([b, m]) => {
    const [op, ...args] = m.split(/\s+/);
    return `<div class="jl"><span class="hex">${b}</span><span class="op">${op}</span><span>${esc(args.join(' '))}</span></div>`;
  }).join('');
  w.innerHTML = WASM.map((l) => `<div class="jl"><span>${esc(l)}</span></div>`).join('');
  const xr = Array.from(x.children) as HTMLElement[];
  const wr = Array.from(w.children) as HTMLElement[];
  xr.forEach((r, i) => r.classList.toggle('loop', i >= 4 && i <= 7));
  const ips = $('#ips');
  let k = 0;
  let count = 0;
  let last = 0;
  return () => {
    const now = performance.now();
    if (now - last > 280) {
      last = now;
      const line = 4 + (k++ % 4);
      xr.forEach((r, i) => r.classList.toggle('hot', i === line));
      const hot = WASM_FOR[line] || [];
      wr.forEach((r, i) => r.classList.toggle('hot', hot.includes(i)));
    }
    count += 380000 + Math.random() * 60000;
    ips.textContent = Math.floor(count).toLocaleString('en-US');
  };
}

const BOOT = [
  ['0.000000', 'Linux version 6.8.12 (buildroot) i686'],
  ['0.000000', 'BIOS-provided physical RAM map:'],
  ['0.004211', 'Memory: 118560K/131072K available'],
  ['0.081904', 'Serial: 8250/16550 driver, 4 ports, IRQ sharing enabled'],
  ['0.083120', '00:05: ttyS0 at I/O 0x3f8 (irq = 4) is a 16550A'],
  ['0.084466', '00:06: ttyS1 at I/O 0x2f8 (irq = 3) is a 16550A'],
  ['0.302511', 'virtio-pci 0000:00:07.0: enabling device'],
  ['0.311207', 'virtio_net virtio1 eth0: registered'],
  ['0.418823', '9pnet: Installing 9P2000 support'],
  ['0.892004', 'Run /init as init process'],
  ['', ''],
  ['', 'Welcome to Buildroot'],
  ['', '<span class="t-acc">~%</span> mount -t tmpfs tmpfs /workspace'],
];

function buildBootLog(): (p: number) => void {
  const el = $('#bootlog');
  el.innerHTML = BOOT.map(([t, m]) => `<div class="bl">${t ? `<span class="t-dim">[${t}]</span> ` : ''}${m.startsWith('<') ? m : esc(m)}&#8203;</div>`).join('');
  const rows = Array.from(el.children) as HTMLElement[];
  return (p) => {
    const n = Math.floor(clamp(p * 1.3) * (rows.length + 0.5));
    rows.forEach((r, i) => r.classList.toggle('on', i < n));
  };
}

function buildChunks(): void {
  const parts = ['aGVsbG8sIHZv', 'aWQKbG9jYWwg', 'ZnVuY3Rpb24g', 'Z3JlZXQobmFt', 'ZSkKcmV0dXJu', 'ICJoZWxsbywg', 'Ii4uIG5hbWUK'];
  const row = parts.map((c) => `<span>${c}</span>`).join('');
  $('#chunks').innerHTML = row + row;
}

function buildSnapshot(): (p: number, active: boolean) => void {
  const count = $('#snap-count');
  const state = $('#snap-state');
  const scene = document.querySelector('.d-scene[data-scene="7"]') as HTMLElement;
  let value = 184213;
  let frozen = 0;
  let mode = '';
  return (p, active) => {
    const next = p < 0.34 ? 'running' : p < 0.68 ? 'frozen' : 'restored';
    if (next !== mode) {
      if (next === 'frozen') frozen = value;
      if (next === 'restored') value = frozen;
      mode = next;
      scene.dataset.mode = mode;
      state.textContent = mode === 'running' ? 'running' : mode === 'frozen' ? 'saved as snapshot' : 'restored, still counting';
    }
    if (active && mode !== 'frozen' && !reduced) value += 913 + Math.floor(Math.random() * 120);
    count.textContent = (mode === 'frozen' ? frozen : value).toLocaleString('en-US');
  };
}

function initStory(): void {
  const steps = Array.from(document.querySelectorAll<HTMLElement>('.d-step'));
  const scenes = Array.from(document.querySelectorAll<HTMLElement>('.d-scene'));
  const chapters = $('#chapters');
  const stageTitle = $('#stage-title');
  const stageIcon = $('#stage-icon');
  const stageCount = $('#stage-count');
  const sbChapter = $('#sb-chapter');
  const total = $('#dl-total');
  const last = steps.length - 1;

  const rows = steps.map((s, i) => {
    const row = document.createElement('div');
    row.className = 'tree-row';
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    const ic = document.createElement('span');
    ic.className = 'tree-icon';
    ic.append(icon(s.dataset.icon as IconName, 15));
    const label = document.createElement('span');
    label.className = 'tree-label';
    label.textContent = s.dataset.title || '';
    const num = document.createElement('span');
    num.className = 'd-chnum';
    num.textContent = String(i).padStart(2, '0');
    row.append(ic, label, num);
    const go = () => scrollToStep(i);
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
    chapters.append(row);
    return row;
  });

  const scrollToStep = (i: number) => {
    const s = steps[clamp(i, 0, last)];
    const r = s.getBoundingClientRect();
    const target = window.scrollY + r.top + r.height / 2 - window.innerHeight * 0.5;
    window.scrollTo({ top: i === 0 ? 0 : target, behavior: reduced ? 'auto' : 'smooth' });
  };

  const jit = buildJit();
  const boot = buildBootLog();
  const snap = buildSnapshot();
  buildChunks();

  let active = -1;
  let ticking = false;
  const ps = new Array(steps.length).fill(0);

  const measure = () => {
    ticking = false;
    const vh = window.innerHeight;
    let idx = 0;
    steps.forEach((s, i) => {
      const r = s.getBoundingClientRect();
      ps[i] = clamp((vh * 0.62 - r.top) / r.height);
      if (r.top < vh * 0.55) idx = i;
    });
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) idx = last;
    if (idx !== active) {
      active = idx;
      scenes.forEach((sc, i) => sc.classList.toggle('on', i === idx));
      steps.forEach((s, i) => s.classList.toggle('active', i === idx));
      rows.forEach((r, i) => {
        r.classList.toggle('selected', i === idx);
        r.classList.toggle('read', i < idx);
      });
      const step = steps[idx];
      stageTitle.textContent = step.dataset.title || '';
      stageIcon.replaceChildren(icon(step.dataset.icon as IconName, 15));
      const n = `${String(idx).padStart(2, '0')} / ${String(last).padStart(2, '0')}`;
      stageCount.textContent = n;
      sbChapter.textContent = `${step.dataset.title} · ${n}`;
    }
    scenes.forEach((sc, i) => sc.style.setProperty('--p', ps[i].toFixed(3)));
    total.textContent = `${(clamp(ps[1] * 1.35) * 12.1).toFixed(1)} MB`;
    boot(ps[3]);
  };

  const onScroll = () => {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(measure);
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  document.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      scrollToStep(active + 1);
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      scrollToStep(active - 1);
    }
  });
  measure();

  const loop = () => {
    if (active === 2 && !reduced) jit();
    snap(ps[7], active === 7);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

hydrateIcons();
introTerminal();
initStory();
