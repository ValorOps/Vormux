import { gripSize, insideBox, MIN_PANE_H, MIN_PANE_W, splitRatio } from "./pane-layout";
import { Session } from "./session";
import { hint } from "./shortcuts";
import { FILE_MANAGER, INFO_LABEL } from "./platform";

export type Side = "bottom" | "right";
export const SIDES: Side[] = ["bottom", "right"];

/**
 * Everything that belongs to one sidebar entry: its main session and its
 * drawers (RKTTY-45). A workspace shows in at most one pane at a time; the
 * rest keep running in the background.
 */
export interface Workspace {
  key: string;
  main: Session;
  drawers: Partial<Record<Side, Session>>;
  open: Record<Side, boolean>;
  /** The host's layout (RKTTY-46) has been applied. */
  laidOut: boolean;
  /** The pane showing it, if any. */
  pane: PaneView | null;
}

export interface PaneEvents {
  /** Clicked or typed into: becomes the pane the sidebar opens things in. */
  /**
   * The pane was clicked. `giveKeyboard` is set when the click wasn't in a
   * terminal or a button (the title bar, a floating pane's resize corner),
   * which doesn't move keyboard focus on its own.
   */
  onFocus: (p: PaneView, giveKeyboard: boolean) => void;
  onClose: (p: PaneView) => void;
  onSplit: (p: PaneView, dir: SplitDir) => void;
  /** Float a tiled pane, or put a floating one back in the tiles. */
  onToggleFloat: (p: PaneView) => void;
  /** Open the pane's folder in Finder. */
  onReveal: (p: PaneView) => void;
  /** Open the pane's folder in VS Code. */
  onVSCode: (p: PaneView) => void;
  /** Get Info on the pane's folder (or the host, for a remote pane). */
  onInfo: (p: PaneView, button: HTMLElement) => void;
  /** Click on the sticky note in the title bar. */
  onNote: (p: PaneView, button: HTMLElement) => void;
}

export type SplitDir = "right" | "down";

/** Hidden holder for the terminals of workspaces not on screen. */
export const parking = (() => {
  const el = document.createElement("div");
  el.id = "parking";
  el.hidden = true;
  document.body.append(el);
  return el;
})();

const ICONS = {
  note: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.75h10v6.5l-3.75 4H3z"/><path d="M9.25 13.25v-4H13"/></svg>',
  finder: '<svg viewBox="0 0 16 16"><path d="M1.75 4.25a1 1 0 0 1 1-1h3.4l1.5 1.5h5.6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z"/></svg>',
  code: '<svg viewBox="0 0 16 16"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"/></svg>',
  info: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M8 7.25v4M8 4.9v.1"/></svg>',
  right: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M8 2.5v11"/></svg>',
  down: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M2 8h12"/></svg>',
  float: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="11" rx="2"/><rect x="7" y="7" width="5" height="4" rx="1"/></svg>',
  close: '<svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>',
};

/**
 * One pane: a title bar (what's running, where, and its heartbeat line along
 * the bottom edge) over the workspace's main terminal and its drawers.
 * Panes sit in the tiles (side by side or stacked) or float above them.
 */
export class PaneView {
  readonly el = document.createElement("section");
  readonly header = document.createElement("header");
  readonly line = document.createElement("div");
  readonly body = document.createElement("div");
  readonly mainEl = document.createElement("div");
  readonly drawerEls: Record<Side, HTMLElement> = {
    bottom: document.createElement("div"),
    right: document.createElement("div"),
  };
  private nameEl = document.createElement("span");
  private detailEl = document.createElement("span");
  private noteEl = document.createElement("button");
  ws: Workspace | null = null;
  floating = false;

  constructor(events: PaneEvents) {
    this.el.className = "pane-view";
    this.header.className = "pane-head";
    this.nameEl.className = "pane-name";
    this.detailEl.className = "pane-detail";
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    const buttons = document.createElement("span");
    buttons.className = "pane-buttons";
    const button = (cls: string, title: string, svg: string, act: (b: HTMLButtonElement) => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `pane-btn ${cls}`;
      b.title = title;
      b.setAttribute("aria-label", title);
      b.innerHTML = svg;
      b.addEventListener("mousedown", (e) => e.stopPropagation()); // not a drag
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        act(b);
      });
      buttons.append(b);
    };
    button("finder", `Open this folder in ${FILE_MANAGER}`, ICONS.finder, () => events.onReveal(this));
    button("vscode", "Open this folder in VS Code", ICONS.code, () => events.onVSCode(this));
    button("info", INFO_LABEL, ICONS.info, (b) => events.onInfo(this, b));
    button("split-right", `Split right${hint("split-right")}`, ICONS.right, () => events.onSplit(this, "right"));
    button("split-down", `Split down${hint("split-down")}`, ICONS.down, () => events.onSplit(this, "down"));
    button("float", "Float / dock this pane", ICONS.float, () => events.onToggleFloat(this));
    button("close", "Close pane (the session keeps running)", ICONS.close, () => events.onClose(this));
    // The workspace's sticky note: click to read or edit it.
    this.noteEl.type = "button";
    this.noteEl.className = "pane-note";
    this.noteEl.hidden = true;
    this.noteEl.innerHTML = `${ICONS.note}<span class="pane-note-text"></span>`;
    this.noteEl.addEventListener("mousedown", (e) => e.stopPropagation()); // not a drag
    this.noteEl.addEventListener("click", (e) => {
      e.stopPropagation();
      events.onNote(this, this.noteEl);
    });
    this.header.append(this.nameEl, this.detailEl, this.noteEl, spacer, buttons);
    this.line.className = "beat-line";
    this.header.append(this.line);

    this.body.className = "pane-body";
    this.mainEl.className = "pane-main";
    for (const side of SIDES) {
      const d = this.drawerEls[side];
      d.className = `pane-drawer ${side}`;
      d.hidden = true;
      const line = document.createElement("div");
      line.className = "beat-line";
      d.append(line);
    }
    this.body.append(this.mainEl, this.drawerEls.right, this.drawerEls.bottom);
    this.el.append(this.header, this.body);
    // Without giving it the keyboard, dragging a floating pane by its title bar
    // or corner made it look focused while typing still went to the terminal
    // clicked before, maybe on another host.
    this.el.addEventListener(
      "mousedown",
      (e) => {
        const t = e.target instanceof Element ? e.target : null;
        const own = !!t?.closest(".term, button, .pane-note");
        events.onFocus(this, !own && !this.el.contains(document.activeElement));
      },
      true,
    );
  }

  /** Show a workspace here, sending the one that was here to the background. */
  attach(ws: Workspace): void {
    if (this.ws === ws) return this.layout();
    this.detach();
    if (ws.pane) ws.pane.detach();
    this.ws = ws;
    ws.pane = this;
    this.mainEl.append(ws.main.el);
    ws.main.show(false);
    this.layout();
  }

  /** Send this pane's workspace to the background (it keeps running). */
  detach(): void {
    const ws = this.ws;
    if (!ws) return;
    for (const s of [ws.main, ...Object.values(ws.drawers)]) {
      if (!s) continue;
      s.hide();
      parking.append(s.el);
    }
    ws.pane = null;
    this.ws = null;
    this.setTitle("", "");
  }

  /** Show the drawers this workspace has open. */
  layout(): void {
    const ws = this.ws;
    for (const side of SIDES) {
      const d = ws?.drawers[side];
      const on = !!(ws?.open[side] && d);
      this.drawerEls[side].hidden = !on;
      this.body.classList.toggle(`with-${side}`, on);
      if (d && on) {
        if (d.el.parentElement !== this.drawerEls[side]) this.drawerEls[side].append(d.el);
        d.show(false);
      } else if (d) {
        d.hide();
      }
    }
    requestAnimationFrame(() => this.refit());
  }

  refit(): void {
    if (!this.ws) return;
    for (const s of [this.ws.main, ...Object.values(this.ws.drawers)]) s?.refit();
  }

  /** The heartbeat line for one of this pane's sessions. */
  lineFor(s: Session): HTMLElement | null {
    if (s === this.ws?.main) return this.line;
    for (const side of SIDES) if (this.ws?.drawers[side] === s) return this.drawerEls[side].querySelector(".beat-line");
    return null;
  }

  setTitle(name: string, detail: string): void {
    if (this.nameEl.textContent !== name) this.nameEl.textContent = name;
    if (this.detailEl.textContent !== detail) this.detailEl.textContent = detail;
  }

  /** Show the workspace's sticky note in the title bar ("" hides it). */
  setNote(summary: string, full: string, color = ""): void {
    this.noteEl.hidden = !full;
    if (color) this.noteEl.style.setProperty("--note-base", color);
    else this.noteEl.style.removeProperty("--note-base");
    const text = this.noteEl.querySelector(".pane-note-text")!;
    if (text.textContent !== summary) text.textContent = summary;
    this.noteEl.title = full;
    this.noteEl.setAttribute("aria-label", full ? `Note: ${full}` : "Note");
  }

  /** Tooltips for the split buttons, with their current shortcuts. */
  setHints(right: string, down: string): void {
    for (const [cls, title] of [
      ["split-right", `Split right${right}`],
      ["split-down", `Split down${down}`],
    ]) {
      const b = this.header.querySelector<HTMLElement>(`.pane-btn.${cls}`);
      if (b) b.title = title;
    }
  }

  setFocused(on: boolean): void {
    this.el.classList.toggle("focused", on);
  }
}

/** The tiles as saved between launches: each pane by its workspace's key. */
export type SavedTile =
  | { ws: string | null }
  | { dir: "row" | "column"; ratio: number; a: SavedTile; b: SavedTile };

type Node =
  | { kind: "leaf"; pane: PaneView }
  | { kind: "split"; dir: "row" | "column"; a: Node; b: Node; ratio: number };

/**
 * The tiled panes: a binary tree of splits. Each split is side by side (row)
 * or stacked (column) with a divider you can drag.
 */
export class Tiles {
  private root: Node;

  constructor(
    private host: HTMLElement,
    first: PaneView,
  ) {
    this.root = { kind: "leaf", pane: first };
    this.render();
  }

  panes(): PaneView[] {
    const out: PaneView[] = [];
    const walk = (n: Node): void => {
      if (n.kind === "leaf") out.push(n.pane);
      else {
        walk(n.a);
        walk(n.b);
      }
    };
    walk(this.root);
    return out;
  }

  /** The tree with each pane as its workspace's key, for saving. */
  save(): SavedTile {
    const walk = (n: Node): SavedTile =>
      n.kind === "leaf" ? { ws: n.pane.ws?.key ?? null } : { dir: n.dir, ratio: n.ratio, a: walk(n.a), b: walk(n.b) };
    return walk(this.root);
  }

  /** Put `added` beside `target`: to its right or below it. */
  split(target: PaneView, added: PaneView, dir: SplitDir, ratio = 0.5): void {
    const replace = (n: Node): Node => {
      if (n.kind === "leaf") {
        if (n.pane !== target) return n;
        return { kind: "split", dir: dir === "right" ? "row" : "column", a: n, b: { kind: "leaf", pane: added }, ratio };
      }
      return { ...n, a: replace(n.a), b: replace(n.b) };
    };
    this.root = replace(this.root);
    this.render();
  }

  /** Take a pane out; its neighbor grows into the space. False for the last one. */
  remove(pane: PaneView): boolean {
    if (this.root.kind === "leaf") return false;
    const without = (n: Node): Node | null => {
      if (n.kind === "leaf") return n.pane === pane ? null : n;
      const a = without(n.a);
      const b = without(n.b);
      if (!a) return b;
      if (!b) return a;
      return { ...n, a, b };
    };
    const next = without(this.root);
    if (!next) return false;
    this.root = next;
    pane.el.remove();
    this.render();
    return true;
  }

  render(): void {
    const build = (n: Node): HTMLElement => {
      if (n.kind === "leaf") return n.pane.el;
      const box = document.createElement("div");
      box.className = `split ${n.dir}`;
      const a = document.createElement("div");
      const b = document.createElement("div");
      a.className = b.className = "tile";
      const size = () => {
        a.style.flex = `${n.ratio} 1 0`;
        b.style.flex = `${1 - n.ratio} 1 0`;
      };
      size();
      a.append(build(n.a));
      b.append(build(n.b));
      const divider = document.createElement("div");
      divider.className = "divider";
      divider.title = "Drag to resize · Double-click to equalize";
      // Back to half and half. Only this split: splits inside it keep theirs.
      divider.addEventListener("dblclick", (e) => {
        e.preventDefault();
        n.ratio = 0.5;
        size();
      });
      divider.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const rect = box.getBoundingClientRect();
        const move = (m: MouseEvent) => {
          const r = n.dir === "row" ? (m.clientX - rect.left) / rect.width : (m.clientY - rect.top) / rect.height;
          n.ratio = splitRatio(r, n.dir === "row" ? rect.width : rect.height, n.dir === "row" ? MIN_PANE_W : MIN_PANE_H);
          size();
        };
        const up = () => {
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
          document.body.classList.remove("resizing");
        };
        document.body.classList.add("resizing");
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      });
      box.append(a, divider, b);
      return box;
    };
    this.host.replaceChildren(build(this.root));
    this.host.classList.toggle("single", this.root.kind === "leaf");
    // Panes along the top edge act as the window's title bar. The top-left
    // one makes room for the window buttons while the sidebar is collapsed.
    requestAnimationFrame(() => {
      const { top, left } = this.host.getBoundingClientRect();
      for (const p of this.panes()) {
        const r = p.el.getBoundingClientRect();
        const atTop = Math.abs(r.top - top) < 2;
        p.el.classList.toggle("top-left", atTop && Math.abs(r.left - left) < 2);
        for (const el of [p.header, ...p.header.querySelectorAll("span:not(.pane-buttons)")]) {
          el.toggleAttribute("data-tauri-drag-region", atTop);
        }
      }
    });
  }
}

/** Move and shrink a floating pane back inside `layer` if it doesn't fit. */
export function keepInside(p: PaneView, layer: HTMLElement): void {
  const w = layer.clientWidth;
  const h = layer.clientHeight;
  if (!p.floating || !w || !h) return;
  const box = { left: p.el.offsetLeft, top: p.el.offsetTop, width: p.el.offsetWidth, height: p.el.offsetHeight };
  const fit = insideBox(box, w, h);
  if (fit.left === box.left && fit.top === box.top && fit.width === box.width && fit.height === box.height) return;
  // offset sizes include the border, CSS width and height may not.
  const cs = getComputedStyle(p.el);
  Object.assign(p.el.style, { left: `${fit.left}px`, top: `${fit.top}px` });
  if (fit.width !== box.width) p.el.style.width = `${fit.width - (box.width - parseFloat(cs.width))}px`;
  if (fit.height !== box.height) p.el.style.height = `${fit.height - (box.height - parseFloat(cs.height))}px`;
}

/** Let a floating pane be moved by its title bar and resized from its corner. */
export function makeFloating(p: PaneView, layer: HTMLElement, index: number): void {
  p.floating = true;
  p.el.classList.add("floating");
  for (const el of [p.header, ...p.header.querySelectorAll("span")]) el.removeAttribute("data-tauri-drag-region");
  const box = layer.getBoundingClientRect();
  const w = Math.round(box.width * 0.55);
  const h = Math.round(box.height * 0.55);
  const off = 28 * (index % 6);
  Object.assign(p.el.style, {
    left: `${Math.round((box.width - w) / 2) + off}px`,
    top: `${Math.round((box.height - h) / 3) + off}px`,
    width: `${w}px`,
    height: `${h}px`,
  });
  if (!p.el.querySelector(".resize-grip")) {
    const grip = document.createElement("div");
    grip.className = "resize-grip";
    p.el.append(grip);
    drag(grip, (dx, dy, start) => {
      // Up to the edge of the workspace, not past it (keepInside only runs
      // when the window changes size).
      const size = gripSize(start, dx, dy, layer.clientWidth, layer.clientHeight);
      // `start` and `size` include the border; CSS width and height don't.
      const cs = getComputedStyle(p.el);
      p.el.style.width = `${size.width - (p.el.offsetWidth - parseFloat(cs.width))}px`;
      p.el.style.height = `${size.height - (p.el.offsetHeight - parseFloat(cs.height))}px`;
    });
    drag(p.header, (dx, dy, start) => {
      if (!p.floating) return;
      const lim = layer.getBoundingClientRect();
      p.el.style.left = `${Math.min(lim.width - 80, Math.max(-start.width + 80, start.left + dx))}px`;
      p.el.style.top = `${Math.min(lim.height - 30, Math.max(0, start.top + dy))}px`;
    });
  }
  layer.append(p.el);
}

/** Back into the tiles: drop the floating position. */
export function unfloat(p: PaneView): void {
  p.floating = false;
  p.el.classList.remove("floating");
  p.el.removeAttribute("style");
}

function drag(
  handle: HTMLElement,
  onMove: (dx: number, dy: number, start: { left: number; top: number; width: number; height: number }) => void,
): void {
  handle.addEventListener("mousedown", (e) => {
    const pane = handle.closest<HTMLElement>(".pane-view");
    if (!pane?.classList.contains("floating") || e.button !== 0) return;
    e.preventDefault();
    const start = {
      left: pane.offsetLeft,
      top: pane.offsetTop,
      width: pane.offsetWidth,
      height: pane.offsetHeight,
    };
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (m: MouseEvent) => onMove(m.clientX - x0, m.clientY - y0, start);
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
}
