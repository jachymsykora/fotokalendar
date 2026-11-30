/**
 * Czech date field: "dd. mm. rrrr" text + a calendar popup (week starts on Monday, Czech month names).
 * The browser's own <input type="date"> follows the browser language, so it cannot be relied on for Czech.
 * Value: ISO "YYYY-MM-DD" ('' when empty or not a valid date). Typing fires 'input' on the text field;
 * picking a day in the calendar does the same, so callers listen with addEventListener('input', …).
 */
import { MONTHS } from '../../src/calendar.ts';
import { h } from './ui.ts';

const MIN_YEAR = 1900, MAX_YEAR = 2100;
const DOW_SHORT = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** "5.1.1957", "05. 01. 1957", "5 1 1957", "5/1/1957" → "1957-01-05"; '' if not a valid date. */
export function parseCzDate(text: string): string {
  const m = text.trim().match(/^(\d{1,2})\s*[.\/\- ]\s*(\d{1,2})\s*[.\/\- ]\s*(\d{4})\s*\.?$/);
  if (!m) return '';
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < MIN_YEAR || y > MAX_YEAR || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return '';
  return iso(y, mo, d);
}

/** "1957-01-05" → "05. 01. 1957" */
export const formatCzDate = (v: string) => (v ? `${v.slice(8, 10)}. ${v.slice(5, 7)}. ${v.slice(0, 4)}` : '');

let seq = 0;

export class DateField {
  readonly el: HTMLElement;
  readonly input: HTMLInputElement;
  private pop: HTMLElement;
  private shown = { y: 2027, m: 1 }; // month shown in the popup

  constructor(value = '') {
    this.input = h('input', { type: 'text', class: 'date-text', placeholder: 'dd. mm. rrrr', inputmode: 'numeric', autocomplete: 'off' });
    this.pop = h('div', { class: 'datepop', popover: 'auto', id: `datepop-${++seq}` });
    const btn = h('button', { type: 'button', class: 'date-btn', title: 'Vybrat v kalendáři', 'aria-label': 'Vybrat v kalendáři' }, '📅');
    (btn as HTMLButtonElement & { popoverTargetElement: Element | null }).popoverTargetElement = this.pop;
    this.el = h('span', { class: 'datefield' }, this.input, btn, this.pop);
    this.value = value;

    this.input.addEventListener('blur', () => this.tidy());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && e.altKey) { e.preventDefault(); this.pop.showPopover(); }
    });
    this.pop.addEventListener('beforetoggle', (e) => {
      if ((e as ToggleEvent).newState !== 'open') return;
      const t = new Date();
      const v = this.value || iso(t.getFullYear(), t.getMonth() + 1, t.getDate());
      this.shown = { y: Number(v.slice(0, 4)), m: Number(v.slice(5, 7)) };
      this.renderPop();
      this.place();
    });
  }

  get value(): string { return parseCzDate(this.input.value); }
  set value(v: string) {
    this.input.value = formatCzDate(v);
    this.el.classList.remove('invalid');
  }

  addEventListener(type: 'input' | 'change', fn: () => void) { this.input.addEventListener(type, fn); }
  focus() { this.input.focus(); }

  /** After typing: show the date in the standard form, or mark it as invalid. */
  private tidy() {
    const v = this.value;
    if (v) this.input.value = formatCzDate(v);
    this.el.classList.toggle('invalid', !!this.input.value.trim() && !v);
  }

  private pick(v: string) {
    this.value = v;
    this.pop.hidePopover();
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
    this.input.dispatchEvent(new Event('change', { bubbles: true }));
    this.input.focus();
  }

  /** The popup lives in the top layer (escapes scrolling dialogs); put it under the field, or above if no room. */
  private place() {
    const r = this.el.getBoundingClientRect();
    const h0 = 330, w0 = 300;
    const top = r.bottom + 4 + h0 > innerHeight ? Math.max(4, r.top - 4 - h0) : r.bottom + 4;
    this.pop.style.top = `${top}px`;
    this.pop.style.left = `${Math.max(4, Math.min(innerWidth - w0 - 4, r.left))}px`;
  }

  private renderPop() {
    const { y, m } = this.shown;
    const go = (dm: number) => {
      const t = y * 12 + (m - 1) + dm;
      this.shown = { y: Math.floor(t / 12), m: (t % 12) + 1 };
      this.renderPop();
    };
    const month = h('select', { class: 'dp-month', 'aria-label': 'Měsíc' },
      ...MONTHS.map((name, i) => h('option', { value: i + 1, selected: i + 1 === m }, name)));
    month.addEventListener('change', () => { this.shown.m = Number(month.value); this.renderPop(); });
    const year = h('input', { type: 'number', class: 'dp-year', min: MIN_YEAR, max: MAX_YEAR, value: y, 'aria-label': 'Rok' });
    year.addEventListener('change', () => {
      const v = Number(year.value);
      if (v >= MIN_YEAR && v <= MAX_YEAR) { this.shown.y = v; this.renderPop(); }
    });

    const today = new Date();
    const todayIso = iso(today.getFullYear(), today.getMonth() + 1, today.getDate());
    const selected = this.value;
    const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday = 0
    const cells: Node[] = DOW_SHORT.map((d, i) => h('span', { class: `dp-dow${i >= 5 ? ' we' : ''}` }, d));
    for (let i = 0; i < lead; i++) cells.push(h('span', {}));
    for (let d = 1; d <= daysIn(y, m); d++) {
      const v = iso(y, m, d);
      const col = (lead + d - 1) % 7;
      cells.push(h('button', {
        type: 'button', 'data-date': v,
        class: `dp-day${col >= 5 ? ' we' : ''}${v === todayIso ? ' today' : ''}${v === selected ? ' sel' : ''}`,
        onclick: () => this.pick(v),
      }, String(d)));
    }
    this.pop.replaceChildren(
      h('div', { class: 'dp-head' },
        h('button', { type: 'button', class: 'dp-nav', title: 'Předchozí měsíc', onclick: () => go(-1) }, '‹'),
        month, year,
        h('button', { type: 'button', class: 'dp-nav', title: 'Další měsíc', onclick: () => go(1) }, '›'),
      ),
      h('div', { class: 'dp-grid' }, ...cells),
      h('div', { class: 'dp-foot' },
        h('button', { type: 'button', class: 'plain small', onclick: () => this.pick(todayIso) }, 'Dnes'),
      ),
    );
  }
}
