import { DrawerSpec, Host, Layout, hostLabel, loadHosts, saveHosts } from "./hosts";
import { Beat } from "./beat";
import { settings } from "./settings";
import { folderName, tildify, workspaceName } from "./paths";
import { THIS_COMPUTER } from "./platform";
import { invoke } from "@tauri-apps/api/core";
import { AgentLogo, agentLogo, programLogo } from "./agent-logos";
import { Agent, AgentPrefs, KNOWN_AGENTS, agentById, agentKey, isAgentKey, listAgents, parsePrefs, programOf } from "./agents";

export { folderName, tildify };
import { noteFor, noteSummary, setNote, tintNote } from "./notes";
import { setEnvText } from "./workspace-env";

/** What the terminal is connected to: the local shell or a saved host. */
export type Target =
  /** The local shell. `id` names extra local sessions ("local-2"...); none means the first. */
  | { kind: "local"; id?: string; name?: string }
  | { kind: "host"; host: Host }
  /** An AI coding agent, run in a local shell (src/agents.ts). */
  | { kind: "agent"; agent: Agent };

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

/** localStorage keys: your own and hidden agents, and the folder each agent was last in. */
const AGENTS_KEY = "vormux.agents";
const AGENT_FOLDERS_KEY = "vormux.agentFolders";
/** localStorage key for the collapsed sidebar sections. */
const COLLAPSED_KEY = "vormux.sidebar.collapsed";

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
  /** AI coding agents (src/agents.ts). */
  private agentList = document.getElementById("agent-list") as HTMLUListElement;
  private agentPrefs: AgentPrefs = parsePrefs(localStorage.getItem(AGENTS_KEY));
  /** Agent commands found on this computer; null until the first look is back. */
  private foundAgents: string[] | null = null;
  /** The folder each agent's shell is in, or was last in, by agent key. */
  private agentFolders = new Map<string, string>();
  private agentDialog = document.getElementById("agent-dialog") as HTMLDialogElement;
  private agentForm = document.getElementById("agent-form") as HTMLFormElement;
  /** Your own agent being edited; null when adding one. */
  private editingAgent: Agent | null = null;
  private dialog = document.getElementById("host-dialog") as HTMLDialogElement;
  private form = document.getElementById("host-form") as HTMLFormElement;
  private formTitle = document.getElementById("host-form-title")!;
  private formError = document.getElementById("host-form-error")!;
  private deleteBtn = document.getElementById("host-delete") as HTMLButtonElement;

  constructor(private opts: SidebarOptions) {
    this.loadWorkspaces();
    this.setUpSections();
    try {
      const saved = JSON.parse(localStorage.getItem(AGENT_FOLDERS_KEY) ?? "{}") as Record<string, string>;
      for (const [k, v] of Object.entries(saved)) if (typeof v === "string" && v) this.agentFolders.set(k, v);
    } catch {
      // Damaged: agents start in the current folder or home.
    }
    document.getElementById("add-agent")!.addEventListener("click", () => this.openAgentForm(null));
    document.getElementById("agent-cancel")!.addEventListener("click", () => this.agentDialog.close());
    this.agentForm.addEventListener("submit", (e) => {
      e.preventDefault();
      this.submitAgentForm();
    });
    document.getElementById("agent-delete")!.addEventListener("click", () => {
      if (this.editingAgent) this.removeAgent(this.editingAgent.id);
      this.agentDialog.close();
    });
    void this.findAgents();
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

  // ---- collapsible sections ----

  /** Each section header collapses its list; which ones are collapsed is saved. */
  private setUpSections(): void {
    let collapsed: string[] = [];
    try {
      collapsed = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as string[];
    } catch {
      // Damaged: everything open.
    }
    for (const section of document.querySelectorAll<HTMLElement>(".sidebar-section")) {
      const btn = section.querySelector<HTMLButtonElement>(".section-toggle")!;
      this.paintSection(section, Array.isArray(collapsed) && collapsed.includes(section.dataset.section!));
      btn.addEventListener("click", () => {
        this.paintSection(section, !section.classList.contains("collapsed"));
        const now = [...document.querySelectorAll<HTMLElement>(".sidebar-section.collapsed")].map((x) => x.dataset.section!);
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(now));
      });
    }
  }

  private paintSection(section: HTMLElement, collapsed: boolean): void {
    const btn = section.querySelector<HTMLButtonElement>(".section-toggle")!;
    const name = btn.querySelector("span")!.textContent;
    section.classList.toggle("collapsed", collapsed);
    btn.setAttribute("aria-expanded", String(!collapsed));
    btn.title = `${collapsed ? "Expand" : "Collapse"} ${name}`;
    this.paintCount(section);
  }

  /** A collapsed section says how many entries it holds. */
  private paintCount(section: HTMLElement): void {
    const n = section.querySelectorAll(".entry-list > .host").length;
    section.querySelector(".section-count")!.textContent = section.classList.contains("collapsed") && n ? `(${n})` : "";
  }

  isCollapsed(section: "workspaces" | "agents" | "hosts"): boolean {
    return !!document.querySelector(`.sidebar-section.collapsed[data-section="${section}"]`);
  }

  // ---- agents ----

  /**
   * Look for the known agent commands on this computer (agents_find, which
   * only checks for files). Runs at launch and when you open the + dialog,
   * so an agent installed since shows up.
   */
  async findAgents(): Promise<void> {
    try {
      this.foundAgents = await invoke<string[]>("agents_find", { names: KNOWN_AGENTS.map((a) => a.command) });
    } catch (err) {
      console.error("agents_find", err);
      this.foundAgents ??= [];
    }
    this.render();
  }

  /** The agents listed in the sidebar. */
  agents(): Agent[] {
    return listAgents(this.foundAgents ?? [], this.agentPrefs);
  }

  /** The target for an agent key ("agent:claude"), listed or not (for restoring). */
  agentTarget(key: string): Target | null {
    if (!isAgentKey(key)) return null;
    const agent = agentById(key.slice("agent:".length), this.agentPrefs);
    return agent ? { kind: "agent", agent } : null;
  }

  /** Name and second line of an agent's entry: the folder it runs in, or its command. */
  agentText(agent: Agent): [string, string] {
    const path = this.agentFolders.get(agentKey(agent.id));
    return [agent.name, path ? tildify(path) : programOf(agent.command)];
  }

  /** The folder an agent was last in, if known. */
  agentFolder(key: string): string | undefined {
    return this.agentFolders.get(key);
  }

  /** Take an agent found on this computer off the list (+ can bring it back). */
  hideAgent(id: string): void {
    if (!this.agentPrefs.hidden.includes(id)) this.agentPrefs.hidden.push(id);
    this.saveAgentPrefs();
  }

  /** Delete one of your own agents. */
  removeAgent(id: string): void {
    setNote(agentKey(id), "");
    this.agentPrefs.custom = this.agentPrefs.custom.filter((a) => a.id !== id);
    this.saveAgentPrefs();
  }

  editAgent(id: string): void {
    const a = this.agentPrefs.custom.find((x) => x.id === id);
    if (a) this.openAgentForm(a);
  }

  private saveAgentPrefs(): void {
    localStorage.setItem(AGENTS_KEY, JSON.stringify(this.agentPrefs));
    this.render();
  }

  private agentField(name: string): HTMLInputElement {
    return this.agentForm.elements.namedItem(name) as HTMLInputElement;
  }

  private openAgentForm(agent: Agent | null): void {
    this.editingAgent = agent;
    document.getElementById("agent-form-title")!.textContent = agent ? "Edit agent" : "Add agent";
    this.agentField("name").value = agent?.name ?? "";
    this.agentField("command").value = agent?.command ?? "";
    document.getElementById("agent-form-error")!.hidden = true;
    (document.getElementById("agent-delete") as HTMLButtonElement).hidden = !agent;
    this.paintHiddenAgents();
    this.agentDialog.showModal();
    this.agentField(agent ? "command" : "name").focus();
    // Look again, in case an agent was installed since launch.
    if (!agent) void this.findAgents().then(() => this.paintHiddenAgents());
  }

  /** In the + dialog: the found agents you hid, with a way to list them again. */
  private paintHiddenAgents(): void {
    const el = document.getElementById("agent-hidden")!;
    const found = new Set(this.foundAgents ?? []);
    const hidden = KNOWN_AGENTS.filter((a) => this.agentPrefs.hidden.includes(a.id) && found.has(a.command));
    el.hidden = hidden.length === 0;
    el.replaceChildren();
    if (!hidden.length) return;
    const show = document.createElement("button");
    show.type = "button";
    show.className = "link-btn";
    show.textContent = "Show them again";
    show.addEventListener("click", () => {
      this.agentPrefs.hidden = [];
      this.saveAgentPrefs();
      this.paintHiddenAgents();
    });
    el.append(`Hidden: ${hidden.map((a) => a.name).join(", ")}. `, show);
  }

  private submitAgentForm(): void {
    const command = this.agentField("command").value.trim();
    const name = this.agentField("name").value.trim() || programOf(command) || "Agent";
    const error = document.getElementById("agent-form-error")!;
    if (!command) {
      error.textContent = "Enter the command that starts the agent.";
      error.hidden = false;
      return;
    }
    if (/[\r\n]/.test(command)) {
      error.textContent = "The command must be one line.";
      error.hidden = false;
      return;
    }
    const editing = this.editingAgent;
    this.agentPrefs.custom = editing
      ? this.agentPrefs.custom.map((a) => (a.id === editing.id ? { ...a, name, command } : a))
      : [...this.agentPrefs.custom, { id: crypto.randomUUID(), name, command, custom: true }];
    this.saveAgentPrefs();
    this.agentDialog.close();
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
    setNote(id, ""); // its note and variables go with it
    setEnvText(id, "");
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
    if (isAgentKey(id)) return this.setAgentFolder(id, path);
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

  /** An agent's shell moved to another folder: show it on the second line. */
  private setAgentFolder(key: string, path: string): void {
    if (!path || this.agentFolders.get(key) === path) return;
    this.agentFolders.set(key, path);
    localStorage.setItem(AGENT_FOLDERS_KEY, JSON.stringify(Object.fromEntries(this.agentFolders)));
    const li = this.entryFor(key);
    if (!li) return;
    const addr = tildify(path);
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
    if (h) return h.name;
    const agent = this.agentTarget(id);
    if (agent?.kind === "agent") return agent.agent.name;
    return this.localText(id)[0];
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
    this.agentList.replaceChildren();
    this.list.replaceChildren();
    const locals = [{ id: LOCAL_ID, name: "Local shell" }, ...this.extraLocals];
    for (const l of locals) {
      const [name, addr] = this.localText(l.id);
      const target: Target = l.id === LOCAL_ID ? { kind: "local" } : { kind: "local", id: l.id, name: l.name };
      this.workspaceList.append(this.entry(l.id, name, addr, "local", target));
    }
    for (const agent of this.agents()) {
      const [name, addr] = this.agentText(agent);
      this.agentList.append(this.entry(agentKey(agent.id), name, addr, "agent", { kind: "agent", agent }));
    }
    if (this.foundAgents && this.agentList.children.length === 0) {
      const empty = document.createElement("li");
      empty.className = "sidebar-empty";
      empty.textContent = "No AI agents found on this computer. Add one with +.";
      this.agentList.append(empty);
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
    for (const section of document.querySelectorAll<HTMLElement>(".sidebar-section")) this.paintCount(section);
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

    // Hosts get a status dot; local shells a folder; agents a prompt mark.
    let badge: Element;
    const logo = target.kind === "agent" ? logoFor(target.agent) : undefined;
    if (logo) {
      badge = logoBadge(logo);
    } else if (badgeClass === "agent") {
      badge = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      badge.setAttribute("viewBox", "0 0 16 16");
      badge.setAttribute("class", "agent-icon");
      badge.setAttribute("aria-hidden", "true");
      badge.innerHTML = '<path d="M2.5 4.5 6 8l-3.5 3.5M7.5 12h3" /><path d="M12 2.25v3.5M10.25 4h3.5" />';
    } else if (badgeClass === "local") {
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


/**
 * An agent's own logo: by id for a found agent, else by the program its
 * command starts, so your own "claude --model opus" row still shows Claude's
 * (and a "goose" row you added shows Goose's).
 */
function logoFor(agent: Agent): AgentLogo | undefined {
  const byId = agentLogo(agent.id);
  if (byId) return byId;
  const program = programOf(agent.command);
  const known = KNOWN_AGENTS.find((a) => a.command === program);
  return (known && agentLogo(known.id)) || programLogo(program);
}

let gradientSeq = 0;

/** The logo as an inline SVG, in its brand colour (or the text colour). */
function logoBadge(logo: AgentLogo): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", logo.viewBox);
  svg.setAttribute("class", "agent-logo");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", logo.path);
  if (logo.fillRule) path.setAttribute("fill-rule", logo.fillRule);
  if (logo.color === "gradient") {
    // Antigravity's mark: a yellow, red, green and blue sweep.
    const id = `agent-logo-grad-${++gradientSeq}`;
    const defs = document.createElementNS(NS, "defs");
    const grad = document.createElementNS(NS, "linearGradient");
    grad.id = id;
    grad.setAttribute("x1", "0");
    grad.setAttribute("y1", "1");
    grad.setAttribute("x2", "1");
    grad.setAttribute("y2", "0");
    for (const [offset, color] of [["0", "#00B95C"], ["0.35", "#FBBC04"], ["0.65", "#FC413D"], ["1", "#3186FF"]]) {
      const stop = document.createElementNS(NS, "stop");
      stop.setAttribute("offset", offset);
      stop.setAttribute("stop-color", color);
      grad.append(stop);
    }
    defs.append(grad);
    svg.append(defs);
    path.setAttribute("fill", `url(#${id})`);
  } else if (logo.color) {
    path.setAttribute("fill", logo.color);
  } else {
    svg.classList.add("mono");
  }
  svg.append(path);
  return svg;
}
