// Updates from GitHub Releases. The app asks for latest.json on the newest
// published release (see plugins.updater in tauri.conf.json); when it names a
// newer version, the main window shows a card offering to install it. The
// download is checked against the public key built into the app before
// anything is installed, and nothing is installed or restarted without a
// click, because restarting ends the sessions that aren't kept running.

import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { settings } from "./settings";

const inTauri = "__TAURI_INTERNALS__" in window;

/** How long after starting, and then how often, to look for an update. */
const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** The newest update found, or null when there's none (or no check yet). */
export async function findUpdate(): Promise<Update | null> {
  if (!inTauri) return null;
  return check();
}

/**
 * Download and install an update, then restart Vormux. `progress` hears a
 * short status line. On Windows the installer closes Vormux and opens the new
 * version itself, so the restart only happens on macOS.
 */
export async function installUpdate(update: Update, progress: (text: string) => void): Promise<void> {
  let total = 0;
  let got = 0;
  progress("Downloading…");
  await update.downloadAndInstall((e) => {
    if (e.event === "Started") total = e.data.contentLength ?? 0;
    else if (e.event === "Progress") {
      got += e.data.chunkLength;
      if (total) progress(`Downloading… ${Math.min(100, Math.round((got / total) * 100))}%`);
    } else if (e.event === "Finished") progress("Installing…");
  });
  progress("Restarting…");
  await relaunch();
}

/** Main window: look for updates now and then, and offer one when found. */
export function watchForUpdates(): void {
  if (!inTauri) return;
  let shown: string | null = null;
  const look = async () => {
    if (!settings.checkUpdates) return;
    try {
      const update = await findUpdate();
      if (update && update.version !== shown) {
        shown = update.version;
        offer(update);
      }
    } catch (err) {
      // Offline, GitHub down, or no release with latest.json yet: try later.
      console.warn("Update check failed:", err);
    }
  };
  setTimeout(look, FIRST_CHECK_MS);
  setInterval(look, CHECK_EVERY_MS);
}

/** The card in the corner of the main window. */
function offer(update: Update): void {
  document.querySelector(".update-card")?.remove();
  const card = document.createElement("div");
  card.className = "update-card";
  card.setAttribute("role", "status");
  const title = document.createElement("div");
  title.className = "update-title";
  title.textContent = `Vormux ${update.version} is available`;
  const note = document.createElement("p");
  note.className = "update-note";
  note.textContent = "Restarting ends sessions that aren't kept running. Your layout, hosts and notes stay.";
  const status = document.createElement("p");
  status.className = "update-note update-status";
  const buttons = document.createElement("div");
  buttons.className = "update-buttons";
  const later = document.createElement("button");
  later.type = "button";
  later.className = "settings-button";
  later.textContent = "Later";
  later.addEventListener("click", () => card.remove());
  const install = document.createElement("button");
  install.type = "button";
  install.className = "settings-button update-install";
  install.textContent = "Install and Restart";
  install.addEventListener("click", () => {
    install.disabled = later.disabled = true;
    installUpdate(update, (t) => (status.textContent = t)).catch((err) => {
      status.textContent = `The update didn't install: ${String(err)}`;
      install.disabled = later.disabled = false;
    });
  });
  buttons.append(later, install);
  card.append(title, note, status, buttons);
  document.body.append(card);
}
