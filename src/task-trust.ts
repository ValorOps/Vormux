// Asking before ⌘K runs a project's task for the first time. Task files
// (mise.toml, a Makefile, package.json) come with whatever you clone, so a
// folder's tasks only run once you've said you trust it, the way
// `mise trust` works. The answer is kept per folder in this browser's storage.

import { tildify } from "./paths";
import type { Task } from "./project";

const KEY = "vormux.trustedTaskFolders";

function load(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(list) ? list.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function isTrusted(root: string): boolean {
  return load().has(root);
}

export function trust(root: string): void {
  const all = load();
  all.add(root);
  localStorage.setItem(KEY, JSON.stringify([...all]));
}

/** Folders trusted so far (Settings could list these). */
export function trustedFolders(): string[] {
  return [...load()];
}

/**
 * Run `task` from the project at `root`: right away if the folder is
 * trusted, otherwise once you say so. `onClose` runs if you cancel.
 */
export function confirmTask(root: string, task: Task, run: () => void, onClose: () => void): void {
  if (isTrusted(root)) return run();
  const dialog = document.getElementById("trust-dialog") as HTMLDialogElement;
  document.getElementById("trust-command")!.textContent = task.command;
  document.getElementById("trust-where")!.textContent = `From ${task.file} in ${tildify(root)}`;
  const once = document.getElementById("trust-once")!;
  const always = document.getElementById("trust-always")!;
  const cancel = document.getElementById("trust-cancel")!;
  // Everything happens at once on a click or Esc, before the next key: the
  // dialog's own "close" event comes a moment later, and giving the keyboard
  // back then could take it from whatever was opened meanwhile (like ⌘K).
  let settled = false;
  const finish = (fn: () => void) => () => {
    if (settled) return;
    settled = true;
    once.removeEventListener("click", onOnce);
    always.removeEventListener("click", onAlways);
    cancel.removeEventListener("click", onCancel);
    dialog.removeEventListener("cancel", onCancel);
    dialog.removeEventListener("close", onCancel);
    if (dialog.open) dialog.close();
    fn();
  };
  const onOnce = finish(run);
  const onAlways = finish(() => {
    trust(root);
    run();
  });
  const onCancel = finish(onClose);
  once.addEventListener("click", onOnce);
  always.addEventListener("click", onAlways);
  cancel.addEventListener("click", onCancel);
  // Esc, and any other way the dialog closes.
  dialog.addEventListener("cancel", onCancel);
  dialog.addEventListener("close", onCancel);
  dialog.showModal();
  once.focus();
}
