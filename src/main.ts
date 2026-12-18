import "./migrate";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "@xterm/xterm/css/xterm.css";
import { Sidebar, Target, tildify } from "./sidebar";
import { StatusPoller } from "./status";
import { BeatReading, TICK_MS, paintLine } from "./heartbeat";
import { Session, SessionEvents, keyFor } from "./session";
import { Attention } from "./attention";
import { FindBar } from "./find";
import { KeepAwake } from "./awake";
import { Tool, ToolsDialog, loadTools, saveTools, toolForKey } from "./tools";
import { ImportDialog } from "./importer";
import { hostLabel } from "./hosts";
import { PaneEvents, PaneView, SIDES, SavedTile, Side, SplitDir, Tiles, Workspace, keepInside, makeFloating, parking, unfloat } from "./panes";
import { MenuItem, showInfo, showMenu } from "./menu";
import { adoptSettings, applyAppearance, onSettingsChange, setSetting, settings, setWindowsBuild } from "./settings";
import { ago, CommandMark, formatDuration, recentCommands } from "./marks";
import { ACTIONS, actionFor, comboFor, comboLabel, hint, toolDigit, toolKeyLabel } from "./shortcuts";
import { editNote, noteColor, noteFor, noteSummary, onNoteChange } from "./notes";
import { Command, Palette } from "./palette";
import { EnvDialog } from "./env-dialog";
import { envCount } from "./workspace-env";
import { Rack } from "./rack";
import { allThemes } from "./themes";
import { receive, send } from "./settings-sync";
import { limits } from "./beat";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FILE_MANAGER, INFO_LABEL, THIS_COMPUTER, isMac, isWindows } from "./platform";
import { isAgentKey } from "./agents";
import { watchForUpdates } from "./updates";
import { ProjectFiles, Task, projectTasks, toolsLine } from "./project";
import { confirmTask } from "./task-trust";
import { DefaultTerminalStatus, NOT_INSTALLED, defaultTerminalStatus, setDefaultTerminal } from "./default-terminal";

const tilesEl = document.getElementById("tiles")!;
const floatingLayer = document.getElementById("floating-panes")!;
const floatEl = document.getElementById("float")!;
const floatBody = document.getElementById("float-body")!;

// Project tasks and tool versions (see "project tasks" below). Up here so
// they exist before the first workspace starts.
/** Commands for tasks started from ⌘K, by workspace key, until their shell starts. */
const taskCommands = new Map<string, string>();
/** What ⌘K offers to run in each folder, from the last look. */
const projects = new Map<string, { at: number; root: string; tasks: Task[] }>();
const PROJECT_FRESH_MS = 10_000;
/** Tool versions mise sets up in each folder, for title bars ("" for none). */
const toolVersions = new Map<string, { at: number; line: string }>();
const TOOLS_FRESH_MS = 20_000;
const toolsAsked = new Set<string>();

/** Open workspaces by sidebar id ("local", "local-2" or a host id). */
const workspaces = new Map<string, Workspace>();
/** The pane the sidebar opens things in: the last one clicked or typed in. */
let focusedPane: PaneView;
/** The workspace in the focused pane. */
let current: Workspace | null = null;
/** Floating panes, in stacking order (last is on top). */
const floatingPanes: PaneView[] = [];
/** Tool floats (RKTTY-47), by tool and where they run. */
const floats = new Map<string, { tool: Tool; session: Session }>();
/** The float on screen, if any. */
let floatShown: Session | null = null;
/** The scratch shell (⌘J), while open. Closing it throws it away. */
let scratch: Session | null = null;
/** The terminal that last had the keyboard: what ⌘F searches. */
let focused: Session | null = null;
let tools = loadTools();

function* allSessions(): Generator<Session> {
  for (const ws of workspaces.values()) {
    yield ws.main;
    for (const d of Object.values(ws.drawers)) if (d) yield d;
  }
  for (const f of floats.values()) yield f.session;
  if (scratch) yield scratch;
}

function allPanes(): PaneView[] {
  return [...tiles.panes(), ...floatingPanes];
}

const events: SessionEvents = {
  onBeat: (s, r) => {
    const ws = workspaces.get(s.owner);
    // Every main session lights up its entry in the sidebar (RKTTY-31).
    if (ws?.main === s) {
      sidebar.setGlow(s.key, r);
      if (rack.isOpen) rack.setBeat(ws.key, r);
    }
    paintOwnLine(s, r);
    attention.onBeat(s, r);
  },
  onCommandFinished: (s, exit, ms) => attention.onCommandFinished(s, exit, ms),
  onFocus: (s) => {
    if (focused !== s && find.isOpen) find.close();
    focused = s;
    if (rack.isOpen) return rackFocus(s.owner, false);
    const pane = workspaces.get(s.owner)?.pane;
    if (pane && paneHas(pane, s)) focusPane(pane, false);
  },
  onExit: (s) => {
    // `exit` in the scratch shell closes it.
    if (s === scratch) return hideFloat();
    // `exit` in a drawer closes it.
    for (const ws of workspaces.values()) {
      for (const side of SIDES) if (ws.drawers[side] === s && ws.open[side]) setDrawer(ws, side, false);
    }
  },
};

function paneHas(p: PaneView, s: Session): boolean {
  return !!p.ws && (p.ws.main === s || Object.values(p.ws.drawers).includes(s));
}

/** Each pane, drawer and float has its own heartbeat line. */
function paintOwnLine(s: Session, r: BeatReading): void {
  if (!s.visible) return;
  const el =
    s.el.parentElement === floatBody
      ? floatEl.querySelector<HTMLElement>(".beat-line")
      : (workspaces.get(s.owner)?.pane?.lineFor(s) ?? null);
  if (el) paintLine(el, r);
}

// ---- panes ----

const paneEvents: PaneEvents = {
  onFocus: (p, giveKeyboard) => {
    focusPane(p, false);
    // After the click's own default action, which would take focus back.
    if (giveKeyboard) setTimeout(() => p.ws?.main.focus());
  },
  onClose: (p) => closePane(p),
  onSplit: (p, dir) => {
    focusPane(p, false);
    newLocal(dir);
  },
  onToggleFloat: (p) => toggleFloat(p),
  onReveal: (p) => {
    const dir = p.ws ? folderOf(p.ws) : "";
    if (dir) revealFolder(dir);
  },
  onVSCode: (p) => {
    const dir = p.ws ? folderOf(p.ws) : "";
    if (dir) openInVSCode(dir);
  },
  onInfo: (p, button) => {
    if (p.ws) workspaceInfo(p.ws, button);
  },
  onNote: (p, button) => {
    if (p.ws) openNote(p.ws.key, button);
  },
};

// ---- sticky notes ----

/** Open the sticky note for a sidebar entry, under `anchor` (or at x, y). */
function openNote(id: string, anchor: HTMLElement | { x: number; y: number }): void {
  const at = anchor instanceof HTMLElement ? { x: anchor.getBoundingClientRect().left, y: anchor.getBoundingClientRect().bottom + 4 } : anchor;
  editNote(id, sidebar.labelOf(id), at.x, at.y, () => current?.main.focus());
}

onNoteChange((id) => {
  sidebar.paintNote(id);
  paintTitles();
});

// ---- Finder and Get Info ----

/** The folder a local workspace's shell is in (or was last in); "" for hosts. */
function folderOf(ws: Workspace): string {
  const kind = ws.main.target.kind;
  if (kind === "host") return "";
  if (kind === "agent") return ws.main.commands.cwd || sidebar.agentFolder(ws.key) || "";
  return ws.main.commands.cwd || sidebar.folderOf(ws.key) || "";
}

function revealFolder(dir: string): void {
  invoke("reveal_folder", { path: dir }).catch((err) => alert(`Couldn't open ${tildify(dir)} in ${FILE_MANAGER}: ${err}`));
}

// ---- Open in VS Code ----

/**
 * Panes and menus offer VS Code only when it's installed. Checked at startup,
 * and again when Vormux comes to the front while it's missing, so installing
 * it later needs no restart.
 */
let hasVSCode = false;
function checkVSCode(): void {
  invoke<boolean>("vscode_installed")
    .then((yes) => {
      hasVSCode = yes;
      document.body.classList.toggle("has-vscode", yes);
    })
    .catch(() => {});
}
checkVSCode();
window.addEventListener("focus", () => {
  if (!hasVSCode) checkVSCode();
});

function openInVSCode(dir: string): void {
  invoke("open_in_vscode", { path: dir }).catch((err) => {
    if (String(err).includes("isn't installed")) {
      // Removed since startup: hide the button until it's back.
      hasVSCode = false;
      document.body.classList.remove("has-vscode");
      alert(`VS Code isn't installed on ${THIS_COMPUTER}. You can get it from code.visualstudio.com.`);
    } else {
      alert(`Couldn't open ${tildify(dir)} in VS Code: ${err}`);
    }
  });
}

function folderInfo(dir: string): void {
  invoke("folder_info", { path: dir }).catch((err) =>
    alert(
      `Couldn't show ${INFO_LABEL} for ${tildify(dir)}: ${err}` +
        (isMac ? "\n\nIf macOS asked whether Vormux may control Finder, allow it in System Settings > Privacy & Security > Automation." : ""),
    ),
  );
}

/** Get Info: Finder's window for a local folder, a small card for a host. */
function workspaceInfo(ws: Workspace, anchor: HTMLElement): void {
  const target = ws.main.target;
  if (target.kind !== "host") {
    const dir = folderOf(ws);
    if (dir) folderInfo(dir);
    return;
  }
  const h = target.host;
  const c = ws.main.commands;
  showInfo(anchor, h.name, [
    ["Address", h.host],
    ["User", h.user || "from your ssh config"],
    ["Port", String(h.port)],
    ["Session", ws.main.running ? "Connected" : "Not connected"],
    ["Status", status.statusOf(h)],
    ...(c.cwd ? ([["Folder on host", c.cwd]] as [string, string][]) : []),
    ["Command tracking", h.shellIntegration ? "On" : "Off"],
  ]);
}

const tiles = new Tiles(tilesEl, (focusedPane = new PaneView(paneEvents)));
focusedPane.setFocused(true);

/** Make a pane the one the sidebar and the hotkeys act on. */
function focusPane(p: PaneView, giveKeyboard = true): void {
  if (focusedPane !== p) {
    focusedPane.setFocused(false);
    focusedPane = p;
    p.setFocused(true);
  }
  if (p.floating) {
    // Bring it to the front.
    const i = floatingPanes.indexOf(p);
    if (i >= 0 && i !== floatingPanes.length - 1) {
      floatingPanes.splice(i, 1);
      floatingPanes.push(p);
      floatingLayer.append(p.el);
    }
  }
  current = p.ws;
  syncSidebar();
  if (p.ws) {
    attention.visited(p.ws.main);
    paintLine(p.line, p.ws.main.beat.current);
    if (giveKeyboard) p.ws.main.focus();
  }
  paintTitles();
}

function syncSidebar(): void {
  if (current) sidebar.setActive(current.key);
  sidebar.setShown(allPanes().flatMap((p) => (p.ws && p !== focusedPane ? [p.ws.key] : [])));
}

function getWorkspace(target: Target): Workspace {
  const key = keyFor(target);
  let ws = workspaces.get(key);
  if (!ws) {
    // A saved local workspace starts its shell back in its folder.
    const cwd = target.kind === "local" ? sidebar.folderOf(key) : target.kind === "agent" ? agentFolder(key) : undefined;
    ws = {
      key,
      main: new Session(target, parking, events, {
        cwd,
        persist: true,
        // An agent runs in its own shell. Off Windows the shell hands over to
        // it (exec), so quitting the agent ends the session like closing it.
        // A project task from ⌘K is typed at the new shell's first prompt.
        command: target.kind === "agent" ? (isWindows ? target.agent.command : `exec ${target.agent.command}`) : taskCommands.get(key),
      }),
      drawers: {},
      open: { bottom: false, right: false },
      laidOut: false,
      pane: null,
    };
    workspaces.set(key, ws);
    // Only this run of Vormux types it: reopened after a quit, the pane is a plain shell.
    taskCommands.delete(key);
  } else if (!ws.main.running) {
    // Reconnecting after the session ended: pick up any edit to the host.
    ws.main.target = target;
  }
  return ws;
}

/**
 * The folder an agent starts in: the folder of the local workspace you're
 * in (so it works on that project), else where it was last, else home.
 */
function agentFolder(key: string): string | undefined {
  const from = current?.main;
  if (from && from.target.kind === "local") return from.commands.cwd || sidebar.folderOf(from.key) || undefined;
  return sidebar.agentFolder(key);
}

type Where = "here" | SplitDir | "float";

/**
 * Show the workspace for a sidebar entry, starting it if needed: in the
 * focused pane ("here"), in a new pane split off it, or in a floating pane.
 * Other workspaces keep running in the background (RKTTY-30).
 */
function open(target: Target, where: Where = "here"): void {
  const ws = getWorkspace(target);
  if (rack.isOpen) {
    // On the rack every session is a tile; splits and floats wait for the panes.
    startWorkspace(ws);
    rackTile(ws);
    rackFocus(ws.key);
    rack.reveal(ws.key);
    return;
  }
  if (where === "here") {
    if (ws.pane) {
      // Already on screen somewhere: go there.
      focusPane(ws.pane);
    } else {
      // A tool float belongs to the workspace you left; the scratch shell stays.
      if (floatShown !== scratch) hideFloat(false);
      focusedPane.attach(ws);
      focusPane(focusedPane);
    }
  } else {
    // Moving it out of another pane: that pane closes if it would be empty.
    const old = ws.pane;
    if (old) {
      old.detach();
      if (!closePaneIfEmpty(old)) refillPane(old);
    }
    const p = new PaneView(paneEvents);
    observe(p);
    if (where === "float") {
      makeFloating(p, floatingLayer, floatingPanes.length);
      floatingPanes.push(p);
    } else {
      // Split the focused tiled pane (a floating one can't be split).
      const base = focusedPane.floating ? (tiles.panes().slice(-1)[0] ?? focusedPane) : focusedPane;
      tiles.split(base, p, where);
    }
    p.attach(ws);
    focusPane(p);
  }
  startWorkspace(ws);
  requestAnimationFrame(refitAll);
}

/**
 * Start a workspace's shell (a no-op while it runs) and, the first time,
 * open its drawers: the ones saved from last time, or else the host's
 * layout (RKTTY-46), drawers marked "open on connect".
 */
function startWorkspace(ws: Workspace, drawers?: Partial<Record<Side, boolean>>): void {
  ws.main.start();
  if (ws.laidOut) return;
  ws.laidOut = true;
  const target = ws.main.target;
  const layout = target.kind === "host" ? target.host.layout : null;
  for (const side of SIDES) {
    const on = drawers ? drawers[side] : layout?.[side]?.open;
    if (on) setDrawer(ws, side, true, false);
  }
}

/** Close a floating or extra tiled pane once nothing is in it. */
function closePaneIfEmpty(p: PaneView): boolean {
  if (p.ws) return false;
  return removePane(p);
}

function removePane(p: PaneView): boolean {
  if (p.floating) {
    floatingPanes.splice(floatingPanes.indexOf(p), 1);
    p.el.remove();
  } else if (!tiles.remove(p)) {
    return false; // the last tiled pane stays
  }
  resized.unobserve(p.body);
  if (focusedPane === p) focusPane(tiles.panes()[0]);
  else syncSidebar();
  requestAnimationFrame(refitAll);
  return true;
}

/** Give an empty pane something to show: a background workspace, or the local shell. */
function refillPane(p: PaneView): void {
  const next = [...workspaces.values()].find((w) => !w.pane);
  if (next) p.attach(next);
  else {
    const was = focusedPane;
    focusedPane = p;
    open({ kind: "local" });
    if (was !== p && allPanes().includes(was)) focusPane(was, false);
  }
}

/** The × on a pane's title bar: its workspace keeps running in the background. */
function closePane(p: PaneView): void {
  if (!p.floating && tiles.panes().length === 1) return;
  if (p.ws) for (const s of [p.ws.main, ...Object.values(p.ws.drawers)]) if (s) find.forget(s);
  p.detach();
  removePane(p);
}

/** Float a tiled pane, or dock a floating one to the right of the focused tiles. */
function toggleFloat(p: PaneView): void {
  if (p.floating) {
    floatingPanes.splice(floatingPanes.indexOf(p), 1);
    unfloat(p);
    const base = tiles.panes().slice(-1)[0];
    tiles.split(base, p, "right");
  } else {
    if (tiles.panes().length === 1) {
      // The last tiled pane can't leave; float its workspace in a new pane.
      if (p.ws) open(p.ws.main.target, "float");
      return;
    }
    tiles.remove(p);
    makeFloating(p, floatingLayer, floatingPanes.length);
    floatingPanes.push(p);
  }
  focusPane(p);
  requestAnimationFrame(refitAll);
}

function refitAll(): void {
  for (const p of allPanes()) p.refit();
  floatShown?.refit();
}

/** Close a workspace from the sidebar: ends its sessions. */
function close(key: string): void {
  const ws = workspaces.get(key);
  if (!ws) return;
  const pane = ws.pane;
  pane?.detach();
  workspaces.delete(key);
  // An ended session starts clean next time.
  void invoke("scrollback_forget", { key }).catch(() => {});
  for (const s of [ws.main, ...Object.values(ws.drawers)]) {
    if (!s) continue;
    find.forget(s);
    s.dispose();
  }
  // Tool floats that ran on this host go with it.
  for (const [k, f] of [...floats]) {
    if (f.session.owner === key && f.session.target.kind === "host") {
      if (floatShown === f.session) hideFloat(false);
      f.session.dispose();
      floats.delete(k);
    }
  }
  // The entry stays listed (a local workspace keeps its folder), so you can
  // start it again.
  rack.forget(key);
  sidebar.setGlow(key, null);
  status.setConnected(key, false);
  attention.forget(key);
  if (pane && !closePaneIfEmpty(pane)) {
    refillPane(pane);
    if (pane === focusedPane) focusPane(pane);
  }
  if (focusedPane === pane || !current || current === ws) {
    current = focusedPane.ws;
    syncSidebar();
  }
}

/** The sidebar's + on Workspaces (or ⌘D / ⌘⇧D): open another local
 * session, numbered with the lowest free number ("Local shell 2", 3...). */
function newLocal(where: Where = "here"): void {
  const taken = new Set([...sidebar.localIds(), ...workspaces.keys()]);
  let n = 2;
  while (taken.has(`local-${n}`)) n++;
  const id = `local-${n}`;
  const name = `Local shell ${n}`;
  sidebar.addLocal(id, name);
  // Settings > Workspaces: start in the current folder instead of home.
  const from = current?.main;
  if (settings.newShellIn === "current" && from?.target.kind === "local" && from.commands.cwd) {
    sidebar.setFolder(id, from.commands.cwd);
  }
  open({ kind: "local", id, name }, where);
}

// ---- default terminal app (Settings > Terminal, macOS) ----

/** A script double-clicked in Finder or an ssh:// link (default_terminal.rs). */
type OpenRequest =
  | { kind: "run"; path: string; folder: string; name: string; command: string }
  | { kind: "ssh"; host: string; user: string; port: number; command: string };

/**
 * Open what Finder or a link handed Vormux: a saved host when the link is to
 * one (so it gets its heartbeat and layout), otherwise a new local shell
 * that runs the script in its folder, or runs ssh.
 */
function openRequested(r: OpenRequest): void {
  if (r.kind === "ssh") {
    const saved = sidebar
      .getHosts()
      .find((h) => h.host.toLowerCase() === r.host.toLowerCase() && (!r.user || h.user === r.user) && (!r.port || (h.port || 22) === r.port));
    if (saved) return open({ kind: "host", host: saved });
  }
  const taken = new Set([...sidebar.localIds(), ...workspaces.keys()]);
  let n = 1;
  while (taken.has(`local-open-${n}`)) n++;
  const id = `local-open-${n}`;
  const name = r.kind === "run" ? r.name : `ssh ${r.user ? `${r.user}@` : ""}${r.host}`;
  sidebar.addLocal(id, name);
  if (r.kind === "run") sidebar.setFolder(id, r.folder);
  taskCommands.set(id, r.command);
  open({ kind: "local", id, name });
}

/** What macOS last said about the default terminal app, for ⌘K's wording. */
let defaultTerm: DefaultTerminalStatus | null = null;
if (isMac) defaultTerminalStatus().then((st) => (defaultTerm = st), () => {});

/** ⌘K: make Vormux the default terminal app, or give it back, and say how it went. */
async function toggleDefaultTerminal(): Promise<void> {
  try {
    const st = await defaultTerminalStatus();
    if (!st.installed) return toast(NOT_INSTALLED, false);
    const { status, message } = await setDefaultTerminal(!st.isDefault);
    defaultTerm = status;
    toast(message, true);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), false);
    defaultTerminalStatus().then((st) => (defaultTerm = st), () => {});
  }
}

let toastTimer: number | undefined;
/** A short message at the bottom of the window that goes away on its own. */
function toast(text: string, ok: boolean): void {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.setAttribute("role", "status");
    document.body.append(el);
  }
  el.textContent = `${ok ? "✓ " : ""}${text}`;
  el.className = ok ? "ok" : "err";
  el.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el!.hidden = true), ok ? 4000 : 8000);
}

/** Open everything that's waiting (each request is handed over once). */
function openRequests(): void {
  invoke<OpenRequest[]>("open_requests_take")
    .then((rs) => rs.forEach(openRequested))
    .catch(() => {});
}

// ---- project tasks (⌘K) and tool versions (title bars) ----
// Ideas from mise (https://mise.jdx.dev): see project.ts and project.rs.

/** Look (again) at the project around `dir`; resolves true if its tasks changed. */
async function loadProject(dir: string): Promise<boolean> {
  const before = projects.get(dir);
  if (before && performance.now() - before.at < PROJECT_FRESH_MS) return false;
  try {
    const p = await invoke<ProjectFiles>("project_tasks", { path: dir });
    const tasks = projectTasks(p);
    projects.set(dir, { at: performance.now(), root: p.root, tasks });
    return JSON.stringify(tasks) !== JSON.stringify(before?.tasks ?? []);
  } catch {
    return false;
  }
}

/** The local folder ⌘K's tasks are for: the current workspace's, if it's on this computer. */
function taskFolder(): string {
  return current && current.main.target.kind !== "host" ? folderOf(current) : "";
}

/**
 * Run a project task in a new local shell, split off the current pane, in
 * the project's folder. The first time for a folder, ask first.
 */
function runTask(root: string, task: Task): void {
  const back = current?.main;
  confirmTask(root, task, () => {
    const taken = new Set([...sidebar.localIds(), ...workspaces.keys()]);
    let n = 1;
    while (taken.has(`local-task-${n}`)) n++;
    const id = `local-task-${n}`;
    sidebar.addLocal(id, `${task.name} (${task.runner})`);
    sidebar.setFolder(id, root);
    taskCommands.set(id, task.command);
    open({ kind: "local", id, name: `${task.name} (${task.runner})` }, "right");
  }, () => back?.focus());
}

/** The home folder a path is under ("/Users/dillan"), or "". */
function homeOf(path: string): string {
  return /^\/(?:Users|home)\/[^/]+/.exec(path)?.[0] ?? /^[A-Za-z]:\\Users\\[^\\]+/i.exec(path)?.[0] ?? "";
}

/** The tool line for `dir`, looking it up in the background when it's stale. */
function toolsFor(dir: string): string {
  if (!settings.projectTools || !dir) return "";
  const known = toolVersions.get(dir);
  if ((!known || performance.now() - known.at > TOOLS_FRESH_MS) && !toolsAsked.has(dir)) {
    toolsAsked.add(dir);
    invoke<string | null>("project_tools", { path: dir })
      .then(
        (json) => toolVersions.set(dir, { at: performance.now(), line: json ? toolsLine(json, homeOf(dir)) : "" }),
        () => toolVersions.set(dir, { at: performance.now(), line: "" }),
      )
      .finally(() => {
        toolsAsked.delete(dir);
        paintTitles();
      });
  }
  return known?.line ?? "";
}

/** Right-click on a sidebar entry. */
function entryMenu(target: Target, x: number, y: number): void {
  const key = keyFor(target);
  const ws = workspaces.get(key);
  const items: MenuItem[] = [
    { label: ws?.pane ? "Show" : "Open", action: () => open(target) },
    { label: "Open in Split Right", action: () => open(target, "right") },
    { label: "Open in Split Down", action: () => open(target, "down") },
    { label: "Open in Floating Pane", action: () => open(target, "float") },
  ];
  if (ws?.pane) items.push("-", { label: "Close Pane", action: () => closePane(ws.pane!), disabled: !ws.pane.floating && tiles.panes().length === 1 });
  if (ws || target.kind !== "local") items.push("-");
  if (ws) items.push({ label: "End Session", action: () => close(key) });
  if (key.startsWith("local-")) {
    items.push({
      label: "Remove from Sidebar",
      action: () => {
        close(key);
        sidebar.removeLocal(key);
      },
    });
  }
  if (target.kind === "host") items.push({ label: "Edit Host…", action: () => sidebar.editHost(target.host.id) });
  if (target.kind === "local") {
    const n = envCount(key);
    items.push({ label: n ? `Environment Variables (${n})…` : "Environment Variables…", action: () => editEnv(target) });
  }
  if (target.kind === "agent") {
    const a = target.agent;
    if (a.custom) {
      items.push(
        { label: "Edit Agent…", action: () => sidebar.editAgent(a.id) },
        { label: "Remove from Sidebar", action: () => (close(key), sidebar.removeAgent(a.id)) },
      );
    } else {
      items.push({ label: "Hide from Sidebar", action: () => (close(key), sidebar.hideAgent(a.id)) });
    }
  }
  items.push("-", { label: noteFor(key) ? "Edit Note…" : "Add Note…", action: () => openNote(key, { x, y }) });
  const dir =
    target.kind === "local" ? (ws ? folderOf(ws) : sidebar.folderOf(key)) : target.kind === "agent" ? (ws ? folderOf(ws) : sidebar.agentFolder(key) ?? "") : "";
  if (dir) {
    items.push(
      "-",
      { label: `Show in ${FILE_MANAGER}`, action: () => revealFolder(dir) },
      ...(hasVSCode ? [{ label: "Open in VS Code", action: () => openInVSCode(dir) }] : []),
      { label: INFO_LABEL, action: () => folderInfo(dir) },
    );
  }
  showMenu(x, y, items);
}

// ---- per-workspace environment variables ----

const envDialog = new EnvDialog();

/** Edit a local workspace's variables; offers to restart its shell if one runs. */
function editEnv(target: Target): void {
  const key = keyFor(target);
  const running = workspaces.has(key);
  envDialog.open(key, sidebar.localText(key)[0], running ? () => (close(key), open(target)) : null);
}

// ---- drawers (RKTTY-45) ----

/** The drawer's session, created on first open from the host's layout. */
function drawerSession(ws: Workspace, side: Side): Session {
  let d = ws.drawers[side];
  if (d) return d;
  const target = ws.main.target;
  const spec = target.kind === "host" ? target.host.layout?.[side] : null;
  const onHost = !!spec?.onHost && target.kind === "host";
  d = new Session(onHost ? target : { kind: "local" }, parking, events, {
    key: `${ws.key}#${side}`,
    owner: ws.key,
    label: `${ws.main.name}, ${side} drawer`,
    command: spec?.command,
  });
  ws.drawers[side] = d;
  return d;
}

function setDrawer(ws: Workspace, side: Side, on: boolean, focus = true): void {
  ws.open[side] = on;
  const d = on ? drawerSession(ws, side) : ws.drawers[side];
  if (on) d?.start();
  if (!ws.pane) return;
  // Show the drawer first: a terminal in a hidden pane can't take focus.
  ws.pane.layout();
  if (on && d) {
    if (focus) d.focus();
  } else if (d) {
    find.forget(d);
    if (focused === d) ws.main.focus();
  }
}

/**
 * ⌘B / ⌘\: open the drawer, or if it's open, move to it; from inside the
 * drawer, close it. It keeps running while closed.
 */
function toggleDrawer(side: Side): void {
  const ws = current;
  if (!ws) return;
  const d = ws.drawers[side];
  if (!ws.open[side]) setDrawer(ws, side, true);
  else if (focused === d) setDrawer(ws, side, false);
  else d?.focus();
}

// ---- tool floats (RKTTY-47) ----

function toggleTool(tool: Tool): void {
  const ws = current;
  if (!ws) return;
  const target = ws.main.target;
  const onHost = tool.onHost && target.kind === "host";
  const where = onHost ? ws.key : "local";
  const key = `tool:${tool.id}@${where}`;
  let f = floats.get(key);
  // An edited tool gets a fresh session.
  if (f && (f.tool.command !== tool.command || f.tool.onHost !== tool.onHost)) {
    if (floatShown === f.session) hideFloat(false);
    f.session.dispose();
    floats.delete(key);
    f = undefined;
  }
  if (f && floatShown === f.session) return hideFloat();
  if (!f) {
    const whereName = onHost ? ws.main.name : THIS_COMPUTER;
    f = {
      tool,
      session: new Session(onHost ? target : { kind: "local" }, floatBody, events, {
        key,
        owner: onHost ? ws.key : "local",
        label: `${tool.name} on ${whereName}`,
        command: tool.command,
      }),
    };
    floats.set(key, f);
  }
  f.tool = tool;
  showFloat(
    f.session,
    tool.name,
    f.session.target.kind === "host" ? `on ${f.session.target.host.name}` : `on ${THIS_COMPUTER}`,
    tool.key ? toolKeyLabel(tool.key) : "",
  );
}

// ---- scratch shell ----

/**
 * ⌘J: a throwaway local shell in a float, opened in the folder the current
 * terminal is in. Handy when the main shell is busy (say, running
 * `npm run tauri dev`) and you need a quick `git pull`. Closing it (⌘J,
 * ×, a click outside or `exit`) ends the shell.
 */
function toggleScratch(): void {
  if (scratch) return hideFloat();
  const from = focused?.visible ? focused : current?.main;
  // Only a local shell's folder means anything on this Mac.
  const cwd = from && from.target.kind !== "host" ? from.commands.cwd : "";
  scratch = new Session({ kind: "local" }, floatBody, events, {
    key: "scratch",
    owner: current?.key ?? "local",
    label: "Scratch",
    cwd: cwd || undefined,
  });
  showFloat(scratch, "Scratch", cwd ? `in ${tildify(cwd)}` : "in your home folder", comboFor("scratch") ? `${comboLabel(comboFor("scratch"))} closes it` : "");
}

function showFloat(s: Session, title: string, where: string, keyHint: string): void {
  if (floatShown && floatShown !== s) hideFloat(false);
  floatShown = s;
  document.getElementById("float-title")!.textContent = title;
  document.getElementById("float-where")!.textContent = where;
  document.getElementById("float-key")!.textContent = keyHint;
  floatEl.classList.toggle("scratch", s === scratch);
  document.getElementById("float-close")!.title = s === scratch ? "Close (ends the shell)" : "Hide (keeps running)";
  floatEl.hidden = false;
  s.show();
  s.start();
  paintLine(floatEl.querySelector(".beat-line")!, s.beat.current);
}

/** Hide the float; a tool keeps running for next time, the scratch shell ends. */
function hideFloat(refocus = true): void {
  if (!floatShown) return;
  find.forget(floatShown);
  floatShown.hide();
  if (floatShown === scratch) {
    scratch.dispose();
    scratch = null;
  }
  floatShown = null;
  floatEl.hidden = true;
  if (refocus) current?.main.focus();
}

document.getElementById("float-close")!.addEventListener("click", () => hideFloat());
document.getElementById("scratch-btn")!.addEventListener("click", toggleScratch);
// Clicking outside the card hides it too.
floatEl.addEventListener("mousedown", (e) => {
  if (e.target === floatEl) hideFloat();
});

// ---- sidebar collapse ----

const SIDEBAR_KEY = "vormux.sidebarCollapsed";
const sidebarToggle = document.getElementById("sidebar-toggle")!;

function setSidebarCollapsed(on: boolean): void {
  document.body.classList.toggle("sidebar-collapsed", on);
  sidebarToggle.title = `${on ? "Show" : "Hide"} sidebar${hint("sidebar")}`;
  sidebarToggle.setAttribute("aria-label", on ? "Show sidebar" : "Hide sidebar");
  sidebarToggle.setAttribute("aria-pressed", String(!on));
  localStorage.setItem(SIDEBAR_KEY, on ? "1" : "0");
  requestAnimationFrame(refitAll);
}

function toggleSidebar(): void {
  setSidebarCollapsed(!document.body.classList.contains("sidebar-collapsed"));
}

sidebarToggle.addEventListener("click", toggleSidebar);
setSidebarCollapsed(localStorage.getItem(SIDEBAR_KEY) === "1");

// ---- rack view (RKTTY-51) ----

/** The panes' workspaces while the rack has their terminals. */
let rackPanes: [PaneView, string][] = [];

const rack = new Rack(document.getElementById("rack")!, {
  onFocus: (key, giveKeyboard) => {
    rackFocus(key, false);
    if (giveKeyboard) setTimeout(() => workspaces.get(key)?.main.focus());
  },
  onOpen: (key) => closeRack(key),
  onDone: () => closeRack(),
  onResize: (key) => workspaces.get(key)?.main.refit(),
});

/** Put a workspace's terminal on the rack. */
function rackTile(ws: Workspace): void {
  if (rack.has(ws.key)) return;
  rack.add(ws.key, ws.main.el);
  ws.main.show(false);
  rack.setTitle(ws.key, ...titleOf(ws.main));
  rack.setBeat(ws.key, ws.main.running ? ws.main.beat.current : null);
}

function rackFocus(key: string, giveKeyboard = true): void {
  const ws = workspaces.get(key);
  if (!ws) return;
  current = ws;
  sidebar.setActive(key);
  sidebar.setShown([]);
  rack.setFocused(key);
  attention.visited(ws.main);
  if (giveKeyboard) ws.main.focus();
}

/** Show every open session as a tile on a board; the panes wait underneath. */
function openRack(): void {
  if (rack.isOpen) return;
  hideFloat(false);
  find.close();
  saveState();
  const was = current?.key;
  rackPanes = allPanes().flatMap((p): [PaneView, string][] => (p.ws ? [[p, p.ws.key]] : []));
  for (const [p] of rackPanes) p.detach();
  rack.show();
  for (const ws of workspaces.values()) rackTile(ws);
  rack.restoreView();
  if (was) rackFocus(was);
  paintTitles();
}

/** Back to the panes as they were; `show` names a session to bring up there. */
function closeRack(show?: string): void {
  if (!rack.isOpen) return;
  const key = show ?? current?.key;
  for (const ws of workspaces.values()) {
    ws.main.hide();
    parking.append(ws.main.el);
  }
  rack.hide();
  for (const [p, k] of rackPanes) {
    const ws = workspaces.get(k);
    if (ws && !ws.pane && allPanes().includes(p)) p.attach(ws);
  }
  rackPanes = [];
  for (const p of allPanes()) if (!p.ws && !closePaneIfEmpty(p)) refillPane(p);
  const ws = key ? workspaces.get(key) : null;
  if (ws) open(ws.main.target);
  else focusPane(allPanes().includes(focusedPane) ? focusedPane : tiles.panes()[0]);
  requestAnimationFrame(refitAll);
}

function toggleRack(): void {
  if (rack.isOpen) closeRack();
  else openRack();
}
document.getElementById("rack-btn")!.addEventListener("click", toggleRack);

// ---- keys ----

/** What each shortcut does (the keys are in shortcuts.ts and Settings). */
const actions: Record<string, () => void> = {
  palette: () => togglePalette(),
  "split-right": () => newLocal("right"),
  "split-down": () => newLocal("down"),
  "drawer-bottom": () => toggleDrawer("bottom"),
  "drawer-right": () => toggleDrawer("right"),
  scratch: () => toggleScratch(),
  find: () => {
    const s = focused?.visible ? focused : current?.main;
    if (s) find.open(s);
  },
  sidebar: () => toggleSidebar(),
  settings: () => openSettings(),
  rack: () => toggleRack(),
  "prev-command": () => termInUse()?.marks.jump(-1),
  "next-command": () => termInUse()?.marks.jump(1),
  "copy-output": () => copyLastOutput(),
  "recent-commands": () => openRecentCommands(false),
};

// ---- Command Marks ----

/** The terminal shortcuts act on: the one with the keyboard, else the workspace's. */
function termInUse(): Session | null {
  return (focused?.visible ? focused : current?.main) ?? null;
}

/** Copy what the last command in the focused terminal printed. */
function copyLastOutput(): void {
  const s = termInUse();
  const m = s?.lastCommand();
  if (!s || !m) {
    return toast(
      s && !s.commands.integrated
        ? "This terminal doesn't report its commands (no shell integration), so there's no output to copy."
        : "No finished command to copy yet.",
      false,
    );
  }
  copyOutput(s, m);
}

function copyOutput(s: Session, m: CommandMark): void {
  const text = s.outputOf(m);
  if (text === null) return toast("That command has scrolled out of the scrollback.", false);
  const what = m.command ? `“${m.command.length > 40 ? `${m.command.slice(0, 39)}…` : m.command}”` : "the last command";
  if (!text) return toast(`${what[0].toUpperCase()}${what.slice(1)} printed nothing.`, true);
  const lines = text.split("\n").length;
  navigator.clipboard
    .writeText(text)
    .then(
      () => toast(`Copied ${lines} line${lines === 1 ? "" : "s"} of output from ${what}.`, true),
      () => toast("Couldn't copy to the clipboard.", false),
    );
}

/** Put a past command at the prompt, without running it. */
function typeCommand(s: Session, m: CommandMark): void {
  if (!s.typeAtPrompt(m.command)) toast("A command is running in this terminal. Try again at the prompt.", false);
}

/** ⌘K entries for one terminal's past commands, newest first. */
function commandEntries(s: Session, limit: number, insert: boolean): Command[] {
  return recentCommands(s.commands.marks, limit).map((m) => {
    const failed = m.exit !== null && m.exit !== 0;
    const scroll = () => {
      s.marks.reveal(m);
      s.focus();
    };
    const type = () => typeCommand(s, m);
    return {
      group: "Command",
      title: m.command,
      badge: m.exit === null ? undefined : { text: failed ? `✗ ${m.exit}` : "✓", bad: failed },
      detail: `${formatDuration(m.ms)} · ${ago(m.finishedAt)}`,
      run: insert ? type : scroll,
      alt: insert ? scroll : type,
    };
  });
}

/** The focused terminal's recent commands: ↩ scrolls to one (or types it, with `insert`). */
function openRecentCommands(insert: boolean): void {
  const s = termInUse();
  if (!s) return;
  const list = commandEntries(s, 50, insert);
  if (!list.length) {
    return toast(s.commands.integrated ? "No commands in this terminal yet." : "This terminal doesn't report its commands (no shell integration).", false);
  }
  if (palette.isOpen) palette.close();
  palette.open(
    list,
    () => s.focus(),
    insert ? "Type a past command at the prompt (it won't run)… ⌥↩ scrolls to it" : "Scroll to a past command… ⌥↩ types it at the prompt",
  );
}

// Capture phase, so these never reach the terminal (and the shell).
window.addEventListener(
  "keydown",
  (e) => {
    // Typing a sticky note: no shortcuts.
    if (e.target instanceof Element && e.target.closest(".note-card")) return;
    const action = actionFor(e);
    // While the palette is open only its own shortcut works (it closes it).
    if (palette.isOpen && action !== "palette") return;
    // ⌘⌥1–9 (Ctrl+Shift+1–9 on Windows): tool floats.
    const tool = !action && toolDigit(e) ? toolForKey(tools, toolDigit(e)) : null;
    if (!action && !tool) return;
    e.preventDefault();
    e.stopPropagation();
    // Held down, the key repeats, but the shortcut runs once: holding the
    // split shortcut used to open shell after shell. The repeats don't reach
    // the terminal either.
    if (e.repeat) return;
    if (action) actions[action]?.();
    else if (tool) toggleTool(tool);
  },
  true,
);

/** Tooltips that name a shortcut follow the current keys. */
function paintHints(): void {
  setSidebarCollapsed(document.body.classList.contains("sidebar-collapsed"));
  document.getElementById("settings-btn")!.title = `Settings${hint("settings")}`;
  document.getElementById("rack-btn")!.title = `Rack view${hint("rack")}: every open session on one board`;
  document.getElementById("scratch-btn")!.title = `Scratch terminal${hint("scratch")}: a throwaway shell in the current folder`;
  document.getElementById("new-local")!.title = `New local shell${comboFor("split-right") ? ` (${comboLabel(comboFor("split-right"))} opens one in a split)` : ""}`;
  for (const p of allPanes()) p.setHints(hint("split-right"), hint("split-down"));
}

// ---- command palette (⌘K) ----

const palette = new Palette();
const SETTINGS_SECTIONS: [string, string][] = [
  ["appearance", "Appearance"],
  ["terminal", "Terminal"],
  ["heartbeat", "Heartbeat"],
  ["hosts", "Remote Hosts"],
  ["workspaces", "Workspaces"],
  ["shortcuts", "Shortcuts"],
  ["about", "About"],
];

function paletteCommands(): Command[] {
  const out: Command[] = [];
  const noted = (id: string, detail: string) => [detail, noteSummary(id)].filter(Boolean).join(" · ");
  for (const id of sidebar.localIds()) {
    const target = sidebar.localTarget(id);
    if (!target) continue;
    const [name, addr] = sidebar.localText(id);
    out.push({ group: "Workspace", title: name, detail: noted(id, addr), run: () => open(target) });
  }
  for (const a of sidebar.agents()) {
    const target: Target = { kind: "agent", agent: a };
    const [name, addr] = sidebar.agentText(a);
    out.push({ group: "Agent", title: name, detail: noted(keyFor(target), addr), run: () => open(target) });
  }
  for (const h of sidebar.getHosts()) {
    out.push({ group: "Host", title: h.name, detail: noted(h.id, hostLabel(h)), run: () => open({ kind: "host", host: h }) });
  }
  for (const a of ACTIONS) {
    if (a.id === "palette") continue;
    out.push({ group: "Action", title: a.title, keys: comboLabel(comboFor(a.id)), run: () => actions[a.id]?.() });
  }
  const click = (id: string) => () => document.getElementById(id)!.click();
  out.push(
    { group: "Action", title: "New local shell", run: () => newLocal() },
    { group: "Action", title: "Add host…", run: click("add-host") },
    { group: "Action", title: "Add agent…", run: click("add-agent") },
    { group: "Action", title: "Import hosts from ~/.ssh/config…", run: click("import-hosts") },
    { group: "Action", title: "Edit tools…", run: click("tools-btn") },
    { group: "Action", title: "Keep Awake: next mode", run: click("awake-btn") },
  );
  if (isMac) {
    out.push({
      group: "Action",
      title: defaultTerm?.isDefault ? "Give scripts and ssh:// links back to Terminal" : "Make Vormux my default terminal app",
      run: () => void toggleDefaultTerminal(),
    });
  }
  const ws = current;
  if (ws) {
    const pane = ws.pane;
    out.push({
      group: "Action",
      title: noteFor(ws.key) ? "Edit note for this pane" : "Add a note to this pane",
      run: () => openNote(ws.key, pane ? { x: pane.el.getBoundingClientRect().left + 12, y: pane.el.getBoundingClientRect().top + 40 } : { x: 240, y: 60 }),
    });
    if (pane) {
      out.push(
        { group: "Action", title: pane.floating ? "Dock this pane" : "Float this pane", run: () => toggleFloat(pane) },
        { group: "Action", title: "Close this pane (session keeps running)", run: () => closePane(pane) },
      );
    }
    out.push({ group: "Action", title: "End this session", run: () => close(ws.key) });
    const wsTarget = ws.main.target;
    if (wsTarget.kind === "local") out.push({ group: "Action", title: "Edit this workspace's environment variables…", run: () => editEnv(wsTarget) });
    const dir = folderOf(ws);
    if (dir) out.push({ group: "Action", title: `Show this folder in ${FILE_MANAGER}`, run: () => revealFolder(dir) });
    if (dir && hasVSCode) out.push({ group: "Action", title: "Open this folder in VS Code", run: () => openInVSCode(dir) });
  }
  const dir = taskFolder();
  const project = dir ? projects.get(dir) : undefined;
  if (project) {
    for (const t of project.tasks) {
      out.push({ group: "Task", title: t.name, detail: [t.description, t.command].filter(Boolean).join(" · "), run: () => runTask(project.root, t) });
    }
  }
  for (const t of tools) {
    out.push({ group: "Tool", title: t.name, detail: t.command, keys: t.key ? toolKeyLabel(t.key) : "", run: () => toggleTool(t) });
  }
  const term = termInUse();
  if (term?.commands.marks.length) {
    out.push({ group: "Action", title: "Type a past command at the prompt…", run: () => openRecentCommands(true) });
    out.push(...commandEntries(term, 8, false));
  }
  for (const th of allThemes()) {
    out.push({ group: "Theme", title: th.name, detail: th.dark ? "dark" : "light", run: () => setSetting("theme", th.id) });
  }
  for (const [id, title] of SETTINGS_SECTIONS) {
    out.push({ group: "Settings", title, run: () => openSettings(id) });
  }
  return out;
}

function togglePalette(): void {
  if (palette.isOpen) return palette.close();
  const back = focused?.visible ? focused : current?.main;
  palette.open(paletteCommands(), () => back?.focus());
  // A project's tasks show up as soon as they're read (usually at once).
  const dir = taskFolder();
  if (dir) void loadProject(dir).then((changed) => changed && palette.update(paletteCommands()));
}

// ---- title bars ----

/** The local shell's name ("zsh", "pwsh"), shown while a local pane is idle. */
let shellName = isWindows ? "pwsh" : "zsh";
let shellAsked = "";
function refreshShellName(): void {
  // Windows: the shell picked in Settings > Terminal.
  if (shellAsked === settings.windowsShell) return;
  shellAsked = settings.windowsShell;
  invoke<string>("shell_name", { shell: settings.windowsShell }).then(
    (n) => {
      shellName = n;
      paintTitles();
    },
    () => {},
  );
}
refreshShellName();
onSettingsChange(refreshShellName);

/**
 * Each pane's title bar, like a Mac terminal tab: what is running (the
 * command, or the shell while idle; a host's name) and where (the folder, or
 * the host). Local shells' sidebar entries follow their folder too. Along the
 * top edge of the window the title bar also drags the window.
 */
function titleOf(s: Session): [string, string] {
  const c = s.commands;
  const idle = s.target.kind === "local" ? shellName : s.name;
  // An agent's pane is named after the agent, not "exec claude".
  const name = s.target.kind === "agent" ? s.name : s.running && c.phase === "running" && c.command ? c.command : idle;
  const where = s.target.kind === "host" ? hostLabel(s.target.host) : c.cwd ? tildify(c.cwd) : "";
  // The project's tools from mise: "~/app · node 24.1 · python 3.12".
  const tools = s.target.kind === "host" ? "" : toolsFor(c.cwd);
  return [name, [where, tools].filter(Boolean).join(" · ")];
}

function paintTitles(): void {
  for (const ws of workspaces.values()) {
    const s = ws.main;
    if (s.target.kind !== "host" && s.commands.cwd) sidebar.setFolder(ws.key, s.commands.cwd);
  }
  if (rack.isOpen) for (const ws of workspaces.values()) rack.setTitle(ws.key, ...titleOf(ws.main));
  for (const p of allPanes()) {
    const s = p.ws?.main;
    if (!s) continue;
    const local = s.target.kind !== "host";
    p.setTitle(...titleOf(s));
    p.setNote(noteSummary(p.ws!.key), noteFor(p.ws!.key), noteColor(p.ws!.key));
    p.el.classList.toggle("remote", !local);
    p.el.classList.toggle("no-folder", local && !folderOf(p.ws!));
  }
}

// ---- reopen where you left off ----

/**
 * What comes back after quitting: the panes (splits, ratios, floating
 * positions), which workspace each shows, drawers, and workspaces running
 * in the background. Shells start fresh, local ones in their saved folder;
 * hosts reconnect. The scratch shell and tool floats are left out.
 */
interface SavedState {
  tiles: SavedTile;
  floats: { ws: string; left: string; top: string; width: string; height: string }[];
  /** Index of the focused pane in tiles-then-floats order. */
  focus: number;
  background: string[];
  drawers: Record<string, Partial<Record<Side, boolean>>>;
}

const STATE_KEY = "vormux.state";
let lastSaved = "";
/** The pane layout as last saved; the rack view keeps it while the panes are empty. */
let lastState: SavedState | null = null;
/** Nothing is saved until the last state has been restored. */
let restored = false;

function saveState(): void {
  if (!restored) return;
  const panes = allPanes();
  const drawers: SavedState["drawers"] = {};
  for (const ws of workspaces.values()) if (ws.open.bottom || ws.open.right) drawers[ws.key] = { ...ws.open };
  const shown = new Set(rackPanes.map(([, key]) => key));
  const state: SavedState = rack.isOpen && lastState
    ? {
        // The panes are empty while the rack is open: keep their last layout.
        ...lastState,
        background: [...workspaces.values()].filter((w) => !shown.has(w.key) && w.main.running).map((w) => w.key),
        drawers,
      }
    : {
    tiles: tiles.save(),
    floats: floatingPanes.flatMap((p) =>
      p.ws ? [{ ws: p.ws.key, left: p.el.style.left, top: p.el.style.top, width: p.el.style.width, height: p.el.style.height }] : [],
    ),
    focus: Math.max(0, panes.indexOf(focusedPane)),
    background: [...workspaces.values()].filter((w) => !w.pane && w.main.running).map((w) => w.key),
    drawers,
  };
  if (!rack.isOpen) lastState = state;
  const json = JSON.stringify(state);
  if (json === lastSaved) return;
  lastSaved = json;
  localStorage.setItem(STATE_KEY, json);
}

/** The sidebar entry a saved key names, if it still exists. */
function targetFor(key: string): Target | null {
  if (key.startsWith("local")) return sidebar.localTarget(key);
  if (isAgentKey(key)) return sidebar.agentTarget(key);
  const host = sidebar.getHosts().find((h) => h.id === key);
  return host ? { kind: "host", host } : null;
}

/** Rebuild last launch's panes. False when there is nothing to restore. */
function restoreState(): boolean {
  let st: SavedState;
  try {
    st = JSON.parse(localStorage.getItem(STATE_KEY) ?? "null") as SavedState;
  } catch {
    return false;
  }
  if (!st?.tiles) return false;
  const used = new Set<string>();
  const fill = (p: PaneView, key: string | null): void => {
    const target = key && !used.has(key) ? targetFor(key) : null;
    if (!key || !target) return;
    used.add(key);
    const ws = getWorkspace(target);
    p.attach(ws);
    startWorkspace(ws, st.drawers?.[key]);
  };
  const place = (n: SavedTile, p: PaneView): void => {
    if ("ws" in n) return fill(p, n.ws);
    const q = new PaneView(paneEvents);
    observe(q);
    tiles.split(p, q, n.dir === "row" ? "right" : "down", n.ratio);
    place(n.a, p);
    place(n.b, q);
  };
  place(st.tiles, focusedPane);
  for (const f of st.floats ?? []) {
    if (used.has(f.ws) || !targetFor(f.ws)) continue;
    const p = new PaneView(paneEvents);
    observe(p);
    makeFloating(p, floatingLayer, floatingPanes.length);
    floatingPanes.push(p);
    Object.assign(p.el.style, { left: f.left, top: f.top, width: f.width, height: f.height });
    // Saved on a bigger display, maybe.
    keepInside(p, floatingLayer);
    fill(p, f.ws);
  }
  for (const key of st.background ?? []) {
    const target = used.has(key) ? null : targetFor(key);
    if (target) startWorkspace(getWorkspace(target), st.drawers?.[key]);
  }
  // A pane whose workspace is gone (say, a deleted host) closes or refills.
  for (const p of allPanes()) if (!p.ws && !closePaneIfEmpty(p)) refillPane(p);
  const panes = allPanes();
  focusPane(panes[st.focus] ?? panes[0]);
  requestAnimationFrame(refitAll);
  return true;
}

window.addEventListener("beforeunload", saveState);

// ---- scrollback that comes back after a restart ----

/** Save each workspace's recent scrollback if it changed (see scrollback.rs). */
function saveScrollback(): void {
  if (!restored || !settings.reopenLast) return;
  for (const ws of workspaces.values()) {
    if (!ws.main.dirty) continue;
    void invoke("scrollback_save", { key: ws.key, data: ws.main.snapshot() }).catch(() => {});
  }
}
window.setInterval(saveScrollback, 15000);
// Also when the window loses focus or closes, so the last lines make it.
window.addEventListener("blur", saveScrollback);
window.addEventListener("pagehide", saveScrollback);

// ---- settings ----

/** Apply the settings to the window and every open terminal. */
function applySettings(): void {
  const theme = applyAppearance();
  limits.quietMs = settings.quietSeconds * 1000;
  limits.stuckMs = Math.max(settings.stuckSeconds, settings.quietSeconds + 1) * 1000;
  for (const s of allSessions()) s.applySettings();
  paintHints();
  // The window buttons and the sidebar's frosted glass follow the theme.
  if ("__TAURI_INTERNALS__" in window) void getCurrentWindow().setTheme(theme.dark ? "dark" : "light").catch(() => {});
}
onSettingsChange(applySettings);

// The see-through sidebar: macOS vibrancy, or Mica on Windows 11. Elsewhere
// (Windows 10, the browser preview) the window stays opaque.
document.documentElement.classList.toggle("mac", isMac);
document.documentElement.classList.toggle("win", isWindows);
if ("__TAURI_INTERNALS__" in window) {
  invoke<string>("window_backdrop").then(
    (b) => document.documentElement.classList.toggle("vibrant", b !== "none"),
    () => {},
  );
}
// Windows: tell every terminal it runs on ConPTY, and which build.
if (isWindows && "__TAURI_INTERNALS__" in window) {
  invoke<number | null>("windows_build").then(
    (build) => {
      setWindowsBuild(build);
      applySettings();
    },
    () => {},
  );
}

// ---- the rest of the app ----

const find = new FindBar();
const awake = new KeepAwake();

// One timer drives every session's heartbeat, the Keep Awake "while
// running" mode and the sidebar's Connected rings.
window.setInterval(() => {
  let busy = false;
  for (const s of allSessions()) {
    s.beat.tick();
    if (s.running && s.commands.phase === "running") busy = true;
  }
  awake.setBusy(busy);
  paintTitles();
  for (const ws of workspaces.values()) {
    if (ws.main.target.kind === "host") status.setConnected(ws.key, ws.main.running);
  }
  saveState();
}, TICK_MS);

// Refit visible terminals whenever a pane changes size. Hidden ones are
// refitted when shown.
const resized = new ResizeObserver(() => requestAnimationFrame(refitAll));
function observe(p: PaneView): void {
  resized.observe(p.body);
}
for (const p of tiles.panes()) observe(p);
resized.observe(floatBody);
// Floating panes stay reachable when the window shrinks.
new ResizeObserver(() => {
  for (const p of floatingPanes) keepInside(p, floatingLayer);
}).observe(floatingLayer);

// Host sidebar: clicking an entry switches the terminal to it.
const sidebar = new Sidebar({
  onSelect: open,
  onClose: close,
  onNewLocal: () => newLocal(),
  onContextMenu: entryMenu,
  onNote: (id, anchor) => openNote(id, anchor),
  onRender: () => status.repaint(),
  onHostsChanged: (hosts) => {
    status.setHosts(hosts);
    // A deleted host takes its session with it.
    const ids = new Set(hosts.map((h) => h.id));
    for (const key of [...workspaces.keys()]) if (!key.startsWith("local") && !isAgentKey(key) && !ids.has(key)) close(key);
  },
});
// Hosts that need you float up, and notify when Vormux is in the background.
const attention = new Attention(sidebar, (s) => s.visible);
// Live up/down badges for the saved hosts.
const status = new StatusPoller((id) => sidebar.badgeFor(id));
status.start();
new ImportDialog(
  () => sidebar.getHosts(),
  (hosts) => sidebar.addHosts(hosts),
);
new ToolsDialog(
  () => tools,
  (next) => {
    tools = next;
    saveTools(next);
  },
  toggleTool,
);
const hostsLoaded = sidebar.load();
/** Open the Settings window, or bring it to the front (and to `section`). */
function openSettings(section?: string): void {
  invoke("open_settings", { section: section ?? null }).catch(() => {
    // Without the app (a plain browser), a popup window stands in.
    window.open(`/settings.html${section ? `#${section}` : ""}`, "vormux-settings", "popup,width=780,height=560");
  });
  if (section) send({ type: "section", section });
}
document.getElementById("settings-btn")!.addEventListener("click", () => openSettings());

// Changes made in the Settings window.
receive((msg) => {
  if (msg.type === "settings") adoptSettings(msg.settings, msg.imported);
  else if (msg.type === "import-hosts") {
    if ("__TAURI_INTERNALS__" in window) void getCurrentWindow().setFocus().catch(() => {});
    window.focus();
    document.getElementById("import-hosts")!.click();
  }
});
applySettings();

// A page reload (in dev) leaves the previous page's shells running in the
// backend with no terminal attached. Clear them before starting fresh.
// Then reopen where you left off (hosts must be loaded first), or start with
// the local shell.
invoke("pty_kill_all")
  .catch(() => {})
  .then(() => hostsLoaded)
  .then(() => {
    let ok = false;
    try {
      ok = settings.reopenLast && restoreState();
    } catch (err) {
      console.error("Could not restore the last layout:", err);
    }
    if (!ok && !focusedPane.ws) open({ kind: "local" });
    restored = true;
    if (settings.reopenLast && rack.wasOpen) openRack();
    // A double-click in Finder may have launched Vormux: open what it asked for.
    openRequests();
  });
// …and anything that arrives later. Before the layout is back, the call above
// picks it up instead.
listen("open-requests", () => {
  if (restored) openRequests();
}).catch(() => {});

// Offer new versions from GitHub Releases (Settings > About).
watchForUpdates();
