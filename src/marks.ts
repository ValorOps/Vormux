// Command Marks: past commands in a session, from the shell's OSC 133
// markers (see commands.ts). The helpers here have no DOM or xterm.js in
// them, so they can be tested on their own.

/** How many past commands a session remembers. */
export const MAX_MARKS = 500;

/** A line in the scrollback that follows it as it scrolls (xterm.js IMarker). */
export interface LineMark {
  readonly line: number;
  readonly isDisposed: boolean;
  dispose(): void;
}

/** One finished command. */
export interface CommandMark {
  /** The command line, when the shell reported it. */
  command: string;
  exit: number | null;
  /** How long it ran, in ms. */
  ms: number;
  /** Date.now() when it finished. */
  finishedAt: number;
  /** Where its prompt was drawn (133;A); null if the prompt came before we were listening. */
  prompt: LineMark | null;
  /** Where its output starts (133;C). */
  start: LineMark;
  /** Where it finished (133;D), and the column the cursor was in then. */
  end: LineMark;
  endCol: number;
}

/** The line to scroll to for a command: its prompt, else where it started. */
export function markLine(m: CommandMark): number {
  return m.prompt && !m.prompt.isDisposed ? m.prompt.line : m.start.line;
}

/** Still in the scrollback (older lines are dropped as new ones come in). */
export function alive(m: CommandMark): boolean {
  return !m.end.isDisposed && m.end.line >= 0;
}

/**
 * The line to jump to from `from`: the nearest one above it (`dir` -1) or
 * below it (1), or null if there is none that way. `lines` needn't be sorted.
 */
export function jumpTarget(lines: number[], from: number, dir: -1 | 1): number | null {
  let best: number | null = null;
  for (const l of lines) {
    if (l < 0) continue;
    if (dir < 0 ? l < from && (best === null || l > best) : l > from && (best === null || l < best)) best = l;
  }
  return best;
}

/**
 * The rows of a command's output: from the line it started on to the one it
 * finished on, that last one only up to where the cursor was (the prompt
 * after it may share that line). The first row is skipped when it is the
 * prompt's own line (a shell that marks the start before the newline).
 */
export function outputRows(m: CommandMark): { from: number; to: number; lastCol: number } | null {
  if (!alive(m) || m.start.isDisposed) return null;
  let from = m.start.line;
  if (m.prompt && !m.prompt.isDisposed && m.prompt.line === from) from++;
  return { from, to: m.end.line, lastCol: m.endCol };
}

/** Lines of output, with trailing spaces and blank lines at the end dropped. */
export function joinOutput(lines: string[]): string {
  const out = lines.map((l) => l.replace(/\s+$/, ""));
  while (out.length && !out[out.length - 1]) out.pop();
  while (out.length && !out[0]) out.shift();
  return out.join("\n");
}

/** "0.4 s", "14 s", "2 min 5 s", "1 h 3 min". */
export function formatDuration(ms: number): string {
  if (ms < 10_000) return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** "exit 1 · 14 s", or "14 s" when the exit status isn't known. */
export function markSummary(exit: number | null, ms: number): string {
  return [exit === null ? "" : `exit ${exit}`, formatDuration(ms)].filter(Boolean).join(" · ");
}

/** "just now", "5 min ago", "2 h ago", "3 d ago". */
export function ago(then: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** The newest commands first, without the ones that scrolled away, and without repeats of the same line. */
export function recentCommands(marks: CommandMark[], limit = 50): CommandMark[] {
  const seen = new Set<string>();
  const out: CommandMark[] = [];
  for (let i = marks.length - 1; i >= 0 && out.length < limit; i--) {
    const m = marks[i];
    if (!alive(m) || !m.command.trim() || seen.has(m.command)) continue;
    seen.add(m.command);
    out.push(m);
  }
  return out;
}
