/**
 * Spread layout, measured from kalendář.gif (device px). Shared by option B (Node) and D (browser).
 * See PROGRESS.md for how each number was measured.
 */
export const CANVAS = { w: 1863, h: 842 };

/** The two week blocks. The template's right block is 2 px narrower than the left one. */
export const BLOCKS = {
  left: { x: 8, y: 96, w: 565 },
  right: { x: 1291, y: 96, w: 563 },
} as const;
export const BLOCK_H = 694;
export const HEADER_H = 39; // black bar at the top of a block
export const DAY_H = 92; // day box incl. its 1 px border
export const DAY_TOPS = [41, 134, 228, 321, 415, 508, 602]; // day box tops, relative to the block top

/** Photo frame: 702×702 outer size, 3 px black border; the photo goes inside the border. */
export const FRAME = { x: 580, y: 92, size: 702, border: 3 };
export const PHOTO = {
  x: FRAME.x + FRAME.border,
  y: FRAME.y + FRAME.border,
  w: FRAME.size - 2 * FRAME.border,
  h: FRAME.size - 2 * FRAME.border,
};

/** Text: Arial Bold. Sizes = the site's CSS px × 1.5 (template captured at 150 %). */
export const TEXT = {
  family: 'Arial',
  header: { size: 30, baseline: 28, padLeft: 9, padRight: 8 }, // baseline from block top; pads from block edges
  dow: { size: 18, baseline: 19 }, // baselines from the day box top
  num: { size: 45, baseline: 61 },
  name: { size: 15, baseline: 84, minSize: 9 }, // shrinks (down to minSize) if it does not fit on one line
  // In the template, rows 2, 4, 6 sat at half-pixel positions (pitch 93.5 px); their name-day text
  // ended up 1 px lower. Day name and number were not affected.
  nameRowFix: [0, 1, 0, 1, 0, 1, 0],
  padX: 9, // text start, from the day box left edge
  padRight: 4, // space kept free at the right edge of a day box
};

/**
 * Special days added by the user (option D): right after the day number, a picture as tall as the digits
 * (Arial digits are 0.716 em = 32 px at 45 px) and bold text on the number's baseline. The rest of the box
 * stays free for handwritten notes.
 */
export const MARK = {
  gapAfterNumber: 8,
  iconH: 32,
  iconMaxW: 48, // wide custom pictures are scaled down to this width
  textSize: 20,
  minTextSize: 12,
  iconTextGap: 5,
  itemGap: 14,
  maxShare: 0.6, // marks shrink to stay within this share of the space right of the number
};

export const COLORS = { ink: '#000000', red: '#ff0000', paper: '#ffffff', headerText: '#ffffff' };
