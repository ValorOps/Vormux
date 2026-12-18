import { settings, terminalOptions } from "./settings";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { SerializeAddon } from "@xterm/addon-serialize";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Target } from "./sidebar";
import { hostLabel } from "./hosts";
import { CommandTracker } from "./commands";
import { MarkGutter, outputOf } from "./marks-view";
import { CommandMark } from "./marks";
import { BeatMonitor, BeatReading } from "./heartbeat";
import { looksLikeSecretPrompt } from "./beat";
import { isMac } from "./platform";
import { agentKey } from "./agents";
import { envFor } from "./workspace-env";

export interface SessionEvents {
  /** The session's heartbeat changed. */
  onBeat: (s: Session, r: BeatReading) => void;
  /** A command finished, with its exit status and how long it ran. */
  onCommandFinished: (s: Session, exit: number | null, ms: number) => void;
  /** The terminal got keyboard focus. */
  onFocus?: (s: Session) => void;
  /** The shell or ssh exited. */
  onExit?: (s: Session) => void;
}

export interface SessionOptions {
  /** Unique key; defaults to the sidebar id (`keyFor`). Drawers and floats set their own. */
  key?: string;
  /** Sidebar entry this session belongs to; defaults to the key. */
  owner?: string;
  /** Name in notifications; defaults to the target's name. */
  label?: string;
  /** Typed at the first prompt (drawers and tool floats, RKTTY-45/47). */
  command?: string;
  /** Folder a local shell starts in (the scratch shell). */
  cwd?: string;
  /**
   * Keep the session running after Vormux quits and pick it up next time
   * (RKTTY-11; needs tmux on this Mac). For workspaces' main sessions.
   */
  persist?: boolean;
}


/** With no shell integration there's no prompt marker: type the command once
 * output has been quiet this long. */
const COMMAND_QUIET_MS = 1500;

/** Smallest size a terminal is fitted to (see Session.refit). */
const MIN_COLS = 10;
const MIN_ROWS = 3;

/** The sidebar id for a target: "local" or the host's id. */
export function keyFor(target: Target): string {
  if (target.kind === "agent") return agentKey(target.agent.id);
  return target.kind === "local" ? (target.id ?? "local") : target.host.id;
}

/**
 * One terminal session (RKTTY-30): its own xterm.js instance in its own
 * element, its own command tracker and heartbeat, and the PTY it talks to.
 * Sessions keep running while hidden, so a long command on one host carries
 * on while you work on another.
 */
export class Session {
  readonly key: string;
  readonly owner: string;
  readonly el: HTMLElement;
  readonly search = new SearchAddon();
  readonly term: Terminal;
  readonly commands: CommandTracker;
  /** Command Marks: ticks by past commands, and jumping between them. */
  readonly marks: MarkGutter;
  readonly beat: BeatMonitor;
  private fit = new FitAddon();
  private serializer = new SerializeAddon();
  /** Output arrived since the scrollback was last saved. */
  dirty = false;
  /** PTY session id while the shell runs, else null. */
  private ptyId: number | null = null;
  /**
   * Bumped on every (re)start. Channels from an earlier run can still deliver
   * (the old reader thread reports its exit after we kill it), so each
   * callback checks it still belongs to the current run.
   */
  private generation = 0;
  private starting = false;
  /** This run keeps going after Vormux quits (it's in tmux). */
  kept = false;
  /** Command still to type for this run (see SessionOptions.command). */
  private pending = "";
  private pendingTimer: number | undefined;
  /** The shell showed its prompt before its PTY id arrived: type `pending` then. */
  private promptEarly = false;
  /**
   * What you typed or pasted while the session was starting, sent once it
   * has started. Only your own input: replies xterm.js makes to output it
   * parsed (a replay of the screen, say) are dropped, as no program asked.
   */
  private early: string[] = [];
  private lastCompose = 0;

  constructor(
    public target: Target,
    container: HTMLElement,
    private events: SessionEvents,
    private opts: SessionOptions = {},
  ) {
    this.key = opts.key ?? keyFor(target);
    this.owner = opts.owner ?? this.key;
    this.el = document.createElement("div");
    this.el.className = "term";
    this.el.hidden = true;
    container.append(this.el);

    this.term = new Terminal({
      ...terminalOptions(), // font, cursor, theme... (Settings)
      // Search highlights (RKTTY-41) use the decoration API.
      allowProposedApi: true,
    });
    // Settings > Terminal > Copy on select.
    this.term.onSelectionChange(() => {
      const text = settings.copyOnSelect ? this.term.getSelection() : "";
      if (text) void navigator.clipboard?.writeText(text).catch(() => {});
    });
    // Windows copy and paste (RKTTY-10), like Windows Terminal: Ctrl+C copies
    // when text is selected (otherwise it interrupts, as usual), Ctrl+Shift+C
    // copies, and Ctrl+V or Ctrl+Shift+V paste. On the Mac ⌘C and ⌘V already work.
    if (!isMac) {
      this.term.attachCustomKeyEventHandler((e) => {
        if (!e.ctrlKey || e.altKey || e.metaKey) return true;
        const selected = this.term.hasSelection();
        if (e.code === "KeyC" && (e.shiftKey || selected)) {
          if (e.type === "keydown" && selected) {
            void navigator.clipboard?.writeText(this.term.getSelection()).catch(() => {});
            if (!e.shiftKey) this.term.clearSelection();
          }
          e.preventDefault();
          return false;
        }
        // Returning false without preventDefault lets the browser's own paste
        // run, which xterm.js picks up (bracketed paste included).
        if (e.code === "KeyV") return false;
        return true;
      });
    }
    // FitAddon computes rows/cols from the pixel size of the xterm element's
    // parent. It reads that parent's CSS height, which for a border-box
    // element with padding (like .term) includes the padding, so it counted
    // ~10px that the terminal can't use and the last row was cut off at the
    // bottom. Opening xterm inside a padding-free host fixes the math.
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(this.serializer);
    const host = document.createElement("div");
    host.className = "term-host";
    this.el.append(host);
    this.term.open(host);
    this.term.textarea?.addEventListener("focus", () => this.events.onFocus?.(this));

    // Command start/finish markers from the shell integration (RKTTY-23).
    this.commands = new CommandTracker(this.term);
    this.commands.onFinish = (exit, ms) => this.events.onCommandFinished(this, exit, ms);
    this.commands.onPrompt = () => this.typePending();
    this.marks = new MarkGutter(this.term, this.commands, this.el);
    this.beat = new BeatMonitor(
      this.term,
      this.commands,
      (r) => this.events.onBeat(this, r),
      target.kind === "host",
    );

    // In a kept session tmux answers the terminal queries it knows (device
    // attributes, status and cursor position) and still passes them on. If
    // xterm.js answered too, the program would get a second reply it never
    // asked for, which can show up as stray input at the prompt. So here only
    // tmux answers them. Matched in the parser, never by filtering input.
    const tmuxAnswers = (params: (number | number[])[], ...ok: number[]) =>
      this.kept && (params.length === 0 || (params.length === 1 && ok.includes(params[0] as number)));
    this.term.parser.registerCsiHandler({ final: "c" }, (p) => tmuxAnswers(p, 0)); // DA1
    this.term.parser.registerCsiHandler({ prefix: ">", final: "c" }, (p) => tmuxAnswers(p, 0)); // DA2
    this.term.parser.registerCsiHandler({ final: "n" }, (p) => this.kept && p.length === 1 && (p[0] === 5 || p[0] === 6)); // DSR, CPR
    // Remember whether bracketed paste is on, for picking a kept session back
    // up with a tmux too old to say (see restoreModes).
    const modeChanged = () => {
      if (this.kept) queueMicrotask(() => this.rememberModes());
      return false; // xterm.js still handles it
    };
    this.term.parser.registerCsiHandler({ prefix: "?", final: "h" }, modeChanged);
    this.term.parser.registerCsiHandler({ prefix: "?", final: "l" }, modeChanged);

    // xterm.js sends composed (IME) text a moment after the composition ends.
    this.el.addEventListener("compositionend", () => (this.lastCompose = performance.now()), true);

    // Keystrokes (and pastes) go to this session's PTY as-is.
    this.term.onData((data) => {
      if (this.ptyId === null) {
        if (this.starting && this.isUserInput() && this.early.join("").length < 65536) this.early.push(data);
        return;
      }
      invoke("pty_write", { id: this.ptyId, data }).catch((err) => console.error("pty_write", err));
    });
    // Older-style mouse reports (X10/normal encoding, used when a program
    // doesn't ask for SGR) come here, as a string of byte values that may
    // not be valid UTF-8, so they go as raw bytes.
    this.term.onBinary((data) => {
      if (this.ptyId === null) return;
      const bytes = Array.from(data, (c) => c.charCodeAt(0) & 0xff);
      invoke("pty_write_bytes", { id: this.ptyId, data: bytes }).catch((err) => console.error("pty_write_bytes", err));
    });
    // fit() fires onResize when rows/cols change; tell the PTY so programs reflow.
    this.term.onResize(({ rows, cols }) => {
      if (this.ptyId === null) return;
      invoke("pty_resize", { id: this.ptyId, rows, cols }).catch((err) => console.error("pty_resize", err));
    });
  }

  get running(): boolean {
    return this.ptyId !== null;
  }

  get name(): string {
    if (this.opts.label) return this.opts.label;
    if (this.target.kind === "agent") return this.target.agent.name;
    return this.target.kind === "local" ? (this.target.name ?? "Local shell") : this.target.host.name;
  }

  get visible(): boolean {
    return !this.el.hidden && this.el.isConnected && !!this.el.offsetParent;
  }

  /** Make this the visible session in its pane. */
  show(focus = true): void {
    this.el.hidden = false;
    this.refit();
    if (focus) this.term.focus();
  }

  focus(): void {
    this.term.focus();
  }

  /**
   * Whether xterm.js is sending something you did (a key, a paste, a click)
   * rather than its own reply to a query in the output. It sends your input
   * while handling the browser event, and replies while parsing output, when
   * there is no event.
   */
  private isUserInput(): boolean {
    const ev = (window as { event?: Event }).event;
    if (ev && /^(key|input|paste|drop|mouse|wheel|click|dblclick|auxclick|contextmenu|pointer|touch)/.test(ev.type)) return true;
    return performance.now() - this.lastCompose < 100;
  }

  private get modesKey(): string {
    return `vormux.modes.${this.key}`;
  }

  private rememberModes(): void {
    const paste = this.term.modes.bracketedPasteMode;
    if (localStorage.getItem(this.modesKey) !== String(paste)) localStorage.setItem(this.modesKey, String(paste));
  }

  /**
   * Picking a kept session back up: tmux 3.7 and later say whether the
   * program had bracketed paste on, and that is already in the replayed
   * screen. Older ones can't, so use what this terminal last saw. Without it
   * a multi-line paste at a reattached prompt could run line by line.
   */
  private restoreModes(pasteKnown: boolean): void {
    if (!pasteKnown && localStorage.getItem(this.modesKey) === "true") this.term.write("\x1b[?2004h");
  }

  /** Type the pending command (once), when the shell is ready for it. */
  private typePending(): void {
    window.clearTimeout(this.pendingTimer);
    if (this.pending && this.ptyId === null && this.starting) this.promptEarly = true;
    if (!this.pending || this.ptyId === null) return;
    const cmd = this.pending;
    this.pending = "";
    void invoke("pty_write", { id: this.ptyId, data: `${cmd}\r` });
  }

  hide(): void {
    this.el.hidden = true;
  }

  /** The last command that's still in the scrollback, if any. */
  lastCommand(): CommandMark | null {
    for (let i = this.commands.marks.length - 1; i >= 0; i--) {
      const m = this.commands.marks[i];
      if (outputOf(this.term, m) !== null) return m;
    }
    return null;
  }

  /** What a past command printed (null once it has scrolled away). */
  outputOf(m: CommandMark): string | null {
    return outputOf(this.term, m);
  }

  /**
   * Put text at the shell's prompt without running it, as if pasted. False
   * when no prompt is waiting (a command is running), so nothing is typed
   * into some other program.
   */
  typeAtPrompt(text: string): boolean {
    if (this.ptyId === null || this.commands.phase !== "prompt") return false;
    this.term.paste(text.replace(/[\r\n]+/g, " "));
    this.term.scrollToBottom();
    this.term.focus();
    return true;
  }

  /**
   * Match the terminal to its element's size. A hidden element has none, so
   * skip; so is one squeezed too small to use (a pane dragged nearly shut),
   * which would otherwise shrink the program to a couple of columns and
   * make it reflow everything. It keeps its last size until there's room.
   */
  refit(): void {
    if (this.el.hidden) return;
    const d = this.fit.proposeDimensions();
    if (!d || d.cols < MIN_COLS || d.rows < MIN_ROWS) return;
    this.fit.fit();
  }

  /** Start the shell or ssh, unless it is already running or starting. */
  start(): void {
    if (this.running || this.starting) return;
    const gen = ++this.generation;
    this.starting = true;
    const target = this.target;

    this.term.reset(); // fresh screen and modes for the new run
    this.commands.reset();
    this.marks.clear();
    this.pending = this.opts.command?.trim() ?? "";
    this.promptEarly = false;
    this.early = [];
    // The program can end before pty_spawn's answer arrives (the exit is sent
    // on its own channel, and the two aren't ordered): then the answer's id
    // is already dead and must not make the session look running.
    let exited = false;
    this.beat.setSession(null);
    if (target.kind === "host") {
      this.term.write(`\x1b[2mConnecting to ${target.host.name} (${hostLabel(target.host)})…\x1b[0m\r\n`);
    }

    // PTY output arrives as raw bytes. Writing a Uint8Array lets xterm.js do the
    // UTF-8 decoding, including characters split across two chunks.
    const onOutput = new Channel<ArrayBuffer | number[]>();
    onOutput.onmessage = (chunk) => {
      if (gen !== this.generation) return;
      this.dirty = true;
      this.commands.noteOutput();
      // A host without shell integration sends no prompt marker: type the
      // command once output goes quiet instead, unless it's asking for a
      // password (ssh's own prompt, before the login shell starts).
      if (this.pending && target.kind === "host" && !target.host.shellIntegration) {
        window.clearTimeout(this.pendingTimer);
        this.pendingTimer = window.setTimeout(() => {
          if (gen !== this.generation) return;
          if (looksLikeSecretPrompt(this.beat.beforeCursor()) || /\(yes\/no[^)]*\)\?\s*$/.test(this.beat.beforeCursor())) return;
          this.typePending();
        }, COMMAND_QUIET_MS);
      }
      // Re-evaluate after xterm.js has parsed the chunk, so any OSC 133 marker
      // in it has updated the command state first.
      this.term.write(new Uint8Array(chunk), () => this.beat.render());
    };

    // When the session ends, say so and stop sending input to it.
    const onExit = new Channel<number | null>();
    onExit.onmessage = (code) => {
      if (gen !== this.generation) return;
      exited = true;
      this.early = [];
      this.starting = false;
      this.ptyId = null;
      this.beat.setSession(null);
      const detail = code ? ` (exit code ${code})` : "";
      const what = target.kind === "host" ? `connection to ${target.host.name} closed` : "process exited";
      this.term.write(`\r\n\x1b[2m[${what}${detail}; click it in the sidebar to start again]\x1b[0m\r\n`);
      this.events.onExit?.(this);
    };

    const sshTarget =
      target.kind === "host"
        ? {
            host: target.host.host,
            port: target.host.port,
            user: target.host.user,
            integration: target.host.shellIntegration,
          }
        : null;
    invoke<number | { id: number; reattached: boolean; kept: boolean; pasteKnown?: boolean }>("pty_spawn", {
      target: sshTarget,
      // Windows: the local shell picked in Settings (ignored elsewhere).
      shell: settings.windowsShell,
      cwd: this.opts.cwd ?? null,
      persist: this.opts.persist && settings.keepSessions ? this.key : null,
      // The first start after launch shows the scrollback saved last time.
      restore: this.opts.persist && settings.reopenLast && gen === 1 ? this.key : null,
      // The workspace's own variables (local shells only; read fresh each start).
      env: sshTarget ? null : envFor(this.owner),
      rows: this.term.rows,
      cols: this.term.cols,
      onOutput,
      onExit,
    })
      .then((r) => {
        const id = typeof r === "number" ? r : r.id;
        this.kept = typeof r !== "number" && r.kept;
        // Picked up from last time: it's mid-flight, so nothing gets typed into it.
        if (typeof r !== "number" && r.reattached) this.pending = "";
        if (gen === this.generation && typeof r !== "number" && r.reattached) this.restoreModes(!!r.pasteKnown);
        if (this.kept) this.rememberModes();
        else localStorage.removeItem(this.modesKey);
        if (gen !== this.generation) {
          // Closed while starting: don't leave the shell running unseen.
          void invoke("pty_kill", { id });
          return;
        }
        if (exited) return; // already over (see `exited`)
        this.starting = false;
        this.ptyId = id;
        this.beat.setSession(id);
        // Catch a resize that happened while the session was starting.
        void invoke("pty_resize", { id, rows: this.term.rows, cols: this.term.cols });
        // Catch up on a prompt that came first, then on what you typed meanwhile.
        if (this.promptEarly) this.typePending();
        const typed = this.early.join("");
        this.early = [];
        if (typed) invoke("pty_write", { id, data: typed }).catch((err) => console.error("pty_write", err));
      })
      .catch((err) => {
        if (gen !== this.generation) return;
        this.starting = false;
        this.early = [];
        this.term.writeln(`\x1b[31mFailed to start: ${err}\x1b[0m`);
      });
  }

  /**
   * The recent scrollback as terminal text with its colors, to show again
   * after a restart. A full-screen program's screen is left out.
   */
  snapshot(): string {
    this.dirty = false;
    return this.serializer.serialize({ scrollback: 2000, excludeAltBuffer: true, excludeModes: true });
  }

  /** Pick up changed settings (theme, font, cursor...). */
  applySettings(): void {
    Object.assign(this.term.options, terminalOptions());
    if (this.visible) this.refit();
  }

  /** End the shell (if running) and free the terminal. */
  dispose(): void {
    this.generation++; // ignore anything the old run still sends
    window.clearTimeout(this.pendingTimer);
    this.early = [];
    if (this.ptyId !== null) void invoke("pty_kill", { id: this.ptyId });
    this.ptyId = null;
    this.beat.setSession(null);
    this.term.dispose();
    this.el.remove();
  }
}
