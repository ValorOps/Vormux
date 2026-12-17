import assert from "node:assert/strict";
import { test } from "node:test";
import { fitView, freeSlot, GAP, MAX_ZOOM, MIN_ZOOM, TILE_H, TILE_W, unzoom, zoomAt } from "../src/rack-layout.ts";

test("new tiles fill rows of three and skip taken places", () => {
  const a = freeSlot([]);
  assert.deepEqual(a, { x: 0, y: 0, w: TILE_W, h: TILE_H });
  const b = freeSlot([a]);
  assert.equal(b.x, TILE_W + GAP);
  const c = freeSlot([a, b]);
  const d = freeSlot([a, b, c]);
  assert.deepEqual([d.x, d.y], [0, TILE_H + GAP]);
  // A tile dragged across the first two places pushes the next one to the third.
  assert.equal(freeSlot([{ x: 300, y: 100, w: 700, h: 300 }]).x, 2 * (TILE_W + GAP));
});

test("zooming keeps the point under the cursor in place and stays in range", () => {
  const v = zoomAt({ x: 100, y: 50, z: 1 }, 0.5, 400, 300);
  assert.equal(v.z, 0.5);
  // Board point under the cursor before and after.
  assert.equal((400 - v.x) / v.z, (400 - 100) / 1);
  assert.equal((300 - v.y) / v.z, (300 - 50) / 1);
  assert.equal(zoomAt(v, 0.01, 0, 0).z, MIN_ZOOM);
  assert.equal(zoomAt(v, 100, 0, 0).z, MAX_ZOOM);
});

test("fit shows every tile, centered, without enlarging past 100%", () => {
  const one = fitView([{ x: 0, y: 0, w: 600, h: 400 }], 1200, 800);
  assert.deepEqual(one, { x: 300, y: 200, z: 1 });
  const many = fitView(
    [
      { x: 0, y: 0, w: 600, h: 400 },
      { x: 2000, y: 1200, w: 600, h: 400 },
    ],
    1000,
    700,
  );
  assert.ok(many.z < 1 && many.z >= MIN_ZOOM);
  assert.ok(many.x >= 47 && 2600 * many.z + many.x <= 1000 - 47);
  assert.ok(many.y >= 47 && 1600 * many.z + many.y <= 700 - 47);
  assert.equal(fitView([], 1000, 700).z, 1);
});

test("a pointer on a zoomed terminal maps back to its unzoomed spot", () => {
  // At 50%, 40px right of the terminal's edge on screen is 80px into the terminal.
  assert.equal(unzoom(140, 100, 0.5) - 100, 80);
  assert.equal(unzoom(140, 100, 1), 140);
  // Left of the edge stays left of it.
  assert.equal(unzoom(90, 100, 0.5), 80);
});
