// App settings (the gear in the sidebar, or ⌘,). Saved in localStorage like
// tools and Keep Awake. Listeners hear about every change, so a setting takes
// effect at once: themes and fonts restyle open terminals, the heartbeat
// limits apply on the next tick, and so on.

import type { ITheme, IWindowsPty } from "@xterm/xterm";
import { Theme, importedThemes, saveImported, themeById, uiVars } from "./themes";
import { send } from "./settings-sync";
import { DEFAULT_FONT, isWindows } from "./platform";

export type CursorStyle = "block" | "bar" | "underline";

export interface Settings {
  // Appearance
  /** A theme id, or "system" to follow macOS light/dark. */
  theme: string;
  lightTheme: string;
  darkTheme: string;
  /** A macOS accent color, or "theme" for the theme's own. */
  accent: string;
  /** How see-through the frosted sidebar is, 0 (solid) to 1 (clear). */
  frost: number;
  // Terminal
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  scrollback: number;
  copyOnSelect: boolean;
  optionAsMeta: boolean;
  /** Windows: the local shell ("auto", "pwsh", "powershell", "cmd", "wsl"). */
  windowsShell: string;
  // Heartbeat
  quietSeconds: number;
  stuckSeconds: number;
  glow: boolean;
  notifyStuck: boolean;
  notifyPassword: boolean;
  notifyFinished: boolean;
  longCommandSeconds: number;
  // Remote hosts
  defaultUser: string;
  trackCommands: boolean;
  // Workspaces
  reopenLast: boolean;
  /** Keep sessions running after quitting, in tmux on this Mac (RKTTY-11). */
  keepSessions: boolean;
  newShellIn: "home" | "current";
  /** Show the tool versions mise sets up (node 24, python 3.12) on local panes' title bars. */
  projectTools: boolean;
  // About
  /** Look for a new version on GitHub now and then, and offer to install it. */
  checkUpdates: boolean;
  // Shortcuts
  /** Changed shortcuts: action id to combo ("" for none). See shortcuts.ts. */
  keys: Record<string, string>;
}

export const DEFAULTS: Settings = {
  theme: "charcoal",
  lightTheme: "catppuccin-latte",
  darkTheme: "charcoal",
  // Each theme's own accent (Charcoal's is macOS blue).
  accent: "theme",
  frost: 0.65,
  fontFamily: DEFAULT_FONT,
  fontSize: 13,
  lineHeight: 1.15,
  cursorStyle: "block",
  cursorBlink: true,
  scrollback: 10000,
  copyOnSelect: false,
  optionAsMeta: false,
  windowsShell: "auto",
  quietSeconds: 5,
  stuckSeconds: 30,
  glow: true,
  notifyStuck: true,
  notifyPassword: true,
  notifyFinished: true,
  longCommandSeconds: 10,
  defaultUser: "",
  trackCommands: true,
  reopenLast: true,
  keepSessions: true,
  newShellIn: "home",
  projectTools: true,
  checkUpdates: true,
  keys: {},
};

/** macOS accent colors (dark, light). */
export const ACCENTS: Record<string, { name: string; dark: string; light: string }> = {
  blue: { name: "Blue", dark: "#0a84ff", light: "#007aff" },
  purple: { name: "Purple", dark: "#bf5af2", light: "#af52de" },
  pink: { name: "Pink", dark: "#ff375f", light: "#ff2d55" },
  red: { name: "Red", dark: "#ff453a", light: "#ff3b30" },
  orange: { name: "Orange", dark: "#ff9f0a", light: "#ff9500" },
  yellow: { name: "Yellow", dark: "#ffd60a", light: "#ffcc00" },
  green: { name: "Green", dark: "#30d158", light: "#34c759" },
  graphite: { name: "Graphite", dark: "#98989d", light: "#8e8e93" },
  theme: { name: "Theme's own accent", dark: "", light: "" },
};

/** Terminal fonts offered (the first one installed is used). */
export const FONTS = isWindows
  ? ["Cascadia Mono", "Cascadia Code", "Consolas", "Lucida Console", "JetBrains Mono", "Fira Code", "Hack", "IBM Plex Mono", "Source Code Pro"]
  : ["SF Mono", "Menlo", "Monaco", "JetBrains Mono", "Fira Code", "Cascadia Code", "Hack", "IBM Plex Mono", "Source Code Pro"];

const KEY = "vormux.settings";

/** Copy the known keys of `from` into `out`, skipping values of the wrong type. */
function merge(out: Settings, from: Partial<Settings>): Settings {
  for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    // Keep only values of the right type, so an old or damaged entry can't break anything.
    if (from[k] === undefined || typeof from[k] !== typeof DEFAULTS[k]) continue;
    if (k === "keys") {
      const keys: Record<string, string> = {};
      if (from.keys && !Array.isArray(from.keys)) {
        for (const [id, combo] of Object.entries(from.keys)) if (typeof combo === "string") keys[id] = combo;
      }
      out.keys = keys;
      continue;
    }
    (out as unknown as Record<string, unknown>)[k] = from[k];
  }
  return out;
}

function load(): Settings {
  try {
    return merge({ ...DEFAULTS }, JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>);
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings: Settings = load();

type Listener = (changed: keyof Settings | null) => void;
const listeners: Listener[] = [];

export function onSettingsChange(fn: Listener): void {
  listeners.push(fn);
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  if (settings[key] === value) return;
  settings[key] = value;
  localStorage.setItem(KEY, JSON.stringify(settings));
  for (const fn of listeners) fn(key);
  shareSettings();
}

/** Send the settings (and imported themes) to the other window. */
export function shareSettings(): void {
  send({ type: "settings", settings: { ...settings }, imported: importedThemes() });
}

/** Take on settings changed in the other window. */
export function adoptSettings(next: Partial<Settings>, imported: Theme[]): void {
  if (JSON.stringify(imported) !== JSON.stringify(importedThemes())) saveImported(imported);
  merge(settings, next);
  localStorage.setItem(KEY, JSON.stringify(settings));
  settingsRefresh();
}

/** Tell listeners to re-apply everything (macOS switched light/dark, a theme was imported). */
export function settingsRefresh(): void {
  for (const fn of listeners) fn(null);
}

// ---- theme ----

const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)");

/** The theme in effect now (following macOS if set to). */
export function activeTheme(): Theme {
  if (settings.theme === "system") return themeById(systemDark?.matches === false ? settings.lightTheme : settings.darkTheme);
  return themeById(settings.theme);
}

systemDark?.addEventListener("change", () => {
  if (settings.theme === "system") settingsRefresh();
});

export function accentColor(theme = activeTheme()): string {
  const a = ACCENTS[settings.accent] ?? ACCENTS.blue;
  if (settings.accent === "theme") return theme.accent ?? theme.term.cursor;
  return theme.dark ? a.dark : a.light;
}

/** xterm's colors for the active theme. */
export function xtermTheme(): ITheme {
  const th = activeTheme();
  const c = th.term;
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;
  const out: Record<string, string> = {
    background: c.background,
    foreground: c.foreground,
    cursor: settings.accent === "theme" ? c.cursor : accentColor(th),
    cursorAccent: c.background,
    selectionBackground: c.selection,
    // No line down the side of the overview ruler (Command Marks, search).
    overviewRulerBorder: c.background,
  };
  names.forEach((n, i) => {
    out[n] = c.ansi[i];
    out[`bright${n[0].toUpperCase()}${n.slice(1)}`] = c.ansi[i + 8];
  });
  return out as ITheme;
}

/**
 * On Windows every session runs on ConPTY, which redraws the screen itself
 * after a resize; xterm.js has to know, and which build it is, or making the
 * window taller pulls old lines back into view. Set at startup (main.ts).
 */
let windowsPty: IWindowsPty | undefined;
export function setWindowsBuild(build: number | null): void {
  windowsPty = build ? { backend: "conpty", buildNumber: build } : undefined;
}

/** Terminal options from the settings, for new and open terminals. */
export function terminalOptions() {
  return {
    ...(windowsPty ? { windowsPty } : {}),
    fontFamily: `"${settings.fontFamily}", "SF Mono", SFMono-Regular, Menlo, Monaco, "Cascadia Mono", Consolas, monospace`,
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    cursorStyle: settings.cursorStyle,
    cursorBlink: settings.cursorBlink,
    scrollback: settings.scrollback,
    macOptionIsMeta: settings.optionAsMeta,
    theme: xtermTheme(),
    // A thin strip down the scrollbar showing where command marks and search
    // matches are in the whole scrollback.
    overviewRuler: { width: 8 },
  };
}

/** Set the window's colors (CSS variables) for the active theme and accent. */
export function applyAppearance(): Theme {
  const th = activeTheme();
  const root = document.documentElement;
  for (const [k, v] of Object.entries(uiVars(th))) root.style.setProperty(`--${k}`, v);
  root.style.setProperty("--accent", accentColor(th));
  root.style.setProperty("--sidebar-alpha", String(Math.round((1 - settings.frost) * 100) / 100));
  root.classList.toggle("light", !th.dark);
  document.body.classList.toggle("no-glow", !settings.glow);
  return th;
}
