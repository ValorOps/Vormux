import { DrawerSpec, Host, Layout, hostLabel, loadHosts, saveHosts } from "./hosts";
import { Beat } from "./beat";
import { settings } from "./settings";
import { folderName, tildify, workspaceName } from "./paths";
import { THIS_COMPUTER } from "./platform";

export { folderName, tildify };
import { noteFor, noteSummary, setNote, tintNote } from "./notes";

/** What the terminal is connected to: the local shell or a saved host. */
export type Target =
  /** The local shell. `id` names extra local sessions ("local-2"...); none means the first. */
  | { kind: "local"; id?: string; name?: string }
  | { kind: "host"; host: Host };

export interface SidebarOptions {
  /** Called when the user clicks an entry. */
  onSelect: (target: Target) => void;
  /** Called after the host list changes (load, add, edit, delete). */
  onHostsChanged?: (hosts: Host[]) => void;
  /** Called when the user clicks an entry's close button. */
  onClose?: (id: string) => void;
  /** Called when the user clicks + on the Workspaces header. */
  onNewLocal?: () => void;
  /** Called after the list is redrawn (its badges are new elements). */
  onRender?: () => void;
  /** Right-click on an entry. */
  onContextMenu?: (target: Target, x: number, y: number) => void;
  /** Click on an entry's sticky note. */
  onNote?: (id: string, anchor: HTMLElement) => void;
}

/** A session's heartbeat as shown around its sidebar entry. */
interface Glow {
  state: Beat;
  tooltip: string;
}

const LOCAL_ID = "local";
/** localStorage key for the saved local workspaces. */
const WORKSPACES_KEY = "vormux.workspaces";

interface SavedWorkspace {
  id: string;
  name: string;
  folder?: string;
}

export class Sidebar {
  private hosts: Host[] = [];
  /** id of the highlighted entry: LOCAL_ID or a host id. */
  private activeId = LOCAL_ID;
  /** Host being edited in the dialog; null when adding a new one. */
  private editing: Host | null = null;
  /** Heartbeat per entry with an open session (RKTTY-31). */
  private glows = new Map<string, Glow>();
  /** Entries floated to the top because their session needs you (RKTTY-33). */
  private needsYou = new Set<string>();
  /** Extra local workspaces opened with +, listed under the first one. */
  private extraLocals: { id: string; name: string }[] = [];
  /**
   * The folder each local workspace is in (from OSC 7), shown as its name.
   * Workspaces and their folders are saved, so they stay listed after the
   * shell ends and across restarts; reopening one starts a shell there.
   */
  private folders = new Map<string, string>();

  /** Local shells, named after their folder. */
  private workspaceList = document.getElementById("workspace-list") as HTMLUListElement;
  /** Saved remote hosts. */
  private list = document.getElementById("host-list") as HTMLUListElement;
  private dialog = document.getElementById("host-dialog") as HTMLDialogElement;
  private form = document.getElementById("host-form") as HTMLFormElement;
  private formTitle = document.getElementById("host-form-title")!;
  private formError = document.getElementById("host-form-error")!;
  private deleteBtn = document.getElementById("host-delete") as HTMLButtonElement;

  constructor(private opts: SidebarOptions) {
    this.loadWorkspaces();
    document.getElementById("add-host")!.addEventListener("click", () => this.openForm(null));
    document.getElementById("new-local")!.addEventListener("click", () => this.opts.onNewLocal?.());
    document.getElementById("host-cancel")!.addEventListener("click", () => this.dialog.close());
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submitForm();
    });
    this.deleteBtn.addEventListener("click", () => void this.deleteClicked());
  }

  async load(): Promise<void> {
    try {
      this.hosts = await loadHosts();
    } catch (err) {
      // Don't start empty: the next save would overwrite the user's file.
      this.renderError(`Could not load hosts: ${err}`);
      return;
    }
    this.render();
    this.opts.onHostsChanged?.(this.hosts);
  }

  getHosts(): Host[] {
    return this.hosts;
  }

  /** Add hosts (from the ssh config import). False if saving failed. */
  async addHosts(hosts: Host[]): Promise<boolean> {
    return this.persist([...this.hosts, ...hosts], (err) => alert(`Could not save: ${err}`));
  }

  /** Entries on screen in some pane (besides the active one). */
  private shown = new Set<string>();

  setShown(ids: Iterable<string>): void {
    this.shown = new Set(ids);
    for (const li of this.allEntries()) {
      li.classList.toggle("shown", this.shown.has(li.dataset.id!));
    }
  }

  /** Open the edit dialog for a host. */
  editHost(id: string): void {
    const h = this.hosts.find((x) => x.id === id);
    if (h) this.openForm(h);
  }

  /** Whether an entry has an open session (it shows a glow). */
  isOpen(id: string): boolean {
    return this.glows.has(id);
  }

  setActive(id: string): void {
    this.activeId = id;
    for (const li of this.allEntries()) {
      li.classList.toggle("active", li.dataset.id === id);
    }
  }

  /** List an extra local workspace (or drop it with `removeLocal`). */
  addLocal(id: string, name: string): void {
    if (this.extraLocals.some((l) => l.id === id)) return;
    this.extraLocals.push({ id, name });
    this.saveWorkspaces();
    this.render();
  }

  removeLocal(id: string): void {
    setNote(id, ""); // its note goes with it
    this.folders.delete(id);
    this.extraLocals = this.extraLocals.filter((l) => l.id !== id);
    this.saveWorkspaces();
    this.render();
  }

  /** Ids of the listed local workspaces ("local", "local-2"...). */
  localIds(): string[] {
    return [LOCAL_ID, ...this.extraLocals.map((l) => l.id)];
  }

  /** The target for a listed local workspace, or null. */
  localTarget(id: string): Target | null {
    if (id === LOCAL_ID) return { kind: "local" };
    const l = this.extraLocals.find((x) => x.id === id);
    return l ? { kind: "local", id: l.id, name: l.name } : null;
  }

  /** The folder a local workspace was last in, if known. */
  folderOf(id: string): string | undefined {
    return this.folders.get(id);
  }

  private loadWorkspaces(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(WORKSPACES_KEY) ?? "[]") as SavedWorkspace[];
      for (const w of saved) {
        if (typeof w?.id !== "string") continue;
        if (w.id !== LOCAL_ID) this.extraLocals.push({ id: w.id, name: w.name || w.id });
        if (w.folder) this.folders.set(w.id, w.folder);
      }
    } catch {
      // A damaged entry: start with just the first workspace.
    }
  }

  private saveWorkspaces(): void {
    const list: SavedWorkspace[] = [{ id: LOCAL_ID, name: "Local shell" }, ...this.extraLocals].map((l) => ({
      ...l,
      folder: this.folders.get(l.id),
    }));
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(list));
  }

  /**
   * Show a session's heartbeat as a light around its entry (RKTTY-31), or
   * clear it (null) when the session is closed.
   */
  setGlow(id: string, glow: Glow | null): void {
    if (glow) this.glows.set(id, glow);
    else this.glows.delete(id);
    const li = this.entryFor(id);
    if (li) this.paintGlow(li);
  }

  /** Float an entry to the top until its session is visited (RKTTY-33). */
  setNeedsYou(id: string, on: boolean): void {
    if (on) this.needsYou.add(id);
    else this.needsYou.delete(id);
    this.entryFor(id)?.classList.toggle("needs-you", on);
  }

  private entryFor(id: string): HTMLLIElement | null {
    return document.querySelector(`.entry-list .host[data-id="${CSS.escape(id)}"]`);
  }

  private allEntries(): HTMLLIElement[] {
    return [...document.querySelectorAll<HTMLLIElement>(".entry-list .host")];
  }

  /**
   * A local shell moved to another folder: name its entry after the folder
   * ("vormux"), with the path below (~/code/vormux).
   */
  setFolder(id: string, path: string): void {
    if ((this.folders.get(id) ?? "") === path) return;
    if (path) this.folders.set(id, path);
    else this.folders.delete(id);
    this.saveWorkspaces();
    const li = this.entryFor(id);
    if (!li) return;
    const [name, addr] = this.localText(id);
    li.querySelector(".host-name")!.textContent = name;
    li.querySelector(".host-addr")!.textContent = addr;
    li.dataset.addr = addr;
    this.paintGlow(li);
  }

  /** Redraw an entry's sticky note after it changed. */
  paintNote(id: string): void {
    const li = this.entryFor(id);
    const el = li?.querySelector<HTMLElement>(".host-note");
    if (!li || !el) return;
    const note = noteFor(id);
    el.hidden = !note;
    tintNote(el, id);
    el.querySelector(".host-note-text")!.textContent = noteSummary(id);
    el.title = note;
    el.setAttribute("aria-label", note ? `Note: ${note}` : "Note");
    li.classList.toggle("has-note", !!note);
  }

  /** The name shown for an entry ("vormux", "web-01"). */
  labelOf(id: string): string {
    const h = this.hosts.find((x) => x.id === id);
    return h ? h.name : this.localText(id)[0];
  }

  /** Name and second line of a local shell's entry. */
  localText(id: string): [string, string] {
    const path = this.folders.get(id);
    // The first shell starts in the home folder, so it is "Home" until it
    // reports a folder; numbered ones keep "Local shell 2" until then.
    const fallback = this.extraLocals.find((l) => l.id === id)?.name ?? "Home";
    if (!path) return [fallback, THIS_COMPUTER];
    return [workspaceName(path), tildify(path)];
  }

  /** Classes and tooltip for an entry's glow, from `glows`. */
  private paintGlow(li: HTMLLIElement): void {
    const id = li.dataset.id!;
    const glow = this.glows.get(id);
    // Drop the previous beat-* class, keep the rest.
    for (const c of [...li.classList]) if (c.startsWith("beat-")) li.classList.remove(c);
    li.classList.toggle("open", !!glow);
    if (glow) li.classList.add(`beat-${glow.state}`);
    const addr = li.dataset.addr ?? "";
    li.title = glow ? `${addr}\n${glow.tooltip}` : addr;
  }

  /** The badge element for a host, so status updates don't re-render the list. */
  badgeFor(id: string): HTMLElement | null {
    return this.list.querySelector(`.host[data-id="${CSS.escape(id)}"] .badge`);
  }

  // ---- rendering ----

  private render(): void {
    this.workspaceList.replaceChildren();
    this.list.replaceChildren();
    const locals = [{ id: LOCAL_ID, name: "Local shell" }, ...this.extraLocals];
    for (const l of locals) {
      const [name, addr] = this.localText(l.id);
      const target: Target = l.id === LOCAL_ID ? { kind: "local" } : { kind: "local", id: l.id, name: l.name };
      this.workspaceList.append(this.entry(l.id, name, addr, "local", target));
    }
    for (const h of this.hosts) {
      const li = this.entry(h.id, h.name, hostLabel(h), "", { kind: "host", host: h });
      const edit = document.createElement("button");
      edit.className = "host-edit";
      edit.title = "Edit host";
      edit.textContent = "✎";
      edit.addEventListener("click", (e) => {
        e.stopPropagation(); // don't also connect
        this.openForm(h);
      });
      li.append(edit);
      this.list.append(li);
    }
    if (this.hosts.length === 0) {
      const empty = document.createElement("li");
      empty.className = "sidebar-empty";
      empty.textContent = "No saved hosts yet. Add one with +, or import your ssh config.";
      this.list.append(empty);
    }
    this.opts.onRender?.();
  }

  private entry(
    id: string,
    name: string,
    addr: string,
    badgeClass: string,
    target: Target,
  ): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "host";
    li.dataset.id = id;
    li.classList.toggle("active", id === this.activeId);

    // Hosts get a status dot; local shells a folder.
    let badge: Element;
    if (badgeClass === "local") {
      badge = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      badge.setAttribute("viewBox", "0 0 16 16");
      badge.setAttribute("class", "folder-icon");
      badge.setAttribute("aria-hidden", "true");
      badge.innerHTML = '<path d="M1.75 4.25a1 1 0 0 1 1-1h3.4l1.5 1.5h5.6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z" />';
    } else {
      badge = document.createElement("span");
      badge.className = `badge ${badgeClass}`.trim();
    }

    const text = document.createElement("div");
    text.className = "host-text";
    const n = document.createElement("span");
    n.className = "host-name";
    n.textContent = name;
    const a = document.createElement("span");
    a.className = "host-addr";
    a.textContent = addr;
    // The sticky note, when there is one: its first line, the rest on hover.
    const note = document.createElement("button");
    note.type = "button";
    note.className = "host-note";
    note.hidden = true;
    note.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.75h10v6.5l-3.75 4H3z" /><path d="M9.25 13.25v-4H13" /></svg><span class="host-note-text"></span>';
    note.addEventListener("click", (e) => {
      e.stopPropagation(); // don't also connect
      this.opts.onNote?.(id, note);
    });
    text.append(n, a, note);

    // Close the session (shown on hover while one is open).
    const close = document.createElement("button");
    close.className = "host-close";
    close.title = "End session (it stays listed)";
    close.textContent = "×";
    close.addEventListener("click", (e) => {
      e.stopPropagation(); // don't also connect
      this.opts.onClose?.(id);
    });

    li.append(badge, text, close);
    li.dataset.addr = addr;
    const noteText = noteFor(id);
    if (noteText) {
      note.hidden = false;
      tintNote(note, id);
      note.querySelector(".host-note-text")!.textContent = noteSummary(id);
      note.title = noteText;
      note.setAttribute("aria-label", `Note: ${noteText}`);
      li.classList.add("has-note");
    }
    li.classList.toggle("needs-you", this.needsYou.has(id));
    this.paintGlow(li);
    li.classList.toggle("shown", this.shown.has(id));
    li.addEventListener("click", () => this.opts.onSelect(target));
    // Right-click: open in a split or floating pane, close, edit.
    li.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.opts.onContextMenu?.(target, e.clientX, e.clientY);
    });
    return li;
  }

  private renderError(message: string): void {
    const li = document.createElement("li");
    li.className = "sidebar-empty error";
    li.textContent = message;
    this.list.replaceChildren(li);
  }

  // ---- add / edit / delete ----

  private field(name: string): HTMLInputElement {
    return this.form.elements.namedItem(name) as HTMLInputElement;
  }

  private openForm(host: Host | null): void {
    this.editing = host;
    this.formTitle.textContent = host ? "Edit host" : "Add host";
    this.field("name").value = host?.name ?? "";
    this.field("host").value = host?.host ?? "";
    this.field("user").value = host?.user ?? settings.defaultUser;
    this.field("port").value = String(host?.port ?? 22);
    this.field("shellIntegration").checked = host?.shellIntegration ?? settings.trackCommands;
    this.field("checkHost").value = host?.checkHost ?? "";
    (document.getElementById("check-section") as HTMLDetailsElement).open = !!host?.checkHost;
    for (const side of ["bottom", "right"] as const) {
      const d = host?.layout?.[side];
      this.field(`${side}Command`).value = d?.command ?? "";
      this.field(`${side}OnHost`).checked = d?.onHost ?? false;
      this.field(`${side}Open`).checked = d?.open ?? false;
    }
    (document.getElementById("layout-section") as HTMLDetailsElement).open = !!(
      host?.layout?.bottom || host?.layout?.right
    );
    this.formError.hidden = true;
    this.deleteBtn.hidden = !host;
    this.deleteBtn.classList.remove("confirm");
    this.deleteBtn.textContent = "Delete";
    this.dialog.showModal();
    this.field("name").focus();
  }

  private async submitForm(): Promise<void> {
    const name = this.field("name").value.trim();
    const host = this.field("host").value.trim();
    const user = this.field("user").value.trim();
    const port = Number(this.field("port").value);
    const shellIntegration = this.field("shellIntegration").checked;
    const checkHost = this.field("checkHost").value.trim();
    const layout = this.readLayout();
    if (!name || !host) return this.showFormError("Name and host are required.");
    if (/\s/.test(host) || host.startsWith("-")) return this.showFormError("Host can't contain spaces or start with '-'.");
    if (user && (/[\s@]/.test(user) || user.startsWith("-")))
      return this.showFormError("User can't contain spaces or '@', or start with '-'.");
    if (!Number.isInteger(port) || port < 1 || port > 65535) return this.showFormError("Port must be 1 to 65535.");
    if (/\s/.test(checkHost) || checkHost.startsWith("-"))
      return this.showFormError("Check address can't contain spaces or start with '-'.");

    const fields = { name, host, user, port, shellIntegration, checkHost, layout };
    const next = this.editing
      ? this.hosts.map((h) => (h.id === this.editing!.id ? { ...h, ...fields } : h))
      : [...this.hosts, { id: crypto.randomUUID(), ...fields }];
    if (await this.persist(next)) this.dialog.close();
  }

  /** Delete takes two clicks: the first turns the button red and asks again. */
  private async deleteClicked(): Promise<void> {
    if (!this.editing) return;
    if (!this.deleteBtn.classList.contains("confirm")) {
      this.deleteBtn.classList.add("confirm");
      this.deleteBtn.textContent = "Click to confirm";
      return;
    }
    const id = this.editing.id;
    if (await this.persist(this.hosts.filter((h) => h.id !== id))) {
      setNote(id, ""); // its note goes with it
      this.dialog.close();
    }
  }

  /** The Drawers section of the dialog; null when nothing is set. */
  private readLayout(): Layout | null {
    const spec = (side: "bottom" | "right"): DrawerSpec | null => {
      const command = this.field(`${side}Command`).value.trim();
      const onHost = this.field(`${side}OnHost`).checked;
      const open = this.field(`${side}Open`).checked;
      return command || onHost || open ? { command, onHost, open } : null;
    };
    const bottom = spec("bottom");
    const right = spec("right");
    return bottom || right ? { bottom, right } : null;
  }

  private async persist(next: Host[], onError = (err: unknown) => this.showFormError(`Could not save: ${err}`)): Promise<boolean> {
    try {
      await saveHosts(next);
    } catch (err) {
      onError(err);
      return false;
    }
    this.hosts = next;
    this.render();
    this.opts.onHostsChanged?.(this.hosts);
    return true;
  }

  private showFormError(message: string): void {
    this.formError.textContent = message;
    this.formError.hidden = false;
  }
}

