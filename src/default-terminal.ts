// Make Vormux the Mac's default terminal app (default_terminal.rs): shared by
// the Settings row and the ⌘K action, so both say plainly what happened.

import { invoke } from "@tauri-apps/api/core";

export interface DefaultTerminalStatus {
  /** This system has the setting (macOS). */
  supported: boolean;
  /** Running from an installed app, which macOS can point at. */
  installed: boolean;
  /** Vormux opens scripts and ssh:// links now. */
  isDefault: boolean;
}

export const NOT_INSTALLED = "Open Vormux from your Applications folder to make it the default terminal app. A development build can't be.";

export function defaultTerminalStatus(): Promise<DefaultTerminalStatus> {
  return invoke<DefaultTerminalStatus>("default_terminal_status");
}

/**
 * Make Vormux the default (`on`) or give it back to Terminal. Resolves with
 * a sentence to show; rejects with one when it didn't take.
 */
export async function setDefaultTerminal(on: boolean): Promise<{ status: DefaultTerminalStatus; message: string }> {
  try {
    const status = await invoke<DefaultTerminalStatus>("default_terminal_set", { on });
    const message = on
      ? "Done. Vormux is now your default terminal app."
      : "Done. Terminal is your default terminal app again.";
    return { status, message };
  } catch (err) {
    throw new Error(`${on ? "Vormux isn't the default yet" : "Terminal didn't get it back"}. ${String(err)}`);
  }
}
