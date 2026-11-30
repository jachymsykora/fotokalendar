/**
 * Czech calendar model: ISO weeks, day texts (name days + holidays + movable days), red days.
 * Shared by option B (Node renderer) and option D (browser app). No Node/browser APIs here.
 */
import calendarData from '../data/cz-calendar.json' with { type: 'json' };

export type Segment = string | { text: string; from?: number; until?: number };
export type CalendarData = { days: Record<string, Segment[]> };

export type Day = {
  date: Date; // UTC midnight
  dow: string; // "Pondělí"
  num: number; // day of month
  text: string; // "Karina, Vasil" / "Nový rok ● Den obnovy …"
  red: boolean; // weekend or public holiday
};
export type Week = {
  isoYear: number;
  week: number;
  label: string; // "7. týden"
  monthHeader: string; // "Únor 2026", "Březen/Duben 2027", "Prosinec 2026/Leden 2027"
  days: Day[];
};

const DAY_MS = 864e5;
const NBSP = ' ';
const SEP = ' ● ';

export const DOW = ['Pondělí', 'Úterý', 'Středa', 'Čtvrtek', 'Pátek', 'Sobota', 'Neděle'];
export const MONTHS = [
  'Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen',
  'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec',
];

// Public holidays (law 245/2000 Sb.: státní svátky + ostatní svátky) on fixed dates → red.
// Velký pátek and Velikonoční pondělí are added from the Easter computation.
const FIXED_PUBLIC_HOLIDAYS = new Set([
  '01-01', '05-01', '05-08', '07-05', '07-06', '09-28', '10-28', '11-17', '12-24', '12-25', '12-26',
]);

// ---- date helpers (all UTC) -------------------------------------------------------
export const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS);
const isoDow = (d: Date) => (d.getUTCDay() + 6) % 7; // 0 = Monday
const mmdd = (d: Date) =>
  `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const sameDay = (a: Date, b: Date) => a.getTime() === b.getTime();

/** Monday of ISO week `week` of ISO year `isoYear`. */
export function isoWeekMonday(isoYear: number, week: number): Date {
  const jan4 = utc(isoYear, 1, 4);
  return addDays(jan4, -isoDow(jan4) + (week - 1) * 7);
}
/** ISO year and week of a date. */
export function isoWeekOf(date: Date): { isoYear: number; week: number } {
  const thursday = addDays(date, 3 - isoDow(date));
  const isoYear = thursday.getUTCFullYear();
  return { isoYear, week: 1 + Math.floor((thursday.getTime() - isoWeekMonday(isoYear, 1).getTime()) / (7 * DAY_MS)) };
}

/** Easter Sunday (Gregorian), anonymous Gregorian algorithm (Meeus/Jones/Butcher). */
export function easterSunday(year: number): Date {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}
/** Last Sunday of a month (EU daylight saving changes: March and October). */
function lastSunday(year: number, month: number): Date {
  const last = utc(year, month + 1, 0);
  return addDays(last, -((last.getUTCDay() + 7) % 7));
}

/** Movable texts of a date, in the order the calendar shows them (Easter first, then DST). */
function movableSegments(date: Date): { texts: string[]; publicHoliday: boolean } {
  const y = date.getUTCFullYear();
  const easter = easterSunday(y);
  const texts: string[] = [];
  let publicHoliday = false;
  if (sameDay(date, addDays(easter, -2))) { texts.push(`Velký${NBSP}pátek`); publicHoliday = true; }
  if (sameDay(date, easter)) texts.push(`Velikonoční${NBSP}neděle`);
  if (sameDay(date, addDays(easter, 1))) { texts.push(`Velikonoční${NBSP}pondělí`); publicHoliday = true; }
  if (sameDay(date, lastSunday(y, 3))) texts.push(`Ve${NBSP}2h začíná letní čas ►3h`);
  if (sameDay(date, lastSunday(y, 10))) texts.push(`Ve${NBSP}3h končí letní čas ►2h`);
  return { texts, publicHoliday };
}

export function makeCalendar(data: CalendarData = calendarData as CalendarData) {
  function fixedSegments(date: Date): string[] {
    const y = date.getUTCFullYear();
    return (data.days[mmdd(date)] ?? [])
      .filter((s) => typeof s === 'string' || ((s.from ?? -Infinity) <= y && y <= (s.until ?? Infinity)))
      .map((s) => (typeof s === 'string' ? s : s.text));
  }

  function day(date: Date): Day {
    const movable = movableSegments(date);
    const dow = isoDow(date);
    return {
      date,
      dow: DOW[dow],
      num: date.getUTCDate(),
      text: [...fixedSegments(date), ...movable.texts].join(SEP),
      red: dow >= 5 || FIXED_PUBLIC_HOLIDAYS.has(mmdd(date)) || movable.publicHoliday,
    };
  }

  function week(isoYear: number, weekNo: number): Week {
    const monday = isoWeekMonday(isoYear, weekNo);
    const days = Array.from({ length: 7 }, (_, i) => day(addDays(monday, i)));
    const first = days[0].date, last = days[6].date;
    const [m1, y1, m2, y2] = [first.getUTCMonth(), first.getUTCFullYear(), last.getUTCMonth(), last.getUTCFullYear()];
    const monthHeader =
      y1 !== y2 ? `${MONTHS[m1]} ${y1}/${MONTHS[m2]} ${y2}`
      : m1 !== m2 ? `${MONTHS[m1]}/${MONTHS[m2]} ${y1}`
      : `${MONTHS[m1]} ${y1}`;
    return { isoYear, week: weekNo, label: `${weekNo}. týden`, monthHeader, days };
  }

  return { day, week };
}
