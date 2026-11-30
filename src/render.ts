/**
 * Draws a spread (two weeks + photo frame) with the Canvas 2D API.
 * Works with a browser canvas (option D) and with @napi-rs/canvas in Node (option B).
 */
import type { Day, Week } from './calendar.ts';
import { BLOCKS, CANVAS, COLORS, DAY_H, DAY_TOPS, FRAME, HEADER_H, MARK, PHOTO, TEXT } from './layout.ts';

/** The subset of CanvasRenderingContext2D used here (also implemented by @napi-rs/canvas). */
export interface Ctx2D {
  fillStyle: unknown;
  font: string;
  textAlign: string;
  textBaseline: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  save(): void;
  restore(): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  drawImage(image: never, dx: number, dy: number, dw: number, dh: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
}

export type PhotoPlacement = {
  image: unknown; // anything ctx.drawImage accepts
  width: number; // natural size of the image
  height: number;
  /** zoom ≥ 1 relative to "cover the frame"; offsets in frame px, 0 = centred */
  zoom?: number;
  offsetX?: number;
  offsetY?: number;
  /** clockwise quarter turns, in degrees */
  rotation?: 0 | 90 | 180 | 270;
};

export type RenderOptions = {
  /** CSS font-family list; defaults to TEXT.family (the browser app adds fallbacks) */
  fontFamily?: string;
};

export const MAX_ZOOM = 5;

/** A special day added by the user: optional picture (already loaded) + text, drawn next to the day number. */
export type DayMark = { image?: unknown; imageW?: number; imageH?: number; text: string; red?: boolean };
export type RenderDay = Day & { marks?: DayMark[] };
export type RenderWeek = Omit<Week, 'days'> & { days: RenderDay[] };

export type RenderReport = { shrunk: { text: string; size: number }[] };

let family = TEXT.family;
const font = (size: number) => `bold ${size}px ${family}`;
/** Font family for drawDay() used on its own (drawSpread sets it from its options). */
export const setFontFamily = (f?: string) => { family = f ?? TEXT.family; };

function drawWeek(ctx: Ctx2D, week: RenderWeek, block: { x: number; y: number; w: number }, report: RenderReport) {
  const { x, y, w } = block;
  // header bar + texts
  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(x, y, w, HEADER_H);
  ctx.fillStyle = COLORS.headerText;
  ctx.font = font(TEXT.header.size);
  ctx.textAlign = 'left';
  ctx.fillText(week.label, x + TEXT.header.padLeft, y + TEXT.header.baseline);
  ctx.textAlign = 'right';
  ctx.fillText(week.monthHeader, x + w - TEXT.header.padRight, y + TEXT.header.baseline);
  ctx.textAlign = 'left';
  week.days.forEach((day, i) => drawDay(ctx, day, x, y + DAY_TOPS[i], w, i, report));
}

/** One day box (outline, day name, number, name day text, user marks). `row` = 0 (Monday) … 6. */
export function drawDay(ctx: Ctx2D, day: RenderDay, x: number, top: number, w: number, row: number, report?: RenderReport) {
  // 1 px box outline
  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(x, top, w, 1);
  ctx.fillRect(x, top + DAY_H - 1, w, 1);
  ctx.fillRect(x, top, 1, DAY_H);
  ctx.fillRect(x + w - 1, top, 1, DAY_H);
  // texts
  ctx.textAlign = 'left';
  ctx.fillStyle = day.red ? COLORS.red : COLORS.ink;
  const tx = x + TEXT.padX;
  ctx.font = font(TEXT.dow.size);
  ctx.fillText(day.dow, tx, top + TEXT.dow.baseline);
  ctx.font = font(TEXT.num.size);
  ctx.fillText(String(day.num), tx, top + TEXT.num.baseline);
  // name day / holiday text: one line, shrunk just enough to fit if too long
  const avail = w - TEXT.padX - TEXT.padRight;
  let size = TEXT.name.size;
  ctx.font = font(size);
  while (ctx.measureText(day.text).width > avail && size > TEXT.name.minSize) {
    size -= 0.25;
    ctx.font = font(size);
  }
  if (size !== TEXT.name.size) report?.shrunk.push({ text: day.text, size });
  ctx.fillText(day.text, tx, top + TEXT.name.baseline + TEXT.nameRowFix[row]);
  if (day.marks?.length) {
    ctx.font = font(TEXT.num.size);
    drawMarks(ctx, day.marks, tx + ctx.measureText(String(day.num)).width + MARK.gapAfterNumber, x + w - TEXT.padRight, top);
  }
}

/**
 * Special days right after the day number: pictures as tall as the digits, text on the number's baseline.
 * Draws from x0 to at most xMax (shrinking the text to keep the rest of the box free for notes).
 */
function drawMarks(ctx: Ctx2D, marks: DayMark[], x0: number, xMax: number, top: number) {
  const room = xMax - x0;
  const baseline = top + TEXT.num.baseline;
  const iconW = marks.map((m) => {
    if (!m.image || !m.imageW || !m.imageH) return 0;
    return Math.min(MARK.iconMaxW, (m.imageW / m.imageH) * MARK.iconH);
  });
  const widthAt = (size: number) => {
    ctx.font = font(size);
    return marks.reduce((sum, m, i) => {
      const tw = m.text ? ctx.measureText(m.text).width : 0;
      return sum + iconW[i] + (iconW[i] && tw ? MARK.iconTextGap : 0) + tw + (i ? MARK.itemGap : 0);
    }, 0);
  };
  let size = MARK.textSize;
  while (widthAt(size) > room * MARK.maxShare && size > MARK.minTextSize) size -= 1;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, top + 1, room, DAY_H - 2);
  ctx.clip();
  ctx.font = font(size);
  let cx = x0;
  marks.forEach((m, i) => {
    if (i) cx += MARK.itemGap;
    if (iconW[i]) {
      const ih = Math.min(MARK.iconH, (iconW[i] * m.imageH!) / m.imageW!);
      ctx.drawImage(m.image as never, cx, baseline - ih, iconW[i], ih); // bottom on the baseline
      cx += iconW[i];
    }
    if (m.text) {
      if (iconW[i]) cx += MARK.iconTextGap;
      ctx.fillStyle = m.red ? COLORS.red : COLORS.ink;
      ctx.fillText(m.text, cx, baseline);
      cx += ctx.measureText(m.text).width;
    }
  });
  ctx.restore();
}

/**
 * The photo's drawn size and offsets after "cover the frame" scaling, zoom and clamping
 * (so the frame always stays covered). Sizes are in frame px, before rotation.
 */
export function photoGeometry(p: PhotoPlacement) {
  const turned = p.rotation === 90 || p.rotation === 270;
  const w = turned ? p.height : p.width, h = turned ? p.width : p.height; // as seen in the frame
  const zoom = Math.max(1, Math.min(MAX_ZOOM, p.zoom ?? 1));
  const scale = Math.max(PHOTO.w / w, PHOTO.h / h) * zoom;
  const maxX = (w * scale - PHOTO.w) / 2, maxY = (h * scale - PHOTO.h) / 2;
  return {
    zoom,
    scale,
    offsetX: Math.max(-maxX, Math.min(maxX, p.offsetX ?? 0)),
    offsetY: Math.max(-maxY, Math.min(maxY, p.offsetY ?? 0)),
  };
}

/** Photo scaled to cover the frame, then zoomed/moved/rotated by the user (option D). */
export function drawPhoto(ctx: Ctx2D, p: PhotoPlacement) {
  const g = photoGeometry(p);
  const dw = p.width * g.scale, dh = p.height * g.scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(PHOTO.x, PHOTO.y, PHOTO.w, PHOTO.h);
  ctx.clip();
  ctx.translate(PHOTO.x + PHOTO.w / 2 + g.offsetX, PHOTO.y + PHOTO.h / 2 + g.offsetY);
  if (p.rotation) ctx.rotate((p.rotation * Math.PI) / 180);
  ctx.drawImage(p.image as never, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

export function drawSpread(
  ctx: Ctx2D, left: RenderWeek, right: RenderWeek, photo?: PhotoPlacement, opts: RenderOptions = {},
): RenderReport {
  const report: RenderReport = { shrunk: [] };
  setFontFamily(opts.fontFamily);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(0, 0, CANVAS.w, CANVAS.h);
  drawWeek(ctx, left, BLOCKS.left, report);
  drawWeek(ctx, right, BLOCKS.right, report);
  if (photo) drawPhoto(ctx, photo);
  drawFrame(ctx); // after the photo so it always stays crisp
  return report;
}

/** The 3 px photo frame border. */
export function drawFrame(ctx: Ctx2D) {
  const { x, y, size, border: b } = FRAME;
  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(x, y, size, b);
  ctx.fillRect(x, y + size - b, size, b);
  ctx.fillRect(x, y, b, size);
  ctx.fillRect(x + size - b, y, b, size);
}

