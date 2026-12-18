import { Terminal } from "@xterm/xterm";
import { isInteractive } from "./interactive";
import { parseOsc7 } from "./paths";
import { alive, CommandMark, LineMark, MAX_MARKS } from "./marks";

export { parseOsc7 };

/**
 * Where the shell is, from its OSC 133 markers (see the zsh shim in
 * src-tauri/shell-integration/zsh/.zshenv):
 * - "unknown": no marker seen yet (shell still starting, or no integration,
 *   e.g. an ssh session started from the sidebar)
 * - "prompt": the shell is showing a prompt and waiting for a command line
 * - "running": a command line is executing
 */
export type Phase = "unknown" | "prompt" | "running";

/**
 * Follows the shell's command markers and the time of the last output for the
 * session. Call `reset()` when the session restarts.
 */
export class CommandTracker {
  /** True once any marker arrived: this session has shell integration. */
  integrated = false;
  phase: Phase = "unknown";
  /** Exit status of the last finished command, if the shell reported one. */
  lastExit: number | null = null;
  /** The running (or last) command line, when the shell reported it. */
  command = "";
  /** The running command is interactive (see interactive.ts). */
  interactive = false;
  /** performance.now() when the current command started (0 if none). */
  commandStartedAt = 0;
  /** performance.now() of the last chunk of output from the PTY. */
  lastOutputAt = 0;
  /** Called when a command finishes, with its exit status and how long it ran. */
  onFinish: ((exit: number | null, ms: number) => void) | null = null;
  /** The shell's current folder, from OSC 7 (empty until it reports one). */
  cwd = "";
  /** Called each time the shell shows a prompt. */
  onPrompt: (() => void) | null = null;
  /**
   * Command Marks: the commands that finished in this run, oldest first,
   * each pinned to its lines in the scrollback. A kept session picked back
   * up after a restart has none for what ran before.
   */
  marks: CommandMark[] = [];
  /** Called when a command is added to `marks`. */
  onMark: ((m: CommandMark) => void) | null = null;
  /** Where the current prompt was drawn. */
  promptMark: LineMark | null = null;
  /** The running command's prompt and where its output starts. */
  private running: { prompt: LineMark | null; start: LineMark } | null = null;

  constructor(private term: Terminal) {
    // OSC 133 is "semantic prompt" marking. Returning true tells xterm.js the
    // sequence is handled; it draws nothing either way.
    term.parser.registerOscHandler(133, (data) => {
      this.onMarker(data);
      return true;
    });
    // OSC 7 "file://host/path": the folder the shell is in.
    term.parser.registerOscHandler(7, (data) => {
      const path = parseOsc7(data);
      if (path) this.cwd = path;
      return true;
    });
  }

  reset(): void {
    this.forgetMarks();
    this.integrated = false;
    this.cwd = "";
    this.phase = "unknown";
    this.lastExit = null;
    this.command = "";
    this.interactive = false;
    this.commandStartedAt = 0;
    this.lastOutputAt = 0;
  }

  /** Drop every mark (the session restarted). */
  forgetMarks(): void {
    for (const m of this.marks) for (const l of [m.prompt, m.start, m.end]) l?.dispose();
    this.promptMark?.dispose();
    this.running?.prompt?.dispose();
    this.running?.start.dispose();
    this.marks = [];
    this.promptMark = null;
    this.running = null;
  }

  /** A mark on the cursor's line, or null in a full-screen program's screen. */
  private markHere(): LineMark | null {
    if (this.term.buffer.active.type !== "normal") return null;
    return (this.term.registerMarker(0) as LineMark | undefined) ?? null;
  }

  /** Call for every chunk of PTY output. */
  noteOutput(now = performance.now()): void {
    this.lastOutputAt = now;
  }

  /** `data` is what follows "133;", e.g. "A", "C;cmdline=ls -l" or "D;1". */
  private onMarker(data: string): void {
    const cut = data.indexOf(";");
    const kind = cut < 0 ? data : data.slice(0, cut);
    const arg = cut < 0 ? undefined : data.slice(cut + 1);
    this.integrated = true;
    switch (kind) {
      case "A": // prompt about to be drawn
      case "B": // prompt done, user typing (not sent by our zsh hooks)
        this.phase = "prompt";
        this.commandStartedAt = 0;
        this.interactive = false;
        if (kind === "A") {
          // A prompt with no command after it (Enter on an empty line)
          // leaves its mark behind; only the newest one is kept.
          this.promptMark?.dispose();
          this.promptMark = this.markHere();
          this.onPrompt?.();
        }
        break;
      case "C": // command started; our hooks add "cmdline=<the command line>"
        this.phase = "running";
        this.commandStartedAt = performance.now();
        this.command = arg?.startsWith("cmdline=") ? arg.slice("cmdline=".length) : "";
        this.interactive = isInteractive(this.command);
        {
          this.running?.prompt?.dispose();
          this.running?.start.dispose();
          const start = this.markHere();
          this.running = start ? { prompt: this.promptMark, start } : null;
          if (!start) this.promptMark?.dispose();
          this.promptMark = null;
        }
        break;
      case "D": {
        // command finished; arg is its exit status when known
        const code = Number.parseInt(arg ?? "", 10);
        this.lastExit = Number.isNaN(code) ? null : code;
        const started = this.commandStartedAt;
        this.phase = "prompt";
        this.commandStartedAt = 0;
        this.interactive = false;
        const ms = started ? performance.now() - started : 0;
        this.recordMark(ms);
        if (started) this.onFinish?.(this.lastExit, ms);
        break;
      }
    }
  }

  /** Pin the command that just finished to its lines (see `marks`). */
  private recordMark(ms: number): void {
    const run = this.running;
    this.running = null;
    if (!run) return;
    const end = this.markHere();
    if (!end) {
      run.prompt?.dispose();
      run.start.dispose();
      return;
    }
    const mark: CommandMark = {
      command: this.command,
      exit: this.lastExit,
      ms,
      finishedAt: Date.now(),
      prompt: run.prompt,
      start: run.start,
      end,
      endCol: this.term.buffer.active.cursorX,
    };
    this.marks.push(mark);
    // Old ones go once there are too many, or once they scrolled away.
    while (this.marks.length > MAX_MARKS || (this.marks.length && !alive(this.marks[0]))) {
      const old = this.marks.shift()!;
      for (const l of [old.prompt, old.start, old.end]) l?.dispose();
    }
    this.onMark?.(mark);
  }
}
