/** The spread sets dad chooses from (shared by options B and D). */
import { addDays, isoWeekMonday, isoWeekOf, utc } from './calendar.ts';

export type SpreadDef = {
  left: { isoYear: number; week: number };
  right: { isoYear: number; week: number };
  /** file name without extension, e.g. "27_2027_tyden-52-01" */
  name: string;
};

/** Each set runs from its first week until LAST_DAY is covered. */
export const LAST_DAY = utc(2028, 4, 30);

/** Consecutive pairs of ISO weeks starting at (isoYear, week) until `lastDay` is covered. */
export function makeSet(isoYear: number, week: number, lastDay = LAST_DAY): SpreadDef[] {
  const pad = (n: number) => String(n).padStart(2, '0');
  const out: SpreadDef[] = [];
  for (let monday = isoWeekMonday(isoYear, week); monday <= lastDay; monday = addDays(monday, 14)) {
    const left = isoWeekOf(monday);
    const right = isoWeekOf(addDays(monday, 7));
    out.push({ left, right, name: `${pad(out.length + 1)}_${left.isoYear}_tyden-${pad(left.week)}-${pad(right.week)}` });
  }
  return out;
}

export const SETS: Record<string, SpreadDef[]> = {
  'start-w53': makeSet(2026, 53), // 53/2026+1/2027 … 16+17/2028
  'start-w01': makeSet(2027, 1), //  1+2/2027 … 17+18/2028
};
