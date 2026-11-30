/**
 * Option B – draw the spreads from our own calendar data (src/calendar.ts) with the shared
 * Canvas renderer (src/render.ts). No website needed.
 *
 * Usage:
 *   npx tsx scripts/optionB.ts               # all sets (src/sets.ts)
 *   npx tsx scripts/optionB.ts start-w53     # one set
 *   npx tsx scripts/optionB.ts check         # weeks 7+8/2026, the same weeks as the template (+ PNG)
 */
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import { makeCalendar } from '../src/calendar.ts';
import { CANVAS } from '../src/layout.ts';
import { drawSpread, type Ctx2D } from '../src/render.ts';
import { SETS, type SpreadDef } from '../src/sets.ts';

// Use the system's Arial Bold (the font the template was rendered with); not redistributed.
GlobalFonts.registerFromPath('C:/Windows/Fonts/arialbd.ttf', 'Arial');

const OUT_DIR = 'out/B';
const CHECK: SpreadDef = { left: { isoYear: 2026, week: 7 }, right: { isoYear: 2026, week: 8 }, name: 'check-2026-w07' };

const cal = makeCalendar();

async function render(def: SpreadDef, file: string, keepPng: boolean) {
  const canvas = createCanvas(CANVAS.w, CANVAS.h);
  const ctx = canvas.getContext('2d') as unknown as Ctx2D;
  const report = drawSpread(ctx, cal.week(def.left.isoYear, def.left.week), cal.week(def.right.isoYear, def.right.week));
  for (const s of report.shrunk) console.log(`  shrunk to fit: ${s.text} (${s.size}px)`);
  const png = await canvas.encode('png');
  await sharp(png).gif({ colours: 256, dither: 0 }).toFile(`${file}.gif`);
  if (keepPng) await sharp(png).toFile(`${file}.png`);
}

const arg = process.argv[2];
const jobs =
  arg === 'check'
    ? [{ dir: OUT_DIR, defs: [CHECK], png: true }]
    : Object.entries(SETS)
        .filter(([set]) => !arg || set === arg)
        .map(([set, defs]) => ({ dir: `${OUT_DIR}/${set}`, defs, png: false }));
if (!jobs.length) throw new Error(`unknown set "${arg}", use one of: ${Object.keys(SETS).join(', ')}, check`);
for (const job of jobs) {
  await mkdir(job.dir, { recursive: true });
  for (const def of job.defs) {
    await render(def, `${job.dir}/${def.name}`, job.png);
    console.log(`${job.dir}/${def.name}.gif`);
  }
}
