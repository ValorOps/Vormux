// The command palette (⌘K): type a few letters to jump to a host or
// workspace, switch theme, or run any action, without the mouse.

export interface Command {
  /** Shown on the left: "Hosts", "Themes"... */
  group: string;
  title: string;
  /** Extra text that also matches (an address, a folder, a note). */
  detail?: string;
  /** The shortcut, shown on the right. */
  keys?: string;
  /** A short tag after the title, like a command's exit status; `bad` shows it in red. */
  badge?: { text: string; bad?: boolean };
  run: () => void;
  /** What ⌥↩ does instead, if anything. */
  alt?: () => void;
}

/**
 * How well one word of a query matches `text`. Its letters must appear in
 * order and close together, so "db1" finds "db-01" and "splt" finds
 * "split", but letters scattered over a whole title don't count. Higher is
 * better; -1 = no match.
 */
function wordScore(word: string, t: string): number {
  const at = t.indexOf(word);
  if (at >= 0) {
    // The word itself: best at the start of the text or of a word in it.
    const boundary = at === 0 || /[\s\-_./:@~]/.test(t[at - 1]);
    return 1000 + (at === 0 ? 300 : boundary ? 200 : 0);
  }
  if (word.length < 3) return -1;
  let best = -1;
  // Try each place the first letter appears; keep the tightest run.
  for (let start = t.indexOf(word[0]); start >= 0; start = t.indexOf(word[0], start + 1)) {
    let i = start;
    let ok = true;
    for (const ch of word.slice(1)) {
      i = t.indexOf(ch, i + 1);
      if (i < 0) {
        ok = false;
        break;
      }
    }
    if (!ok) break;
    const span = i - start + 1;
    if (span > word.length + 2) continue; // too spread out
    const boundary = start === 0 || /[\s\-_./:@~]/.test(t[start - 1]);
    best = Math.max(best, 500 - (span - word.length) * 50 + (boundary ? 100 : 0));
  }
  return best;
}

/**
 * How well `query` matches `text`: every word of the query must match (see
 * `wordScore`). Shorter texts win ties. -1 = no match.
 */
export function fuzzyScore(query: string, text: string): number {
  // "rose" finds "Rosé Pine": accents don't count.
  const plain = (x: string) => x.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const words = plain(query).split(/\s+/).filter(Boolean);
  const t = plain(text);
  let score = 0;
  for (const w of words) {
    const s = wordScore(w, t);
    if (s < 0) return -1;
    score += s;
  }
  return score * 100 - Math.min(99, t.length);
}

/** The commands matching a query, best first (all of them for ""). */
export function filterCommands(commands: Command[], query: string): Command[] {
  if (!query.trim()) return commands;
  return commands
    .map((c, i) => {
      const title = fuzzyScore(query, c.title);
      const more = fuzzyScore(query, `${c.group} ${c.title} ${c.detail ?? ""}`);
      // A match in the title beats one that needs the group or detail.
      return { c, i, score: title >= 0 ? title + 1000000 : more };
    })
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.c);
}

const DEFAULT_PLACEHOLDER = "Go to a host or workspace, switch theme, run a command…";

export class Palette {
  private el = document.createElement("div");
  private input = document.createElement("input");
  private list = document.createElement("ul");
  private shown: Command[] = [];
  private index = 0;
  private commands: Command[] = [];
  private onClose: () => void = () => {};

  constructor() {
    this.el.id = "palette";
    this.el.hidden = true;
    const card = document.createElement("div");
    card.className = "palette-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Command palette");
    this.input.type = "text";
    this.input.className = "palette-input";
    this.input.placeholder = DEFAULT_PLACEHOLDER;
    this.input.autocomplete = "off";
    this.input.spellcheck = false;
    this.input.setAttribute("autocapitalize", "off");
    this.input.setAttribute("role", "combobox");
    this.input.setAttribute("aria-expanded", "true");
    this.input.setAttribute("aria-controls", "palette-list");
    this.input.setAttribute("aria-label", "Command");
    this.list.id = "palette-list";
    this.list.className = "palette-list";
    this.list.setAttribute("role", "listbox");
    card.append(this.input, this.list);
    this.el.append(card);
    document.body.append(this.el);

    this.input.addEventListener("input", () => {
      this.index = 0;
      this.render();
    });
    this.el.addEventListener("mousedown", (e) => {
      if (e.target === this.el) this.close();
    });
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || (e.ctrlKey && e.code === "KeyN")) this.move(1);
      else if (e.key === "ArrowUp" || (e.ctrlKey && e.code === "KeyP")) this.move(-1);
      else if (e.key === "Enter") this.run(this.shown[this.index], e.altKey);
      else if (e.key === "Escape") this.close();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  /**
   * Open with these commands; `onClose` runs when it closes without a pick.
   * `placeholder` replaces the usual prompt (for a list of one kind of thing).
   */
  open(commands: Command[], onClose: () => void, placeholder = DEFAULT_PLACEHOLDER): void {
    this.commands = commands;
    this.input.placeholder = placeholder;
    this.onClose = onClose;
    this.input.value = "";
    this.index = 0;
    this.el.hidden = false;
    this.render();
    this.input.focus();
  }

  /** Swap in new commands while open (ones that arrived late, like a
   * project's tasks), keeping what's typed and the highlighted entry. */
  update(commands: Command[]): void {
    if (this.el.hidden) return;
    const active = this.shown[this.index];
    this.commands = commands;
    this.render();
    const keep = active ? this.shown.findIndex((c) => c.group === active.group && c.title === active.title) : -1;
    if (keep >= 0 && keep !== this.index) {
      this.index = keep;
      this.paintActive();
    }
  }

  close(): void {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.onClose();
  }

  private run(c: Command | undefined, alt = false): void {
    if (!c) return;
    if (alt && !c.alt) return;
    this.el.hidden = true;
    // Give the keyboard back first, so an action that focuses something keeps it.
    this.onClose();
    if (alt) c.alt!();
    else c.run();
  }

  private move(by: number): void {
    if (!this.shown.length) return;
    this.index = (this.index + by + this.shown.length) % this.shown.length;
    this.paintActive();
  }

  private render(): void {
    this.shown = filterCommands(this.commands, this.input.value);
    this.list.replaceChildren();
    if (!this.shown.length) {
      const li = document.createElement("li");
      li.className = "palette-empty";
      li.textContent = "Nothing matches. Try a host name, a theme or “split”.";
      this.list.append(li);
      this.input.removeAttribute("aria-activedescendant");
      return;
    }
    this.shown.forEach((c, i) => {
      const li = document.createElement("li");
      li.className = "palette-item";
      li.id = `palette-item-${i}`;
      li.setAttribute("role", "option");
      const group = document.createElement("span");
      group.className = "palette-group";
      group.textContent = c.group;
      const title = document.createElement("span");
      title.className = "palette-title";
      title.textContent = c.title;
      li.append(group, title);
      if (c.badge) {
        const b = document.createElement("span");
        b.className = `palette-badge${c.badge.bad ? " bad" : ""}`;
        b.textContent = c.badge.text;
        li.append(b);
      }
      if (c.detail) {
        const d = document.createElement("span");
        d.className = "palette-detail";
        d.textContent = c.detail;
        li.append(d);
      }
      li.append(Object.assign(document.createElement("span"), { className: "spacer" }));
      if (c.keys) {
        const k = document.createElement("kbd");
        k.textContent = c.keys;
        li.append(k);
      }
      li.addEventListener("mousemove", () => {
        if (this.index === i) return;
        this.index = i;
        this.paintActive();
      });
      li.addEventListener("click", () => this.run(c));
      this.list.append(li);
    });
    this.paintActive();
  }

  private paintActive(): void {
    [...this.list.children].forEach((li, i) => {
      li.classList.toggle("active", i === this.index);
      li.setAttribute("aria-selected", String(i === this.index));
    });
    this.input.setAttribute("aria-activedescendant", `palette-item-${this.index}`);
    this.list.children[this.index]?.scrollIntoView({ block: "nearest" });
  }
}
