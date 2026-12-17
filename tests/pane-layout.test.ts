import assert from "node:assert/strict";
import { test } from "node:test";
import { insideBox, splitRatio } from "../src/pane-layout.ts";

test("a divider leaves both sides a usable size", () => {
  assert.equal(splitRatio(0.5, 1000, 160), 0.5);
  // Big pane: the usual 15% to 85%.
  assert.equal(splitRatio(0.01, 2000, 160), 0.15);
  assert.equal(splitRatio(0.99, 2000, 160), 0.85);
  // Small pane: 15% would be 60px, so the limit is 160px.
  assert.equal(splitRatio(0.01, 400, 160), 0.4);
  assert.equal(splitRatio(0.99, 400, 160), 0.6);
  // Too small for both: split down the middle.
  assert.equal(splitRatio(0.1, 200, 160), 0.5);
});

test("a floating pane is kept inside a smaller workspace", () => {
  // Fits: unchanged.
  assert.deepEqual(insideBox({ left: 10, top: 20, width: 400, height: 300 }, 1000, 800), { left: 10, top: 20, width: 400, height: 300 });
  // Window shrank: moved back so its corner is on screen.
  assert.deepEqual(insideBox({ left: 700, top: 600, width: 400, height: 300 }, 900, 700), { left: 500, top: 400, width: 400, height: 300 });
  // Bigger than the workspace: shrunk to fit, at the top left.
  assert.deepEqual(insideBox({ left: 50, top: 50, width: 1600, height: 1000 }, 900, 700), { left: 0, top: 0, width: 900, height: 700 });
  // Dragged half off the left edge: brought back in.
  assert.equal(insideBox({ left: -200, top: 0, width: 400, height: 300 }, 900, 700).left, 0);
});
