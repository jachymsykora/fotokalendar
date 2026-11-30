/** Importing photos (dedupe, orientation, downscale, thumbnail) and decoded-image caches. */
import { db } from './db.ts';
import type { PhotoRec } from './model.ts';
import { newId } from './model.ts';

/** Stored photos keep at most this many px on the short edge (enough for 4× zoom in the 696 px frame). */
const MAX_SHORT_EDGE = 2800;
const THUMB_EDGE = 320;
/** On-screen previews: short edge in px. */
const PREVIEW_SHORT_EDGE = 900;

export function canvasToBlob(c: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('encoding failed'))), type, quality),
  );
}

async function sha256(buf: ArrayBuffer): Promise<string> {
  if (!crypto.subtle) return newId(); // insecure context: no dedupe
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

function scaled(bmp: ImageBitmap, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  return c;
}

export class ImportError extends Error {}

/**
 * Stores a photo file (once per content, shared by all projects) and returns its record.
 * The photo is re-encoded as JPEG with the camera orientation applied (this also drops EXIF/GPS data).
 */
export async function importPhoto(file: File): Promise<PhotoRec> {
  if (/\.(heic|heif)$/i.test(file.name) || /hei[cf]/i.test(file.type))
    throw new ImportError(`${file.name}: formát HEIC (iPhone) prohlížeč neumí otevřít. Uložte fotku jako JPG.`);
  if (file.type && !file.type.startsWith('image/')) throw new ImportError(`${file.name}: není obrázek.`);
  const buf = await file.arrayBuffer();
  const id = await sha256(buf);
  const existing = await db.getPhoto(id);
  if (existing) return existing;

  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([buf], { type: file.type }), { imageOrientation: 'from-image' });
  } catch {
    throw new ImportError(`${file.name}: obrázek se nepodařilo otevřít.`);
  }
  const k = Math.min(1, MAX_SHORT_EDGE / Math.min(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const blob = await canvasToBlob(scaled(bmp, w, h), 'image/jpeg', 0.92);
  const t = THUMB_EDGE / Math.max(w, h);
  const thumb = await canvasToBlob(scaled(bmp, Math.round(w * t), Math.round(h * t)), 'image/jpeg', 0.85);
  bmp.close();
  const rec: PhotoRec = { id, blob, thumb, width: w, height: h, name: file.name, added: Date.now() };
  await db.putPhoto(rec);
  return rec;
}

/** Photo records (metadata + blobs) kept in memory while a project is open. */
export const photoRecs = new Map<string, PhotoRec>();

export async function loadPhotoRecs(ids: string[]) {
  for (const id of ids) {
    if (photoRecs.has(id)) continue;
    const r = await db.getPhoto(id);
    if (r) photoRecs.set(id, r);
  }
}

// ---- thumbnails (object URLs) -----------------------------------------------------------
const thumbUrls = new Map<string, string>();
export function thumbUrl(rec: PhotoRec): string {
  let u = thumbUrls.get(rec.id);
  if (!u) thumbUrls.set(rec.id, (u = URL.createObjectURL(rec.thumb)));
  return u;
}

// ---- on-screen previews (small LRU of decoded bitmaps) ------------------------------------
const PREVIEW_CACHE = 24;
const previews = new Map<string, Promise<ImageBitmap>>();

export function previewBitmap(rec: PhotoRec): Promise<ImageBitmap> {
  let p = previews.get(rec.id);
  if (p) {
    previews.delete(rec.id); // most recently used goes last
    previews.set(rec.id, p);
    return p;
  }
  const k = Math.min(1, PREVIEW_SHORT_EDGE / Math.min(rec.width, rec.height));
  p = createImageBitmap(rec.blob, {
    resizeWidth: Math.round(rec.width * k),
    resizeHeight: Math.round(rec.height * k),
    resizeQuality: 'high',
  });
  previews.set(rec.id, p);
  while (previews.size > PREVIEW_CACHE) {
    const [oldId, old] = previews.entries().next().value!;
    previews.delete(oldId);
    old.then((b) => b.close()).catch(() => {});
  }
  return p;
}

/** Frees all cached images (when leaving a project). */
export function releaseImages() {
  for (const p of previews.values()) p.then((b) => b.close()).catch(() => {});
  previews.clear();
  for (const u of thumbUrls.values()) URL.revokeObjectURL(u);
  thumbUrls.clear();
  photoRecs.clear();
}
