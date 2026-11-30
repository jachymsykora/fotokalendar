/**
 * Collect the day texts from kalendar.beda.cz for whole years, as a TEST REFERENCE for option B
 * (our own data is checked against it day by day). Polite: one page per second, cached on disk.
 *
 * Usage: npx tsx scripts/fetchReference.ts 2025 2030
 * Output: data/reference/beda-YYYY.json
 */
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

const [from, to] = process.argv.slice(2).map(Number);
const isoWeeks = (y: number) => {
  // a year has 53 ISO weeks if Dec 28 is in week 53
  const d = new Date(Date.UTC(y, 11, 28));
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d.getTime() - jan4.getTime()) / 864e5 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
};

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage();
for (let year = from; year <= to; year++) {
  const file = `data/reference/beda-${year}.json`;
  if (existsSync(file)) { console.log(`${file} exists, skipping`); continue; }
  const n = isoWeeks(year);
  const weeks: unknown[] = [];
  for (let week = 1; week <= n; week += 2) {
    await page.goto(`https://kalendar.beda.cz/dvoutydenni?wyear=${year}&week=${week}&s=1`);
    const got = (await page.evaluate(`[...document.querySelectorAll('#week1, #week2')].map(w => ({
      label: w.querySelector('.captionL').textContent.replace(/\u00a0/g, ' ').trim(),
      monthHeader: w.querySelector('.captionR').textContent.trim(),
      days: [...w.querySelectorAll('.normal, .holiday')].map(d => ({
        dow: d.querySelector('.dow_s').textContent.trim(),
        num: Number(d.querySelector('.num_s').textContent.trim()),
        text: d.querySelector('.text_s').textContent.trim(),
        red: d.classList.contains('holiday'),
      })),
    }))`)) as { label: string }[];
    // keep only weeks of this ISO year (the right block of the last page may be next year's week 1)
    for (const w of got) {
      const wn = parseInt(w.label);
      if (weeks.length === 0 || wn === (weeks.length + 1)) weeks.push({ year, week: wn, ...w });
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (weeks.length !== n) throw new Error(`${year}: expected ${n} weeks, got ${weeks.length}`);
  await writeFile(file, JSON.stringify(weeks, null, 1));
  console.log(`${file}: ${weeks.length} weeks`);
}
await browser.close();
