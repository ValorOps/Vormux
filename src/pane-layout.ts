// Sizes and places of tiled and floating panes (see panes.ts). No DOM here.

/** Smallest a tiled pane gets when a divider is dragged, in px. */
export const MIN_PANE_W = 160;
export const MIN_PANE_H = 90;

/**
 * Where a divider settles: between 15% and 85%, and leaving each side at
 * least `minPx` of the `size` px there is (or half each, if there isn't).
 */
export function splitRatio(r: number, size: number, minPx: number): number {
  const edge = size > 0 ? Math.min(0.5, Math.max(0.15, minPx / size)) : 0.15;
  return Math.min(1 - edge, Math.max(edge, r));
}

/** Smallest a floating pane can be resized to, in px. */
export const FLOAT_MIN_W = 260;
export const FLOAT_MIN_H = 140;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * A floating pane's place inside a workspace of `w` x `h` px: no bigger than
 * the workspace, and wholly inside it, so its title bar and resize corner can
 * always be reached after the window shrinks or on a smaller display.
 */
export function insideBox(b: Box, w: number, h: number): Box {
  const width = Math.max(Math.min(FLOAT_MIN_W, w), Math.min(b.width, w));
  const height = Math.max(Math.min(FLOAT_MIN_H, h), Math.min(b.height, h));
  const left = Math.max(0, Math.min(b.left, w - width));
  const top = Math.max(0, Math.min(b.top, h - height));
  return { left, top, width, height };
}
