// Rack view (RKTTY-51): every open session as a live tile on a board you can
// pan and zoom, each with its heartbeat glow. The tiles hold the real
// terminals, so you can type in them; where each tile sits, its size and the
// zoom are remembered.

import { type BeatReading, paintLine } from "./heartbeat";
import { clamp, fitView, freeSlot, MAX_ZOOM, MIN_H, MIN_W, MIN_ZOOM, type Rect, snap, unzoom, type View, zoomAt } from "./rack-layout";

interface Saved {
  open: boolean;
  view: View | null;
  tiles: Record<string, Rect>;
}

const KEY = "vormux.rack";

function loadSaved(): Saved {
  const empty: Saved = { open: false, view: null, tiles: {} };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    if (!s || typeof s !== "object") return empty;
    const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
    const tiles: Record<string, Rect> = {};
    for (const [k, r] of Object.entries(s.tiles ?? {})) {
      if (r && num(r.x) && num(r.y) && num(r.w) && num(r.h)) tiles[k] = { x: r.x, y: r.y, w: Math.max(MIN_W, r.w), h: Math.max(MIN_H, r.h) };
    }
    const v = s.view;
    const view = v && num(v.x) && num(v.y) && num(v.z) ? { x: v.x, y: v.y, z: clamp(v.z, MIN_ZOOM, MAX_ZOOM) } : null;
    return { open: !!s.open, view, tiles };
  } catch {
    return empty;
  }
}

export interface RackEvents {
  /**
   * A tile was clicked: it becomes the current session. `giveKeyboard` is set
   * when the click wasn't in the terminal itself (the title bar or the resize
   * corner), which doesn't move keyboard focus on its own.
   */
  onFocus: (key: string, giveKeyboard: boolean) => void;
  /** Double-click on a tile's title: show that session in the panes. */
  onOpen: (key: string) => void;
  /** The Done button. */
  onDone: () => void;
  /** A tile changed size: its terminal needs refitting. */
  onResize: (key: string) => void;
}

interface Tile {
  el: HTMLElement;
  name: HTMLElement;
  detail: HTMLElement;
  line: HTMLElement;
  body: HTMLElement;
  rect: Rect;
}

export class Rack {
  private board = document.createElement("div");
  private empty = document.createElement("p");
  private zoomLabel = document.createElement("button");
  private tiles = new Map<string, Tile>();
  private saved = loadSaved();
  private view: View = { x: 48, y: 48, z: 1 };
  private sizes = new ResizeObserver((entries) => {
    for (const e of entries) {
      const key = (e.target as HTMLElement).dataset.key;
      if (key) this.events.onResize(key);
    }
  });
  isOpen = false;
  private el: HTMLElement;
  private events: RackEvents;

  constructor(el: HTMLElement, events: RackEvents) {
    this.el = el;
    this.events = events;
    this.board.className = "rack-board";
    this.empty.className = "rack-empty";
    this.empty.textContent = "No sessions are open. Pick a workspace or a host in the sidebar and it appears here.";
    const bar = document.createElement("div");
    bar.className = "rack-bar";
    const button = (cls: string, text: string, title: string, act: () => void) => {
      const b = cls === "zoom" ? this.zoomLabel : document.createElement("button");
      b.type = "button";
      b.className = `rack-btn ${cls}`;
      b.textContent = text;
      b.title = title;
      b.setAttribute("aria-label", title);
      b.addEventListener("click", act);
      bar.append(b);
    };
    button("out", "−", "Zoom out", () => this.zoomBy(1 / 1.25));
    button("zoom", "100%", "Zoom to 100%", () => this.zoomBy(1 / this.view.z));
    button("in", "+", "Zoom in", () => this.zoomBy(1.25));
    button("fit", "Fit All", "Zoom so every session is in view", () => this.fit());
    button("done", "Back to Panes", "Leave the rack view", () => this.events.onDone());
    // A strip along the top drags the window, like the panes' title bars.
    const top = document.createElement("div");
    top.className = "rack-top";
    top.setAttribute("data-tauri-drag-region", "");
    top.textContent = "Rack View";
    this.el.append(this.board, this.empty, top, bar);

    // Pinch or ⌘-scroll zooms; scrolling outside a terminal pans. In the
    // capture phase, so a zoom over a terminal never reaches xterm.js: in a
    // full-screen program it would turn into arrow keys or mouse reports.
    // Plain scrolling over a terminal is left to the terminal.
    this.el.addEventListener(
      "wheel",
      (e) => {
        const inTerminal = e.target instanceof Element && !!e.target.closest(".rack-body");
        if (e.ctrlKey || e.metaKey) {
          const box = this.el.getBoundingClientRect();
          this.setView(zoomAt(this.view, Math.exp(-e.deltaY * 0.01), e.clientX - box.left, e.clientY - box.top));
          e.stopPropagation();
        } else if (!inTerminal) {
          this.setView({ ...this.view, x: this.view.x - e.deltaX, y: this.view.y - e.deltaY });
        } else {
          return;
        }
        e.preventDefault();
      },
      { passive: false, capture: true },
    );
    this.unzoomPointer();
    // Dragging the background pans.
    this.el.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || (e.target !== this.el && e.target !== this.board)) return;
      const from = { ...this.view };
      this.drag(e, "grabbing", (dx, dy) => this.setView({ ...from, x: from.x + dx, y: from.y + dy }));
    });
  }

  /** Follow the mouse until the button is released. */
  private drag(e: MouseEvent, cursor: string, move: (dx: number, dy: number) => void, done?: () => void): void {
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    document.body.style.cursor = cursor;
    this.el.classList.add("dragging");
    const onMove = (m: MouseEvent) => move(m.clientX - x0, m.clientY - y0);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      this.el.classList.remove("dragging");
      done?.();
      this.save();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  /**
   * The board is zoomed with CSS scale(), but xterm.js works out which cell
   * the mouse is over from unscaled cell sizes, so at any zoom but 100% clicks,
   * selections and mouse reports landed on the wrong cell. Before xterm.js
   * sees a mouse event over a tile's terminal (or during a drag that started
   * in one), its clientX/clientY are moved to where the point would be at 100%.
   */
  private unzoomPointer(): void {
    let dragging: Element | null = null;
    const fix = (e: MouseEvent) => {
      // Not while a tile is being moved (its drag reads the real position), nor
      // for a zoom gesture, which the rack handles itself.
      if (!this.isOpen || this.view.z === 1 || this.el.classList.contains("dragging")) return;
      if (e instanceof WheelEvent && (e.ctrlKey || e.metaKey)) return;
      const over = e.target instanceof Element ? e.target.closest(".rack-body .xterm") : null;
      const xt = over ?? dragging;
      if (e.type === "mousedown") dragging = over;
      const screen = xt?.querySelector(".xterm-screen");
      if (!screen) return;
      const r = screen.getBoundingClientRect();
      const z = this.view.z;
      const x = unzoom(e.clientX, r.left, z);
      const y = unzoom(e.clientY, r.top, z);
      Object.defineProperty(e, "clientX", { value: x });
      Object.defineProperty(e, "clientY", { value: y });
    };
    for (const type of ["mousedown", "mousemove", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "wheel"]) {
      window.addEventListener(type, fix as EventListener, true);
    }
    window.addEventListener("mouseup", () => (dragging = null));
  }

  /** Whether the rack was open when the app last closed. */
  get wasOpen(): boolean {
    return this.saved.open;
  }

  show(): void {
    this.isOpen = true;
    this.el.hidden = false;
    document.body.classList.add("rack-open");
    this.paintEmpty();
  }

  /** Go back to the saved view, or fit everything the first time. */
  restoreView(): void {
    if (this.saved.view) this.setView(this.saved.view, false);
    else this.fit();
  }

  hide(): void {
    this.isOpen = false;
    this.save();
    for (const key of [...this.tiles.keys()]) this.remove(key);
    this.el.hidden = true;
    document.body.classList.remove("rack-open");
  }

  has(key: string): boolean {
    return this.tiles.has(key);
  }

  /** Add a tile holding a session's terminal (`term`), where it was last time. */
  add(key: string, term: HTMLElement): void {
    if (this.tiles.has(key)) return;
    const rect = this.saved.tiles[key] ?? freeSlot([...this.tiles.values()].map((t) => t.rect));
    const el = document.createElement("section");
    el.className = "rack-tile";
    el.dataset.key = key;
    const head = document.createElement("header");
    head.className = "rack-head";
    head.title = "Drag to move. Double-click to show this session in the panes.";
    const name = document.createElement("span");
    name.className = "pane-name";
    const detail = document.createElement("span");
    detail.className = "pane-detail";
    const line = document.createElement("div");
    line.className = "beat-line";
    head.append(name, detail, line);
    const body = document.createElement("div");
    body.className = "rack-body";
    body.dataset.key = key;
    const grip = document.createElement("div");
    grip.className = "rack-grip";
    grip.title = "Drag to resize";
    el.append(head, body, grip);
    const tile: Tile = { el, name, detail, line, body, rect: { ...rect } };
    this.tiles.set(key, tile);
    this.place(tile);
    this.board.append(el);
    body.append(term);
    this.sizes.observe(body);

    // A click in the terminal moves keyboard focus there by itself. The title
    // bar and the resize corner start a drag, which keeps focus where it was,
    // so without this the tile looked focused while typing still went to the
    // terminal clicked before, maybe on another host.
    el.addEventListener(
      "mousedown",
      (e) => {
        const inTerminal = e.target instanceof Element && !!e.target.closest(".rack-body");
        this.events.onFocus(key, !inTerminal && !el.contains(document.activeElement));
      },
      true,
    );
    head.addEventListener("dblclick", () => this.events.onOpen(key));
    head.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const from = { ...tile.rect };
      this.drag(
        e,
        "grabbing",
        (dx, dy) => {
          tile.rect.x = from.x + dx / this.view.z;
          tile.rect.y = from.y + dy / this.view.z;
          this.place(tile);
        },
        () => this.settle(tile),
      );
    });
    grip.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const from = { ...tile.rect };
      this.drag(
        e,
        "nwse-resize",
        (dx, dy) => {
          tile.rect.w = Math.max(MIN_W, from.w + dx / this.view.z);
          tile.rect.h = Math.max(MIN_H, from.h + dy / this.view.z);
          this.place(tile);
        },
        () => this.settle(tile),
      );
    });
    this.paintEmpty();
  }

  /** Snap a moved or resized tile to the grid. */
  private settle(t: Tile): void {
    t.rect = { x: snap(t.rect.x), y: snap(t.rect.y), w: Math.max(MIN_W, snap(t.rect.w)), h: Math.max(MIN_H, snap(t.rect.h)) };
    this.place(t);
  }

  private place(t: Tile): void {
    Object.assign(t.el.style, { left: `${t.rect.x}px`, top: `${t.rect.y}px`, width: `${t.rect.w}px`, height: `${t.rect.h}px` });
  }

  /** Take a tile off the board (its terminal must already be elsewhere, or goes with it). */
  remove(key: string): void {
    const t = this.tiles.get(key);
    if (!t) return;
    this.sizes.unobserve(t.body);
    t.el.remove();
    this.tiles.delete(key);
    this.paintEmpty();
  }

  /** Forget where a closed session's tile was. */
  forget(key: string): void {
    this.remove(key);
    delete this.saved.tiles[key];
    this.save();
  }

  setTitle(key: string, name: string, detail: string): void {
    const t = this.tiles.get(key);
    if (!t) return;
    t.name.textContent = name;
    t.detail.textContent = detail;
  }

  /** The tile's glow and the line under its title follow the heartbeat. */
  setBeat(key: string, r: BeatReading | null): void {
    const t = this.tiles.get(key);
    if (!t) return;
    for (const c of [...t.el.classList]) if (c.startsWith("beat-")) t.el.classList.remove(c);
    t.el.classList.toggle("open", !!r);
    if (r) t.el.classList.add(`beat-${r.state}`);
    paintLine(t.line, r);
  }

  setFocused(key: string | null): void {
    for (const [k, t] of this.tiles) t.el.classList.toggle("focused", k === key);
  }

  /** Bring a tile into view if part of it is off screen. */
  reveal(key: string): void {
    const t = this.tiles.get(key);
    if (!t) return;
    const { x, y, z } = this.view;
    const left = t.rect.x * z + x;
    const top = t.rect.y * z + y;
    const vw = this.el.clientWidth;
    const vh = this.el.clientHeight;
    if (left >= 0 && top >= 0 && left + t.rect.w * z <= vw && top + t.rect.h * z <= vh) return;
    this.setView({ x: (vw - t.rect.w * z) / 2 - t.rect.x * z, y: (vh - t.rect.h * z) / 2 - t.rect.y * z, z });
  }

  fit(): void {
    this.setView(fitView([...this.tiles.values()].map((t) => t.rect), this.el.clientWidth, this.el.clientHeight));
  }

  private zoomBy(factor: number): void {
    this.setView(zoomAt(this.view, factor, this.el.clientWidth / 2, this.el.clientHeight / 2));
  }

  private setView(v: View, save = true): void {
    this.view = v;
    this.board.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`;
    this.zoomLabel.textContent = `${Math.round(v.z * 100)}%`;
    this.el.style.setProperty("--rack-zoom", String(v.z));
    if (save) this.save();
  }

  private paintEmpty(): void {
    this.empty.hidden = this.tiles.size > 0;
  }

  private save(): void {
    for (const [k, t] of this.tiles) this.saved.tiles[k] = { ...t.rect };
    this.saved.open = this.isOpen;
    this.saved.view = { ...this.view };
    localStorage.setItem(KEY, JSON.stringify(this.saved));
  }
}
