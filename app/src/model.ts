/** App data model: named calendar projects, their pages (week pairs), special days (birthdays…). */
import calendarData from '../../data/cz-calendar.json' with { type: 'json' };
import { addDays, isoWeekMonday, isoWeekOf, makeCalendar, utc, type CalendarData, type Week } from '../../src/calendar.ts';
import type { DayMark, RenderWeek } from '../../src/render.ts';
import { makeSet, type SpreadDef } from '../../src/sets.ts';
import { iconImage, type BuiltinIcon } from './icons.ts';

export type Format = 'gif' | 'png' | 'jpeg';
export type Rotation = 0 | 90 | 180 | 270;

/** A photo on a page. zoom/offsets as in src/render.ts (frame px, 0 = centred). */
export type Placement = { photoId: string; zoom: number; offsetX: number; offsetY: number; rotation: Rotation };

export type Project = {
  id: string;
  name: string;
  created: number;
  updated: number;
  start: string; // YYYY-MM-DD, the calendar starts with the ISO week containing it
  end: string; // YYYY-MM-DD, week pairs continue until this day is covered
  format: Format;
  /** birthdays, name days, anniversaries… of this calendar */
  events: CalEvent[];
  /** placements keyed by the page's left week, e.g. "2027-W01" */
  pages: Record<string, Placement>;
  /** all photos of this project, in tray order */
  photos: string[];
  /** when it was last included in a backup (ms); changes after that are not backed up */
  backedUp?: number;
};

export type PhotoRec = {
  id: string; // SHA-256 of the original file, so the same photo is stored once for all projects
  blob: Blob; // JPEG, orientation applied, size limited
  thumb: Blob;
  width: number;
  height: number;
  name: string;
  added: number;
};

/** Old app-wide list of family anniversaries (before events were per calendar); only read for migration. */
export type FamilyEvent = { id: string; date: string /* MM-DD */; text: string; year?: number };

export type EventKind = 'birthday' | 'nameday' | 'anniversary' | 'memorial' | 'other';

/** A special day shown with a picture and bold text next to the day number. */
export type CalEvent = {
  id: string;
  kind: EventKind;
  date: string; // YYYY-MM-DD (for birthdays the real date of birth, so the age can be shown)
  yearly: boolean; // every year on this day (otherwise only on `date`)
  text: string;
  age: boolean; // append the number of years, e.g. "Babička (70)"
  red: boolean; // red text
  icon: string; // a built-in icon id, a data: URL of the user's own picture, or 'none'
};

export const KINDS: Record<EventKind, { label: string; icon: BuiltinIcon; dateLabel: string; age: boolean; placeholder: string }> = {
  birthday: { label: 'Narozeniny', icon: 'cake', dateLabel: 'Datum narození', age: true, placeholder: 'např. Babička' },
  nameday: { label: 'Svátek', icon: 'flower', dateLabel: 'Datum svátku', age: false, placeholder: 'např. Jana' },
  anniversary: { label: 'Výročí', icon: 'rings', dateLabel: 'Datum (např. svatby)', age: true, placeholder: 'např. Svatba Jana a Petr' },
  memorial: { label: 'Památka', icon: 'candle', dateLabel: 'Datum', age: false, placeholder: 'např. Děda' },
  other: { label: 'Jiné', icon: 'star', dateLabel: 'Datum', age: false, placeholder: 'např. Výlet do Tater' },
};

export const FORMATS: Record<Format, { label: string; ext: string; note: string }> = {
  gif: { label: 'GIF', ext: 'gif', note: 'jako dosud; jen 256 barev, fotka může mít jemné zrnění' },
  png: { label: 'PNG', ext: 'png', note: 'nejvyšší kvalita, větší soubory' },
  jpeg: { label: 'JPEG', ext: 'jpg', note: 'velmi dobrá kvalita, malé soubory' },
};

// ---- dates ----------------------------------------------------------------------
export const parseDate = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return utc(y, m, d);
};
export const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);
export const fmtDate = (d: Date) => `${d.getUTCDate()}. ${d.getUTCMonth() + 1}. ${d.getUTCFullYear()}`;
export const todayIso = () => {
  const n = new Date();
  return toIsoDate(utc(n.getFullYear(), n.getMonth() + 1, n.getDate()));
};
/** Same day `months` later, minus one day (e.g. 15. 3. 2027 + 12 → 14. 3. 2028). */
export function addMonthsIso(iso: string, months: number): string {
  const d = parseDate(iso);
  const t = utc(d.getUTCFullYear(), d.getUTCMonth() + 1 + months, d.getUTCDate());
  return toIsoDate(addDays(t, -1));
}

// ---- pages ----------------------------------------------------------------------
export type Page = SpreadDef & { key: string; index: number; first: Date; last: Date };

export const weekKey = (w: { isoYear: number; week: number }) => `${w.isoYear}-W${String(w.week).padStart(2, '0')}`;

export function pagesFor(start: string, end: string): Page[] {
  if (!start || !end) return [];
  const s = parseDate(start), e = parseDate(end);
  if (!(e >= s)) return [];
  const w = isoWeekOf(s);
  return makeSet(w.isoYear, w.week, e).map((d, index) => {
    const first = isoWeekMonday(d.left.isoYear, d.left.week);
    return { ...d, key: weekKey(d.left), index, first, last: addDays(first, 13) };
  });
}

export function pageTitle(p: Page) {
  return `${p.left.week}. a ${p.right.week}. týden · ${fmtDate(p.first)} – ${fmtDate(p.last)}`;
}

/**
 * After the date range changed: move each photo to the new page that contains the first week of its old
 * page, so photos stay with their season. Photos whose weeks are no longer in the calendar are returned.
 */
export function remapPages(pages: Record<string, Placement>, newPages: Page[]) {
  const out: Record<string, Placement> = {};
  const dropped: Placement[] = [];
  for (const [key, pl] of Object.entries(pages)) {
    const [y, w] = key.split('-W').map(Number);
    const monday = isoWeekMonday(y, w);
    const np = newPages.find((p) => monday >= p.first && monday <= p.last);
    if (np && !out[np.key]) out[np.key] = pl;
    else dropped.push(pl);
  }
  return { pages: out, dropped };
}

// ---- special days ------------------------------------------------------------------------
const cal = makeCalendar();
const mmdd = (d: Date) => toIsoDate(d).slice(5);
export const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Does the event fall on this day? (Born on 29 February → shown on 28 February in other years.) */
export function eventOn(e: CalEvent, d: Date): boolean {
  if (!e.yearly) return e.date === toIsoDate(d);
  const md = e.date.slice(5);
  // a name day on 29 February exists only in leap years (like in the printed calendar)
  if (md === '02-29' && e.kind === 'nameday' && !isLeap(d.getUTCFullYear())) return false;
  const want = md === '02-29' && !isLeap(d.getUTCFullYear()) ? '02-28' : md;
  return want === mmdd(d);
}

/** Text as printed: "Babička (70)". */
export function eventText(e: CalEvent, d: Date): string {
  const years = d.getUTCFullYear() - Number(e.date.slice(0, 4));
  return e.age && e.yearly && years > 0 ? `${e.text} (${years})`.trim() : e.text;
}

export function marksFor(events: CalEvent[], d: Date): DayMark[] {
  return events.filter((e) => eventOn(e, d)).map((e) => {
    const img = iconImage(e.icon);
    return { text: eventText(e, d), red: e.red, image: img?.image, imageW: img?.w, imageH: img?.h };
  });
}

function withEvents(week: Week, events: CalEvent[]): RenderWeek {
  if (!events.length) return week;
  return { ...week, days: week.days.map((d) => ({ ...d, marks: marksFor(events, d.date) })) };
}

/** The two weeks of a page with the calendar's special days (their pictures must be loaded, see loadIcons). */
export function weeksFor(page: Page, events: CalEvent[]): [RenderWeek, RenderWeek] {
  return [
    withEvents(cal.week(page.left.isoYear, page.left.week), events),
    withEvents(cal.week(page.right.isoYear, page.right.week), events),
  ];
}

/** A single day (for previews in the events dialog). */
export const dayFor = (d: Date) => cal.day(d);

/** Name → MM-DD of its name day, from the calendar data (single-word segments like "Karina, Vasil"). */
export const NAME_DAYS: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const [md, segs] of Object.entries((calendarData as CalendarData).days))
    for (const seg of segs) {
      const t = typeof seg === 'string' ? seg : seg.text;
      for (const n of t.split(/,\s*/)) if (/^\p{Lu}\p{Ll}+$/u.test(n) && !m.has(n)) m.set(n, md);
    }
  return m;
})();

/** Same event already in a list? (for copying between calendars) */
export const sameEvent = (a: CalEvent, b: CalEvent) =>
  a.date.slice(5) === b.date.slice(5) && a.text.trim().toLocaleLowerCase('cs') === b.text.trim().toLocaleLowerCase('cs');

/** Old family anniversaries → events (migration of older data and backups). */
export function familyToEvents(list: FamilyEvent[]): CalEvent[] {
  return list.map((f) => ({
    id: f.id || newId(), kind: 'birthday', date: `${f.year ?? 2000}-${f.date}`, yearly: true,
    text: f.text, age: !!f.year, red: false, icon: 'cake',
  }));
}

export const newId = () =>
  crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
