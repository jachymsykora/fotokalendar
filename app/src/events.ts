/** Dialogs for special days of a calendar: birthdays, name days, anniversaries… and copying them between calendars. */
import { DAY_H } from '../../src/layout.ts';
import { drawDay, setFontFamily } from '../../src/render.ts';
import { DateField } from './datefield.ts';
import { db } from './db.ts';
import { RENDER_OPTS } from './exporter.ts';
import { BUILTIN, NO_ICON, iconSrc, importIcon, loadIcons, type BuiltinIcon } from './icons.ts';
import type { CalEvent, EventKind, Project } from './model.ts';
import {
  KINDS, NAME_DAYS, dayFor, eventOn, eventText, isLeap, marksFor, newId, pagesFor, parseDate, sameEvent,
} from './model.ts';
import { h, modal, pickFiles, toast } from './ui.ts';

const MONTHS_GEN = ['ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince'];
const DAY_W = 565; // width of a day box in the printed page

export const fmtDayMonth = (iso: string) => `${Number(iso.slice(8, 10))}. ${MONTHS_GEN[Number(iso.slice(5, 7)) - 1]}`;
export const eventCount = (n: number) => `${n} ${n === 1 ? 'událost' : n >= 2 && n <= 4 ? 'události' : 'událostí'}`;

const byDay = (a: CalEvent, b: CalEvent) => a.date.slice(5).localeCompare(b.date.slice(5)) || a.text.localeCompare(b.text, 'cs');

function iconImg(icon: string, cls = 'ev-icon') {
  const src = iconSrc(icon);
  return src ? h('img', { class: cls, src, alt: '' }) : h('span', { class: `${cls} none` });
}

function eventRowInfo(e: CalEvent) {
  const when = e.yearly ? fmtDayMonth(e.date) : `${fmtDayMonth(e.date)} ${e.date.slice(0, 4)}`;
  const notes = [KINDS[e.kind].label, e.yearly ? '' : 'jen jednou', e.age && e.yearly ? `od roku ${e.date.slice(0, 4)}, ukáže ${e.kind === 'birthday' ? 'věk' : 'počet let'}` : '']
    .filter(Boolean).join(' · ');
  return { when, notes };
}

/**
 * Edit the special days of a calendar. Resolves with the new list, or null when cancelled.
 */
export async function eventsDialog(project: Project): Promise<CalEvent[] | null> {
  let list: CalEvent[] = structuredClone(project.events ?? []);
  const original = JSON.stringify([...list].sort(byDay));
  const others = (await db.listProjects()).filter((p) => p.id !== project.id).sort((a, b) => b.updated - a.updated);
  const usedCustom = (ps: Project[]) => [...new Set(ps.flatMap((p) => p.events.map((e) => e.icon)).filter((i) => i.startsWith('data:')))];
  // the user's own pictures: a saved list, so they stay offered after upload until removed on purpose
  let library = await db.getIcons();
  if (!library) {
    library = usedCustom([...others, project]); // first time: the pictures already used in calendars
    await db.putIcons(library);
  }
  await loadIcons([...Object.keys(BUILTIN), ...library, ...usedCustom([project])]);
  const pages = pagesFor(project.start, project.end);
  const calStart = pages[0]?.first ?? parseDate(project.start), calEnd = pages[pages.length - 1]?.last ?? parseDate(project.end);
  const startYear = calStart.getUTCFullYear();

  // ---- list ----------------------------------------------------------------------------------
  const rows = h('div', { class: 'event-list' });
  let editing: CalEvent | null = null;

  function renderList() {
    list.sort(byDay);
    rows.replaceChildren(...(list.length ? list.map((e) => {
      const { when, notes } = eventRowInfo(e);
      return h('div', { class: `event-row${editing?.id === e.id ? ' editing' : ''}`, onclick: () => edit(e), title: 'Kliknutím upravíte' },
        iconImg(e.icon),
        h('span', { class: 'event-date' }, when),
        h('span', { class: 'event-text' }, h('b', { style: e.red ? 'color:#d00' : '' }, e.text || '(bez textu)'), h('small', {}, notes)),
        h('button', { type: 'button', class: 'plain small', onclick: (ev: Event) => { ev.stopPropagation(); edit(e); } }, 'Upravit'),
        h('button', { type: 'button', class: 'icon', title: 'Smazat', onclick: (ev: Event) => {
          ev.stopPropagation();
          list = list.filter((x) => x !== e);
          if (editing === e) resetForm();
          renderList();
        } }, '✕'),
      );
    }) : [h('p', { class: 'hint' }, 'Zatím žádné. Přidejte je níže, nebo je převezměte z jiného kalendáře.')]));
  }

  // ---- form ----------------------------------------------------------------------------------
  let kind: EventKind = 'birthday';
  let icon = KINDS.birthday.icon as string;
  let autoDate = true; // the date was not typed by hand for this event (a name day may fill it in)
  const formTitle = h('h3', {}, 'Nová událost');
  const kindButtons = h('div', { class: 'kind-buttons' });
  const text = h('input', { type: 'text', class: 'text-input', list: '' });
  const date = new DateField();
  const dateLabel = h('span', {});
  const dateHint = h('div', { class: 'hint' });
  const yearly = h('input', { type: 'checkbox', checked: true });
  const age = h('input', { type: 'checkbox', checked: true });
  const ageLabel = h('label', { class: 'check' }, age, h('span', {}));
  const red = h('input', { type: 'checkbox' });
  const iconGrid = h('div', { class: 'icon-grid' });
  const preview = h('canvas', { class: 'event-preview' });
  const previewNote = h('div', { class: 'hint' });
  const err = h('div', { class: 'form-error' });
  const commitBtn = h('button', { type: 'button', class: 'primary', onclick: () => commit() }, 'Přidat');
  const cancelEdit = h('button', { type: 'button', class: 'plain', onclick: () => resetForm() }, 'Zrušit úpravu');
  const nameList = h('datalist', { id: 'namedays' }, ...[...NAME_DAYS.keys()].sort((a, b) => a.localeCompare(b, 'cs')).map((n) => h('option', { value: n })));

  function renderKinds() {
    kindButtons.replaceChildren(...(Object.keys(KINDS) as EventKind[]).map((k) =>
      h('button', { type: 'button', class: `kind${k === kind ? ' selected' : ''}`, onclick: () => setKind(k) }, iconImg(KINDS[k].icon, 'kind-icon'), KINDS[k].label)));
  }

  function setKind(k: EventKind, fromUser = true) {
    if (fromUser && icon === KINDS[kind].icon) icon = KINDS[k].icon;
    if (fromUser && k === 'nameday' && !editing) autoDate = true;
    if (fromUser && !editing) age.checked = KINDS[k].age;
    kind = k;
    text.placeholder = KINDS[k].placeholder;
    text.setAttribute('list', k === 'nameday' ? 'namedays' : '');
    dateLabel.textContent = KINDS[k].dateLabel;
    (ageLabel.lastChild as HTMLElement).textContent = k === 'birthday' ? ' ukázat věk, např. „Babička (70)“' : ' ukázat počet let, např. „Svatba (25)“';
    renderKinds();
    renderIcons();
    update();
  }

  function renderIcons() {
    const opt = (id: string, title: string, child: Node) =>
      h('button', { type: 'button', class: `icon-opt${icon === id ? ' selected' : ''}`, title, onclick: () => { icon = id; renderIcons(); update(); } }, child);
    // own picture with a small remove button (asks before removing)
    const own = (id: string) => h('div', { class: 'icon-cell' },
      opt(id, 'Vlastní obrázek', iconImg(id, 'opt-img')),
      h('button', { type: 'button', class: 'icon-del', title: 'Odebrat obrázek z nabídky', 'aria-label': 'Odebrat obrázek z nabídky', onclick: () => removeIcon(id) }, '✕'));
    // a picture of the event being edited that is no longer offered: shown, but not removable here
    const extra = icon.startsWith('data:') && !library!.includes(icon) ? [opt(icon, 'Obrázek této události', iconImg(icon, 'opt-img'))] : [];
    iconGrid.replaceChildren(
      ...(Object.keys(BUILTIN) as BuiltinIcon[]).map((id) => opt(id, BUILTIN[id].label, iconImg(id, 'opt-img'))),
      ...library!.map(own),
      ...extra,
      opt(NO_ICON, 'Bez obrázku', h('span', { class: 'opt-none' }, 'bez obrázku')),
      h('button', { type: 'button', class: 'icon-opt upload', title: 'Nahrát vlastní obrázek (PNG nebo JPG)', onclick: uploadIcon }, '+ vlastní obrázek…'),
    );
  }

  async function uploadIcon() {
    const [file] = await pickFiles('image/png,image/jpeg,image/gif,image/webp,image/svg+xml', false);
    if (!file) return;
    try {
      const data = await importIcon(file);
      if (!library!.includes(data)) {
        library = [...library!, data];
        await db.putIcons(library);
      }
      await loadIcons([data]);
      icon = data;
      renderIcons();
      update();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  /** Remove an own picture from the offer, after confirming. Events that use it keep it. */
  async function removeIcon(id: string) {
    const all = [...others, { ...project, events: list }];
    const n = all.reduce((sum, p) => sum + p.events.filter((e) => e.icon === id).length, 0);
    const where = all.filter((p) => p.events.some((e) => e.icon === id)).map((p) => `„${p.name}“`).join(', ');
    const verb = n >= 2 && n <= 4 ? 'Používají' : 'Používá';
    const body = h('div', { class: 'form confirm-icon' },
      h('img', { src: id, alt: '' }),
      h('p', {}, n
        ? `${verb} ho ${eventCount(n)} (${where}). Ty si ho ponechají – obrázek zmizí jen z nabídky.`
        : 'Obrázek zatím žádná událost nepoužívá.'),
      h('p', { class: 'hint' }, 'Kdykoli ho můžete znovu nahrát.'),
    );
    const v = await modal('Odebrat obrázek z nabídky?', body, [
      { label: 'Zrušit', value: 'cancel' },
      { label: 'Odebrat z nabídky', value: 'ok', kind: 'danger' },
    ]);
    if (v !== 'ok') return;
    library = library!.filter((x) => x !== id);
    await db.putIcons(library);
    if (icon === id && !editing) icon = KINDS[kind].icon;
    renderIcons();
    update();
    toast('Obrázek odebrán z nabídky.');
  }

  /** The event as currently entered in the form (or null without a date). */
  function current(): CalEvent | null {
    if (!date.value) return null;
    return {
      id: editing?.id ?? newId(), kind, date: date.value, yearly: yearly.checked, text: text.value.trim(),
      age: KINDS[kind].age || kind === 'memorial' ? age.checked : false, red: red.checked, icon,
    };
  }

  /** First day in this calendar on which the event shows (for the preview). */
  function occurrence(e: CalEvent): Date | null {
    for (let d = calStart; d <= calEnd; d = new Date(d.getTime() + 864e5)) if (eventOn(e, d)) return d;
    return null;
  }

  function update() {
    ageLabel.style.display = kind === 'nameday' || kind === 'other' ? 'none' : '';
    // name day: date from the calendar
    const md = kind === 'nameday' ? NAME_DAYS.get(text.value.trim()) : undefined;
    if (md && (autoDate || !date.value)) {
      // 29 February: a leap year, otherwise the date would not exist (the year does not matter for yearly events)
      let y = startYear;
      while (md === '02-29' && !isLeap(y)) y++;
      date.value = `${y}-${md}`;
      autoDate = true;
    }
    dateHint.textContent = md ? `${text.value.trim()} má svátek ${fmtDayMonth(`2000-${md}`)} (podle kalendáře).` : '';
    const e = current();
    const ctx = preview.getContext('2d')!;
    const S = 2;
    preview.width = DAY_W * S;
    preview.height = DAY_H * S;
    ctx.setTransform(S, 0, 0, S, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, DAY_W, DAY_H);
    const d = e ? occurrence(e) ?? parseDate(e.date) : calStart;
    const others = list.filter((x) => x.id !== e?.id);
    const day = { ...dayFor(d), marks: marksFor(e ? [...others, e] : others, d) };
    ctx.textBaseline = 'alphabetic';
    setFontFamily(RENDER_OPTS.fontFamily);
    drawDay(ctx, day, 0, 0, DAY_W, 0);
    previewNote.textContent = !e ? 'Náhled: vyberte datum.'
      : occurrence(e) ? `Náhled dne ${d.getUTCDate()}. ${d.getUTCMonth() + 1}. ${d.getUTCFullYear()} – takto vyjde v kalendáři. Vpravo zůstává místo na poznámky.`
      : 'Tento den v kalendáři (v jeho rozsahu dat) není.';
    commitBtn.textContent = editing ? 'Uložit změny' : 'Přidat';
    cancelEdit.style.display = editing ? '' : 'none';
    formTitle.textContent = editing ? `Upravit: ${editing.text || fmtDayMonth(editing.date)}` : 'Nová událost';
  }

  function edit(e: CalEvent) {
    editing = e;
    text.value = e.text;
    date.value = e.date;
    yearly.checked = e.yearly;
    age.checked = e.age;
    red.checked = e.red;
    icon = e.icon;
    autoDate = false;
    err.textContent = '';
    setKind(e.kind, false);
    renderList();
    text.focus();
  }

  function resetForm() {
    editing = null;
    text.value = '';
    date.value = '';
    yearly.checked = true;
    red.checked = false;
    autoDate = true;
    err.textContent = '';
    age.checked = KINDS[kind].age;
    icon = KINDS[kind].icon;
    // keep the kind: several events in a row are often of the same kind
    setKind(kind, false);
    renderList();
  }

  function commit(): boolean {
    const e = current();
    err.textContent = !e ? 'Vyberte datum.' : !e.text && e.icon === NO_ICON ? 'Zadejte text nebo vyberte obrázek.' : '';
    if (!e || err.textContent) return false;
    if (editing) list = list.map((x) => (x.id === editing!.id ? e : x));
    else list.push(e);
    toast(editing ? 'Změny uloženy.' : `Přidáno: ${eventText(e, occurrence(e) ?? parseDate(e.date)) || fmtDayMonth(e.date)}`);
    resetForm();
    text.focus();
    return true;
  }

  text.addEventListener('input', update);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
  date.addEventListener('input', () => { autoDate = false; update(); });
  for (const c of [yearly, age, red]) c.addEventListener('change', update);

  async function copyFrom() {
    const added = await copyEventsDialog(others, list);
    if (!added.length) return;
    list.push(...added);
    await loadIcons(added.map((e) => e.icon));
    renderList();
    renderIcons();
    update();
    toast(`Převzato: ${eventCount(added.length)}`);
  }

  const body = h('div', { class: 'form events-form' },
    h('div', { class: 'events-head' },
      h('p', { class: 'hint' }, `Ukážou se v kalendáři „${project.name}“ s obrázkem a výrazným textem vedle čísla dne. Každý kalendář má vlastní seznam.`),
      h('button', { type: 'button', class: 'plain', disabled: !others.some((p) => p.events.length), onclick: copyFrom,
        title: others.some((p) => p.events.length) ? '' : 'Žádný jiný kalendář zatím nemá narozeniny ani svátky.' }, 'Převzít z jiného kalendáře…'),
    ),
    rows,
    h('div', { class: 'event-editor' },
      formTitle,
      h('div', { class: 'field' }, h('span', {}, 'Druh'), kindButtons),
      h('div', { class: 'field-row' },
        h('label', { class: 'field grow' }, h('span', {}, 'Text v kalendáři'), text, dateHint),
        h('label', { class: 'field' }, dateLabel, date.el),
      ),
      h('div', { class: 'checks' },
        ageLabel,
        h('label', { class: 'check' }, yearly, ' každý rok'),
        h('label', { class: 'check' }, red, ' červený text'),
      ),
      h('div', { class: 'field' }, h('span', {}, 'Obrázek'), iconGrid),
      h('div', { class: 'field' }, h('span', {}, 'Náhled'), preview, previewNote),
      err,
      h('div', { class: 'editor-buttons' }, cancelEdit, commitBtn),
    ),
    nameList,
  );

  renderList();
  setKind('birthday', false);
  const v = await modal('Narozeniny, svátky a výročí', body, [
    { label: 'Zrušit', value: 'cancel' },
    { label: 'Uložit', value: 'ok', kind: 'primary' },
  ], {
    wide: true,
    onOpen: () => text.focus(),
    validate: async (b) => {
      // something typed but not added yet → add it instead of losing it
      if (b === 'ok') return !(text.value.trim() || editing) || commit();
      // Zrušit / Esc: ask before throwing away added or edited events
      const formChanged = editing ? JSON.stringify(current()) !== JSON.stringify(editing) : !!text.value.trim();
      if (JSON.stringify([...list].sort(byDay)) === original && !formChanged) return true;
      const v = await modal('Zahodit změny?', h('p', {}, 'Narozeniny a svátky, které jste teď přidali nebo upravili, se neuloží.'), [
        { label: 'Zpět k úpravám', value: 'cancel', kind: 'primary' },
        { label: 'Zahodit změny', value: 'discard', kind: 'danger' },
      ]);
      return v === 'discard';
    },
  });
  return v === 'ok' ? list.sort(byDay) : null;
}

/** Pick another calendar and copy (some of) its events. Resolves with copies to add (new ids). */
export async function copyEventsDialog(others: Project[], current: CalEvent[]): Promise<CalEvent[]> {
  const sources = others.filter((p) => p.events.length);
  if (!sources.length) {
    toast('Žádný jiný kalendář zatím nemá narozeniny ani svátky.');
    return [];
  }
  await loadIcons(sources.flatMap((p) => p.events.map((e) => e.icon)));
  const select = h('select', { class: 'text-input' },
    ...sources.map((p) => h('option', { value: p.id }, `${p.name} (${eventCount(p.events.length)})`)));
  const items = h('div', { class: 'event-list copy-list' });
  const okLabel = () => `Převzít vybrané (${items.querySelectorAll('input:checked').length})`;
  let okBtn: HTMLButtonElement | null = null;

  function renderItems() {
    const src = sources.find((p) => p.id === select.value)!;
    items.replaceChildren(...src.events.slice().sort(byDay).map((e) => {
      const dup = current.some((c) => sameEvent(c, e));
      const { when, notes } = eventRowInfo(e);
      const cb = h('input', { type: 'checkbox', checked: !dup, disabled: dup });
      (cb as HTMLInputElement & { ev: CalEvent }).ev = e;
      cb.addEventListener('change', () => { if (okBtn) okBtn.textContent = okLabel(); });
      return h('label', { class: `event-row${dup ? ' dup' : ''}` }, cb, iconImg(e.icon),
        h('span', { class: 'event-date' }, when),
        h('span', { class: 'event-text' }, h('b', {}, e.text || '(bez textu)'), h('small', {}, dup ? 'už je v tomto kalendáři' : notes)));
    }));
    if (okBtn) okBtn.textContent = okLabel();
  }
  select.addEventListener('change', renderItems);
  renderItems();

  const allBox = h('div', { class: 'chips' },
    h('button', { type: 'button', class: 'chip', onclick: () => { items.querySelectorAll<HTMLInputElement>('input:not(:disabled)').forEach((c) => (c.checked = true)); okBtn!.textContent = okLabel(); } }, 'vybrat vše'),
    h('button', { type: 'button', class: 'chip', onclick: () => { items.querySelectorAll<HTMLInputElement>('input').forEach((c) => (c.checked = false)); okBtn!.textContent = okLabel(); } }, 'zrušit výběr'),
  );
  const body = h('div', { class: 'form' },
    h('label', { class: 'field' }, h('span', {}, 'Z kalendáře'), select),
    allBox,
    items,
  );
  const v = await modal('Převzít z jiného kalendáře', body, [
    { label: 'Zrušit', value: 'cancel' },
    { label: 'Převzít vybrané', value: 'ok', kind: 'primary' },
  ], {
    wide: true,
    onOpen: (d) => { okBtn = d.querySelector('.modal-buttons button.primary'); okBtn!.textContent = okLabel(); },
  });
  if (v !== 'ok') return [];
  return [...items.querySelectorAll<HTMLInputElement>('input:checked')]
    .map((c) => ({ ...(c as HTMLInputElement & { ev: CalEvent }).ev, id: newId() }));
}

/** Copies of all events of a calendar (for a new calendar). */
export const cloneEvents = (src: Project | undefined) => (src?.events ?? []).map((e) => ({ ...e, id: newId() }));
