import { h, clear } from './dom';
import { icon, type IconName } from './icons';

export interface ModalAction {
  label: string;
  variant?: 'primary' | 'danger' | 'ghost';
  onClick?: () => boolean | void | Promise<boolean | void>;
  disabled?: boolean;
}

export interface ModalHandle {
  close: () => void;
  root: HTMLElement;
  setBusy: (busy: boolean) => void;
}

let modalStack = 0;

export function openModal(opts: {
  title: string;
  subtitle?: string;
  body: Node;
  actions?: ModalAction[];
  width?: number;
  onClose?: () => void;
  initialFocus?: HTMLElement | null;
}): ModalHandle {
  const prevFocus = document.activeElement as HTMLElement | null;
  const footer = h('div', { class: 'modal-footer' });
  const buttons: HTMLButtonElement[] = [];
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    modalStack--;
    backdrop.classList.add('leaving');
    document.removeEventListener('keydown', onKey, true);
    setTimeout(() => backdrop.remove(), 160);
    opts.onClose?.();
    prevFocus?.focus?.();
  };

  const setBusy = (busy: boolean) => {
    buttons.forEach((b) => (b.disabled = busy || b.dataset.disabled === '1'));
    dialog.classList.toggle('busy', busy);
  };

  for (const a of opts.actions || []) {
    const b = h('button', { class: `btn ${a.variant || 'ghost'}`, type: 'button', disabled: a.disabled }, a.label);
    if (a.disabled) b.dataset.disabled = '1';
    b.addEventListener('click', async () => {
      if (!a.onClick) return close();
      setBusy(true);
      try {
        const keep = await a.onClick();
        if (keep !== true) close();
      } finally {
        if (!closed) setBusy(false);
      }
    });
    buttons.push(b);
    footer.append(b);
  }

  const closeBtn = h('button', { class: 'icon-btn modal-x', type: 'button', 'aria-label': 'Close', onclick: close }, icon('x', 16));
  const dialog = h(
    'div',
    { class: 'modal', role: 'dialog', 'aria-modal': 'true', style: opts.width ? `width:${opts.width}px` : undefined },
    h('div', { class: 'modal-head' }, h('div', null, h('h2', { class: 'modal-title' }, opts.title), opts.subtitle ? h('p', { class: 'modal-sub' }, opts.subtitle) : null), closeBtn),
    h('div', { class: 'modal-body' }, opts.body),
    opts.actions?.length ? footer : null,
  );
  const backdrop = h('div', { class: 'backdrop' }, dialog);
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) close();
  });

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
      const primary = buttons.find((b) => b.classList.contains('primary') || b.classList.contains('danger'));
      if (primary && !primary.disabled) {
        e.preventDefault();
        primary.click();
      }
    } else if (e.key === 'Tab') {
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]),input,select,textarea,[tabindex="0"]'));
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', onKey, true);
  modalStack++;
  document.body.append(backdrop);
  requestAnimationFrame(() => {
    const target = opts.initialFocus || dialog.querySelector<HTMLElement>('input,select,textarea') || buttons.find((b) => b.classList.contains('primary')) || closeBtn;
    target.focus();
    if (target instanceof HTMLInputElement) target.select();
  });
  return { close, root: dialog, setBusy };
}

export function isModalOpen(): boolean {
  return modalStack > 0;
}

export function confirmDialog(opts: { title: string; message: string; confirm?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    openModal({
      title: opts.title,
      body: h('p', { class: 'modal-text' }, opts.message),
      width: 420,
      actions: [
        { label: 'Cancel', variant: 'ghost' },
        {
          label: opts.confirm || 'Confirm',
          variant: opts.danger ? 'danger' : 'primary',
          onClick: () => {
            result = true;
          },
        },
      ],
      onClose: () => resolve(result),
    });
  });
}

export function promptDialog(opts: {
  title: string;
  label?: string;
  value?: string;
  placeholder?: string;
  confirm?: string;
  hint?: string;
  selectBase?: boolean;
  validate?: (v: string) => string | null;
}): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const input = h('input', { class: 'input', value: opts.value || '', placeholder: opts.placeholder, spellcheck: 'false', autocomplete: 'off' });
    const error = h('div', { class: 'field-error' });
    const body = h('label', { class: 'field' }, opts.label ? h('span', { class: 'field-label' }, opts.label) : null, input, opts.hint ? h('span', { class: 'field-hint' }, opts.hint) : null, error);
    input.addEventListener('input', () => (error.textContent = ''));
    const m = openModal({
      title: opts.title,
      body,
      width: 440,
      initialFocus: input,
      actions: [
        { label: 'Cancel', variant: 'ghost' },
        {
          label: opts.confirm || 'Save',
          variant: 'primary',
          onClick: () => {
            const v = input.value.trim();
            const err = opts.validate?.(v) ?? (v ? null : 'Required');
            if (err) {
              error.textContent = err;
              input.focus();
              return true;
            }
            result = v;
          },
        },
      ],
      onClose: () => resolve(result),
    });
    if (opts.selectBase && opts.value) {
      requestAnimationFrame(() => {
        const dot = opts.value!.lastIndexOf('.');
        input.setSelectionRange(0, dot > 0 ? dot : opts.value!.length);
      });
    }
    void m;
  });
}

type ToastKind = 'info' | 'success' | 'error' | 'progress';

export interface ToastHandle {
  update: (message: string, progress?: number) => void;
  done: (message: string, kind?: 'success' | 'error') => void;
  close: () => void;
}

let toastHost: HTMLElement | null = null;

export function toast(message: string, kind: ToastKind = 'info', opts: { duration?: number; action?: { label: string; onClick: () => void }; detail?: string } = {}): ToastHandle {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts', 'aria-live': 'polite' });
    document.body.append(toastHost);
  }
  const iconFor = (k: ToastKind): IconName => (k === 'success' ? 'check' : k === 'error' ? 'alert' : k === 'progress' ? 'loader' : 'info');
  const iconWrap = h('span', { class: `toast-icon ${kind}` }, icon(iconFor(kind), 15, kind === 'progress' ? 'spin' : ''));
  const text = h('div', { class: 'toast-text' }, message);
  const detail = h('div', { class: 'toast-detail' }, opts.detail || '');
  const bar = h('div', { class: 'toast-bar' }, h('i'));
  const el = h(
    'div',
    { class: `toast ${kind}` },
    iconWrap,
    h('div', { class: 'toast-main' }, text, opts.detail ? detail : null, kind === 'progress' ? bar : null),
    opts.action ? h('button', { class: 'toast-action', type: 'button', onclick: () => { opts.action!.onClick(); close(); } }, opts.action.label) : null,
    h('button', { class: 'toast-x', type: 'button', 'aria-label': 'Dismiss', onclick: () => close() }, icon('x', 14)),
  );
  toastHost.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  let timer: ReturnType<typeof setTimeout> | null = null;
  const close = () => {
    if (timer) clearTimeout(timer);
    el.classList.remove('in');
    el.classList.add('out');
    setTimeout(() => el.remove(), 200);
  };
  const arm = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(close, ms);
  };
  if (kind !== 'progress') arm(opts.duration ?? (kind === 'error' ? 7000 : 3500));
  return {
    update(msg, progress) {
      text.textContent = msg;
      if (progress !== undefined) (bar.firstChild as HTMLElement).style.transform = `scaleX(${Math.max(0, Math.min(1, progress))})`;
    },
    done(msg, k = 'success') {
      el.className = `toast ${k} in`;
      clear(iconWrap);
      iconWrap.className = `toast-icon ${k}`;
      iconWrap.append(icon(iconFor(k), 15));
      text.textContent = msg;
      bar.remove();
      arm(k === 'error' ? 7000 : 3000);
    },
    close,
  };
}

export interface MenuItem {
  label: string;
  icon?: IconName;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export function contextMenu(x: number, y: number, items: (MenuItem | 'sep')[]): void {
  document.querySelector('.menu')?.remove();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it === 'sep') {
      menu.append(h('div', { class: 'menu-sep' }));
      continue;
    }
    const b = h(
      'button',
      { class: `menu-item${it.danger ? ' danger' : ''}`, type: 'button', role: 'menuitem', disabled: it.disabled },
      it.icon ? icon(it.icon, 14) : h('span', { class: 'menu-spacer' }),
      h('span', { class: 'menu-label' }, it.label),
      it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null,
    );
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      dismiss();
      it.onClick();
    });
    menu.append(b);
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
  requestAnimationFrame(() => menu.classList.add('in'));
  (menu.querySelector('button:not([disabled])') as HTMLElement | null)?.focus();
  const onKey = (e: KeyboardEvent) => {
    const btns = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') dismiss();
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      btns[(i + 1) % btns.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      btns[(i - 1 + btns.length) % btns.length]?.focus();
    }
  };
  const onDown = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node)) dismiss();
  };
  const dismiss = () => {
    menu.remove();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('blur', dismiss);
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onDown, true);
  window.addEventListener('blur', dismiss);
}
