/**
 * Option B check: compare our calendar model (src/calendar.ts + data/cz-calendar.json) with the
 * reference texts collected from kalendar.beda.cz, for every day of every reference year.
 *
 * Usage: npx tsx scripts/verifyCalendar.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { makeCalendar } from '../src/calendar.ts';

type RefWeek = {
  year: number; week: number; label: string; monthHeader: string;
  days: { dow: string; num: number; text: string; red: boolean }[];
};

const cal = makeCalendar();
const files = readdirSync('data/reference').filter((f) => /^beda-\d{4}\.json$/.test(f)).sort();
let days = 0, weeks = 0;
const problems: string[] = [];
for (const f of files) {
  const ref: RefWeek[] = JSON.parse(readFileSync(`data/reference/${f}`, 'utf8'));
  for (const rw of ref) {
    const w = cal.week(rw.year, rw.week);
    weeks++;
    const where = `${rw.year}/${rw.week}`;
    if (w.label !== rw.label) problems.push(`${where} label: "${w.label}" vs "${rw.label}"`);
    if (w.monthHeader !== rw.monthHeader) problems.push(`${where} header: "${w.monthHeader}" vs "${rw.monthHeader}"`);
    rw.days.forEach((rd, i) => {
      const d = w.days[i];
      days++;
      const date = d.date.toISOString().slice(0, 10);
      if (d.num !== rd.num || d.dow !== rd.dow) problems.push(`${date} day: ${d.dow} ${d.num} vs ${rd.dow} ${rd.num}`);
      if (d.text !== rd.text) problems.push(`${date} text: "${d.text}" vs "${rd.text}"`);
      if (d.red !== rd.red) problems.push(`${date} red: ${d.red} vs ${rd.red}`);
    });
  }
}
console.log(`checked ${files.length} years, ${weeks} weeks, ${days} days: ${problems.length} differences`);
for (const p of problems) console.log('  ' + p);
process.exitCode = problems.length ? 1 : 0;
