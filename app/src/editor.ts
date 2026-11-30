/** Calendar editor: scrolling list of pages, photo tray, drag & drop, move/zoom/rotate in the frame. */
import { CANVAS, PHOTO } from '../../src/layout.ts';
import { MAX_ZOOM, drawFrame, drawSpread, photoGeometry, type RenderWeek } from '../../src/render.ts';
import { db, lockCalendar, requestPersistence, saveExisting } from './db.ts';
import { formatRadios, helpDialog, projectDialog } from './dialogs.ts';
import { eventsDialog } from './events.ts';
import { loadIcons } from './icons.ts';
import {
  RENDER_OPTS, backupProject, canPickFolder, download, encode, exportPages, fileName, folderSink,
  renderFull, safeName, zipSink, type Sink,
} from './exporter.ts';
import type { Format, Page, Placement, PhotoRec, Project } from './model.ts';
import { fmtDate, pageTitle, pagesFor, weeksFor } from './model.ts';
import { ImportError, importPhoto, loadPhotoRecs, photoRecs, previewBitmap, releaseImages, thumbUrl } from './photos.ts';
import { byName, confirmDialog, h, modal, pickFiles, plural, toast } from './ui.ts';

const DRAG_TYPE = 'application/x-fotokalendar-photo';
const pct = (v: number, of: number) => `${(v / of) * 100}%`;
const FRAME_CX = PHOTO.x + PHOTO.w / 2, FRAME_CY = PHOTO.y + PHOTO.h / 2;
const CORNERS = [['nw', -1, -1], ['ne', 1, -1], ['sw', -1, 1], ['se', 1, 1]] as const;
/** zoom 1…MAX_ZOOM <-> slider 0…1000 (logarithmic, so every step feels the same) */
const zoomToSlider = (z: number) => Math.round((Math.log(z) / Math.log(MAX_ZOOM)) * 1000);
const sliderToZoom = (v: number) => MAX_ZOOM ** (v / 1000);

/** The photo's rectangle as seen on the page (after rotation), in page px. */
function photoBox(pl: Placement, rec: PhotoRec) {
  const g = photoGeometry({ ...pl, image: null, width: rec.width, height: rec.height });
  const turned = pl.rotation === 90 || pl.rotation === 270;
  const w = (turned ? rec.height : rec.width) * g.scale, h = (turned ? rec.width : rec.height) * g.scale;
  return { cx: FRAME_CX + g.offsetX, cy: FRAME_CY + g.offsetY, w, h, g };
}

type Card = {
  page: Page;
  el: HTMLElement;
  sheet: HTMLElement;
  canvas: HTMLCanvasElement;
  overlay: HTMLElement;
  box: HTMLElement;
  handles: HTMLElement[];
  slider: HTMLInputElement;
  zoomPct: HTMLElement;
  buttons: HTMLButtonElement[];
  weeks: [RenderWeek, RenderWeek];
  visible: boolean;
  dirty: boolean;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Opens the editor. `stale()` turns true when the user navigated elsewhere meanwhile (then nothing is shown).
 * Resolves with a teardown function.
 */
export async function showEditor(root: HTMLElement, id: string, stale: () => boolean = () => false): Promise<() => void> {
  const notFound = () => {
    toast('Kalendář nebyl nalezen.', 'error');
    location.hash = '#/';
    return () => {};
  };
  const first = await db.getProject(id);
  if (!first) return notFound();

  // ---- only one editor per calendar: otherwise two tabs would overwrite each other's work ----
  let lost = false; // another tab took over: never save from here again
  let dirty = false; // unsaved changes
  let flushNow: () => Promise<void> = async () => {};
  const onLost = () => {
    void flushNow().finally(() => {
      lost = true;
      void modal('Kalendář je otevřený jinde', h('p', {},
        `Kalendář „${first.name}“ jste otevřeli v jiné kartě nebo okně. Tady se zavře, aby se práce nepřepsala – pokračujte tam.`),
      [{ label: 'Rozumím', value: 'ok', kind: 'primary' }]).then(() => { location.hash = '#/'; });
    });
  };
  let lock = await lockCalendar(id, false, onLost);
  for (let i = 0; !lock && i < 5; i++) { // the same tab may still be closing it (back and forth quickly)
    await sleep(100);
    lock = await lockCalendar(id, false, onLost);
  }
  if (!lock) {
    if (stale()) return () => {};
    const v = await modal('Kalendář je už otevřený', h('p', {},
      `Kalendář „${first.name}“ je otevřený v jiné kartě nebo okně prohlížeče. Upravovat ho jde jen na jednom místě, aby se práce navzájem nepřepisovala.`),
    [{ label: '← Zpět na kalendáře', value: 'cancel' }, { label: 'Upravovat tady (tam se zavře)', value: 'steal', kind: 'primary' }]);
    if (v !== 'steal' || stale()) { if (!stale()) location.hash = '#/'; return () => {}; }
    lock = await lockCalendar(id, true, onLost);
    await sleep(600); // let the other tab save what it had
  }
  const heldLock = lock!;
  const loaded = await db.getProject(id); // read after locking: the newest saved state
  if (!loaded) { heldLock.release(); return notFound(); }
  let project: Project = loaded;
  await loadPhotoRecs(project.photos);
  await loadIcons(project.events.map((e) => e.icon));
  const others = (await db.listProjects()).filter((p) => p.id !== project.id);
  if (stale()) { heldLock.release(); return () => {}; }

  let pages: Page[] = [];
  const cards = new Map<string, Card>();
  let selected: string | null = null;
  /** page whose photo is being moved / resized: its parts outside the frame are shown faintly */
  let interacting: string | null = null;
  let hideUsed = localStorage.getItem('hideUsed') === '1';
  const cleanups: (() => void)[] = [];
  const listen = <K extends keyof WindowEventMap>(t: K, f: (e: WindowEventMap[K]) => void, o?: AddEventListenerOptions) => {
    window.addEventListener(t, f, o);
    cleanups.push(() => window.removeEventListener(t, f, o));
  };

  // ---- saving ------------------------------------------------------------------------
  const saveState = h('span', { class: 'save-state' }, 'Uloženo');
  let saveTimer = 0;
  function scheduleSave() {
    dirty = true;
    saveState.textContent = 'Ukládám…';
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flush, 400);
  }
  /** Writes unsaved changes (only when there are some, and never after another tab took over). */
  async function flush() {
    clearTimeout(saveTimer);
    if (!dirty || lost) return;
    dirty = false;
    project.updated = Date.now();
    if (!(await saveExisting(project))) {
      lost = true;
      toast('Tento kalendář byl mezitím smazán (v jiné kartě). Změny se neuložily.', 'error');
      location.hash = '#/';
      return;
    }
    if (!dirty) saveState.textContent = 'Uloženo';
  }
  flushNow = flush;
  listen('pagehide', () => void flush());
  const onVis = () => { if (document.visibilityState === 'hidden') void flush(); };
  document.addEventListener('visibilitychange', onVis);
  cleanups.push(() => document.removeEventListener('visibilitychange', onVis));

  // ---- layout --------------------------------------------------------------------------
  const title = h('h1', { class: 'editable', title: 'Změnit název a data', onclick: () => openSettings() });
  const range = h('span', { class: 'range' });
  const progress = h('span', { class: 'badge' });
  const trayCount = h('span', { class: 'count' });
  const trayGrid = h('div', { class: 'tray-grid' });
  const trayStatus = h('div', { class: 'tray-status' });
  const pageList = h('main', { class: 'pages' });

  const hideUsedBox = h('input', { type: 'checkbox', checked: hideUsed });
  hideUsedBox.addEventListener('change', () => {
    hideUsed = hideUsedBox.checked;
    localStorage.setItem('hideUsed', hideUsed ? '1' : '0');
    renderTray();
  });

  const tray = h('aside', { class: 'tray' },
    h('div', { class: 'tray-head' },
      h('h2', {}, 'Fotky ', trayCount),
      h('div', { class: 'tray-buttons' },
        h('button', { class: 'primary', onclick: async () => importFiles(await pickFiles('image/*', true)) }, '+ Přidat fotky'),
        h('button', { class: 'plain', title: 'Nepoužité fotky rozmístit na prázdné stránky po pořadě', onclick: autofill }, 'Doplnit prázdné'),
      ),
      h('label', { class: 'check small' }, hideUsedBox, ' skrýt použité'),
      trayStatus,
    ),
    trayGrid,
  );
  tray.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); tray.classList.add('drop-target'); }
  });
  tray.addEventListener('dragleave', (e) => { if (!tray.contains(e.relatedTarget as Node)) tray.classList.remove('drop-target'); });
  tray.addEventListener('drop', (e) => {
    tray.classList.remove('drop-target');
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    importFiles(Array.from(e.dataTransfer.files));
  });

  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('button', { class: 'plain', onclick: async () => { await flush(); location.hash = '#/'; } }, '← Kalendáře'),
      title, range, progress, saveState,
      h('span', { class: 'spacer' }),
      h('button', { class: 'plain', onclick: () => openSettings() }, 'Nastavení'),
      h('button', { class: 'plain', title: 'Narozeniny, svátky a výročí v tomto kalendáři', onclick: () => openEvents() }, 'Narozeniny a svátky'),
      h('button', { class: 'plain', title: 'Stáhnout zálohu tohoto kalendáře (fotky + nastavení v jednom souboru)', onclick: async () => { await flush(); toast('Připravuji zálohu…'); await backupProject(project); } }, 'Zálohovat'),
      h('button', { class: 'plain', onclick: () => helpDialog() }, 'Nápověda'),
      h('button', { class: 'primary', onclick: () => exportDialog() }, 'Exportovat…'),
    ),
    h('div', { class: 'editor' }, tray, pageList),
  );

  // ---- rendering pages -----------------------------------------------------------------
  let rafPending = false;
  function invalidate(key?: string) {
    if (key) { const c = cards.get(key); if (c) c.dirty = true; }
    else for (const c of cards.values()) c.dirty = true;
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(() => { rafPending = false; for (const c of cards.values()) if (c.visible && c.dirty) void draw(c); });
    }
  }

  async function draw(c: Card) {
    c.dirty = false;
    const W = Math.max(1, Math.round(c.sheet.clientWidth * devicePixelRatio));
    const H = Math.round((W * CANVAS.h) / CANVAS.w);
    const pl = project.pages[c.page.key];
    const rec = pl && photoRecs.get(pl.photoId);
    const bmp = rec ? await previewBitmap(rec) : undefined;
    if (!c.visible) return;
    if (c.canvas.width !== W || c.canvas.height !== H) { c.canvas.width = W; c.canvas.height = H; }
    const ctx = c.canvas.getContext('2d')!;
    ctx.setTransform(W / CANVAS.w, 0, 0, H / CANVAS.h, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    const photo = pl && rec && bmp ? { image: bmp, width: rec.width, height: rec.height, ...pl } : undefined;
    drawSpread(ctx, c.weeks[0], c.weeks[1], photo, RENDER_OPTS);
    if (photo && interacting === c.page.key) {
      // the whole photo, faint outside the frame, so it is clear what gets cut off
      const b = photoBox(pl, rec!);
      const dw = rec!.width * b.g.scale, dh = rec!.height * b.g.scale;
      ctx.save();
      ctx.globalAlpha = 0.4;
      ctx.translate(b.cx, b.cy);
      if (pl.rotation) ctx.rotate((pl.rotation * Math.PI) / 180);
      ctx.drawImage(bmp!, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
      drawFrame(ctx);
    }
    positionBox(c);
  }

  /** Dashed outline of the whole photo + resize handles on its corners (kept inside the page when far out). */
  function positionBox(c: Card) {
    const pl = project.pages[c.page.key];
    const rec = pl && photoRecs.get(pl.photoId);
    if (!pl || !rec) return;
    const b = photoBox(pl, rec);
    Object.assign(c.box.style, {
      left: pct(b.cx - b.w / 2, CANVAS.w), top: pct(b.cy - b.h / 2, CANVAS.h), width: pct(b.w, CANVAS.w), height: pct(b.h, CANVAS.h),
    });
    const M = 14;
    CORNERS.forEach(([, sx, sy], i) => {
      const x = Math.max(M, Math.min(CANVAS.w - M, b.cx + (sx * b.w) / 2));
      const y = Math.max(M, Math.min(CANVAS.h - M, b.cy + (sy * b.h) / 2));
      c.handles[i].style.left = pct(x, CANVAS.w);
      c.handles[i].style.top = pct(y, CANVAS.h);
    });
    if (document.activeElement !== c.slider) c.slider.value = String(zoomToSlider(pl.zoom));
    c.zoomPct.textContent = `${Math.round(b.g.zoom * 100)} %`;
  }

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const c = cards.get((e.target as HTMLElement).dataset.key!);
      if (!c) continue;
      c.visible = e.isIntersecting;
      if (c.visible) invalidate(c.page.key);
      else { c.canvas.width = 0; c.canvas.height = 0; c.dirty = true; } // free memory far away
    }
  }, { root: pageList, rootMargin: '1200px 0px' });
  cleanups.push(() => io.disconnect());
  let resizeTimer = 0;
  const ro = new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = window.setTimeout(() => invalidate(), 100); });
  ro.observe(pageList);
  cleanups.push(() => ro.disconnect());

  function buildPages() {
    pages = pagesFor(project.start, project.end);
    io.disconnect();
    cards.clear();
    pageList.replaceChildren(...pages.map(buildCard));
    for (const c of cards.values()) io.observe(c.el);
    updateHeader();
    renderTray();
  }

  function rebuildWeeks() {
    for (const c of cards.values()) c.weeks = weeksFor(c.page, project.events);
    invalidate();
  }

  function buildCard(page: Page): HTMLElement {
    const key = page.key;
    const btn = (label: string, tip: string, fn: () => void, needsPhoto = true) => {
      const b = h('button', { class: 'icon', title: tip, onclick: (e: Event) => { e.stopPropagation(); select(key); fn(); } }, label);
      if (needsPhoto) b.dataset.needsPhoto = '1';
      return b;
    };
    const slider = h('input', { type: 'range', class: 'zoom-slider', min: 0, max: 1000, value: 0, title: 'Velikost fotky', 'aria-label': 'Velikost fotky' });
    const zoomPct = h('span', { class: 'zoom-pct' }, '');
    slider.addEventListener('pointerdown', () => select(key));
    slider.addEventListener('input', () => {
      interacting = key;
      setZoom(key, sliderToZoom(Number(slider.value)));
    });
    slider.addEventListener('change', () => { interacting = null; invalidate(key); scheduleSave(); });
    const buttons = [
      btn('−', 'Zmenšit (−)', () => zoomBy(key, 1 / 1.15)),
      btn('+', 'Zvětšit (+)', () => zoomBy(key, 1.15)),
      btn('⟳', 'Otočit o 90° (R)', () => rotate(key)),
      btn('⊙', 'Na střed a původní velikost (0)', () => resetPlacement(key)),
      btn('✕', 'Odebrat fotku ze stránky (Delete)', () => removeFromPage(key)),
      btn('⬇', 'Stáhnout tuto stránku', () => downloadPage(page), false),
    ];
    const canvas = h('canvas', { class: 'sheet-canvas' });
    const overlay = h('div', {
      class: 'frame-overlay',
      style: `left:${pct(PHOTO.x, CANVAS.w)};top:${pct(PHOTO.y, CANVAS.h)};width:${pct(PHOTO.w, CANVAS.w)};height:${pct(PHOTO.h, CANVAS.h)}`,
    },
      h('div', { class: 'frame-hint' }, 'Přetáhněte sem fotku', h('br'), h('small', {}, 'nebo klikněte a vyberte')),
    );
    const box = h('div', { class: 'photo-box' });
    const handles = CORNERS.map(([n]) => h('div', { class: `handle ${n}`, title: 'Táhněte ven = větší, dovnitř = menší' }));
    const sheet = h('div', { class: 'sheet' }, canvas, overlay, h('div', { class: 'photo-clip' }, box), ...handles);
    const el = h('section', { class: 'page', 'data-key': key },
      h('div', { class: 'page-head' },
        h('b', {}, `Strana ${page.index + 1}`), h('span', { class: 'muted' }, ` / ${pages.length} · ${pageTitle(page)}`),
        h('span', { class: 'spacer' }),
        h('span', { class: 'zoom-box', title: 'Velikost fotky – posuňte, nebo táhněte za roh fotky' },
          h('span', { class: 'zoom-label' }, 'Velikost'), buttons[0], slider, buttons[1], zoomPct),
        ...buttons.slice(2),
      ),
      sheet,
    );
    const c: Card = { page, el, sheet, canvas, overlay, box, handles, slider, zoomPct, buttons, weeks: weeksFor(page, project.events), visible: false, dirty: true };
    cards.set(key, c);
    attachFrameEvents(c);
    CORNERS.forEach(([, sx, sy], i) => attachHandle(c, handles[i], sx, sy));
    attachDrop(c);
    updateCard(c);
    return el;
  }

  function updateCard(c: Card) {
    const has = !!project.pages[c.page.key];
    c.el.classList.toggle('has-photo', has);
    c.el.classList.toggle('selected', selected === c.page.key);
    for (const b of c.buttons) if (b.dataset.needsPhoto) b.disabled = !has;
    c.slider.disabled = !has;
    if (has) positionBox(c);
    else { c.slider.value = '0'; c.zoomPct.textContent = ''; }
  }

  function updateHeader() {
    title.textContent = project.name;
    document.title = `${project.name} – Fotokalendář`;
    range.textContent = pages.length ? `${fmtDate(pages[0].first)} – ${fmtDate(pages[pages.length - 1].last)}` : '';
    const filled = pages.filter((p) => project.pages[p.key]).length;
    progress.textContent = `${filled} / ${pages.length} stran s fotkou`;
    progress.classList.toggle('done', filled === pages.length && pages.length > 0);
  }

  function changed(key?: string) {
    if (key) { const c = cards.get(key); if (c) updateCard(c); } else for (const c of cards.values()) updateCard(c);
    invalidate(key);
    updateHeader();
    renderTray();
    scheduleSave();
  }

  // ---- selection & placement ops ---------------------------------------------------------
  function select(key: string | null) {
    if (selected === key) return;
    const prev = selected;
    selected = key;
    for (const k of [prev, key]) if (k) { const c = cards.get(k); if (c) updateCard(c); }
  }

  function clamp(pl: Placement) {
    const rec = photoRecs.get(pl.photoId);
    if (!rec) return;
    const g = photoGeometry({ ...pl, image: null, width: rec.width, height: rec.height });
    pl.zoom = g.zoom;
    pl.offsetX = g.offsetX;
    pl.offsetY = g.offsetY;
  }

  /** Zoom to `zoom`, keeping the photo point under (fx, fy) (frame px from the centre) in place. */
  function setZoom(key: string, zoom: number, fx = 0, fy = 0) {
    const pl = project.pages[key];
    if (!pl) return;
    const z0 = pl.zoom, z1 = Math.max(1, Math.min(MAX_ZOOM, zoom));
    pl.offsetX = fx - (fx - pl.offsetX) * (z1 / z0);
    pl.offsetY = fy - (fy - pl.offsetY) * (z1 / z0);
    pl.zoom = z1;
    clamp(pl);
    invalidate(key);
  }
  function zoomBy(key: string, f: number) {
    const pl = project.pages[key];
    if (pl) { setZoom(key, pl.zoom * f); scheduleSave(); }
  }
  function rotate(key: string) {
    const pl = project.pages[key];
    if (!pl) return;
    pl.rotation = ((pl.rotation + 90) % 360) as Placement['rotation'];
    clamp(pl);
    changed(key);
  }
  function resetPlacement(key: string) {
    const pl = project.pages[key];
    if (!pl) return;
    Object.assign(pl, { zoom: 1, offsetX: 0, offsetY: 0 });
    changed(key);
  }
  /** Takes the photo off the page (it stays in the tray); "Vrátit" in the message puts it back with its crop. */
  function removeFromPage(key: string) {
    const pl = project.pages[key];
    if (!pl) return;
    delete project.pages[key];
    changed(key);
    const no = pages.findIndex((p) => p.key === key) + 1;
    toast(`Fotka odebrána ze strany ${no}.`, 'info', 8000, {
      label: 'Vrátit',
      run: () => {
        if (project.pages[key] || pageOfPhoto(pl.photoId) || !project.photos.includes(pl.photoId)) return;
        project.pages[key] = pl;
        changed(key);
      },
    });
  }
  const newPlacement = (photoId: string): Placement => ({ photoId, zoom: 1, offsetX: 0, offsetY: 0, rotation: 0 });
  const pageOfPhoto = (photoId: string) => Object.keys(project.pages).find((k) => project.pages[k].photoId === photoId);

  /** Put a photo on a page. A photo already on another page moves (keeping its crop); photos swap pages. */
  function assignPhoto(key: string, photoId: string) {
    const from = pageOfPhoto(photoId);
    if (from === key) return;
    const existing = project.pages[key];
    project.pages[key] = from ? project.pages[from] : newPlacement(photoId);
    if (from) {
      if (existing) project.pages[from] = existing;
      else delete project.pages[from];
      changed(from);
    }
    changed(key);
  }

  function nudge(key: string, dx: number, dy: number) {
    const pl = project.pages[key];
    if (!pl) return;
    pl.offsetX += dx;
    pl.offsetY += dy;
    clamp(pl);
    invalidate(key);
    scheduleSave();
  }

  // ---- pointer interaction in the frame ------------------------------------------------
  function attachFrameEvents(c: Card) {
    const key = c.page.key;
    const ov = c.overlay;
    const pointers = new Map<number, { x: number; y: number }>();
    let mode: 'pan' | 'pinch' | null = null;
    let start = { zoom: 1, ox: 0, oy: 0, x: 0, y: 0, d: 1 };
    let moved = false;
    const k = () => CANVAS.w / c.sheet.clientWidth; // frame px per screen px
    const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) || 1;

    function begin(e: PointerEvent) {
      const pl = project.pages[key]!;
      const pts = [...pointers.values()];
      start = { zoom: pl.zoom, ox: pl.offsetX, oy: pl.offsetY, x: e.clientX, y: e.clientY, d: 1 };
      if (pts.length >= 2) { mode = 'pinch'; start.d = dist(pts[0], pts[1]); }
      else mode = 'pan';
      interacting = key;
    }

    ov.addEventListener('pointerdown', (e) => {
      select(key);
      if (!project.pages[key] || e.button !== 0) return;
      e.preventDefault();
      ov.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved = false;
      begin(e);
    });
    ov.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId) || !mode) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const pl = project.pages[key];
      if (!pl) return;
      moved = true;
      if (mode === 'pan') {
        pl.offsetX = start.ox + (e.clientX - start.x) * k();
        pl.offsetY = start.oy + (e.clientY - start.y) * k();
        clamp(pl);
        invalidate(key);
      } else {
        const pts = [...pointers.values()];
        if (pts.length < 2) return;
        const d = dist(pts[0], pts[1]);
        const z = Math.max(1, Math.min(MAX_ZOOM, (start.zoom * d) / start.d));
        pl.zoom = z;
        pl.offsetX = (start.ox * z) / start.zoom;
        pl.offsetY = (start.oy * z) / start.zoom;
        clamp(pl);
        invalidate(key);
      }
    });
    const end = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return;
      if (pointers.size === 1) {
        // pinch → continue panning with the remaining finger
        const [p] = [...pointers.values()];
        const pl = project.pages[key];
        if (pl) { mode = 'pan'; start = { zoom: pl.zoom, ox: pl.offsetX, oy: pl.offsetY, x: p.x, y: p.y, d: 1 }; }
      } else if (pointers.size === 0) {
        mode = null;
        interacting = null;
        invalidate(key);
        if (moved) scheduleSave();
      }
    };
    ov.addEventListener('pointerup', end);
    ov.addEventListener('pointercancel', end);
    ov.addEventListener('click', async () => {
      if (project.pages[key]) return;
      const files = await pickFiles('image/*', true);
      if (files.length) importFiles(files, key);
    });
    ov.addEventListener('dblclick', () => resetPlacement(key));
    ov.addEventListener('wheel', (e) => {
      const pl = project.pages[key];
      if (!pl || (selected !== key && !e.ctrlKey)) return; // otherwise the wheel scrolls the page list
      e.preventDefault();
      const r = ov.getBoundingClientRect();
      const s = PHOTO.w / r.width;
      const fx = (e.clientX - (r.left + r.width / 2)) * s, fy = (e.clientY - (r.top + r.height / 2)) * s;
      setZoom(key, pl.zoom * Math.exp(-e.deltaY * 0.0015), fx, fy);
      scheduleSave();
    }, { passive: false });
  }

  /**
   * Resize by dragging a corner of the photo: the opposite corner stays put and the dragged corner
   * follows the pointer (aspect ratio kept; the photo never gets smaller than the frame).
   */
  function attachHandle(c: Card, el: HTMLElement, sx: number, sy: number) {
    const key = c.page.key;
    let st: { z0: number; ax: number; ay: number; dx: number; dy: number; gx: number; gy: number } | null = null;
    const toPage = (e: PointerEvent) => {
      const r = c.sheet.getBoundingClientRect();
      return { x: ((e.clientX - r.left) * CANVAS.w) / r.width, y: ((e.clientY - r.top) * CANVAS.h) / r.height };
    };
    el.addEventListener('pointerdown', (e) => {
      const pl = project.pages[key];
      const rec = pl && photoRecs.get(pl.photoId);
      if (!pl || !rec || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      const b = photoBox(pl, rec);
      const corner = { x: b.cx + (sx * b.w) / 2, y: b.cy + (sy * b.h) / 2 };
      const anchor = { x: b.cx - (sx * b.w) / 2, y: b.cy - (sy * b.h) / 2 };
      const q = toPage(e);
      // g = where the real corner is relative to the pointer (the handle may sit at the page edge)
      st = { z0: pl.zoom, ax: anchor.x, ay: anchor.y, dx: corner.x - anchor.x, dy: corner.y - anchor.y, gx: corner.x - q.x, gy: corner.y - q.y };
      interacting = key;
      c.el.classList.add('resizing');
      invalidate(key);
    });
    el.addEventListener('pointermove', (e) => {
      const pl = project.pages[key];
      if (!st || !pl) return;
      const q = toPage(e);
      const px = q.x + st.gx - st.ax, py = q.y + st.gy - st.ay;
      const t0 = (px * st.dx + py * st.dy) / (st.dx * st.dx + st.dy * st.dy);
      const z = Math.max(1, Math.min(MAX_ZOOM, st.z0 * t0));
      const t = z / st.z0;
      pl.zoom = z;
      pl.offsetX = st.ax + (st.dx * t) / 2 - FRAME_CX;
      pl.offsetY = st.ay + (st.dy * t) / 2 - FRAME_CY;
      clamp(pl);
      invalidate(key);
    });
    const end = () => {
      if (!st) return;
      st = null;
      interacting = null;
      c.el.classList.remove('resizing');
      invalidate(key);
      scheduleSave();
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => resetPlacement(key));
  }

  // ---- drag & drop onto pages ------------------------------------------------------------
  function attachDrop(c: Card) {
    const el = c.el;
    const accepts = (e: DragEvent) => !!e.dataTransfer && (e.dataTransfer.types.includes(DRAG_TYPE) || e.dataTransfer.types.includes('Files'));
    el.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = e.dataTransfer!.types.includes(DRAG_TYPE) ? 'move' : 'copy';
      el.classList.add('drop-target');
    });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node)) el.classList.remove('drop-target'); });
    el.addEventListener('drop', (e) => {
      el.classList.remove('drop-target');
      if (!accepts(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const photoId = e.dataTransfer!.getData(DRAG_TYPE);
      select(c.page.key);
      if (photoId) assignPhoto(c.page.key, photoId);
      else if (e.dataTransfer!.files.length) importFiles(Array.from(e.dataTransfer!.files), c.page.key);
    });
  }
  // files dropped anywhere else go to the tray (and never make the browser open the file)
  listen('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  listen('drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    importFiles(Array.from(e.dataTransfer.files));
  });

  // ---- tray -----------------------------------------------------------------------------
  function renderTray() {
    const used = new Map<string, number>(); // photo → page number
    for (const p of pages) { const pl = project.pages[p.key]; if (pl) used.set(pl.photoId, p.index + 1); }
    const unusedCount = project.photos.filter((id) => !used.has(id)).length;
    trayCount.textContent = `(${project.photos.length}, nepoužité ${unusedCount})`;
    const items = project.photos
      .map((id) => photoRecs.get(id))
      .filter((r) => !!r)
      .filter((r) => !hideUsed || !used.has(r.id))
      .map((rec) => {
        const pageNo = used.get(rec.id);
        const elsewhere = others.filter((p) => p.photos.includes(rec.id)).map((p) => p.name);
        const tip = [rec.name, pageNo ? `Na straně ${pageNo} (kliknutím ji ukážete)` : 'Nepoužitá – přetáhněte ji na stránku',
          elsewhere.length ? `Je i v kalendáři: ${elsewhere.join(', ')}` : ''].filter(Boolean).join('\n');
        const item = h('div', { class: `thumb${pageNo ? ' used' : ''}`, draggable: 'true', title: tip },
          h('img', { src: thumbUrl(rec), alt: rec.name, draggable: false }),
          pageNo ? h('span', { class: 'thumb-badge' }, String(pageNo)) : null,
          elsewhere.length ? h('span', { class: 'thumb-other', title: `Je i v kalendáři: ${elsewhere.join(', ')}` }, '●') : null,
          h('button', { class: 'thumb-remove', title: 'Odebrat fotku z tohoto kalendáře', onclick: (e: Event) => { e.stopPropagation(); void removePhoto(rec.id); } }, '✕'),
        );
        item.addEventListener('dragstart', (e) => {
          e.dataTransfer!.setData(DRAG_TYPE, rec.id);
          e.dataTransfer!.effectAllowed = 'move';
          document.body.classList.add('dragging-photo');
        });
        item.addEventListener('dragend', () => document.body.classList.remove('dragging-photo'));
        item.addEventListener('click', () => {
          const key = pageOfPhoto(rec.id);
          if (key) { cards.get(key)?.el.scrollIntoView({ behavior: 'smooth', block: 'center' }); select(key); }
        });
        return item;
      });
    trayGrid.replaceChildren(...(items.length ? items : [
      h('div', { class: 'tray-empty' }, project.photos.length ? 'Všechny fotky jsou použité.' : 'Sem přetáhněte fotky z počítače, nebo klikněte na „Přidat fotky“.'),
    ]));
  }

  async function importFiles(files: File[], targetKey?: string) {
    files = files.slice().sort(byName);
    if (!files.length) return;
    const ids: string[] = [];
    for (let i = 0; i < files.length; i++) {
      trayStatus.textContent = `Načítám fotky… ${i + 1} / ${files.length}`;
      try {
        const rec = await importPhoto(files[i]);
        photoRecs.set(rec.id, rec);
        if (!project.photos.includes(rec.id)) project.photos.push(rec.id);
        ids.push(rec.id);
      } catch (e) {
        toast(e instanceof ImportError ? e.message : `${files[i].name}: chyba při načítání.`, 'error');
      }
    }
    trayStatus.textContent = '';
    void requestPersistence();
    if (targetKey && ids.length) {
      assignPhoto(targetKey, ids[0]);
      // the other dropped photos fill the next empty pages
      let i = pages.findIndex((p) => p.key === targetKey) + 1;
      for (const id of ids.slice(1)) {
        if (pageOfPhoto(id)) continue;
        while (i < pages.length && project.pages[pages[i].key]) i++;
        if (i >= pages.length) break;
        project.pages[pages[i].key] = newPlacement(id);
        i++;
      }
    }
    changed();
    if (ids.length > 1 || !targetKey) toast(`Přidáno fotek: ${ids.length}`);
  }

  async function removePhoto(photoId: string) {
    const key = pageOfPhoto(photoId);
    if (key && !(await confirmDialog('Odebrat fotku?', `Fotka je na straně ${pages.findIndex((p) => p.key === key) + 1}. Odebrat ji z kalendáře?`, 'Odebrat', true))) return;
    if (key) delete project.pages[key];
    project.photos = project.photos.filter((id) => id !== photoId);
    changed();
  }

  function autofill() {
    const usedIds = new Set(Object.values(project.pages).map((p) => p.photoId));
    const unused = project.photos.filter((id) => !usedIds.has(id));
    const empty = pages.filter((p) => !project.pages[p.key]);
    const n = Math.min(unused.length, empty.length);
    if (!n) { toast(unused.length ? 'Žádná stránka není prázdná.' : 'Nejsou žádné nepoužité fotky.'); return; }
    for (let i = 0; i < n; i++) project.pages[empty[i].key] = newPlacement(unused[i]);
    changed();
    toast(`Rozmístěno fotek: ${n}`);
  }

  // ---- keyboard --------------------------------------------------------------------------
  listen('keydown', (e) => {
    if (!selected || document.querySelector('dialog[open]')) return;
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select')) return;
    const key = selected;
    const step = e.shiftKey ? 40 : 8;
    const actions: Record<string, () => void> = {
      '+': () => zoomBy(key, 1.1), '=': () => zoomBy(key, 1.1), '-': () => zoomBy(key, 1 / 1.1),
      ArrowLeft: () => nudge(key, -step, 0), ArrowRight: () => nudge(key, step, 0),
      ArrowUp: () => nudge(key, 0, -step), ArrowDown: () => nudge(key, 0, step),
      r: () => rotate(key), R: () => rotate(key), '0': () => resetPlacement(key),
      Delete: () => removeFromPage(key), Escape: () => select(null), // no Backspace: too easy to hit by mistake
    };
    const f = actions[e.key];
    if (f && (project.pages[key] || e.key === 'Escape')) { e.preventDefault(); f(); }
  });
  listen('pointerdown', (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest('.page') && !t.closest('dialog') && !t.closest('.tray')) select(null);
  });

  // ---- settings, single page download, export -----------------------------------------------
  async function openEvents() {
    await flush();
    const list = await eventsDialog(project);
    if (!list) return;
    project.events = list;
    await loadIcons(list.map((e) => e.icon));
    rebuildWeeks();
    dirty = true;
    await flush();
    toast('Narozeniny a svátky uloženy.');
  }

  async function openSettings() {
    await flush();
    const p = await projectDialog(project);
    if (!p) return;
    project = p;
    buildPages();
    toast('Nastavení uloženo.');
  }

  async function downloadPage(page: Page) {
    const c = await renderFull(page, project);
    download(await encode(c, project.format, !!project.pages[page.key]), fileName(page, project.format));
  }

  async function exportDialog() {
    await flush();
    const filled = pages.filter((p) => project.pages[p.key]);
    const formats = formatRadios('xformat', project.format);
    const scope = h('div', { class: 'radios' },
      h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'scope', value: 'all', checked: true }), ` všechny strany (${pages.length})`),
      h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'scope', value: 'filled', disabled: !filled.length }), ` jen strany s fotkou (${filled.length})`),
    );
    const bar = h('div', { class: 'progress-bar' });
    const progressText = h('div', { class: 'hint' });
    const missing = pages.length - filled.length;
    const nameHint = h('p', { class: 'hint' });
    const updateHint = () => {
      const fmt = (formats.querySelector('input:checked') as HTMLInputElement).value as Format;
      nameHint.textContent = `Soubory se jmenují jako dosud, např. ${fileName(pages[0], fmt)}. Velikost 1863 × 842 bodů.`;
    };
    formats.addEventListener('change', updateHint);
    updateHint();
    const body = h('div', { class: 'form' },
      h('div', { class: 'field' }, h('span', {}, 'Formát'), formats),
      h('div', { class: 'field' }, h('span', {}, 'Které strany'), scope),
      missing ? h('p', { class: 'form-warning' }, `${missing} ${plural(missing, 'strana zatím nemá', 'strany zatím nemají', 'stran zatím nemá')} fotku – ${plural(missing, 'vyjde', 'vyjdou', 'vyjde')} s prázdným rámečkem.`) : null,
      nameHint,
      h('div', { class: 'progress' }, bar),
      progressText,
    );
    let busy = false;
    const buttons = [
      { label: 'Zavřít', value: 'cancel' },
      ...(canPickFolder() ? [{ label: 'Uložit do složky…', value: 'folder' }] : []),
      { label: 'Stáhnout jako ZIP', value: 'zip', kind: 'primary' as const },
    ];
    await modal('Export pro tisk', body, buttons, {
      validate: async (v) => {
        if (busy) return false;
        if (v === 'cancel') return true;
        const fmt = (body.querySelector('input[name=xformat]:checked') as HTMLInputElement).value as Format;
        const which = (body.querySelector('input[name=scope]:checked') as HTMLInputElement).value === 'filled' ? filled : pages;
        let sink: Sink;
        try {
          sink = v === 'folder' ? await folderSink() : zipSink(`${safeName(project.name)}.zip`);
        } catch {
          return false; // folder picker cancelled
        }
        busy = true;
        body.closest('dialog')!.classList.add('busy');
        if (fmt !== project.format) { project.format = fmt; scheduleSave(); }
        try {
          await exportPages(project, which, fmt, sink, (done, total) => {
            bar.style.width = pct(done, total);
            progressText.textContent = done < total ? `Připravuji stranu ${done + 1} z ${total}…` : 'Hotovo.';
          });
          const n = `${which.length} ${plural(which.length, 'obrázek', 'obrázky', 'obrázků')}`;
          toast(v === 'folder' ? `Do složky ${plural(which.length, 'uložen', 'uloženy', 'uloženo')} ${n}.` : `${plural(which.length, 'Stažen', 'Staženy', 'Staženo')} ${n} (ZIP).`);
        } catch (e) {
          toast(`Export se nepodařil: ${(e as Error).message}`, 'error');
        } finally {
          busy = false;
          body.closest('dialog')?.classList.remove('busy');
        }
        return false; // keep the dialog open to show "Hotovo"
      },
    });
  }

  buildPages();

  return () => {
    void flush().finally(() => heldLock.release());
    for (const f of cleanups) f();
    releaseImages();
  };
}
