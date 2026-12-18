// Keyboard shortcuts, remappable in Settings > Shortcuts. Each action has a
// default combo; changed ones are saved in the settings (`keys`), so both
// windows see them. A combo is written "Ctrl+Alt+Shift+Meta+KeyD": the
// modifiers in that order, then the key's physical code.
//
// On Windows (RKTTY-10) the defaults use Ctrl+Shift, like Windows Terminal:
// Ctrl with a plain letter belongs to the shell (Ctrl+C, Ctrl+D, Ctrl+R...).

import { settings } from "./settings";
import { isMac } from "./platform";

export interface ShortcutAction {
  id: string;
  title: string;
  combo: string;
}

/** Each action's default on the Mac, then on Windows and Linux. */
const DEFAULTS: [id: string, title: string, mac: string, pc: string][] = [
  ["palette", "Command palette", "Meta+KeyK", "Ctrl+Shift+KeyP"],
  ["split-right", "New local shell in a split to the right", "Meta+KeyD", "Ctrl+Shift+KeyD"],
  ["split-down", "New local shell in a split below", "Shift+Meta+KeyD", "Ctrl+Alt+Shift+KeyD"],
  ["drawer-bottom", "Bottom drawer (open, go to, close)", "Meta+KeyB", "Ctrl+Shift+KeyB"],
  ["drawer-right", "Right drawer (open, go to, close)", "Meta+Backslash", "Ctrl+Shift+Backslash"],
  ["scratch", "Scratch shell", "Meta+KeyJ", "Ctrl+Shift+KeyJ"],
  ["find", "Find in scrollback", "Meta+KeyF", "Ctrl+Shift+KeyF"],
  ["sidebar", "Hide or show the sidebar", "Ctrl+Meta+KeyS", "Ctrl+Shift+KeyS"],
  ["settings", "Settings", "Meta+Comma", "Ctrl+Comma"],
  ["rack", "Rack view (every session on one board)", "Shift+Meta+KeyR", "Ctrl+Shift+KeyR"],
  // Command Marks: past commands in the focused terminal.
  ["prev-command", "Jump to the previous command", "Meta+ArrowUp", "Ctrl+Shift+ArrowUp"],
  ["next-command", "Jump to the next command", "Meta+ArrowDown", "Ctrl+Shift+ArrowDown"],
  ["copy-output", "Copy the last command's output", "Shift+Meta+KeyC", "Ctrl+Alt+Shift+KeyC"],
  ["recent-commands", "Recent commands in this terminal", "Shift+Meta+KeyK", "Ctrl+Shift+KeyH"],
];

export const ACTIONS: ShortcutAction[] = DEFAULTS.map(([id, title, mac, pc]) => ({ id, title, combo: isMac ? mac : pc }));

/**
 * The tool float a key event opens (1 to 9), or 0. ⌘⌥1–9 on the Mac;
 * Ctrl+Shift+1–9 elsewhere, since Ctrl+Alt is AltGr on many keyboards and
 * types characters like { and @.
 */
export function toolDigit(e: KeyboardEvent): number {
  if (!/^Digit[1-9]$/.test(e.code)) return 0;
  const ok = isMac
    ? e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey
    : e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
  return ok ? Number(e.code.slice(5)) : 0;
}

/** A tool's hotkey as shown: "⌘⌥3" or "Ctrl+Shift+3". */
export function toolKeyLabel(n: number | string): string {
  return isMac ? `⌘⌥${n}` : `Ctrl+Shift+${n}`;
}

/** The combo for an action now ("" when unset). */
export function comboFor(id: string): string {
  const custom = settings.keys[id];
  if (typeof custom === "string") return custom;
  return ACTIONS.find((a) => a.id === id)?.combo ?? "";
}

/** The combo a key event spells, or "" for a bare modifier press. */
export function comboOf(e: KeyboardEvent): string {
  if (/^(Meta|Control|Alt|Shift)(Left|Right)$/.test(e.code) || !e.code) return "";
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(e.code);
  return parts.join("+");
}

/** The action a key event triggers, if any. */
export function actionFor(e: KeyboardEvent): string | null {
  // Every shortcut needs ⌘ or Ctrl, so plain typing is never looked up.
  if (!e.metaKey && !e.ctrlKey) return null;
  const combo = comboOf(e);
  if (!combo) return null;
  return ACTIONS.find((a) => comboFor(a.id) === combo)?.id ?? null;
}

/**
 * Why a combo can't be used for an action, or "" if it can. It needs ⌘ or ⌃
 * (so it can't swallow typing), can't be one the Mac or the terminal relies
 * on, and can't already belong to another action.
 */
export function comboProblem(id: string, combo: string): string {
  const parts = combo.split("+");
  const code = parts[parts.length - 1];
  const has = (m: string) => parts.includes(m);
  if (isMac) {
    if (!has("Meta") && !has("Ctrl")) return "Include ⌘ or ⌃ so it can't get in the way of typing.";
    if (!has("Meta") && !has("Alt") && /^Key[A-Z]$/.test(code)) {
      return "⌃ with a letter belongs to the shell (⌃C, ⌃D…). Add ⌘ or ⌥.";
    }
  } else {
    if (!has("Ctrl")) return "Include Ctrl so it can't get in the way of typing.";
    if (!has("Shift") && !has("Alt") && /^Key[A-Z]$/.test(code)) {
      return "Ctrl with a letter belongs to the shell (Ctrl+C, Ctrl+D…). Add Shift.";
    }
  }
  if (RESERVED.has(combo)) return `${comboLabel(combo)} is used by the system or the terminal.`;
  if (/^Digit[1-9]$/.test(code) && (isMac ? has("Meta") && has("Alt") && !has("Shift") && !has("Ctrl") : has("Ctrl") && has("Shift") && !has("Alt") && !has("Meta"))) {
    return `${toolKeyLabel("1")}–9 open tools.`;
  }
  const other = ACTIONS.find((a) => a.id !== id && comboFor(a.id) === combo);
  if (other) return `Already used by “${other.title}”.`;
  return "";
}

/** Copy, paste, quit and the like: never offered to an action. */
const RESERVED = new Set(
  isMac
    ? ["KeyC", "KeyV", "KeyX", "KeyA", "KeyQ", "KeyW", "KeyH", "KeyM", "KeyZ", "Tab", "Space"].map((k) => `Meta+${k}`).concat(["Shift+Meta+KeyZ", "Alt+Meta+KeyH"])
    : // Copy and paste in the terminal, and switching windows.
      ["Ctrl+Shift+KeyC", "Ctrl+Shift+KeyV", "Ctrl+Tab", "Ctrl+Shift+Tab", "Ctrl+Space", "Ctrl+Insert", "Shift+Insert"],
);

const KEY_LABELS: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  Space: "Space",
  Enter: "↩",
  Escape: "Esc",
  Tab: "⇥",
  Backspace: "⌫",
  Delete: "⌦",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/** Key names the way Windows writes them, where they differ. */
const PC_KEY_LABELS: Record<string, string> = {
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Del",
};

/** A combo as the system writes it: "⇧⌘D" on the Mac, "Ctrl+Shift+D" on Windows. */
export function comboLabel(combo: string, mac = isMac): string {
  if (!combo) return "";
  const parts = combo.split("+");
  const code = parts.pop()!;
  const present = (["Ctrl", "Alt", "Shift", "Meta"] as const).filter((m) => parts.includes(m));
  const plain = code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad/, "Num ");
  if (!mac) {
    const mods = present.map((m) => ({ Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift", Meta: "Win" })[m]);
    return [...mods, PC_KEY_LABELS[code] ?? KEY_LABELS[code] ?? plain].join("+");
  }
  const mods = present.map((m) => ({ Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Meta: "⌘" })[m]);
  return mods.join("") + (KEY_LABELS[code] ?? plain);
}

/** " (⌘D)" or " (Ctrl+Shift+D)" for a tooltip, or "" when the action has no shortcut. */
export function hint(id: string): string {
  const c = comboFor(id);
  return c ? ` (${comboLabel(c)})` : "";
}
