// The Settings window's content: a list of sections on the left, grouped
// rows on the right (like System Settings). It runs in its own window
// (settings.html, see settings-window.ts) so it can sit beside the main
// window. Every control writes straight to the settings, which apply at once
// in both windows; there's no Save button.

import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { ACCENTS, FONTS, Settings, activeTheme, setSetting, settings, settingsRefresh, shareSettings } from "./settings";
import { ACTIONS, comboFor, comboLabel, comboOf, comboProblem, toolKeyLabel } from "./shortcuts";
import { DEFAULT_FONT, OS_NAME, isMac, isWindows } from "./platform";
import type { Update } from "@tauri-apps/plugin-updater";
import { findUpdate, installUpdate } from "./updates";
import { DefaultTerminalStatus, NOT_INSTALLED, defaultTerminalStatus, setDefaultTerminal } from "./default-terminal";
import { BUILT_IN, Theme, allThemes, importedThemes, parseThemeFile, saveImported } from "./themes";

type Section = { id: string; title: string; build: (body: HTMLElement) => void };

const ISSUES_URL = "https://github.com/ValorOps/Vormux/issues/new";

export class SettingsPanel {
  private nav = document.createElement("nav");
  private body = document.createElement("div");
  private current = "appearance";
  private sections: Section[];

  constructor(
    root: HTMLElement,
    private hooks: { importHosts: () => void },
  ) {
    this.nav.className = "settings-nav";
    // The left column drags the window, like a title bar.
    this.nav.setAttribute("data-tauri-drag-region", "");
    this.body.className = "settings-body";
    root.append(this.nav, this.body);
    this.sections = [
      { id: "appearance", title: "Appearance", build: (b) => this.appearance(b) },
      { id: "terminal", title: "Terminal", build: (b) => this.terminal(b) },
      { id: "heartbeat", title: "Heartbeat", build: (b) => this.heartbeat(b) },
      { id: "hosts", title: "Remote Hosts", build: (b) => this.hosts(b) },
      { id: "workspaces", title: "Workspaces", build: (b) => this.workspaces(b) },
      { id: "shortcuts", title: "Shortcuts", build: (b) => this.shortcuts(b) },
      { id: "about", title: "About", build: (b) => this.about(b) },
    ];
  }

  /** Show a section (or the current one). */
  show(section?: string): void {
    if (section && this.sections.some((s) => s.id === section)) this.current = section;
    this.render();
  }

  /** True while the controls are being redrawn (which blurs the old ones). */
  private drawing = false;

  private render(): void {
    this.drawing = true;
    try {
      this.draw();
    } finally {
      this.drawing = false;
    }
  }

  private draw(): void {
    const head = document.createElement("div");
    head.className = "settings-title";
    head.setAttribute("data-tauri-drag-region", "");
    head.textContent = "Settings";
    this.nav.replaceChildren(head);
    for (const s of this.sections) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "settings-tab";
      b.dataset.section = s.id;
      b.textContent = s.title;
      b.classList.toggle("active", s.id === this.current);
      b.addEventListener("click", () => {
        this.current = s.id;
        this.render();
      });
      this.nav.append(b);
    }
    const scroll = this.body.scrollTop;
    this.body.replaceChildren();
    this.sections.find((s) => s.id === this.current)?.build(this.body);
    this.body.scrollTop = scroll;
  }

  // ---- sections ----

  private appearance(b: HTMLElement): void {
    const follow = settings.theme === "system";
    const g = group(b, "Theme");
    g.append(
      row(
        `Follow ${OS_NAME} light and dark`,
        "Switch between a light and a dark theme with the system",
        toggle(follow, (on) => {
          setSetting("theme", on ? "system" : activeTheme().id);
          this.render();
        }),
      ),
    );
    if (follow) {
      const pick = (dark: boolean) =>
        select(
          allThemes().filter((x) => x.dark === dark).map((x) => [x.id, x.name]),
          dark ? settings.darkTheme : settings.lightTheme,
          (v) => setSetting(dark ? "darkTheme" : "lightTheme", v),
        );
      g.append(row("Light theme", "", pick(false)), row("Dark theme", "", pick(true)));
    } else {
      const grid = document.createElement("div");
      grid.className = "theme-grid";
      for (const th of allThemes()) grid.append(this.themeCard(th));
      g.append(grid);
    }
    g.append(
      row(
        "Import a theme",
        "An iTerm2 .itermcolors or Ghostty theme file",
        button("Choose File…", () => this.importTheme()),
      ),
    );
    const accent = group(b, "Accent");
    accent.append(
      row(
        "Accent color",
        "The cursor, focus rings and selected items",
        select(
          Object.entries(ACCENTS).map(([k, a]) => [k, a.name]),
          settings.accent,
          (v) => setSetting("accent", v),
        ),
      ),
    );
    const w = group(b, "Window");
    w.append(
      row(
        "Sidebar frost",
        "How much of the desktop shows through the sidebar",
        range(settings.frost, 0, 1, 0.05, (v) => setSetting("frost", v)),
      ),
    );
  }

  private themeCard(th: Theme): HTMLElement {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "theme-card";
    card.dataset.theme = th.id;
    card.classList.toggle("active", settings.theme === th.id);
    card.title = th.name;
    const preview = document.createElement("span");
    preview.className = "theme-preview";
    preview.style.background = th.term.background;
    preview.style.color = th.term.foreground;
    const sample = document.createElement("span");
    sample.className = "theme-sample";
    sample.textContent = "~ %";
    const dots = document.createElement("span");
    dots.className = "theme-dots";
    for (const c of th.term.ansi.slice(1, 7)) {
      const d = document.createElement("i");
      d.style.background = c;
      dots.append(d);
    }
    preview.append(sample, dots);
    const name = document.createElement("span");
    name.className = "theme-name";
    name.textContent = th.name;
    card.append(preview, name);
    card.addEventListener("click", () => {
      setSetting("theme", th.id);
      this.render();
    });
    if (th.imported) {
      const x = document.createElement("span");
      x.className = "theme-remove";
      x.title = "Remove this imported theme";
      x.textContent = "×";
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        saveImported(importedThemes().filter((i) => i.id !== th.id));
        for (const k of ["theme", "lightTheme", "darkTheme"] as const) {
          if (settings[k] === th.id) setSetting(k, k === "lightTheme" ? "catppuccin-latte" : BUILT_IN[0].id);
        }
        settingsRefresh();
        shareSettings();
        this.render();
      });
      card.append(x);
    }
    return card;
  }

  private importTheme(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".itermcolors,.conf,.txt,*";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const th = parseThemeFile(file.name, await file.text());
        saveImported([...importedThemes(), th]);
        setSetting("theme", th.id);
        settingsRefresh();
      } catch (err) {
        alert(`Couldn't import ${file.name}: ${err instanceof Error ? err.message : err}`);
      }
      this.render();
    });
    input.click();
  }

  private terminal(b: HTMLElement): void {
    const f = group(b, "Font");
    f.append(
      row("Font", `Fonts that aren't installed fall back to ${DEFAULT_FONT}`, select(FONTS.map((x) => [x, x]), settings.fontFamily, (v) => setSetting("fontFamily", v))),
      row("Size", "", number(settings.fontSize, 9, 28, 1, (v) => setSetting("fontSize", v), "pt")),
      row("Line height", "", number(settings.lineHeight, 1, 2, 0.05, (v) => setSetting("lineHeight", v))),
    );
    const c = group(b, "Cursor");
    c.append(
      row(
        "Style",
        "",
        select(
          [
            ["block", "Block"],
            ["bar", "Bar"],
            ["underline", "Underline"],
          ],
          settings.cursorStyle,
          (v) => setSetting("cursorStyle", v as Settings["cursorStyle"]),
        ),
      ),
      row("Blink", "", toggle(settings.cursorBlink, (v) => setSetting("cursorBlink", v))),
    );
    if (isWindows) this.shellPicker(b);
    if (isMac) this.defaultTerminal(group(b, "Default Terminal"));
    const k = group(b, "Behavior");
    k.append(
      row("Scrollback", "Lines kept per terminal", number(settings.scrollback, 1000, 200000, 1000, (v) => setSetting("scrollback", v), "lines")),
      row(
        "Copy on select",
        isWindows ? "Selecting text copies it. Ctrl+C copies a selection; Ctrl+V and Ctrl+Shift+V paste" : "Selecting text copies it",
        toggle(settings.copyOnSelect, (v) => setSetting("copyOnSelect", v)),
      ),
    );
    // Alt is always Meta on Windows; only the Mac's Option key types characters.
    if (isMac) {
      k.append(row("Use Option as Meta", "For Emacs and shell word movement; turns off typing special characters with Option", toggle(settings.optionAsMeta, (v) => setSetting("optionAsMeta", v))));
    }
  }

  /**
   * Mac: run scripts double-clicked in Finder and open ssh:// links in
   * Vormux instead of Terminal (see default_terminal.rs). The row says where
   * things stand (a badge), and after a click, plainly whether it worked.
   */
  private defaultTerminal(g: HTMLElement): void {
    const hint = document.createElement("small");
    const result = document.createElement("small");
    result.className = "dt-result";
    result.setAttribute("role", "status");
    result.hidden = true;
    const label = document.createElement("span");
    label.className = "settings-label";
    label.textContent = "Make Vormux my default terminal app";
    label.append(hint, result);
    const badge = document.createElement("span");
    badge.className = "dt-badge";
    const act = document.createElement("button");
    act.type = "button";
    act.className = "settings-button";
    act.textContent = "Make Default";
    act.disabled = true;
    const controls = document.createElement("span");
    controls.className = "dt-controls";
    controls.append(badge, act);
    const r = document.createElement("div");
    r.className = "settings-row";
    r.append(label, controls);
    g.append(r);
    let isDefault = false;
    const show = (st: DefaultTerminalStatus) => {
      isDefault = st.isDefault;
      badge.textContent = isDefault ? "✓ Default" : "Not default";
      badge.classList.toggle("on", isDefault);
      badge.hidden = !st.installed;
      act.textContent = isDefault ? "Give Back to Terminal" : "Make Default";
      act.disabled = !st.installed;
      hint.textContent = !st.installed
        ? NOT_INSTALLED
        : isDefault
          ? "Scripts you double-click in Finder and ssh:// links open in Vormux."
          : "Scripts you double-click in Finder and ssh:// links open in Terminal now. This sends them to Vormux.";
    };
    const say = (text: string, ok: boolean) => {
      result.textContent = text;
      result.classList.toggle("ok", ok);
      result.classList.toggle("err", !ok);
      result.hidden = false;
    };
    defaultTerminalStatus().then(show, () => {
      hint.textContent = "Not available in this build.";
      badge.hidden = true;
    });
    act.addEventListener("click", async () => {
      const want = !isDefault;
      act.disabled = true;
      act.textContent = "Working…";
      result.hidden = true;
      try {
        const { status, message } = await setDefaultTerminal(want);
        show(status);
        say(message, true);
      } catch (err) {
        say(err instanceof Error ? err.message : String(err), false);
        await defaultTerminalStatus().then(show, () => (act.disabled = false));
      }
    });
  }

  /** Windows: which shell new local sessions start (RKTTY-10). */
  private shellPicker(b: HTMLElement): void {
    const g = group(b, "Shell");
    const pick = select([["auto", "PowerShell 7 if installed, else Windows PowerShell"]], settings.windowsShell, (v) => setSetting("windowsShell", v)) as HTMLSelectElement;
    g.append(row("Local shell", "For new local sessions. Open ones keep their shell.", pick));
    invoke<{ id: string; name: string; path: string }[]>("local_shells").then(
      (shells) => {
        for (const sh of shells) pick.append(new Option(sh.name, sh.id, false, sh.id === settings.windowsShell));
        // A saved choice that isn't installed any more shows as Automatic.
        if (![...pick.options].some((o) => o.value === settings.windowsShell)) pick.value = "auto";
      },
      () => {},
    );
  }

  private heartbeat(b: HTMLElement): void {
    const l = group(b, "Line and glow");
    l.append(
      row("Amber after", "A running command that has printed nothing for this long", number(settings.quietSeconds, 1, 600, 1, (v) => setSetting("quietSeconds", v), "s")),
      row("Red after", "...and this long: it may be stuck", number(settings.stuckSeconds, 2, 3600, 1, (v) => setSetting("stuckSeconds", v), "s")),
      row("Glow around sidebar entries", "Each open session's heartbeat lights its entry", toggle(settings.glow, (v) => setSetting("glow", v))),
    );
    const n = group(b, "Needs you");
    n.append(
      row("A command may be stuck", "Its entry floats up; a notification if Vormux is in the background", toggle(settings.notifyStuck, (v) => setSetting("notifyStuck", v))),
      row("A password is asked for", "", toggle(settings.notifyPassword, (v) => setSetting("notifyPassword", v))),
      row("A long command finishes", "", toggle(settings.notifyFinished, (v) => setSetting("notifyFinished", v))),
      row("Long means at least", "", number(settings.longCommandSeconds, 1, 3600, 1, (v) => setSetting("longCommandSeconds", v), "s")),
    );
  }

  private hosts(b: HTMLElement): void {
    const g = group(b, "New hosts");
    g.append(
      row("Default user", "Filled in when you add a host; empty uses your ssh config", text(settings.defaultUser, "root", (v) => setSetting("defaultUser", v))),
      row("Track commands", "Heartbeat and command tracking over SSH, nothing installed on the host", toggle(settings.trackCommands, (v) => setSetting("trackCommands", v))),
    );
    const i = group(b, "Import");
    i.append(
      row(
        "Import from ~/.ssh/config",
        "Pick hosts from your ssh config, in the main window",
        button("Import…", () => this.hooks.importHosts()),
      ),
    );
  }

  private workspaces(b: HTMLElement): void {
    const g = group(b, "Workspaces");
    g.append(
      row("Reopen where you left off", "Panes, floats, drawers and folders come back when Vormux starts", toggle(settings.reopenLast, (v) => setSetting("reopenLast", v))),
      row(
        "New shells start in",
        `For + and ${comboLabel(comboFor("split-right")) || "splits"}`,
        select(
          [
            ["home", "Your home folder"],
            ["current", "The current folder"],
          ],
          settings.newShellIn,
          (v) => setSetting("newShellIn", v as Settings["newShellIn"]),
        ),
      ),
      row(
        "Show project tool versions",
        "On a pane's title bar, the versions mise sets up in its folder, like node 24.1 · python 3.12",
        toggle(settings.projectTools, (v) => setSetting("projectTools", v)),
      ),
    );
      const k = group(b, "After quitting");
    const state = document.createElement("small");
    state.className = "kept-state";
    state.textContent = "Checking for tmux…";
    const keep = row(
      "Keep sessions running",
      "",
      toggle(settings.keepSessions, (v) => setSetting("keepSessions", v)),
    );
    keep.querySelector(".settings-label")!.append(state);
    const end = button("End Kept Sessions", () => {
      void invoke("kept_sessions_end_all")
        .catch(() => {})
        .then(() => this.render());
    });
    const endRow = row("Sessions running now", "Ends them all, including ones open in the main window", end);
    endRow.hidden = true;
    k.append(keep, endRow);
    invoke<{ available: boolean; version: string; sessions: number }>("kept_sessions_status").then(
      (t) => {
        if (!t.available) {
          state.textContent = isWindows
            ? "Not available on Windows yet: it needs tmux, which Windows doesn't have. Shells and SSH connections restart when Vormux reopens, with their scrollback shown again. Keeping them running through WSL may come later."
            : t.version
            ? `Needs tmux 3.2 or newer (found ${t.version}). Update it with: brew upgrade tmux`
            : "Needs tmux on this Mac. Install it with: brew install tmux. Until then shells restart when Vormux reopens.";
          return;
        }
        state.textContent = `Shells and SSH connections carry on in tmux ${t.version} on this Mac and are picked up when Vormux reopens. Nothing is installed on your hosts. Applies to sessions started from now on.`;
        endRow.hidden = t.sessions === 0;
        endRow.querySelector(".settings-label")!.firstChild!.textContent = t.sessions === 1 ? "1 session running now" : `${t.sessions} sessions running now`;
      },
      () => (state.textContent = "Couldn't check for tmux."),
    );
  }

  /** The action whose shortcut is being recorded, if any. */
  recording: string | null = null;
  /** Why the last recorded keys were refused, shown under that row. */
  private keyError: { id: string; text: string } | null = null;

  private shortcuts(b: HTMLElement): void {
    const g = group(b, "Keyboard shortcuts");
    for (const a of ACTIONS) {
      const combo = comboFor(a.id);
      const changed = combo !== a.combo;
      const controls = document.createElement("span");
      controls.className = "shortcut-controls";
      const key = document.createElement("button");
      key.type = "button";
      key.className = "shortcut-key";
      key.dataset.action = a.id;
      const recording = this.recording === a.id;
      key.classList.toggle("recording", recording);
      key.classList.toggle("unset", !combo && !recording);
      key.textContent = recording ? "Press keys…" : combo ? comboLabel(combo) : "None";
      key.title = recording ? "Esc cancels, Delete removes the shortcut" : "Click, then press the new keys";
      key.setAttribute("aria-label", `${a.title}: ${combo ? comboLabel(combo) : "no shortcut"}. Change`);
      key.addEventListener("click", (e) => {
        e.preventDefault();
        this.keyError = null;
        this.recording = recording ? null : a.id;
        this.render();
        this.body.querySelector<HTMLElement>(`.shortcut-key[data-action="${a.id}"]`)?.focus();
      });
      key.addEventListener("keydown", (e) => this.recordKey(a.id, e));
      key.addEventListener("blur", () => {
        // Leaving the button cancels (not when a redraw replaced it).
        if (this.recording !== a.id || this.drawing) return;
        this.recording = null;
        this.render();
      });
      controls.append(key);
      if (changed) {
        const reset = button("Reset", () => {
          this.keyError = null;
          this.setKey(a.id, null);
        });
        reset.title = `Back to ${comboLabel(a.combo)}`;
        controls.append(reset);
      }
      const r = row(a.title, this.keyError?.id === a.id ? this.keyError.text : "", controls);
      r.classList.toggle("has-error", this.keyError?.id === a.id);
      g.append(r);
    }
    const fixed = document.createElement("kbd");
    fixed.textContent = `${toolKeyLabel(1)}–9`;
    g.append(row("Tools", "Set per tool in the Tools list", fixed));
    if (Object.keys(settings.keys).length) {
      const all = group(b, "Defaults");
      all.append(
        row(
          "Reset all shortcuts",
          "",
          button("Reset All", () => {
            this.keyError = null;
            setSetting("keys", {});
            this.render();
          }),
        ),
      );
    }
  }

  /** A key pressed while recording a shortcut for `id`. */
  private recordKey(id: string, e: KeyboardEvent): void {
    if (this.recording !== id) return;
    e.preventDefault();
    e.stopPropagation();
    const bare = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    if (bare && e.key === "Escape") {
      this.recording = null;
      this.keyError = null;
      return this.refocus(id);
    }
    if (bare && (e.key === "Backspace" || e.key === "Delete")) {
      this.recording = null;
      this.keyError = null;
      this.setKey(id, "");
      return this.refocus(id);
    }
    const combo = comboOf(e);
    if (!combo) return; // only modifiers so far
    const problem = comboProblem(id, combo);
    this.recording = null;
    if (problem) {
      this.keyError = { id, text: problem };
      return this.refocus(id);
    }
    this.keyError = null;
    this.setKey(id, combo);
    this.refocus(id);
  }

  /** Save a shortcut: a combo, "" for none, or null for the default. */
  private setKey(id: string, combo: string | null): void {
    const keys = { ...settings.keys };
    const def = ACTIONS.find((a) => a.id === id)?.combo;
    if (combo === null || combo === def) delete keys[id];
    else keys[id] = combo;
    setSetting("keys", keys);
    this.render();
  }

  private refocus(id: string): void {
    this.render();
    this.body.querySelector<HTMLElement>(`.shortcut-key[data-action="${id}"]`)?.focus();
  }

  /** About > Updates: check now, install, and the automatic check. */
  private updates(): HTMLElement[] {
    const state = document.createElement("small");
    const label = document.createElement("span");
    label.className = "settings-label";
    label.textContent = "Updates";
    label.append(state);
    const act = document.createElement("button");
    act.type = "button";
    act.className = "settings-button";
    act.textContent = "Check for Updates";
    const r = document.createElement("div");
    r.className = "settings-row";
    r.append(label, act);
    let found: Update | null = null;
    const done = (text: string) => {
      state.textContent = text;
      act.disabled = false;
    };
    act.addEventListener("click", async () => {
      act.disabled = true;
      if (found) {
        installUpdate(found, (t) => (state.textContent = t)).catch((err) => done(`The update didn't install: ${String(err)}`));
        return;
      }
      state.textContent = "Checking…";
      try {
        found = await findUpdate();
        if (!found) return done("Vormux is up to date.");
        act.textContent = `Install ${found.version} and Restart`;
        done(`Vormux ${found.version} is available. Restarting ends sessions that aren't kept running.`);
      } catch (err) {
        done(`Couldn't check: ${String(err)}`);
      }
    });
    return [
      r,
      row(
        "Check for updates automatically",
        "Looks on GitHub for a new version and offers to install it. Nothing installs without a click.",
        toggle(settings.checkUpdates, (v) => setSetting("checkUpdates", v)),
      ),
    ];
  }

  private about(b: HTMLElement): void {
    const g = group(b, "Vormux");
    const what = document.createElement("p");
    what.className = "settings-note about-what";
    what.textContent =
      "A host-first terminal for sysadmins and netadmins and devs alike. Every session keeps running in the background and shows a live heartbeat, so a command that hangs on one host is visible while you work on another.";
    g.append(what);
    const version = document.createElement("span");
    version.className = "settings-value";
    version.textContent = "…";
    getVersion().then(
      (v) => (version.textContent = v),
      () => (version.textContent = "dev"),
    );
    g.append(row("Version", "", version), ...this.updates());
    g.append(
      row(
        "Report an Issue",
        "Opens a new issue on GitHub",
        button("Open GitHub", () => {
          invoke("open_issue_page").catch(() => window.open(ISSUES_URL, "_blank"));
        }),
      ),
    );
    const c = group(b, "Credits");
    const p = document.createElement("p");
    p.className = "settings-note";
    p.textContent =
      "Built with Tauri, xterm.js and portable-pty. Themes: Dracula, Nord, Catppuccin, Tokyo Night, Gruvbox, Solarized, One Dark and Rosé Pine, used under the MIT license (see THIRD-PARTY-NOTICES.md).";
    c.append(p);
  }
}

// ---- building blocks ----

function group(parent: HTMLElement, title: string): HTMLElement {
  const h = document.createElement("h3");
  h.className = "settings-group-title";
  h.textContent = title;
  const box = document.createElement("div");
  box.className = "settings-group";
  parent.append(h, box);
  return box;
}

function row(label: string, hint: string, control: HTMLElement): HTMLElement {
  const r = document.createElement("label");
  r.className = "settings-row";
  const text = document.createElement("span");
  text.className = "settings-label";
  text.textContent = label;
  if (hint) {
    const h = document.createElement("small");
    h.textContent = hint;
    text.append(h);
  }
  r.append(text, control);
  return r;
}

function toggle(on: boolean, set: (v: boolean) => void): HTMLElement {
  const i = document.createElement("input");
  i.type = "checkbox";
  i.className = "switch";
  i.checked = on;
  i.addEventListener("change", () => set(i.checked));
  return i;
}

function select(options: [string, string][], value: string, set: (v: string) => void): HTMLElement {
  const s = document.createElement("select");
  for (const [v, label] of options) s.append(new Option(label, v, false, v === value));
  s.addEventListener("change", () => set(s.value));
  return s;
}

function number(value: number, min: number, max: number, step: number, set: (v: number) => void, unit = ""): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "settings-number";
  const i = document.createElement("input");
  i.type = "number";
  Object.assign(i, { min: String(min), max: String(max), step: String(step), value: String(value) });
  i.addEventListener("change", () => {
    const v = Math.min(max, Math.max(min, Number(i.value)));
    if (!Number.isFinite(v)) return;
    i.value = String(v);
    set(v);
  });
  wrap.append(i);
  if (unit) wrap.append(Object.assign(document.createElement("span"), { textContent: unit }));
  return wrap;
}

function range(value: number, min: number, max: number, step: number, set: (v: number) => void): HTMLElement {
  const i = document.createElement("input");
  i.type = "range";
  Object.assign(i, { min: String(min), max: String(max), step: String(step), value: String(value) });
  i.addEventListener("input", () => set(Number(i.value)));
  return i;
}

function text(value: string, placeholder: string, set: (v: string) => void): HTMLElement {
  const i = document.createElement("input");
  i.type = "text";
  i.value = value;
  i.placeholder = placeholder;
  i.spellcheck = false;
  i.addEventListener("change", () => set(i.value.trim()));
  return i;
}

function button(label: string, act: () => void): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "settings-button";
  b.textContent = label;
  b.addEventListener("click", (e) => {
    e.preventDefault();
    act();
  });
  return b;
}
