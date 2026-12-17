// Where rack view tiles go and how the board zooms (see rack.ts). No DOM here.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** The board's offset in the viewport (px) and its zoom. */
export interface View {
  x: number;
  y: number;
  z: number;
}

export const TILE_W = 620;
export const TILE_H = 380;
export const GAP = 40;
export const GRID = 20;
export const MIN_W = 320;
export const MIN_H = 200;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 1.5;
const COLUMNS = 3;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const snap = (v: number) => Math.round(v / GRID) * GRID;

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The first free place for a new tile: rows of three, left to right. */
export function freeSlot(taken: Rect[]): Rect {
  for (let i = 0; ; i++) {
    const r = { x: (i % COLUMNS) * (TILE_W + GAP), y: Math.floor(i / COLUMNS) * (TILE_H + GAP), w: TILE_W, h: TILE_H };
    if (!taken.some((t) => overlaps(t, r))) return r;
  }
}

/** Zoom by `factor`, keeping the board point under (cx, cy) where it is. */
export function zoomAt(v: View, factor: number, cx: number, cy: number): View {
  const z = clamp(v.z * factor, MIN_ZOOM, MAX_ZOOM);
  const k = z / v.z;
  return { x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k, z };
}

/** The view that shows every tile, centered, never zoomed past 100%. */
export function fitView(rects: Rect[], vw: number, vh: number, pad = 48): View {
  if (!rects.length || vw <= 0 || vh <= 0) return { x: pad, y: pad, z: 1 };
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  const z = clamp(Math.min((vw - 2 * pad) / (x1 - x0), (vh - 2 * pad) / (y1 - y0)), MIN_ZOOM, 1);
  return { x: (vw - (x1 - x0) * z) / 2 - x0 * z, y: (vh - (y1 - y0) * z) / 2 - y0 * z, z };
}

/**
 * Where a pointer at `client` (viewport px) falls in an element's own,
 * unzoomed CSS pixels, given the element's on-screen edge `origin` and the
 * zoom `z`, as a viewport coordinate xterm.js can use unchanged: xterm
 * subtracts the element's on-screen edge and divides by unzoomed cell sizes,
 * so the distance from the edge has to be unzoomed first.
 */
export function unzoom(client: number, origin: number, z: number): number {
  return origin + (client - origin) / z;
}
