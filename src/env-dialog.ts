import { envText, parseEnv, setEnvText } from "./workspace-env";

/**
 * Edit a workspace's environment variables (see workspace-env.ts): a text box
 * of NAME=value lines, checked as you type.
 */
export class EnvDialog {
  private dialog = document.getElementById("env-dialog") as HTMLDialogElement;
  private form = document.getElementById("env-form") as HTMLFormElement;
  private title = document.getElementById("env-title") as HTMLElement;
  private text = document.getElementById("env-text") as HTMLTextAreaElement;
  private error = document.getElementById("env-error") as HTMLElement;
  private running = document.getElementById("env-running") as HTMLElement;
  private restart = document.getElementById("env-restart") as HTMLButtonElement;
  private key = "";
  private onRestart: (() => void) | null = null;

  constructor() {
    document.getElementById("env-cancel")!.addEventListener("click", () => this.dialog.close());
    this.text.addEventListener("input", () => this.check());
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      this.save();
    });
    this.restart.addEventListener("click", () => {
      this.save();
      this.onRestart?.();
    });
  }

  /**
   * Open for the workspace `key`. `onRestart`, given while its shell runs,
   * offers to end that shell and start a new one with the new variables.
   */
  open(key: string, name: string, onRestart: (() => void) | null): void {
    this.key = key;
    this.onRestart = onRestart;
    this.title.textContent = `Environment for ${name}`;
    this.text.value = envText(key);
    this.running.hidden = !onRestart;
    this.restart.hidden = !onRestart;
    this.check();
    this.dialog.showModal();
    this.text.focus();
  }

  private check(): void {
    const { errors } = parseEnv(this.text.value);
    this.error.textContent = errors.join("\n");
    this.error.hidden = !errors.length;
  }

  private save(): void {
    setEnvText(this.key, this.text.value);
    this.dialog.close();
  }
}
