import { h, clear } from './dom';
import { icon } from './icons';
import type { VMSession } from '../vm/session';

const STEPS = [
  { key: 'loading', label: 'Load' },
  { key: 'booting', label: 'Kernel' },
  { key: 'login', label: 'Login' },
  { key: 'init', label: 'Workspace' },
] as const;

export class BootView {
  private el: HTMLElement;
  private name = h('span', { class: 'bs-name' });
  private meta = h('span', { class: 'bs-meta' });
  private secs = h('span', { class: 'bs-secs' });
  private detail = h('div', { class: 'bs-detail' });
  private ticker = h('div', { class: 'bs-ticker' });
  private actions = h('div', { class: 'bs-actions' });
  private segs: { root: HTMLElement; fill: HTMLElement }[] = [];
  private session: VMSession | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: HTMLElement, private hooks: { retry: (s: VMSession) => void; remove: (s: VMSession) => void }) {
    const stepper = h('div', { class: 'bs-steps' });
    for (const st of STEPS) {
      const fill = h('i');
      const root = h('div', { class: 'bs-step' }, h('div', { class: 'bs-bar' }, fill), h('span', { class: 'bs-label' }, st.label));
      this.segs.push({ root, fill });
      stepper.append(root);
    }
    this.el = h(
      'div',
      { class: 'boot-stage', hidden: true },
      h(
        'div',
        { class: 'bs-inner' },
        h('div', { class: 'bs-head' }, h('span', { class: 'bs-led' }), this.name, this.meta),
        h('div', { class: 'bs-timer' }, this.secs, h('span', { class: 'bs-unit' }, 's')),
        stepper,
        this.detail,
        this.ticker,
        this.actions,
      ),
    );
    host.append(this.el);
    setInterval(() => this.tick(), 100);
  }

  show(s: VMSession | null): void {
    this.session = s;
    this.update();
  }

  update(): void {
    const s = this.session;
    const booting = !!s && s.phase !== 'ready';
    if (!booting) {
      if (!this.el.hidden && !this.el.classList.contains('leaving')) {
        this.el.classList.add('leaving');
        this.hideTimer = setTimeout(() => {
          this.el.hidden = true;
          this.el.classList.remove('leaving');
        }, 420);
      }
      return;
    }
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.el.classList.remove('leaving');
    this.el.hidden = false;
    const err = s.phase === 'error';
    this.el.classList.toggle('error', err);
    this.name.textContent = s.name;
    this.meta.textContent = `${s.spec.image.kernel} · ${s.spec.memoryMB} MB${s.fromSnapshot ? ' · snapshot' : ''}`;
    const cur = err ? -1 : STEPS.findIndex((x) => x.key === s.phase);
    this.segs.forEach((seg, i) => {
      const state = err ? (i < this.lastStep ? 'done' : i === this.lastStep ? 'failed' : '') : i < cur ? 'done' : i === cur ? 'now' : '';
      const loadPct = s.phase === 'loading' && i === 0 && s.progress > 0 ? Math.max(0.04, s.progress) : null;
      seg.root.className = `bs-step ${state}${loadPct !== null ? ' measured' : ''}`;
      seg.fill.style.transform = state === 'done' || state === 'failed' ? 'scaleX(1)' : loadPct !== null ? `scaleX(${loadPct})` : state === 'now' ? 'scaleX(0.55)' : 'scaleX(0)';
    });
    if (!err) this.lastStep = Math.max(0, cur);
    const pct = s.phase === 'loading' && s.progress > 0 && s.progress < 1 ? ` · ${Math.round(s.progress * 100)}%` : '';
    this.detail.textContent = err ? s.error || 'Something went wrong' : `${s.detail}${pct}`;
    clear(this.actions);
    if (err) {
      this.actions.append(
        h('button', { class: 'btn primary xs', type: 'button', onclick: () => this.hooks.retry(s) }, icon('restart', 12), 'Retry'),
        h('button', { class: 'btn ghost xs', type: 'button', onclick: () => this.hooks.remove(s) }, 'Remove'),
      );
    }
    this.tick();
  }

  private lastStep = 0;

  private tick(): void {
    const s = this.session;
    if (!s || this.el.hidden || s.phase === 'ready') return;
    if (s.phase !== 'error') this.secs.textContent = ((performance.now() - s.startedAt) / 1000).toFixed(1);
    const line = s.phase === 'init' ? 'mounting /workspace · starting control shell on ttyS1' : s.consoleTail || (s.phase === 'loading' ? 'waiting for the emulator' : 'waiting for serial output');
    if (this.ticker.textContent !== line) this.ticker.textContent = line;
  }
}
