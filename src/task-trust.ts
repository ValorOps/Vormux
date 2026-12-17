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
  let picked = false;
  const done = (fn?: () => void) => () => {
    picked = !!fn;
    dialog.close();
    fn?.();
  };
  const onOnce = done(run);
  const onAlways = done(() => {
    trust(root);
    run();
  });
  const onCancel = done();
  once.addEventListener("click", onOnce);
  always.addEventListener("click", onAlways);
  cancel.addEventListener("click", onCancel);
  dialog.addEventListener(
    "close",
    () => {
      once.removeEventListener("click", onOnce);
      always.removeEventListener("click", onAlways);
      cancel.removeEventListener("click", onCancel);
      if (!picked) onClose();
    },
    { once: true },
  );
  dialog.showModal();
  once.focus();
}
