/** Small DOM helpers: element builder, modal dialogs, toasts. */

type Attrs = Record<string, string | number | boolean | EventListener | undefined | null>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = String(v);
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export type ModalButton = { label: string; value: string; kind?: 'primary' | 'danger' | 'plain' };

/** Czech plural: plural(1, 'strana', 'strany', 'stran') → 'strana'; 2–4 → 'strany'; 0, 5+ → 'stran'. */
export const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n >= 2 && n <= 4 ? few : many;

/**
 * Shows a modal dialog. Resolves with the clicked button's value. Esc counts as the 'cancel' button
 * (or '' when there is none) and goes through `validate` too, so a dialog can ask before discarding work.
 * `validate` may veto a button (return false) – e.g. for an invalid form. While it runs, further clicks
 * are ignored (no double submits).
 */
export function modal(
  title: string, body: Node | string, buttons: ModalButton[],
  opts: { validate?: (value: string) => boolean | Promise<boolean>; wide?: boolean; onOpen?: (d: HTMLDialogElement) => void } = {},
): Promise<string> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: opts.wide ? 'modal wide' : 'modal' });
    const footer = h('div', { class: 'modal-buttons' });
    let pending = false;
    let closing = false; // true only when attempt() closes the dialog
    const attempt = async (value: string) => {
      if (pending) return;
      pending = true;
      try {
        if (opts.validate && !(await opts.validate(value))) return;
        closing = true;
        dlg.close(value);
      } finally {
        pending = false;
      }
    };
    for (const b of buttons)
      footer.append(h('button', { type: 'button', class: b.kind ?? 'plain', onclick: () => attempt(b.value) }, b.label));
    const escValue = buttons.some((b) => b.value === 'cancel') ? 'cancel' : '';
    // Esc: with focus inside the dialog we see the key; otherwise the browser sends 'cancel'. Both go to attempt().
    dlg.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || dlg.querySelector(':popover-open')) return; // an open date popup closes first
      e.preventDefault();
      void attempt(escValue);
    });
    dlg.addEventListener('cancel', (e) => {
      if (!e.cancelable) return; // the browser closes anyway; the 'close' handler below reopens and asks
      e.preventDefault();
      void attempt(escValue);
    });
    dlg.append(h('h2', {}, title), h('div', { class: 'modal-body' }, body), footer);
    dlg.addEventListener('close', () => {
      // The browser may force-close after repeated Esc presses; with a check (validate) the dialog
      // reopens and asks, instead of silently dropping what was entered.
      if (!closing && opts.validate) {
        dlg.showModal();
        void attempt(escValue);
        return;
      }
      resolve(dlg.returnValue);
      dlg.remove();
    });
    document.body.append(dlg);
    dlg.showModal();
    opts.onOpen?.(dlg);
  });
}

export async function confirmDialog(title: string, text: string, okLabel: string, danger = false): Promise<boolean> {
  const v = await modal(title, h('p', {}, text), [
    { label: 'Zrušit', value: 'cancel' },
    { label: okLabel, value: 'ok', kind: danger ? 'danger' : 'primary' },
  ]);
  return v === 'ok';
}

export async function promptDialog(title: string, label: string, value: string, check?: (v: string) => string | null): Promise<string | null> {
  const input = h('input', { type: 'text', value, class: 'text-input' });
  const err = h('div', { class: 'form-error' });
  const v = await modal(title, h('label', { class: 'field' }, h('span', {}, label), input, err), [
    { label: 'Zrušit', value: 'cancel' },
    { label: 'Uložit', value: 'ok', kind: 'primary' },
  ], {
    validate: (b) => {
      if (b !== 'ok') return true;
      const msg = input.value.trim() ? (check?.(input.value.trim()) ?? null) : 'Zadejte název.';
      err.textContent = msg ?? '';
      return !msg;
    },
    onOpen: () => {
      input.focus();
      input.select();
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') (input.closest('dialog')!.querySelector('button.primary') as HTMLButtonElement).click();
      });
    },
  });
  return v === 'ok' ? input.value.trim() : null;
}

let toastBox: HTMLElement | null = null;
export function toast(text: string, kind: 'info' | 'error' = 'info', ms = 4000, action?: { label: string; run: () => void }) {
  toastBox ??= document.body.appendChild(h('div', { class: 'toasts' }));
  const t = h('div', { class: `toast ${kind}` }, text);
  if (action)
    t.append(h('button', { type: 'button', class: 'toast-action', onclick: () => { t.remove(); action.run(); } }, action.label));
  while (toastBox.children.length >= 3) toastBox.firstElementChild!.remove(); // keep the screen readable
  toastBox.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? ms * 2 : ms);
}

export function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple });
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

export const byName = (a: File, b: File) => a.name.localeCompare(b.name, 'cs', { numeric: true });
