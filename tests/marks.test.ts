import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandMark } from "../src/marks.ts";
import { ago, formatDuration, joinOutput, jumpTarget, markLine, markSummary, outputRows, recentCommands } from "../src/marks.ts";

const at = (line: number) => ({ line, isDisposed: line < 0, dispose() {} });
const mark = (o: Partial<CommandMark> & { p?: number | null; s: number; e: number }): CommandMark => ({
  command: "ls",
  exit: 0,
  ms: 100,
  finishedAt: 0,
  endCol: 0,
  ...o,
  prompt: o.p === undefined || o.p === null ? null : at(o.p),
  start: at(o.s),
  end: at(o.e),
});

test("jumping goes to the nearest command above or below", () => {
  const lines = [40, 2, 17, 60];
  assert.equal(jumpTarget(lines, 50, -1), 40);
  assert.equal(jumpTarget(lines, 40, -1), 17);
  assert.equal(jumpTarget(lines, 2, -1), null);
  assert.equal(jumpTarget(lines, 17, 1), 40);
  assert.equal(jumpTarget(lines, 60, 1), null);
  // Lines that scrolled away (-1) are skipped.
  assert.equal(jumpTarget([-1, 5], 3, -1), null);
});

test("a command is found by its prompt, else by where it started", () => {
  assert.equal(markLine(mark({ p: 10, s: 11, e: 14 })), 10);
  assert.equal(markLine(mark({ p: null, s: 11, e: 14 })), 11);
  assert.equal(markLine(mark({ p: -1, s: 11, e: 14 })), 11);
});

test("output runs from the start mark to where the command finished", () => {
  assert.deepEqual(outputRows(mark({ p: 10, s: 11, e: 14, endCol: 0 })), { from: 11, to: 14, lastCol: 0 });
  // A shell that marks the start on the prompt's own line: skip that line.
  assert.deepEqual(outputRows(mark({ p: 10, s: 10, e: 12, endCol: 3 })), { from: 11, to: 12, lastCol: 3 });
  // Scrolled out of the scrollback: nothing.
  assert.equal(outputRows(mark({ p: -1, s: -1, e: -1 })), null);
});

test("output text loses trailing spaces and blank lines", () => {
  assert.equal(joinOutput(["line 1   ", "line 2", "", ""]), "line 1\nline 2");
  assert.equal(joinOutput(["", "  indented", ""]), "  indented");
  assert.equal(joinOutput(["", ""]), "");
});

test("durations and ages read naturally", () => {
  assert.equal(formatDuration(420), "0.4 s");
  assert.equal(formatDuration(14_200), "14 s");
  assert.equal(formatDuration(125_000), "2 min 5 s");
  assert.equal(formatDuration(120_000), "2 min");
  assert.equal(formatDuration(3_780_000), "1 h 3 min");
  assert.equal(markSummary(1, 14_000), "exit 1 · 14 s");
  assert.equal(markSummary(null, 500), "0.5 s");
  assert.equal(ago(0, 30_000), "just now");
  assert.equal(ago(0, 5 * 60_000), "5 min ago");
  assert.equal(ago(0, 3 * 3_600_000), "3 h ago");
});

test("recent commands: newest first, each once, none that scrolled away or were blank", () => {
  const ms = [
    mark({ command: "make", s: 1, e: 2 }),
    mark({ command: "ls", s: 3, e: 4 }),
    mark({ command: "make", s: 5, e: 6, exit: 2 }),
    mark({ command: "", s: 7, e: 8 }),
    mark({ command: "gone", s: -1, e: -1 }),
  ];
  const r = recentCommands(ms);
  assert.deepEqual(r.map((m) => [m.command, m.exit]), [["make", 2], ["ls", 0]]);
  assert.equal(recentCommands(ms, 1).length, 1);
});
