/**
 * Option D end-to-end test in Edge (Playwright). Needs the dev server: `npx vite --port 5173`
 * (or pass another URL as the first argument, e.g. the built app via `npx vite preview`).
 *
 * Usage: npx tsx scripts/testApp.ts [url]
 */
import { chromium, type Page } from 'playwright-core';
import sharp from 'sharp';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';

const URL0 = process.argv[2] ?? 'http://localhost:5173/';
const OUT = 'out/D/test';
const results: [string, boolean, string?][] = [];
const t0 = Date.now();
const check = (name: string, ok: boolean, info = '') => {
  results.push([name, ok, info]);
  const t = ((Date.now() - t0) / 1000).toFixed(1).padStart(5);
  console.log(`${t}s ${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  (${info})` : ''}`);
};

/** Synthetic test photos: landscape, portrait, square, and one with EXIF orientation 6 (rotated phone photo). */
async function makePhotos(): Promise<string[]> {
  const dir = `${OUT}/photos`;
  await mkdir(dir, { recursive: true });
  const specs = [
    { name: 'foto-01.jpg', w: 4000, h: 3000, c1: '#1e88e5', c2: '#fdd835' },
    { name: 'foto-02.jpg', w: 3000, h: 4000, c1: '#43a047', c2: '#e53935' },
    { name: 'foto-03.jpg', w: 2400, h: 2400, c1: '#8e24aa', c2: '#00acc1' },
    { name: 'foto-04.jpg', w: 4000, h: 2250, c1: '#f4511e', c2: '#3949ab' },
    { name: 'foto-05.jpg', w: 1600, h: 1200, c1: '#6d4c41', c2: '#c0ca33' },
    { name: 'foto-06-exif6.jpg', w: 3000, h: 2000, c1: '#00897b', c2: '#ffb300', orient: 6 },
  ];
  const files: string[] = [];
  for (const s of specs) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${s.w}" height="${s.h}">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${s.c1}"/><stop offset="1" stop-color="${s.c2}"/></linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/>
      <circle cx="${s.w / 2}" cy="${s.h / 2}" r="${Math.min(s.w, s.h) / 4}" fill="none" stroke="#fff" stroke-width="${s.w / 80}"/>
      <text x="${s.w * 0.05}" y="${s.h * 0.15}" font-family="Arial" font-size="${s.h / 10}" fill="#fff">${s.name} ↑TOP</text>
    </svg>`;
    let img = sharp(Buffer.from(svg)).jpeg({ quality: 85 });
    if (s.orient) img = img.withMetadata({ orientation: s.orient });
    await img.toFile(`${dir}/${s.name}`);
    files.push(`${dir}/${s.name}`);
  }
  return files;
}

async function idbProject(page: Page, name: string) {
  return page.evaluate(async (n) => {
    const db: IDBDatabase = await new Promise((res, rej) => {
      const r = indexedDB.open('fotokalendar');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all: any[] = await new Promise((res) => {
      const r = db.transaction('projects').objectStore('projects').getAll();
      r.onsuccess = () => res(r.result);
    });
    db.close();
    return all.find((p) => p.name === n) ?? null;
  }, name);
}

const pageSel = (i: number) => `section.page >> nth=${i}`;
/** Wait until the editor has saved (its "Uloženo" state), instead of a fixed pause. */
const settle = async (page: Page, ms = 120) => {
  await page.waitForTimeout(ms);
  await page.waitForFunction(() => {
    const s = document.querySelector('.save-state');
    return !s || s.textContent === 'Uloženo';
  }, null, { timeout: 5000 });
};

async function dropFiles(page: Page, selector: string, files: string[]) {
  const payload = await Promise.all(files.map(async (f) => ({ name: f.split('/').pop()!, b64: (await readFile(f)).toString('base64') })));
  await page.locator(selector).evaluate((el, files) => {
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
      dt.items.add(new File([bin], f.name, { type: 'image/jpeg' }));
    }
    el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, payload);
}

async function diffRatio(a: Buffer, b: Buffer) {
  const [ra, rb] = await Promise.all([a, b].map((x) => sharp(x).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  if (ra.info.width !== rb.info.width || ra.info.height !== rb.info.height) return 1;
  let diff = 0;
  for (let i = 0; i < ra.data.length; i += 3) {
    const d = Math.abs(ra.data[i] - rb.data[i]) + Math.abs(ra.data[i + 1] - rb.data[i + 1]) + Math.abs(ra.data[i + 2] - rb.data[i + 2]);
    if (d > 96 * 3 / 3) diff++;
  }
  return diff / (ra.data.length / 3);
}

async function main() {
  const photos = await makePhotos();
  const browser = await chromium.launch({ channel: 'msedge' });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  let page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(URL0);
  check('home shows empty state', await page.locator('.empty-state').waitFor({ timeout: 5000 }).then(() => true, () => false));

  // ---- create a calendar ---------------------------------------------------------------
  await page.getByRole('button', { name: '+ Nový kalendář' }).first().click();
  await page.locator('dialog input.text-input').fill('Test Babička');
  await page.locator('dialog .date-text').nth(0).fill('28. 12. 2026');
  await page.locator('dialog .date-text').nth(1).fill('30.4.2028'); // short form is accepted too
  check('dialog summary 35 pages', (await page.locator('dialog .summary').innerText()).includes('35 stran'));
  await page.getByRole('button', { name: 'Vytvořit' }).click();
  await page.waitForSelector('section.page');
  check('editor shows 35 pages', (await page.locator('section.page').count()) === 35);

  // ---- import via button (file chooser) ----------------------------------------------------
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '+ Přidat fotky' }).click();
  await (await chooser).setFiles(photos.slice(0, 4));
  const four = await page.waitForFunction(() => document.querySelectorAll('.tray .thumb').length === 4, null, { timeout: 30000 }).then(() => true, () => false);
  check('4 photos in tray', four, `${await page.locator('.tray .thumb').count()} thumbnails`);

  // ---- drag from tray onto page 1 -------------------------------------------------------
  await page.locator('.tray .thumb').nth(0).dragTo(page.locator(pageSel(0)).locator('.sheet'));
  await settle(page);
  let p = await idbProject(page, 'Test Babička');
  const firstId = p.photos[0];
  check('drag & drop onto page 1', p.pages['2026-W53']?.photoId === firstId);

  // ---- drop 2 new files directly onto page 3 → pages 3 and 4 --------------------------------
  await dropFiles(page, `${pageSel(2)} >> .sheet`, photos.slice(4, 6));
  await page.waitForFunction(() => document.querySelectorAll('.tray .thumb').length === 6, null, { timeout: 30000 });
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('files dropped on page 3 fill pages 3 and 4', !!p.pages['2027-W04'] && !!p.pages['2027-W06'], Object.keys(p.pages).join(','));

  // EXIF orientation 6: 3000×2000 stored as portrait
  const exifRec = await page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((res) => { const r = indexedDB.open('fotokalendar'); r.onsuccess = () => res(r.result); });
    const all: any[] = await new Promise((res) => { const r = db.transaction('photos').objectStore('photos').getAll(); r.onsuccess = () => res(r.result); });
    db.close();
    return all.map((r) => ({ name: r.name, w: r.width, h: r.height, size: r.blob.size }));
  });
  const ex = exifRec.find((r) => r.name.includes('exif6'))!;
  check('EXIF orientation applied (portrait)', ex.h > ex.w, `${ex.w}×${ex.h}`);
  const big = exifRec.find((r) => r.name === 'foto-01.jpg')!;
  check('large photo downscaled to 2800 short edge', Math.min(big.w, big.h) === 2800, `${big.w}×${big.h}`);

  // ---- autofill ----------------------------------------------------------------------------
  await page.getByRole('button', { name: 'Doplnit prázdné' }).click();
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('autofill places the 3 unused photos', Object.keys(p.pages).length === 6, Object.keys(p.pages).sort().join(','));

  // ---- pan / zoom / rotate on page 1 --------------------------------------------------------------
  const ov = page.locator(pageSel(0)).locator('.frame-overlay');
  await ov.scrollIntoViewIfNeeded();
  const box = (await ov.boundingBox())!;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy, { steps: 6 });
  await page.mouse.up();
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  const pan1 = p.pages['2026-W53'];
  // landscape photo at zoom 1 can only move horizontally
  check('pan moves photo horizontally', pan1.offsetX > 0 && pan1.offsetY === 0, `x=${pan1.offsetX.toFixed(1)} y=${pan1.offsetY}`);
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -400);
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('wheel zooms the selected photo', p.pages['2026-W53'].zoom > 1.3, `zoom=${p.pages['2026-W53'].zoom.toFixed(2)}`);
  // corner handles sit on the photo's corners; dragging one keeps the opposite corner in place
  const dragHandle = async (corner: string, dx: number, dy: number, shot?: string) => {
    const hb = (await page.locator(pageSel(0)).locator(`.handle.${corner}`).boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2 + dx, hb.y + hb.height / 2 + dy, { steps: 6 });
    if (shot) { await settle(page, 300); await page.locator(pageSel(0)).screenshot({ path: shot }); }
    await page.mouse.up();
    await settle(page);
  };
  const boxRect = async () => (await page.locator(pageSel(0)).locator('.photo-box').boundingBox())!;
  let z0 = p.pages['2026-W53'].zoom;
  const r0 = await boxRect();
  await dragHandle('nw', -50, -40, `${OUT}/resize-ghost.png`);
  p = await idbProject(page, 'Test Babička');
  const r1 = await boxRect();
  check('corner handle outwards enlarges', p.pages['2026-W53'].zoom > z0, `${z0.toFixed(2)} → ${p.pages['2026-W53'].zoom.toFixed(2)}`);
  const seMoved = Math.hypot(r1.x + r1.width - (r0.x + r0.width), r1.y + r1.height - (r0.y + r0.height));
  check('opposite corner stays in place', seMoved < 2, `moved ${seMoved.toFixed(1)} px`);
  z0 = p.pages['2026-W53'].zoom;
  await dragHandle('se', -40, -30);
  p = await idbProject(page, 'Test Babička');
  check('corner handle inwards shrinks', p.pages['2026-W53'].zoom < z0, `${z0.toFixed(2)} → ${p.pages['2026-W53'].zoom.toFixed(2)}`);
  // size slider in the page header
  await page.locator(pageSel(0)).locator('.zoom-slider').evaluate((el: HTMLInputElement) => {
    el.value = '500';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('size slider sets the zoom', Math.abs(p.pages['2026-W53'].zoom - Math.sqrt(5)) < 0.01, `zoom=${p.pages['2026-W53'].zoom.toFixed(3)}`);
  const pctText = await page.locator(pageSel(0)).locator('.zoom-pct').innerText();
  check('size shown in %', pctText === '224 %', pctText);
  await page.locator(pageSel(2)).getByTitle('Otočit o 90° (R)').click();
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('rotate button', p.pages['2027-W04'].rotation === 90);
  // page 3 is selected now: Backspace does nothing, Delete removes, "Vrátit" brings it back with its crop
  await page.keyboard.press('Backspace');
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('Backspace does not remove the photo', !!p.pages['2027-W04']);
  await page.keyboard.press('Delete');
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  const gone = !p.pages['2027-W04'];
  await page.locator('.toast .toast-action', { hasText: 'Vrátit' }).click();
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('Delete removes, "Vrátit" restores with the crop', gone && p.pages['2027-W04']?.rotation === 90);

  // ---- swap: drag the photo of page 1 (from the tray) onto page 2 --------------------------------
  const before = { a: p.pages['2026-W53'], b: p.pages['2027-W02'] };
  await page.locator('.tray .thumb').nth(0).dragTo(page.locator(pageSel(1)).locator('.sheet'));
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('dragging a used photo onto another page swaps them',
    p.pages['2027-W02'].photoId === before.a.photoId && p.pages['2026-W53'].photoId === before.b.photoId &&
    p.pages['2027-W02'].zoom === before.a.zoom);
  await page.screenshot({ path: `${OUT}/editor.png` });

  // ---- reload and reopen by name ------------------------------------------------------------
  const saved = JSON.stringify(p.pages);
  await page.goto(URL0);
  await page.locator('.project-card', { hasText: 'Test Babička' }).click();
  await page.waitForSelector('section.page');
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('work survives reload', JSON.stringify(p.pages) === saved);
  check('progress badge', (await page.locator('.badge').innerText()).startsWith('6 / 35'));

  // ---- the same calendar in a second tab: only one editor at a time, nothing gets overwritten ----------------
  const calUrl = page.url();
  const tab2 = await ctx.newPage();
  tab2.on('pageerror', (e) => errors.push(`tab2: ${e}`));
  await tab2.goto(calUrl);
  const already = tab2.locator('dialog', { hasText: 'Kalendář je už otevřený' });
  check('second tab: told the calendar is open elsewhere', await already.waitFor({ timeout: 5000 }).then(() => true, () => false));
  await already.getByRole('button', { name: 'Upravovat tady (tam se zavře)' }).click();
  await tab2.waitForSelector('section.page');
  const lostMsg = page.locator('dialog', { hasText: 'Kalendář je otevřený jinde' });
  check('first tab: told it was taken over', await lostMsg.waitFor({ timeout: 5000 }).then(() => true, () => false));
  await tab2.locator(`section.page >> nth=1`).getByTitle('Otočit o 90° (R)').click();
  await settle(tab2);
  await lostMsg.getByRole('button', { name: 'Rozumím' }).click();
  await page.waitForSelector('.project-card');
  await page.close({ runBeforeUnload: true }); // the old tab closing must not write its stale copy
  p = await idbProject(tab2, 'Test Babička');
  check('change made in the second tab survives closing the first', p.pages['2027-W02']?.rotation === 90);
  page = tab2;

  // ---- downloads: single pages ----------------------------------------------------------------
  const dl = async (fn: () => Promise<void>) => {
    const d = page.waitForEvent('download');
    await fn();
    const download = await d;
    const file = `${OUT}/${download.suggestedFilename()}`;
    await download.saveAs(file);
    return file;
  };
  const f1 = await dl(() => page.locator(pageSel(0)).getByTitle('Stáhnout tuto stránku').click());
  const m1 = await sharp(f1).metadata();
  check('page download: name + size', f1.endsWith('01_2026_tyden-53-01.gif') && m1.width === 1863 && m1.height === 842, `${f1} ${m1.width}×${m1.height}`);
  const f7 = await dl(() => page.locator(pageSel(6)).getByTitle('Stáhnout tuto stránku').click());
  const bFile = `out/B/start-w53/${f7.split('/').pop()}`;
  const r7 = await diffRatio(await readFile(f7), await readFile(bFile));
  check('blank page GIF ≈ option B', r7 < 0.01, `${(r7 * 100).toFixed(3)} % pixels differ from ${bFile}`);

  // ---- export all as ZIP (PNG) --------------------------------------------------------------------
  await page.getByRole('button', { name: 'Exportovat…' }).click();
  const warnText = await page.locator('dialog .form-warning').innerText();
  check('export warning in correct Czech', warnText === '29 stran zatím nemá fotku – vyjde s prázdným rámečkem.', warnText);
  await page.locator('dialog input[name=xformat][value=png]').check();
  const fz = await dl(() => page.getByRole('button', { name: 'Stáhnout jako ZIP' }).click());
  await page.waitForFunction(() => document.querySelector('dialog .hint:last-child')?.textContent === 'Hotovo.');
  await page.getByRole('button', { name: 'Zavřít' }).click();
  const zip = unzipSync(new Uint8Array(await readFile(fz)));
  const names = Object.keys(zip).sort();
  const bNames = (await readdir('out/B/start-w53')).filter((f) => f.endsWith('.gif')).sort().map((f) => f.replace('.gif', '.png'));
  check('ZIP has 35 pages named like A/B', JSON.stringify(names) === JSON.stringify(bNames), `${names.length} files, ${fz}`);
  await writeFile(`${OUT}/export-page01.png`, zip[names[0]]);
  p = await idbProject(page, 'Test Babička');
  check('chosen export format remembered', p.format === 'png');

  // ---- settings: move start by one week → photos follow their weeks ------------------------------------
  await page.getByRole('button', { name: 'Nastavení' }).click();
  await page.locator('dialog .date-text').nth(0).fill('04. 01. 2027');
  const warn = await page.locator('dialog .form-warning').innerText();
  await page.getByRole('button', { name: 'Uložit' }).click();
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  check('date change: 35 pages from week 1', (await page.locator('section.page').count()) === 35 && !!p.pages['2027-W01'], warn);
  check('date change: photo of week 53 returned to tray', Object.keys(p.pages).length === 5 && p.photos.length === 6);

  // ---- birthdays, name days, own pictures ------------------------------------------------------------
  await page.getByRole('button', { name: 'Narozeniny a svátky' }).click();
  const dlg = page.locator('dialog');
  await dlg.locator('.kind', { hasText: 'Narozeniny' }).click();
  await dlg.locator('.event-editor input.text-input').fill('Babička');
  await dlg.locator('.event-editor .date-text').fill('5. 1. 1957');
  await dlg.getByRole('button', { name: 'Přidat', exact: true }).click();
  // name day: the date comes from the calendar
  await dlg.locator('.kind', { hasText: 'Svátek' }).click();
  await dlg.locator('.event-editor input.text-input').fill('Diana');
  const nd = await dlg.locator('.event-editor .date-text').inputValue();
  check('name day: date filled from the calendar', nd === '04. 01. 2027', nd);
  await dlg.getByRole('button', { name: 'Přidat', exact: true }).click();
  // own picture, one-off event, red text
  const iconFile = `${OUT}/photos/vlastni-obrazek.png`;
  await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200">
    <ellipse cx="150" cy="100" rx="140" ry="90" fill="#1565c0"/><text x="150" y="130" font-family="Arial" font-size="90" font-weight="bold" fill="#fff" text-anchor="middle">JS</text></svg>`)).png().toFile(iconFile);
  await dlg.locator('.kind', { hasText: 'Jiné' }).click();
  await dlg.locator('.event-editor input.text-input').fill('Výlet');
  // pick the date in the Czech calendar popup: Monday first, month + year selectable
  await dlg.locator('.event-editor .date-btn').click();
  const pop = page.locator('.datepop:popover-open');
  await pop.waitFor();
  const dows = await pop.locator('.dp-dow').allInnerTexts();
  check('date popup: week starts on Monday, Czech names', dows.join(' ') === 'Po Út St Čt Pá So Ne', dows.join(' '));
  await pop.locator('.dp-year').fill('2027');
  await pop.locator('.dp-year').dispatchEvent('change');
  await pop.locator('.dp-month').selectOption({ label: 'Leden' });
  const firstCol = await pop.locator('.dp-grid > *').nth(7 + 4).innerText(); // 1 January 2027 is a Friday
  check('date popup: days in the right columns', firstCol === '1', `5th column of week 1: "${firstCol}"`);
  await pop.screenshot({ path: `${OUT}/date-popup.png` });
  await pop.locator('.dp-day[data-date="2027-01-07"]').click();
  const picked = await dlg.locator('.event-editor .date-text').inputValue();
  check('date popup: picked date shown as dd. mm. rrrr', picked === '07. 01. 2027', picked);
  await dlg.locator('.event-editor label', { hasText: 'každý rok' }).locator('input').uncheck();
  await dlg.locator('.event-editor label', { hasText: 'červený text' }).locator('input').check();
  const chooser3 = page.waitForEvent('filechooser');
  await dlg.getByRole('button', { name: '+ vlastní obrázek…' }).click();
  await (await chooser3).setFiles(iconFile);
  await page.waitForFunction(() => document.querySelector('dialog .icon-opt.selected img')?.getAttribute('src')?.startsWith('data:image/png'));
  await dlg.locator('.event-preview').screenshot({ path: `${OUT}/event-preview.png` });
  await dlg.getByRole('button', { name: 'Přidat', exact: true }).click();
  check('events dialog lists 3 events', (await dlg.locator('.event-row').count()) === 3);
  await page.screenshot({ path: `${OUT}/events-dialog.png` });
  await dlg.getByRole('button', { name: 'Uložit', exact: true }).click();
  await settle(page);
  p = await idbProject(page, 'Test Babička');
  const own = p.events.find((e: any) => e.text === 'Výlet');
  check('events saved in the calendar', p.events.length === 3 && own?.icon.startsWith('data:image/png') && own.red && !own.yearly,
    p.events.map((e: any) => `${e.date} ${e.text} ${e.icon.slice(0, 12)}`).join(', '));
  // own pictures stay offered; removing one asks first and does not touch the events using it
  await page.getByRole('button', { name: 'Narozeniny a svátky' }).click();
  await dlg.locator('.icon-opt').first().waitFor();
  check('own picture still offered after reopening', (await dlg.locator('.icon-cell').count()) === 1);
  const conf = page.locator('dialog', { hasText: 'Odebrat obrázek z nabídky?' });
  await dlg.locator('.icon-cell').hover();
  await dlg.locator('.icon-del').click();
  const confText = await conf.innerText();
  await conf.getByRole('button', { name: 'Odebrat z nabídky' }).hover(); // red button must stay readable on hover
  await page.screenshot({ path: `${OUT}/remove-picture.png` });
  await conf.getByRole('button', { name: 'Zrušit' }).click();
  check('removing a picture asks first; Zrušit keeps it', (await dlg.locator('.icon-cell').count()) === 1 && confText.includes('1 událost'), confText.split('\n')[2]);
  await dlg.locator('.icon-cell').hover();
  await dlg.locator('.icon-del').click();
  await conf.getByRole('button', { name: 'Odebrat z nabídky' }).click();
  check('picture removed from the offer', await dlg.locator('.icon-cell').waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false));
  await dlg.getByRole('button', { name: 'Zrušit', exact: true }).click();
  await page.getByRole('button', { name: 'Narozeniny a svátky' }).click();
  await dlg.locator('.icon-opt').first().waitFor();
  const stillOffered = await dlg.locator('.icon-cell').count();
  await dlg.getByRole('button', { name: 'Zrušit', exact: true }).click();
  p = await idbProject(page, 'Test Babička');
  check('removal is saved; the event keeps its picture', stillOffered === 0 && p.events.find((e: any) => e.text === 'Výlet')?.icon.startsWith('data:image/png'));
  // Zrušit / Esc with unsaved changes asks first; name day on 29 February gets a leap year
  await page.getByRole('button', { name: 'Narozeniny a svátky' }).click();
  await dlg.locator('.icon-opt').first().waitFor();
  await dlg.locator('.kind', { hasText: 'Svátek' }).click();
  await dlg.locator('.event-editor input.text-input').fill('Horymír');
  const leap = await dlg.locator('.event-editor .date-text').inputValue();
  check('name day on 29 February: date in a leap year', leap === '29. 02. 2028', leap);
  await dlg.getByRole('button', { name: 'Zrušit', exact: true }).click();
  const discard = page.locator('dialog', { hasText: 'Zahodit změny?' });
  const asked = await discard.waitFor({ timeout: 3000 }).then(() => true, () => false);
  await discard.getByRole('button', { name: 'Zpět k úpravám' }).click();
  const stillOpen = await dlg.locator('.event-editor').isVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); // Esc with focus outside the dialog
  await page.keyboard.press('Escape');
  const askedEsc = await discard.waitFor({ timeout: 3000 }).then(() => true, () => false);
  await discard.getByRole('button', { name: 'Zahodit změny' }).click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  p = await idbProject(page, 'Test Babička');
  check('Zrušit and Esc ask before discarding; discarding keeps the old list', asked && stillOpen && askedEsc && p.events.length === 3);
  const fa = await dl(() => page.locator(pageSel(0)).getByTitle('Stáhnout tuto stránku').click());
  await sharp(fa).extract({ left: 0, top: 90, width: 580, height: 700 }).png().toFile(`${OUT}/events-check.png`);
  // the cake is drawn right after the number in the box of Tuesday 5 January (row 2 of the left week)
  const raw = await sharp(fa).extract({ left: 48, top: 96 + 134 + 28, width: 38, height: 35 }).removeAlpha().raw().toBuffer();
  let coloured = 0;
  for (let i = 0; i < raw.length; i += 3) if (Math.max(raw[i], raw[i + 1], raw[i + 2]) - Math.min(raw[i], raw[i + 1], raw[i + 2]) > 60) coloured++;
  check('birthday icon drawn in the exported page (see events-check.png)', coloured > 100, `${coloured} coloured px`);

  // ---- backup, delete, restore ------------------------------------------------------------------------
  const fb = await dl(() => page.getByRole('button', { name: 'Zálohovat' }).click());
  const bz = unzipSync(new Uint8Array(await readFile(fb)));
  const meta = JSON.parse(strFromU8(bz['kalendar.json']));
  check('backup has project + 6 photos + events', meta.project.name === 'Test Babička' && meta.project.events?.length === 3 &&
    Object.keys(bz).filter((k) => k.startsWith('fotky/')).length === 6);
  await page.getByRole('button', { name: '← Kalendáře' }).click();
  await page.waitForSelector('.project-card');
  // duplicate + rename
  await page.locator('.project-card', { hasText: 'Test Babička' }).getByRole('button', { name: 'Kopie' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.project-card').length === 2);
  await page.locator('.project-card', { hasText: '– kopie' }).getByRole('button', { name: 'Přejmenovat' }).click();
  await page.locator('dialog input').fill('Teta Jana');
  await page.getByRole('button', { name: 'Uložit' }).click();
  await page.waitForSelector('.project-card:has-text("Teta Jana")');
  const copy = await idbProject(page, 'Teta Jana');
  check('duplicate + rename', !!copy && copy.photos.length === 6 && !(await idbProject(page, 'Test Babička – kopie')));
  // delete original
  await page.locator('.project-card', { hasText: 'Test Babička' }).getByRole('button', { name: 'Smazat' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Smazat' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.project-card').length === 1);
  check('delete calendar', (await idbProject(page, 'Test Babička')) === null);
  // restore
  const chooser2 = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Obnovit ze zálohy…' }).click();
  await (await chooser2).setFiles(fb);
  await page.waitForSelector('.project-card:has-text("Test Babička")');
  p = await idbProject(page, 'Test Babička');
  check('restore from backup', !!p && Object.keys(p.pages).length === 5 && p.photos.length === 6 && p.events.length === 3 &&
    JSON.stringify(p.pages) === JSON.stringify(meta.project.pages), 'pages incl. zoom/offset/rotation compared');

  // ---- new calendar takes the events of another one ---------------------------------------------------------
  await page.getByRole('button', { name: '+ Nový kalendář' }).click();
  await page.locator('dialog input.text-input').fill('Děda 2027');
  const fromSel = await page.locator('dialog select option:checked').innerText();
  check('new calendar: events taken from the last edited calendar by default', fromSel.includes('Test Babička'), fromSel);
  await page.getByRole('button', { name: 'Vytvořit' }).dblclick();
  await page.waitForSelector('section.page');
  const dedas = await page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((res) => { const r = indexedDB.open('fotokalendar'); r.onsuccess = () => res(r.result); });
    const all: any[] = await new Promise((res) => { const r = db.transaction('projects').objectStore('projects').getAll(); r.onsuccess = () => res(r.result); });
    db.close();
    return all.filter((x) => x.name.startsWith('Děda')).length;
  });
  check('double click on Vytvořit creates one calendar', dedas === 1, `${dedas}`);
  p = await idbProject(page, 'Děda 2027');
  check('new calendar has the copied events', p.events.length === 3);
  // copy only events: delete one, take it back from another calendar
  await page.getByRole('button', { name: 'Narozeniny a svátky' }).click();
  await page.locator('dialog .event-row', { hasText: 'Babička' }).getByTitle('Smazat').click();
  await page.getByRole('button', { name: 'Převzít z jiného kalendáře…' }).click();
  const copyDlg = page.locator('dialog', { hasText: 'Z kalendáře' });
  await copyDlg.locator('select').selectOption({ label: (await copyDlg.locator('select option', { hasText: 'Test Babička' }).innerText()) });
  const okText = await copyDlg.locator('.modal-buttons button.primary').innerText();
  check('copy dialog: only the missing event is preselected', okText.includes('(1)'), okText);
  await copyDlg.locator('.modal-buttons button.primary').click();
  await page.locator('dialog').getByRole('button', { name: 'Uložit', exact: true }).click();
  await settle(page);
  p = await idbProject(page, 'Děda 2027');
  check('events copied from another calendar', p.events.length === 3 && p.events.some((e: any) => e.text === 'Babička'));
  await page.getByRole('button', { name: '← Kalendáře' }).click();
  await page.waitForSelector('.project-card');

  // ---- back up everything: reminder, one file, backup date on the cards, restore skips what is still here -------
  check('reminder: calendars with changes not in a backup', await page.locator('.backup-banner').isVisible());
  await page.locator('.topbar').getByRole('button', { name: 'Zálohovat vše…' }).click();
  const fAll = await dl(() => page.locator('dialog').getByRole('button', { name: 'Stáhnout soubor' }).click());
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await settle(page, 300);
  const za = unzipSync(new Uint8Array(await readFile(fAll)));
  const metaAll = JSON.parse(strFromU8(za['kalendare.json']));
  check('backup of all calendars in one file', metaAll.projects.length === 3 && Object.keys(za).filter((k) => k.startsWith('fotky/')).length === 6,
    `${fAll}: ${metaAll.projects.map((x: any) => x.name).join(', ')}`);
  const today = new Date().toLocaleDateString('cs-CZ');
  check('reminder gone, cards show the backup date', !(await page.locator('.backup-banner').isVisible()) &&
    (await page.locator('.project-card', { hasText: 'Teta Jana' }).innerText()).includes(`záloha ${today}`));
  await page.locator('.project-card', { hasText: 'Teta Jana' }).getByRole('button', { name: 'Smazat' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Smazat' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.project-card').length === 2);
  const chooser4 = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Obnovit ze zálohy…' }).click();
  await (await chooser4).setFiles(fAll);
  await page.waitForSelector('.project-card:has-text("Teta Jana")');
  const toastText = await page.locator('.toast').last().innerText();
  check('restore of all: deleted calendar back, the others skipped', (await page.locator('.project-card').count()) === 3 &&
    toastText.includes('Přeskočeny 2 kalendáře'), toastText);
  await page.screenshot({ path: `${OUT}/home-backup.png` });

  // ---- older data: app-wide family list + on/off switch → events of the calendar ----------------------------
  await page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((res) => { const r = indexedDB.open('fotokalendar'); r.onsuccess = () => res(r.result); });
    await new Promise((res) => {
      const tx = db.transaction(['projects', 'settings'], 'readwrite');
      tx.objectStore('settings').put([{ id: 'f1', date: '03-15', text: 'Děda Karel', year: 1950 }], 'family');
      tx.objectStore('projects').put({ id: 'old-1', name: 'Starý kalendář', created: 1, updated: 2, start: '2027-01-04', end: '2027-12-31',
        format: 'gif', family: true, pages: {}, photos: [] });
      tx.oncomplete = res;
    });
    db.close();
  });
  await page.reload();
  await page.waitForSelector('.project-card:has-text("Starý kalendář")');
  check('old calendar: family anniversaries become its events', (await page.locator('.project-card', { hasText: 'Starý kalendář' }).innerText()).includes('1 událost'));
  await page.screenshot({ path: `${OUT}/home.png` });

  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
