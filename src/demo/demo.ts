import './demo.css';

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

const TITLES = ['Download', 'Recompile', 'Boot', 'Serial', 'Transfer', 'Persist', 'Snapshot', 'Network'];

const heroLines: { cmd: string; out: string[] }[] = [
  { cmd: 'uname -sr', out: ['Linux 6.8.12'] },
  { cmd: `lua -e 'print(("void"):rep(3))'`, out: ['voidvoidvoid'] },
  { cmd: 'ls', out: ['<d>src</d>  hello.lua  notes.md'] },
  { cmd: 'free -m | head -2', out: ['       total   used   free', 'Mem:     123      9    105'] },
  { cmd: 'echo "no servers were harmed"', out: ['no servers were harmed'] },
];

function heroTerminal(): void {
  const el = $('#hero-term');
  const banner = '<div class="ht-banner"><span class="ht-dot"></span>sandbox <span class="dim">· Linux 6.8 · 128 MB · booted in 4.6s</span></div>';
  const prompt = '<span class="ht-p">workspace%</span> ';
  let html = banner;
  const render = (extra = '') => {
    el.innerHTML = `${html}${extra}<span class="ht-cur"></span>`;
    el.scrollTop = el.scrollHeight;
  };
  if (reduced) {
    for (const l of heroLines) html += `<div>${prompt}${escape(l.cmd)}</div>${l.out.map((o) => `<div class="ht-o">${o}</div>`).join('')}`;
    render(`<div>${prompt}</div>`);
    return;
  }
  let li = 0;
  let ci = 0;
  const step = () => {
    if (li >= heroLines.length) {
      setTimeout(() => {
        html = banner;
        li = 0;
        ci = 0;
        render(prompt);
        setTimeout(step, 700);
      }, 3200);
      return;
    }
    const line = heroLines[li];
    if (ci <= line.cmd.length) {
      render(`<div>${prompt}${escape(line.cmd.slice(0, ci))}`);
      ci++;
      setTimeout(step, 38 + Math.random() * 60);
      return;
    }
    html += `<div>${prompt}${escape(line.cmd)}</div>${line.out.map((o) => `<div class="ht-o">${o}</div>`).join('')}`;
    li++;
    ci = 0;
    render(`<div>${prompt}`);
    setTimeout(step, 650);
  };
  render(prompt);
  setTimeout(step, 900);
}

function escape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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
  x.innerHTML = X86.map(([b, m]) => `<div class="jl"><span class="hex">${b}</span><span>${m}</span></div>`).join('');
  w.innerHTML = WASM.map((l) => `<div class="jl"><span>${escape(l)}</span></div>`).join('');
  const xr = Array.from(x.children) as HTMLElement[];
  const wr = Array.from(w.children) as HTMLElement[];
  const ips = $('#ips');
  let k = 0;
  let count = 0;
  let last = performance.now();
  return () => {
    const now = performance.now();
    if (now - last > 260) {
      last = now;
      const line = 4 + (k % 4);
      k++;
      xr.forEach((r, i) => r.classList.toggle('hot', i === line));
      xr.forEach((r, i) => r.classList.toggle('loop', i >= 4 && i <= 7));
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
  ['', 'Welcome to Buildroot'],
  ['', '<p>~%</p> mount -t tmpfs tmpfs /workspace'],
];

function buildBootLog(): (p: number) => void {
  const el = $('#bootlog');
  el.innerHTML = BOOT.map(([t, m]) => `<div class="bl">${t ? `<span class="ts">[${t}]</span> ` : ''}${m.startsWith('<p>') ? m.replace('<p>', '<span class="ht-p">').replace('</p>', '</span>') : escape(m)}</div>`).join('');
  const rows = Array.from(el.children) as HTMLElement[];
  return (p) => {
    const n = Math.floor(clamp(p * 1.25) * (rows.length + 0.5));
    rows.forEach((r, i) => r.classList.toggle('on', i < n));
  };
}

function buildChunks(): void {
  const el = $('#chunks');
  const parts = ['aGVsbG8sIHZv', 'aWQKbG9jYWwg', 'ZnVuY3Rpb24g', 'Z3JlZXQobmFt', 'ZSkKcmV0dXJu', 'ICJoZWxsbywg', 'Ii4uIG5hbWUK'];
  const row = parts.map((c) => `<span>${c}</span>`).join('');
  el.innerHTML = row + row;
}

function buildSnapshot(): (p: number, active: boolean) => void {
  const count = $('#snap-count');
  const state = $('#snap-state');
  const scene = document.querySelector('.scene[data-scene="6"]') as HTMLElement;
  let value = 184213;
  let frozen = 0;
  let mode = 'running';
  return (p, active) => {
    const next = p < 0.34 ? 'running' : p < 0.68 ? 'frozen' : 'restored';
    if (next !== mode) {
      if (next === 'frozen') {
        frozen = value;
        scene.classList.remove('flash');
        void scene.offsetWidth;
        scene.classList.add('flash');
      }
      if (next === 'restored') value = frozen;
      mode = next;
    }
    scene.dataset.mode = mode;
    state.textContent = mode === 'running' ? 'running' : mode === 'frozen' ? 'saved to snapshot' : 'restored, still counting';
    if (active && mode !== 'frozen') value += 913 + Math.floor(Math.random() * 120);
    count.textContent = (mode === 'frozen' ? frozen : value).toLocaleString('en-US');
  };
}

function initStory(): void {
  const steps = Array.from(document.querySelectorAll<HTMLElement>('.step'));
  const scenes = Array.from(document.querySelectorAll<HTMLElement>('.scene'));
  const stage = $('#stage');
  const num = $('#stage-num');
  const title = $('#stage-title');
  const dots = $('#stage-dots');
  dots.innerHTML = TITLES.map(() => '<i></i>').join('');
  const dotEls = Array.from(dots.children) as HTMLElement[];
  const progress = $('#progress');
  const heroWin = $('#hero-window');
  const total = $('#dl-total');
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
    const doc = document.documentElement;
    progress.style.transform = `scaleX(${clamp(window.scrollY / (doc.scrollHeight - vh))})`;
    const hs = clamp(window.scrollY / (vh * 0.9));
    heroWin.style.setProperty('--hs', hs.toFixed(3));
    let idx = 0;
    steps.forEach((s, i) => {
      const r = s.getBoundingClientRect();
      ps[i] = clamp((vh * 0.62 - r.top) / r.height);
      if (r.top < vh * 0.6) idx = i;
    });
    if (idx !== active) {
      active = idx;
      stage.dataset.scene = String(idx);
      scenes.forEach((sc, i) => sc.classList.toggle('on', i === idx));
      steps.forEach((s, i) => s.classList.toggle('active', i === idx));
      dotEls.forEach((d, i) => d.classList.toggle('on', i <= idx));
      num.textContent = String(idx + 1).padStart(2, '0');
      title.textContent = TITLES[idx];
    }
    scenes.forEach((sc, i) => sc.style.setProperty('--p', ps[i].toFixed(3)));
    const mb = clamp(ps[0] * 1.35) * 12.1;
    total.textContent = `${mb.toFixed(1)} MB`;
    boot(ps[2]);
  };

  const onScroll = () => {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(measure);
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  measure();

  const loop = () => {
    if (active === 1 && !reduced) jit();
    snap(ps[6], active === 6 && !reduced);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

function revealOnView(): void {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add('seen');
          io.unobserve(e.target);
        }
      }
    },
    { threshold: 0.2 },
  );
  document.querySelectorAll('.cta, .stats').forEach((el) => io.observe(el));
}

heroTerminal();
initStory();
revealOnView();
