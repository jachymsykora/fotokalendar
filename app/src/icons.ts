/**
 * Pictures for special days: built-in vector icons (same look on every computer, crisp at any size)
 * and the user's own pictures (stored inline as small PNG data URLs). Images are loaded once and cached,
 * because the canvas renderer needs them ready (synchronously).
 */
import { canvasToBlob } from './photos.ts';

const O = 'stroke="#2b2b2b" stroke-width="1.6" stroke-linejoin="round"';
const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="128" height="128">${body}</svg>`;

export const BUILTIN = {
  cake: {
    label: 'Dort',
    svg: svg(`
      <path d="M21.5 3.5c3.2 3.8 3.4 6.3 0 8.4c-3.4-2.1-3.2-4.6 0-8.4z" fill="#ffb300" ${O}/>
      <path d="M32 2c3.2 3.8 3.4 6.3 0 8.4c-3.4-2.1-3.2-4.6 0-8.4z" fill="#ffb300" ${O}/>
      <path d="M42.5 3.5c3.2 3.8 3.4 6.3 0 8.4c-3.4-2.1-3.2-4.6 0-8.4z" fill="#ffb300" ${O}/>
      <rect x="19.5" y="13" width="4" height="14" rx="1" fill="#42a5f5" ${O}/>
      <rect x="30" y="11.5" width="4" height="15.5" rx="1" fill="#ec407a" ${O}/>
      <rect x="40.5" y="13" width="4" height="14" rx="1" fill="#66bb6a" ${O}/>
      <rect x="8" y="27" width="48" height="27" rx="3.5" fill="#f8bbd0" ${O}/>
      <path d="M8 31c0-2.5 1.5-4 4-4h40c2.5 0 4 1.5 4 4v3c-2.7 3.4-5.3 3.4-8 0c-2.7 3.4-5.3 3.4-8 0c-2.7 3.4-5.3 3.4-8 0c-2.7 3.4-5.3 3.4-8 0c-2.7 3.4-5.3 3.4-8 0c-2.7 3.4-5.3 3.4-8 0z" fill="#fff" ${O}/>
      <rect x="8.8" y="43" width="46.4" height="4" fill="#d81b60"/>
      <rect x="3" y="54" width="58" height="5.5" rx="2.7" fill="#a1887f" ${O}/>`),
  },
  flower: {
    label: 'Květina',
    svg: svg(`
      <path d="M32 36c0 8 0 16 0 25" fill="none" stroke="#2e7d32" stroke-width="4" stroke-linecap="round"/>
      <path d="M32 52c-3-7-10-10-17-9c2 7 9 11 17 9z" fill="#66bb6a" ${O}/>
      <path d="M32 47c3-6 9-8 15-7c-2 6-8 9-15 7z" fill="#66bb6a" ${O}/>
      ${[0, 60, 120, 180, 240, 300].map((a) => `<ellipse cx="32" cy="12" rx="7" ry="10.5" transform="rotate(${a} 32 23)" fill="#e53935" ${O}/>`).join('')}
      <circle cx="32" cy="23" r="7" fill="#fdd835" ${O}/>`),
  },
  heart: {
    label: 'Srdce',
    svg: svg(`<path d="M32 57C11 42 4 30 9.5 19.5C15 9.5 27 10 32 19c5-9 17-9.5 22.5 0.5C60 30 53 42 32 57z" fill="#e53935" ${O}/>
      <path d="M17 20c2.5-3.5 6.5-4 9-2.5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" opacity="0.7"/>`),
  },
  rings: {
    label: 'Prstýnky',
    svg: svg(`
      <circle cx="24" cy="38" r="15" fill="none" stroke="#2b2b2b" stroke-width="8"/>
      <circle cx="24" cy="38" r="15" fill="none" stroke="#f9c22e" stroke-width="5"/>
      <circle cx="40" cy="38" r="15" fill="none" stroke="#2b2b2b" stroke-width="8"/>
      <circle cx="40" cy="38" r="15" fill="none" stroke="#f9c22e" stroke-width="5"/>      <path d="M40 8l6 5l-6 9l-6-9z" fill="#b3e5fc" ${O}/>`),
  },
  candle: {
    label: 'Svíčka',
    svg: svg(`
      <path d="M32 4c5 6 5.5 10 0 14c-5.5-4-5-8 0-14z" fill="#ffb300" ${O}/>
      <path d="M32 10c2 2.5 2 4.3 0 6c-2-1.7-2-3.5 0-6z" fill="#fff59d"/>
      <path d="M32 18v4" stroke="#2b2b2b" stroke-width="1.6"/>
      <rect x="24" y="22" width="16" height="30" rx="2" fill="#fafafa" ${O}/>
      <path d="M12 52h40l-4 8H16z" fill="#b71c1c" ${O}/>`),
  },
  star: {
    label: 'Hvězda',
    svg: svg(`<path d="M32 4l8.2 17.6l19.3 2.3l-14.2 13.2l3.8 19L32 46.6L14.9 56.1l3.8-19L4.5 23.9l19.3-2.3z" fill="#fbc02d" ${O}/>`),
  },
  gift: {
    label: 'Dárek',
    svg: svg(`
      <rect x="7" y="24" width="50" height="11" rx="1.5" fill="#e53935" ${O}/>
      <rect x="10" y="35" width="44" height="24" fill="#e53935" ${O}/>
      <rect x="28.5" y="24" width="7" height="35" fill="#fdd835" ${O}/>
      <path d="M32 24c-6-10-17-11-16-4c1 5 10 4 16 4zM32 24c6-10 17-11 16-4c-1 5-10 4-16 4z" fill="#fdd835" ${O}/>`),
  },
  clover: {
    label: 'Čtyřlístek',
    svg: svg(`
      <path d="M32 34c4 8 8 16 14 24" fill="none" stroke="#2e7d32" stroke-width="4" stroke-linecap="round"/>
      ${[0, 90, 180, 270].map((a) => `<path d="M32 32c-9-2-15-9-11-15c3-4 9-3 11 2c2-5 8-6 11-2c4 6-2 13-11 15z" transform="rotate(${a} 32 32)" fill="#43a047" ${O}/>`).join('')}`),
  },
} as const;

export type BuiltinIcon = keyof typeof BUILTIN;
export const NO_ICON = 'none';

const isBuiltin = (icon: string): icon is BuiltinIcon => icon in BUILTIN;
const svgUrl = (s: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`;

/** URL for an <img>, or '' for no picture. */
export function iconSrc(icon: string): string {
  if (icon.startsWith('data:image/')) return icon;
  return isBuiltin(icon) ? svgUrl(BUILTIN[icon].svg) : '';
}

type Entry = { img: HTMLImageElement; ok: boolean; ready: Promise<void> };
const cache = new Map<string, Entry>();

function load(icon: string): Entry | undefined {
  const src = iconSrc(icon);
  if (!src) return undefined;
  let e = cache.get(icon);
  if (!e) {
    const img = new Image();
    img.src = src;
    const entry: Entry = { img, ok: false, ready: Promise.resolve() };
    entry.ready = img.decode().then(() => { entry.ok = true; }, () => { entry.ok = false; });
    cache.set(icon, entry);
    e = entry;
  }
  return e;
}

/** Loads (once) all given pictures, so that iconImage() can return them. */
export async function loadIcons(icons: string[]) {
  await Promise.all([...new Set(icons)].map((i) => load(i)?.ready));
}

/** A loaded picture with its natural size, or undefined (no picture / not loaded yet). */
export function iconImage(icon: string): { image: HTMLImageElement; w: number; h: number } | undefined {
  const e = cache.get(icon);
  if (!e?.ok) return undefined;
  return { image: e.img, w: e.img.naturalWidth || 128, h: e.img.naturalHeight || 128 };
}

/** The user's own picture → small PNG data URL (keeps transparency). */
export async function importIcon(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const MAX = 192;
    const w0 = img.naturalWidth || MAX, h0 = img.naturalHeight || MAX;
    const s = Math.min(1, MAX / Math.max(w0, h0));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * s));
    c.height = Math.max(1, Math.round(h0 * s));
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const blob = await canvasToBlob(c, 'image/png');
    return await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  } catch {
    throw new Error('Tento obrázek se nepodařilo otevřít. Zkuste PNG nebo JPG.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
