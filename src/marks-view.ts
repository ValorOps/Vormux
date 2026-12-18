// Command Marks on screen: a quiet tick in the terminal's left margin next
// to each past command's prompt (red when it failed), the same in the
// overview ruler by the scrollbar, and jumping between them.

import type { IDecoration, Terminal } from "@xterm/xterm";
import type { CommandTracker } from "./commands";
import { alive, CommandMark, joinOutput, jumpTarget, markLine, markSummary, outputRows } from "./marks";

/** Overview ruler colors (xterm.js wants #RRGGBB). */
const RULER_OK = "#7a7a7a";
const RULER_FAILED = "#ff453a";

export class MarkGutter {
  private el = document.createElement("div");
  private decorations = new Map<CommandMark, IDecoration>();
  private queued = false;
  /** After a jump: the line jumped to, and where the view was left. */
  private jumped: { line: number; viewportY: number } | null = null;
  private flashTimer: number | undefined;

  constructor(
    private term: Terminal,
    private commands: CommandTracker,
    /** The .term element: the ticks go in its left padding. */
    private host: HTMLElement,
  ) {
    this.el.className = "mark-gutter";
    this.el.setAttribute("aria-hidden", "true");
    host.append(this.el);
    commands.onMark = (m) => {
      this.addRuler(m);
      this.paint();
    };
    term.onRender(() => this.paint());
    term.onScroll(() => this.paint());
    term.onResize(() => this.paint());
  }

  /** Forget what's drawn (the session restarted; its marks are gone). */
  clear(): void {
    for (const d of this.decorations.values()) d.dispose();
    this.decorations.clear();
    this.jumped = null;
    this.el.replaceChildren();
  }

  private addRuler(m: CommandMark): void {
    const failed = m.exit !== null && m.exit !== 0;
    const d = this.term.registerDecoration({
      marker: (m.prompt ?? m.start) as never, // a real IMarker from registerMarker
      overviewRulerOptions: { color: failed ? RULER_FAILED : RULER_OK, position: "left" },
    });
    if (!d) return;
    // The decoration also puts an empty box over the line's first cell: keep it out of the way of the mouse.
    d.onRender((el) => (el.style.pointerEvents = "none"));
    this.decorations.set(m, d);
    for (const [old, dec] of this.decorations) {
      if (!this.commands.marks.includes(old)) {
        dec.dispose();
        this.decorations.delete(old);
      }
    }
  }

  /** Redraw the ticks for the lines on screen (once per frame at most). */
  private paint(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  private draw(): void {
    const screen = this.host.querySelector<HTMLElement>(".xterm-screen");
    const buf = this.term.buffer.active;
    if (!screen || this.host.hidden || buf.type !== "normal" || !this.commands.marks.length) {
      if (this.el.childElementCount) this.el.replaceChildren();
      return;
    }
    const top = screen.getBoundingClientRect().top - this.host.getBoundingClientRect().top;
    const rowH = screen.clientHeight / this.term.rows;
    const ticks: HTMLElement[] = [];
    for (const m of this.commands.marks) {
      if (!alive(m)) continue;
      const row = markLine(m) - buf.viewportY;
      if (row < 0 || row >= this.term.rows) continue;
      const t = document.createElement("span");
      t.className = "mark-tick";
      if (m.exit !== null && m.exit !== 0) t.classList.add("failed");
      if (this.jumped?.line === markLine(m) && this.flashTimer !== undefined) t.classList.add("flash");
      t.style.top = `${Math.round(top + row * rowH + rowH * 0.15)}px`;
      t.style.height = `${Math.max(4, Math.round(rowH * 0.7))}px`;
      t.title = [m.command, markSummary(m.exit, m.ms)].filter(Boolean).join("\n");
      ticks.push(t);
    }
    this.el.replaceChildren(...ticks);
  }

  /**
   * Scroll to the previous (-1) or next (1) command. Going past the newest
   * one comes back to the bottom. False when there's nowhere to go.
   */
  jump(dir: -1 | 1): boolean {
    const buf = this.term.buffer.active;
    if (buf.type !== "normal") return false;
    const lines = this.commands.marks.filter(alive).map(markLine);
    if (this.commands.promptMark && !this.commands.promptMark.isDisposed) lines.push(this.commands.promptMark.line);
    // Start from the last jump if the view hasn't moved since; else from the
    // top of the view, or from the prompt when at the bottom (so ⌘↑ first
    // goes to the last command even when it's on screen).
    const atBottom = buf.viewportY >= buf.baseY;
    const from =
      this.jumped && this.jumped.viewportY === buf.viewportY
        ? this.jumped.line
        : atBottom
          ? buf.baseY + buf.cursorY
          : buf.viewportY;
    const line = jumpTarget(lines, from, dir);
    if (line === null) {
      if (dir > 0 && !atBottom) {
        this.term.scrollToBottom();
        this.jumped = null;
        return true;
      }
      return false;
    }
    this.term.scrollToLine(line);
    this.jumped = { line, viewportY: this.term.buffer.active.viewportY };
    this.flash();
    return true;
  }

  /** Scroll so a command's prompt is at the top, and point it out. */
  reveal(m: CommandMark): void {
    if (!alive(m)) return;
    const line = markLine(m);
    this.term.scrollToLine(line);
    this.jumped = { line, viewportY: this.term.buffer.active.viewportY };
    this.flash();
  }

  private flash(): void {
    window.clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => {
      this.flashTimer = undefined;
      this.paint();
    }, 900);
    this.paint();
  }
}

/** What a command printed, as plain text (null if it has scrolled away). */
export function outputOf(term: Terminal, m: CommandMark): string | null {
  const rows = outputRows(m);
  if (!rows) return null;
  const buf = term.buffer.normal;
  const lines: string[] = [];
  for (let y = rows.from; y <= rows.to; y++) {
    const line = buf.getLine(y);
    if (!line) continue;
    // Keep the spaces at the end of a row that wraps onto the next.
    const wraps = y < rows.to && !!buf.getLine(y + 1)?.isWrapped;
    const text = line.translateToString(!wraps, 0, y === rows.to ? rows.lastCol : undefined);
    // A long line the terminal wrapped is one line of output.
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return joinOutput(lines);
}
