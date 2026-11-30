/** Full-size rendering, GIF/PNG/JPEG encoding, ZIP/folder export, project backup and restore. */
import { GIFEncoder, quantize } from 'gifenc';
import { Zip, ZipPassThrough, strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { CANVAS, PHOTO } from '../../src/layout.ts';
import { drawSpread, type RenderOptions } from '../../src/render.ts';
import { db, saveExisting } from './db.ts';
import { BUILTIN, NO_ICON, loadIcons } from './icons.ts';
import type { CalEvent, EventKind, FamilyEvent, Format, Page, PhotoRec, Placement, Project, Rotation } from './model.ts';
import { FORMATS, KINDS, familyToEvents, newId, weeksFor } from './model.ts';
import { canvasToBlob } from './photos.ts';

/** Arial as in the template; metric-compatible fallbacks for computers without it. */
export const RENDER_OPTS: RenderOptions = { fontFamily: 'Arial, "Liberation Sans", Arimo, Helvetica, sans-serif' };

export const fileName = (page: Page, format: Format) => `${page.name}.${FORMATS[format].ext}`;
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'kalendar';

export function download(data: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** Renders one page at full size (1863 × 842) with the full-resolution photo. */
export async function renderFull(page: Page, project: Project): Promise<HTMLCanvasElement> {
  const c = document.createElement('canvas');
  c.width = CANVAS.w;
  c.height = CANVAS.h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  await loadIcons(project.events.map((e) => e.icon));
  const [l, r] = weeksFor(page, project.events);
  const pl = project.pages[page.key];
  const rec = pl && (await db.getPhoto(pl.photoId));
  if (pl && rec) {
    const bmp = await createImageBitmap(rec.blob);
    drawSpread(ctx, l, r, { image: bmp, width: rec.width, height: rec.height, ...pl }, RENDER_OPTS);
    bmp.close();
  } else {
    drawSpread(ctx, l, r, undefined, RENDER_OPTS);
  }
  return c;
}

export async function encode(c: HTMLCanvasElement, format: Format, hasPhoto: boolean): Promise<Blob> {
  if (format === 'png') return canvasToBlob(c, 'image/png');
  if (format === 'jpeg') return canvasToBlob(c, 'image/jpeg', 0.92);
  const img = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
  return new Blob([encodeGif(img, hasPhoto) as BlobPart], { type: 'image/gif' });
}

// ---- GIF -----------------------------------------------------------------------------
/**
 * GIF has at most 256 colours. Without a photo the page is quantized as a whole (like option B).
 * With a photo, 48 colours go to the calendar part and the rest to the photo, and only the photo
 * is dithered (Floyd–Steinberg), so text and lines stay clean while the photo avoids colour bands.
 */
function encodeGif(img: ImageData, hasPhoto: boolean): Uint8Array {
  const { width: W, height: H, data } = img;
  const { x: px, y: py, w: pw, h: ph } = PHOTO;
  const inPhoto = (x: number, y: number) => hasPhoto && x >= px && x < px + pw && y >= py && y < py + ph;

  let palette: number[][];
  let photoFrom = 0;
  if (!hasPhoto) {
    palette = quantize(data, 256);
  } else {
    const photo = new Uint8ClampedArray(pw * ph * 4);
    const rest = new Uint8ClampedArray((W * H - pw * ph) * 4);
    let o = 0;
    for (let y = 0; y < H; y++) {
      const row = y * W * 4;
      if (y >= py && y < py + ph) {
        photo.set(data.subarray(row + px * 4, row + (px + pw) * 4), (y - py) * pw * 4);
        rest.set(data.subarray(row, row + px * 4), o);
        o += px * 4;
        rest.set(data.subarray(row + (px + pw) * 4, row + W * 4), o);
        o += (W - px - pw) * 4;
      } else {
        rest.set(data.subarray(row, row + W * 4), o);
        o += W * 4;
      }
    }
    const restPal = quantize(rest, 64); // text, lines, red and the pictures of special days
    photoFrom = restPal.length;
    palette = [...restPal, ...quantize(photo, 256 - restPal.length)];
  }
  const nearest = makeNearest(palette, 0, palette.length);
  // the photo only uses its own colours (calendar reds/greys would show up as stray dots)
  const nearestPhoto = makeNearest(palette, photoFrom, palette.length);
  const index = new Uint8Array(W * H);

  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (inPhoto(x, y)) continue;
      const i = y * W + x;
      index[i] = nearest(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    }

  if (hasPhoto) {
    const buf = new Float32Array(pw * ph * 3);
    for (let y = 0; y < ph; y++)
      for (let x = 0; x < pw; x++) {
        const s = ((py + y) * W + px + x) * 4, d = (y * pw + x) * 3;
        buf[d] = data[s];
        buf[d + 1] = data[s + 1];
        buf[d + 2] = data[s + 2];
      }
    const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
    const spread = (x: number, y: number, er: number, eg: number, eb: number, k: number) => {
      if (x < 0 || x >= pw || y >= ph) return;
      const d = (y * pw + x) * 3;
      buf[d] += er * k;
      buf[d + 1] += eg * k;
      buf[d + 2] += eb * k;
    };
    for (let y = 0; y < ph; y++)
      for (let x = 0; x < pw; x++) {
        const d = (y * pw + x) * 3;
        const r = clamp(buf[d]), g = clamp(buf[d + 1]), b = clamp(buf[d + 2]);
        const k = nearestPhoto(r | 0, g | 0, b | 0);
        index[(py + y) * W + px + x] = k;
        const [pr, pg, pb] = palette[k];
        const er = r - pr, eg = g - pg, eb = b - pb;
        spread(x + 1, y, er, eg, eb, 7 / 16);
        spread(x - 1, y + 1, er, eg, eb, 3 / 16);
        spread(x, y + 1, er, eg, eb, 5 / 16);
        spread(x + 1, y + 1, er, eg, eb, 1 / 16);
      }
  }

  const gif = GIFEncoder();
  gif.writeFrame(index, W, H, { palette, repeat: -1 });
  gif.finish();
  return gif.bytes();
}

/** Nearest colour among palette[from..to) (weighted RGB distance), cached on 6 bits per channel. */
function makeNearest(palette: number[][], from: number, to: number) {
  const cache = new Int16Array(1 << 18).fill(-1);
  return (r: number, g: number, b: number) => {
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    const hit = cache[key];
    if (hit >= 0) return hit;
    let best = from, bestD = Infinity;
    for (let i = from; i < to; i++) {
      const c = palette[i];
      const dr = r - c[0], dg = g - c[1], db = b - c[2];
      const dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (dist < bestD) { bestD = dist; best = i; }
    }
    cache[key] = best;
    return best;
  };
}

// ---- exporting many pages ------------------------------------------------------------
export type Sink = { write(name: string, blob: Blob): Promise<void>; close(): Promise<void> };

export function zipSink(zipName: string): Sink {
  const files: Zippable = {};
  return {
    async write(name, blob) {
      files[name] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }]; // images are compressed already
    },
    async close() {
      download(new Blob([zipSync(files) as BlobPart], { type: 'application/zip' }), zipName);
    },
  };
}

type DirHandle = {
  getFileHandle(name: string, o: { create: boolean }): Promise<{
    createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }>;
  }>;
};
export const canPickFolder = () => 'showDirectoryPicker' in window;

/** Must be called directly from a click (the browser asks for the folder). */
export async function folderSink(): Promise<Sink> {
  const dir: DirHandle = await (window as unknown as {
    showDirectoryPicker(o: object): Promise<DirHandle>;
  }).showDirectoryPicker({ mode: 'readwrite', id: 'fotokalendar' });
  return {
    async write(name, blob) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(blob);
      await w.close();
    },
    async close() {},
  };
}

export async function exportPages(
  project: Project, pages: Page[], format: Format, sink: Sink,
  onProgress: (done: number, total: number) => void,
) {
  for (let i = 0; i < pages.length; i++) {
    onProgress(i, pages.length);
    await new Promise((r) => setTimeout(r)); // let the progress bar repaint
    const c = await renderFull(pages[i], project);
    await sink.write(fileName(pages[i], format), await encode(c, format, !!project.pages[pages[i].key]));
  }
  await sink.close();
  onProgress(pages.length, pages.length);
}

// ---- backup / restore ----------------------------------------------------------------
/**
 * A backup is a zip with photos (`fotky/`, `nahledy/`) and either `kalendar.json` (one calendar: `project`)
 * or `kalendare.json` (all calendars: `projects`). Version 1 had app-wide family anniversaries in `family`.
 */
type BackupMeta = {
  app: 'fotokalendar';
  version: 1 | 2 | 3;
  project?: Omit<Project, 'id'>;
  projects?: Project[];
  photos: Omit<PhotoRec, 'blob' | 'thumb'>[];
  family?: FamilyEvent[];
};
const ONE = 'kalendar.json', ALL = 'kalendare.json';

/** Builds the zip piece by piece (photos are already JPEG: stored, not compressed). */
async function buildZip(jsonName: string, meta: BackupMeta, recs: PhotoRec[]): Promise<Blob> {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((err, chunk) => { if (err) throw err; chunks.push(chunk); });
  const add = (name: string, data: Uint8Array) => {
    const f = new ZipPassThrough(name);
    zip.add(f);
    f.push(data, true);
  };
  add(jsonName, strToU8(JSON.stringify(meta, null, 1)));
  for (const r of recs) {
    add(`fotky/${r.id}.jpg`, new Uint8Array(await r.blob.arrayBuffer()));
    add(`nahledy/${r.id}.jpg`, new Uint8Array(await r.thumb.arrayBuffer()));
  }
  zip.end();
  return new Blob(chunks as BlobPart[], { type: 'application/zip' });
}

async function photoRecsOf(ids: string[]) {
  return (await Promise.all([...new Set(ids)].map((id) => db.getPhoto(id)))).filter((r): r is PhotoRec => !!r);
}
const photoMeta = (recs: PhotoRec[]) => recs.map(({ blob: _b, thumb: _t, ...m }) => m);

/** Remember when each calendar was last backed up (does not count as an edit). */
async function markBackedUp(projects: Project[]) {
  const t = Date.now();
  for (const p of projects) {
    p.backedUp = t;
    await saveExisting(p);
  }
}

/** Downloads a backup of one calendar. */
export async function backupProject(project: Project) {
  const recs = await photoRecsOf(project.photos);
  const { id: _id, ...rest } = project;
  const blob = await buildZip(ONE, { app: 'fotokalendar', version: 3, project: rest, photos: photoMeta(recs) }, recs);
  download(blob, `${safeName(project.name)} - zaloha.zip`);
  await markBackedUp([project]);
}

export type BackupDir = { name: string; queryPermission?(o: object): Promise<string>; requestPermission?(o: object): Promise<string> } & DirHandle;

/** Asks for a folder for backups (call directly from a click). */
export async function pickBackupDir(): Promise<BackupDir> {
  return (window as unknown as { showDirectoryPicker(o: object): Promise<BackupDir> })
    .showDirectoryPicker({ mode: 'readwrite', id: 'fotokalendar-zaloha', startIn: 'documents' });
}

/** May we write into a remembered folder? Asks the browser if needed (call from a click). */
export async function canWriteTo(dir: BackupDir): Promise<boolean> {
  const o = { mode: 'readwrite' };
  if ((await dir.queryPermission?.(o)) === 'granted') return true;
  return (await dir.requestPermission?.(o)) === 'granted';
}

/** Backup of all calendars in one file, downloaded or written into a folder. Returns the file name. */
export async function backupAll(dir?: BackupDir): Promise<string> {
  const projects = await db.listProjects();
  const recs = await photoRecsOf(projects.flatMap((p) => p.photos));
  const blob = await buildZip(ALL, { app: 'fotokalendar', version: 3, projects, photos: photoMeta(recs) }, recs);
  const name = `Fotokalendář záloha ${new Date().toLocaleDateString('sv-SE')}.zip`; // YYYY-MM-DD sorts well
  if (dir) {
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await w.write(blob);
    await w.close();
  } else {
    download(blob, name);
  }
  await markBackedUp(projects);
  return name;
}

export function uniqueName(name: string, taken: string[]): string {
  const lower = new Set(taken.map((t) => t.toLocaleLowerCase('cs')));
  if (!lower.has(name.toLocaleLowerCase('cs'))) return name;
  for (let i = 2; ; i++) if (!lower.has(`${name} (${i})`.toLocaleLowerCase('cs'))) return `${name} (${i})`;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Only well-formed events survive (a damaged or edited backup must not break the editor). */
function cleanEvents(raw: unknown): CalEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObj).filter((e) =>
    typeof e.text === 'string' && typeof e.date === 'string' && ISO.test(e.date) && typeof e.icon === 'string' &&
    (e.icon === NO_ICON || e.icon in BUILTIN || e.icon.startsWith('data:image/')) && typeof e.kind === 'string' && e.kind in KINDS,
  ).map((e) => ({
    id: typeof e.id === 'string' ? e.id : newId(), kind: e.kind as EventKind, date: e.date as string, yearly: e.yearly !== false,
    text: e.text as string, age: !!e.age, red: !!e.red, icon: e.icon as string,
  }));
}

/** A calendar from a backup, checked field by field; null when unusable. */
function cleanProject(raw: unknown, family: FamilyEvent[] | undefined, present: Set<string>): Omit<Project, 'id'> | null {
  if (!isObj(raw) || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  if (typeof raw.start !== 'string' || !ISO.test(raw.start) || typeof raw.end !== 'string' || !ISO.test(raw.end)) return null;
  const pages: Record<string, Placement> = {};
  for (const [k, v] of Object.entries(isObj(raw.pages) ? raw.pages : {})) {
    if (!/^\d{4}-W\d{2}$/.test(k) || !isObj(v) || typeof v.photoId !== 'string' || !present.has(v.photoId)) continue;
    const rot = [0, 90, 180, 270].includes(v.rotation as number) ? (v.rotation as Rotation) : 0;
    pages[k] = { photoId: v.photoId, zoom: num(v.zoom, 1), offsetX: num(v.offsetX, 0), offsetY: num(v.offsetY, 0), rotation: rot };
  }
  const events = Array.isArray(raw.events) ? cleanEvents(raw.events) : raw.family !== false ? familyToEvents(family ?? []) : [];
  const now = Date.now();
  return {
    name: raw.name.trim(), start: raw.start, end: raw.end,
    format: typeof raw.format === 'string' && raw.format in FORMATS ? (raw.format as Format) : 'gif',
    created: num(raw.created, now), updated: num(raw.updated, now), events, pages,
    photos: Array.isArray(raw.photos) ? raw.photos.filter((id): id is string => typeof id === 'string' && present.has(id)) : [],
  };
}

/**
 * Restores a backup. One calendar: always added as a new calendar (photos already stored are reused).
 * All calendars: calendars that are still here (same calendar) are skipped, the others are added.
 */
export async function restoreBackup(file: File): Promise<{ restored: Project[]; skipped: string[] }> {
  const notBackup = () => new Error('Tento soubor není záloha kalendáře.');
  let z: Record<string, Uint8Array>, meta: BackupMeta;
  try {
    z = unzipSync(new Uint8Array(await file.arrayBuffer()));
    meta = JSON.parse(strFromU8(z[ALL] ?? z[ONE]));
  } catch {
    throw notBackup();
  }
  const all = !!z[ALL];
  if (meta?.app !== 'fotokalendar' || !Array.isArray(meta.photos) || (all ? !Array.isArray(meta.projects) : !meta.project))
    throw notBackup();
  for (const m of meta.photos) {
    if (!isObj(m) || typeof m.id !== 'string' || (await db.hasPhoto(m.id))) continue;
    const blob = z[`fotky/${m.id}.jpg`], thumb = z[`nahledy/${m.id}.jpg`];
    if (!blob || !thumb) continue;
    await db.putPhoto({
      id: m.id, name: String(m.name ?? ''), width: num(m.width, 1), height: num(m.height, 1), added: num(m.added, Date.now()),
      blob: new Blob([blob as BlobPart], { type: 'image/jpeg' }),
      thumb: new Blob([thumb as BlobPart], { type: 'image/jpeg' }),
    });
  }
  const present = new Set((await db.photoIds()).map(String));
  const existing = await db.listProjects();
  const names = existing.map((p) => p.name);
  const restored: Project[] = [], skipped: string[] = [];
  for (const raw of (all ? meta.projects! : [meta.project]) as unknown[]) {
    const clean = cleanProject(raw, meta.family, present);
    if (!clean) continue;
    const oldId = isObj(raw) && typeof raw.id === 'string' ? raw.id : '';
    if (all && oldId && existing.some((p) => p.id === oldId)) { skipped.push(clean.name); continue; }
    const updated = all ? clean.updated : Date.now();
    const project: Project = {
      ...clean, id: all && oldId ? oldId : newId(), name: uniqueName(clean.name, names), updated, backedUp: updated,
    };
    names.push(project.name);
    await db.putProject(project);
    restored.push(project);
  }
  if (!restored.length && !skipped.length) throw notBackup();
  return { restored, skipped };
}
