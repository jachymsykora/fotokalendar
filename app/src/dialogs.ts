/** Dialogs: calendar settings (new / edit), help. Special days: see events.ts. */
import { DOW } from '../../src/calendar.ts';
import { DateField } from './datefield.ts';
import { db } from './db.ts';
import { cloneEvents, eventCount } from './events.ts';
import type { Format, Project } from './model.ts';
import { FORMATS, addMonthsIso, fmtDate, newId, pagesFor, parseDate, remapPages, todayIso } from './model.ts';
import { h, modal, plural } from './ui.ts';


export function formatRadios(name: string, value: Format) {
  return h('div', { class: 'radios' },
    ...(Object.keys(FORMATS) as Format[]).map((f) =>
      h('label', { class: 'radio' },
        h('input', { type: 'radio', name, value: f, checked: f === value }),
        h('b', {}, FORMATS[f].label), ` – ${FORMATS[f].note}`)),
  );
}

/**
 * New calendar (project = undefined) or settings of an existing one.
 * Resolves with the saved project, or null when cancelled.
 */
export async function projectDialog(project?: Project): Promise<Project | null> {
  const all = await db.listProjects();
  const start0 = project?.start ?? todayIso();
  const name = h('input', { type: 'text', class: 'text-input', value: project?.name ?? '', placeholder: 'např. Babička 2027' });
  const start = new DateField(start0);
  const end = new DateField(project?.end ?? addMonthsIso(start0, 12));
  const startNote = h('div', { class: 'hint' });
  const summary = h('div', { class: 'summary' });
  const warn = h('div', { class: 'form-warning' });
  const err = h('div', { class: 'form-error' });
  // new calendar: take the birthdays & co. of another calendar (by default the last edited one that has some)
  const withEvents = all.filter((p) => p.events.length).sort((a, b) => b.updated - a.updated);
  const eventsFrom = h('select', { class: 'text-input' },
    h('option', { value: '' }, 'žádné – zadám je později'),
    ...withEvents.map((p, i) => h('option', { value: p.id, selected: i === 0 }, `převzít z kalendáře „${p.name}“ (${eventCount(p.events.length)})`)));
  const chips = h('div', { class: 'chips' },
    'Délka: ',
    ...[12, 13, 16].map((m) =>
      h('button', { type: 'button', class: 'chip', onclick: () => { if (start.value) { end.value = addMonthsIso(start.value, m); update(); } } }, `${m} měsíců`)),
  );

  function update() {
    const pages = pagesFor(start.value, end.value);
    if (start.value) {
      const s = parseDate(start.value);
      const first = pages[0]?.first;
      startNote.textContent = first
        ? `Vybrali jste ${DOW[(s.getUTCDay() + 6) % 7].toLowerCase()} ${fmtDate(s)}. Kalendář začne pondělím ${fmtDate(first)} (${pages[0].left.week}. týden).`
        : '';
    }
    if (!pages.length) {
      summary.textContent = !start.value || !end.value ? 'Zadejte datum ve tvaru dd. mm. rrrr (nebo ho vyberte v kalendáři 📅).' : 'Konec musí být po začátku.';
      warn.textContent = '';
      return;
    }
    const last = pages[pages.length - 1];
    summary.replaceChildren(
      h('b', {}, `${pages.length} ${plural(pages.length, 'strana', 'strany', 'stran')}`),
      ` (${pages.length * 2} ${plural(pages.length * 2, 'týden', 'týdny', 'týdnů')}): ${fmtDate(pages[0].first)} – ${fmtDate(last.last)}`,
    );
    warn.textContent = '';
    if (project) {
      const { dropped } = remapPages(project.pages, pages);
      if (dropped.length)
        warn.textContent = dropped.length === 1
          ? '1 fotka se vrátí do zásobníku, protože její týden v kalendáři už nebude.'
          : `${dropped.length} ${plural(dropped.length, 'fotka se vrátí', 'fotky se vrátí', 'fotek se vrátí')} do zásobníku, protože jejich týdny v kalendáři už nebudou.`;
    }
    if (pages.length > 60) warn.textContent += ' Kalendář je hodně dlouhý – zkontrolujte datum konce.';
  }
  start.addEventListener('input', update);
  end.addEventListener('input', update);
  update();

  const body = h('div', { class: 'form' },
    h('label', { class: 'field' }, h('span', {}, 'Název kalendáře'), name),
    h('div', { class: 'field-row' },
      h('label', { class: 'field' }, h('span', {}, 'Od (začátek)'), start.el),
      h('label', { class: 'field' }, h('span', {}, 'Do (konec)'), end.el),
    ),
    chips,
    startNote,
    summary,
    warn,
    h('div', { class: 'field' }, h('span', {}, 'Formát obrázků pro tisk'), formatRadios('format', project?.format ?? 'gif')),
    !project && withEvents.length ? h('label', { class: 'field' }, h('span', {}, 'Narozeniny, svátky a výročí'), eventsFrom) : null,
    err,
  );

  let result: Project | null = null;
  const v = await modal(project ? 'Nastavení kalendáře' : 'Nový kalendář', body, [
    { label: 'Zrušit', value: 'cancel' },
    { label: project ? 'Uložit' : 'Vytvořit', value: 'ok', kind: 'primary' },
  ], {
    onOpen: () => name.focus(),
    validate: async (b) => {
      if (b !== 'ok') return true;
      const n = name.value.trim();
      const pages = pagesFor(start.value, end.value);
      const fmt = (body.querySelector('input[name=format]:checked') as HTMLInputElement).value as Format;
      const clash = all.some((p) => p.id !== project?.id && p.name.toLocaleLowerCase('cs') === n.toLocaleLowerCase('cs'));
      err.textContent = !n ? 'Zadejte název kalendáře.'
        : clash ? 'Kalendář s tímto názvem už existuje. Zvolte jiný název.'
        : !pages.length ? 'Zkontrolujte data začátku a konce.' : '';
      if (err.textContent) return false;
      const base: Project = project ?? {
        id: newId(), name: n, created: Date.now(), updated: Date.now(), start: '', end: '',
        format: fmt, events: cloneEvents(withEvents.find((p) => p.id === eventsFrom.value)), pages: {}, photos: [],
      };
      result = {
        ...base, name: n, start: start.value, end: end.value, format: fmt,
        pages: remapPages(base.pages, pages).pages, updated: Date.now(),
      };
      await db.putProject(result);
      return true;
    },
  });
  return v === 'ok' ? result : null;
}

export function helpDialog() {
  const li = (...c: (string | Node)[]) => h('li', {}, ...c);
  return modal('Jak na to', h('div', { class: 'help' },
    h('h3', {}, 'Kalendáře'),
    h('ul', {},
      li('Každý kalendář má svůj název, začátek a konec. Na úvodní stránce je seznam všech kalendářů – kliknutím ho otevřete.'),
      li('Práce se ukládá sama, průběžně. Můžete zavřít prohlížeč a pokračovat později.'),
      li('Vše je uložené jen v tomto prohlížeči na tomto počítači. Proto občas klikněte na ', h('b', {}, 'Zálohovat vše'), ' – všechny kalendáře i s fotkami se uloží do jednoho souboru (nejlépe do složky na flash disku nebo ve OneDrivu). Ze zálohy je obnovíte i na jiném počítači.'),
      li('U každého kalendáře je vidět datum poslední zálohy. Když jsou v kalendářích změny, které nejsou v záloze, úvodní stránka na to upozorní.'),
      li('Kalendář jde upravovat vždy jen v jedné kartě prohlížeče, aby se práce nepřepisovala.'),
      li('Tlačítko ', h('b', {}, 'Kopie'), ' na úvodní stránce vytvoří kopii celého kalendáře (fotky i nastavení).'),
    ),
    h('h3', {}, 'Narozeniny, svátky a výročí'),
    h('ul', {},
      li('Tlačítko ', h('b', {}, 'Narozeniny a svátky'), ' v kalendáři: u dne se ukáže obrázek (dort, květina…) a výrazný text, např. „Babička (70)“. Vpravo v políčku dne zůstane místo na poznámky.'),
      li('Obrázek i text si můžete zvolit sami, i vlastní obrázek (PNG nebo JPG).'),
      li('U svátku stačí napsat jméno – datum se doplní podle kalendáře.'),
      li('Každý kalendář má svůj seznam. Do nového kalendáře je převezmete z jiného (při zakládání nebo tlačítkem ', h('b', {}, 'Převzít z jiného kalendáře'), ').'),
    ),
    h('h3', {}, 'Fotky'),
    h('ul', {},
      li('Fotky přetáhněte z počítače do levého sloupce (nebo tlačítkem ', h('b', {}, 'Přidat fotky'), ').'),
      li('Fotku přetáhněte ze sloupce na stránku. Víc fotek puštěných přímo na stránku vyplní ji a další prázdné stránky.'),
      li('Tlačítko ', h('b', {}, 'Doplnit prázdné'), ' rozmístí nepoužité fotky na prázdné stránky po pořadě.'),
      li('Fotku na stránce posunete tažením myší. Velikost změníte posuvníkem nad stránkou, tažením za modrý roh fotky, kolečkem myši (po kliknutí na fotku) nebo tlačítky − a +.'),
      li('Při posouvání a zvětšování je vidět i část fotky mimo rámeček – tak poznáte, co se ořízne.'),
      li('Fotka vždy vyplní celý rámeček. Dvojklik vrátí původní velikost a polohu.'),
      li('Fotku ze stránky odeberete tlačítkem ✕ nebo klávesou Delete. Hned potom ji vrátíte tlačítkem ', h('b', {}, 'Vrátit'), ' ve zprávě dole.'),
      li('Přetažením fotky na stránku, kde už fotka je, se fotky prohodí.'),
    ),
    h('h3', {}, 'Tisk'),
    h('ul', {},
      li(h('b', {}, 'Exportovat'), ' uloží všechny stránky (jako .zip nebo rovnou do složky). Jedna stránka: tlačítko ⬇ u stránky.'),
      li('Velikost obrázků je stejná jako dosud: 1863 × 842 bodů.'),
    ),
  ), [{ label: 'Zavřít', value: 'ok', kind: 'primary' }], { wide: true });
}
