/**
 * Option A – take the week texts from kalendar.beda.cz (rendered by the browser, i.e. a
 * screenshot) and compose them into spreads that match kalendář.gif
 * (1863×842, two week blocks with a photo frame in the middle).
 *
 * How: the browser renders only the TEXT (transparent background, no borders) at 150 %,
 * exactly where the template has it. All lines and bars (header bar, day boxes, photo frame)
 * are drawn here at the template's exact pixel coordinates, because Chromium draws 1 px
 * borders at 150 % as blurry 1.5 px lines.
 *
 * Usage:
 *   npx tsx scripts/optionA.ts               # all sets (see SETS)
 *   npx tsx scripts/optionA.ts start-w53     # one set
 *   npx tsx scripts/optionA.ts check         # weeks 7+8/2026, the same weeks as the template
 */
import { chromium, type Page } from 'playwright-core';
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';

// ---- template geometry (measured from kalendář.gif, device px) -----------------
const CANVAS = { w: 1863, h: 842 };
const LEFT = { x: 8, y: 96, w: 565 };
const RIGHT = { x: 1291, y: 96, w: 563 }; // the template's right block is 2 px narrower
const FRAME = { x: 580, y: 92, size: 702, border: 3 };
const BLOCK_H = 694; // week block height
const HEADER_H = 39; // black header bar, rows 0–38 of a block
const DAY_H = 92; // day box height including its 1 px border
const DAY_TOPS = [41, 134, 228, 321, 415, 508, 602]; // day box tops inside a block (as drawn)
const SCALE = 1.5; // template was captured at 150 % Windows scaling
const WEEK2_X = 600; // CSS px where the right week is placed on the page before cutting it out

// ---- which spreads to make ------------------------------------------------------
// The site URL `week=N` shows week N on the left and week N+1 on the right.
// Each set runs from its first week until the end of LAST_DAY is covered.
type Spread = { year: number; week: number; name: string };
const LAST_DAY = utc(2028, 4, 30);
const SETS: Record<string, Spread[]> = {
  'start-w53': makeSet(2026, 53), // 53/2026+1/2027, 2+3, … → 16+17/2028 (28. 12. 2026 – 30. 4. 2028)
  'start-w01': makeSet(2027, 1), //  1+2, 3+4, … → 17+18/2028 (4. 1. 2027 – 7. 5. 2028)
};

function utc(y: number, m: number, d: number) {
  return new Date(Date.UTC(y, m - 1, d));
}
/** Monday of ISO week `week` of ISO year `year`. */
function isoWeekMonday(year: number, week: number) {
  const jan4 = utc(year, 1, 4);
  const monday1 = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 864e5);
  return new Date(monday1.getTime() + (week - 1) * 7 * 864e5);
}
/** ISO year and week of a date. */
function isoWeekOf(date: Date) {
  const thursday = new Date(date.getTime() + (3 - ((date.getUTCDay() + 6) % 7)) * 864e5);
  const year = thursday.getUTCFullYear();
  return { year, week: 1 + Math.floor((thursday.getTime() - isoWeekMonday(year, 1).getTime()) / (7 * 864e5)) };
}
/** Consecutive pairs of ISO weeks from (year, week) until LAST_DAY is covered. */
function makeSet(year: number, week: number): Spread[] {
  const pad = (n: number) => String(n).padStart(2, '0');
  const out: Spread[] = [];
  let monday = isoWeekMonday(year, week);
  while (monday <= LAST_DAY) {
    const left = isoWeekOf(monday);
    const right = isoWeekOf(new Date(monday.getTime() + 7 * 864e5));
    // e.g. 27_2027_tyden-52-01: spread no., year of the left week, left week, right week
    out.push({ ...left, name: `${pad(out.length + 1)}_${left.year}_tyden-${pad(left.week)}-${pad(right.week)}` });
    monday = new Date(monday.getTime() + 14 * 864e5);
  }
  return out;
}
const CHECK: Spread = { year: 2026, week: 7, name: 'check-2026-w07' };
const OUT_DIR = 'out/A';

// ---- page tweaks ------------------------------------------------------------------
const DPX = `calc(1px / ${SCALE})`; // one device pixel, in CSS px
const px = (devicePx: number) => `${devicePx / SCALE}px`; // device px → CSS px

// Text placement in device px, measured against the template (see PROGRESS.md).
// Base = the site's CSS × 1.5 plus the template's 1 device px border; the per-row fixes
// come from the template's half-pixel row rounding, so they are the same for every week.
const TEXT = {
  header: 0.75, // caption text top
  dowTop: 2.5, // day name: 1 CSS px + border
  numTop: 20, // day number: 12 CSS px + border + 1 measured
  textBottom: 5, // name day: 2 CSS px + border + 1 measured
  dowFix: [0, 0, -0.5, -0.5, 0, 0, 0],
  numFix: [0, 0, 0.5, 0.5, 0, 0, 0],
  textFix: [0, -1, 0, -0.5, 0.5, 0, 0],
};
const INJECT_CSS = `
  html, body { background: transparent !important; }
  body > *:not(#week1):not(#week2) { display: none !important; }
  #week1, #week2, #week1 *, #week2 * {
    background: transparent !important; border-color: transparent !important; box-shadow: none !important;
  }
  #week1, #week2 {
    position: absolute !important; top: 0 !important; margin: 0 !important; float: none !important;
    height: calc(${BLOCK_H}px / ${SCALE}) !important;
  }
  #week1 { left: 0 !important; width: calc(${LEFT.w}px / ${SCALE}) !important; }
  #week2 { left: ${WEEK2_X}px !important; width: calc(${RIGHT.w}px / ${SCALE}) !important; }
  .caption { border: 0 !important; height: calc(${HEADER_H}px / ${SCALE}) !important; }
  .normal, .holiday {
    border: 0 !important; margin: 0 !important; position: absolute !important;
    left: 0 !important; right: 0 !important; height: calc(${DAY_H}px / ${SCALE}) !important;
  }
  .captionL { top: ${px(TEXT.header)} !important; left: calc(5px + ${DPX}) !important; }
  .captionR { top: ${px(TEXT.header)} !important; right: calc(5px + ${DPX}) !important; }
  .dow_s, .num_s, .text_s { left: calc(5px + ${DPX}) !important; }
  ${DAY_TOPS.map((t, i) => {
    const day = `:is(#week1, #week2) > :nth-child(${i + 2})`;
    return `${day} { top: ${px(t)} !important; }
  ${day} .dow_s  { top: ${px(TEXT.dowTop + TEXT.dowFix[i])} !important; }
  ${day} .num_s  { top: ${px(TEXT.numTop + TEXT.numFix[i])} !important; }
  ${day} .text_s { bottom: ${px(TEXT.textBottom + TEXT.textFix[i])} !important; }`;
  }).join('\n  ')}
`;

/** Returns transparent PNGs with only the text of the left and right week. */
async function captureWeekTexts(page: Page, s: Spread): Promise<[Buffer, Buffer]> {
  await page.goto(`https://kalendar.beda.cz/dvoutydenni?wyear=${s.year}&week=${s.week}&s=1`);
  // lift both week blocks out of the page layout to the top of <body>
  await page.evaluate(`for (const id of ['week1', 'week2']) document.body.appendChild(document.getElementById(id)); window.scrollTo(0, 0);`);
  await page.addStyleTag({ content: INJECT_CSS });
  // A name-day text too long for one line would wrap upwards into the day number
  // (e.g. 28. 3. 2027: "Soňa ● Narození J. A. Komenského ● Velikonoční neděle ● Ve 2h začíná letní čas ▶3h").
  // Keep every text on one line and shrink its font just enough to fit inside the box.
  const shrunk = (await page.evaluate(`(() => {
    const out = [];
    for (const t of document.querySelectorAll('#week1 .text_s, #week2 .text_s')) {
      t.style.setProperty('white-space', 'nowrap', 'important');
      const box = t.parentElement;
      const avail = box.clientWidth - t.offsetLeft - 4;
      let size = parseFloat(getComputedStyle(t).fontSize);
      const orig = size;
      while (t.scrollWidth > avail && size > 6) { size -= 0.25; t.style.setProperty('font-size', size + 'px', 'important'); }
      if (size !== orig) out.push(t.textContent + ' (' + orig + 'px -> ' + size + 'px)');
    }
    return out;
  })()`)) as string[];
  for (const s of shrunk) console.log(`  shrunk to fit: ${s}`);
  // Element screenshots get resampled by a pixel (566×695 instead of 565×694),
  // so take one page screenshot and cut the blocks out at exact pixels.
  const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 1000, height: 500 }, omitBackground: true });
  const cut = (left: number, width: number) =>
    sharp(shot).extract({ left, top: 0, width, height: BLOCK_H }).png().toBuffer();
  return Promise.all([cut(0, LEFT.w), cut(WEEK2_X * SCALE, RIGHT.w)]);
}

/** Lines and bars of the spread: header bars, day boxes, photo frame. */
function linesSvg(): Buffer {
  const rect = (x: number, y: number, w: number, h: number) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}"/>`;
  const box = (x: number, y: number, w: number, h: number, t: number) =>
    rect(x, y, w, t) + rect(x, y + h - t, w, t) + rect(x, y, t, h) + rect(x + w - t, y, t, h);
  const parts: string[] = [];
  for (const b of [LEFT, RIGHT]) {
    parts.push(rect(b.x, b.y, b.w, HEADER_H));
    for (const t of DAY_TOPS) parts.push(box(b.x, b.y + t, b.w, DAY_H, 1));
  }
  parts.push(box(FRAME.x, FRAME.y, FRAME.size, FRAME.size, FRAME.border));
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS.w}" height="${CANVAS.h}" shape-rendering="crispEdges">
       <g fill="#000">${parts.join('')}</g>
     </svg>`,
  );
}

async function compose(left: Buffer, right: Buffer, file: string, keepPng = false) {
  const png = await sharp({ create: { width: CANVAS.w, height: CANVAS.h, channels: 3, background: '#fff' } })
    .composite([
      { input: linesSvg(), left: 0, top: 0 },
      { input: left, left: LEFT.x, top: LEFT.y },
      { input: right, left: RIGHT.x, top: RIGHT.y },
    ])
    .png()
    .toBuffer();
  await sharp(png).gif({ colours: 256, dither: 0 }).toFile(`${file}.gif`);
  if (keepPng) await sharp(png).toFile(`${file}.png`); // lossless copy, for comparing
}

async function main() {
  const arg = process.argv[2];
  const jobs: { dir: string; spreads: Spread[]; check?: boolean }[] =
    arg === 'check'
      ? [{ dir: OUT_DIR, spreads: [CHECK], check: true }]
      : Object.entries(SETS)
          .filter(([set]) => !arg || set === arg)
          .map(([set, spreads]) => ({ dir: `${OUT_DIR}/${set}`, spreads }));
  if (!jobs.length) throw new Error(`unknown set "${arg}", use one of: ${Object.keys(SETS).join(', ')}, check`);

  const browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: SCALE });
  for (const job of jobs) {
    await mkdir(job.dir, { recursive: true });
    for (const s of job.spreads) {
      const [l, r] = await captureWeekTexts(page, s);
      await compose(l, r, `${job.dir}/${s.name}`, job.check);
      console.log(`${job.dir}/${s.name}.gif`);
    }
  }
  await browser.close();
}

main();
