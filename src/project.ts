// Project tasks for ⌘K and tool versions for pane titles, inspired by mise
// (https://mise.jdx.dev, MIT). The backend (src-tauri/src/project.rs) finds
// the project's root and hands over its task files and mise's answers as
// text; this file turns them into something to show and run. Kept free of
// DOM and Tauri calls so it can be tested on its own.

/** What the backend sends for a folder (project.rs `Project`). */
export interface ProjectFiles {
  /** The project's folder; "" when the pane isn't in a project. */
  root: string;
  /** `mise tasks ls --json` (missing if mise isn't installed or the config isn't trusted). */
  miseTasks?: string | null;
  miseToml?: string | null;
  justfile?: string | null;
  makefile?: string | null;
  packageJson?: string | null;
  /** npm, pnpm, yarn or bun. */
  packageRunner?: string | null;
}

export type Runner = "mise" | "just" | "make" | "npm" | "pnpm" | "yarn" | "bun";

/** One thing ⌘K can run. */
export interface Task {
  runner: Runner;
  name: string;
  description: string;
  /** The command line typed into the new pane. */
  command: string;
  /** The file it comes from, relative to the project ("mise.toml", "Makefile"). */
  file: string;
}

/** Quote a task name for the shell if it needs it ("test:unit" doesn't). */
export function shellQuote(s: string): string {
  if (/^[\w:.@/+=,-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'"'"'`)}'`;
}

const command = (runner: Runner, name: string): string => {
  const n = shellQuote(name);
  switch (runner) {
    case "mise":
      return `mise run ${n}`;
    case "just":
    case "make":
      return `${runner} ${n}`;
    default:
      return `${runner} run ${n}`;
  }
};

const task = (runner: Runner, name: string, description: string, file: string): Task => ({
  runner,
  name,
  description,
  command: command(runner, name),
  file,
});

/** Windows paths with forward slashes, so one comparison works everywhere. */
const slashes = (p: string) => p.replace(/\\/g, "/");

/** Tasks from `mise tasks ls --json` (mise already leaves hidden ones out). */
export function parseMiseTasks(json: string, root: string): Task[] {
  let list: unknown;
  try {
    list = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: Task[] = [];
  for (const t of list) {
    if (!t || typeof t.name !== "string" || t.hide) continue;
    const source = typeof t.source === "string" ? slashes(t.source) : "";
    const base = `${slashes(root)}/`;
    const file = source.startsWith(base) ? source.slice(base.length) : source ? "global mise config" : "mise.toml";
    out.push(task("mise", t.name, typeof t.description === "string" ? t.description : "", file));
  }
  return out;
}

/** Unquote a TOML key: build, "test:unit" or 'test:unit'. */
function tomlKey(k: string): string {
  k = k.trim();
  if ((k.startsWith('"') && k.endsWith('"')) || (k.startsWith("'") && k.endsWith("'"))) return k.slice(1, -1);
  return k;
}

/**
 * Task names from a mise.toml read as text, for when mise can't list them
 * (not installed, or the file isn't trusted yet). Reads `[tasks.name]`
 * tables and `name = ...` lines in a `[tasks]` table; skips hidden ones.
 */
export function parseMiseToml(text: string): Task[] {
  const out: Task[] = [];
  let section = "";
  let current: Task | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[([^[\]]+)\]$/.exec(line);
    if (header) {
      section = header[1].trim();
      current = null;
      const m = /^tasks\.(.+)$/.exec(section);
      if (m) {
        current = task("mise", tomlKey(m[1]), "", "mise.toml");
        out.push(current);
      }
      continue;
    }
    if (line.startsWith("[")) {
      section = "";
      current = null;
      continue;
    }
    const kv = /^("[^"]+"|'[^']+'|[\w:.-]+)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    if (section === "tasks") {
      out.push(task("mise", tomlKey(kv[1]), "", "mise.toml"));
    } else if (current && kv[1] === "description") {
      current.description = tomlKey(kv[2]);
    } else if (current && kv[1] === "hide" && kv[2].trim() === "true") {
      out.splice(out.indexOf(current), 1);
      current = null;
    }
  }
  return out;
}

/** Recipes in a justfile (private ones, starting with _, left out). */
export function parseJustfile(text: string): Task[] {
  const out: Task[] = [];
  let comment = "";
  let isPrivate = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^#/.test(line)) {
      comment = line.replace(/^#\s?/, "").trim();
      continue;
    }
    if (/^\[private\]/.test(line)) {
      isPrivate = true;
      continue;
    }
    if (/^\[/.test(line)) continue;
    const m = /^@?([A-Za-z_][\w-]*)(?:\s[^:]*)?:(?!=)/.exec(line);
    if (m && !/^(alias|set|export|import|mod)$/.test(m[1])) {
      if (!isPrivate && !m[1].startsWith("_")) out.push(task("just", m[1], comment, "justfile"));
    }
    if (line.trim() && !/^\s/.test(line)) {
      comment = "";
      isPrivate = false;
    }
  }
  return out;
}

/** Targets a person would run from a Makefile: plain names, no patterns, files or special targets. */
export function parseMakefile(text: string): Task[] {
  const out: Task[] = [];
  const seen = new Set<string>();
  let comment = "";
  for (const line of text.split(/\r?\n/)) {
    if (/^#/.test(line)) {
      comment = line.replace(/^#+\s?/, "").trim();
      continue;
    }
    // "build: deps ## Build it" (a common self-documenting style), "test:".
    const m = /^([A-Za-z0-9][\w-]*(?:\s+[A-Za-z0-9][\w-]*)*)\s*:(?![:=])([^#]*)(?:##\s*(.*))?$/.exec(line);
    if (m) {
      for (const name of m[1].split(/\s+/)) {
        if (seen.has(name)) continue;
        seen.add(name);
        out.push(task("make", name, (m[3] ?? comment).trim(), "Makefile"));
      }
    }
    if (line.trim() && !/^\t/.test(line)) comment = "";
  }
  return out;
}

/** Scripts in package.json, run with the project's package manager. */
export function parsePackageScripts(json: string, runner = "npm"): Task[] {
  let pkg: unknown;
  try {
    pkg = JSON.parse(json);
  } catch {
    return [];
  }
  const scripts = (pkg as { scripts?: unknown })?.scripts;
  if (!scripts || typeof scripts !== "object") return [];
  const r = (["npm", "pnpm", "yarn", "bun"].includes(runner) ? runner : "npm") as Runner;
  return Object.entries(scripts as Record<string, unknown>)
    .filter(([, v]) => typeof v === "string")
    .map(([name, v]) => task(r, name, v as string, "package.json"));
}

/** Everything a project offers, mise first, then just, make and package scripts. */
export function projectTasks(p: ProjectFiles): Task[] {
  if (!p.root) return [];
  const mise = p.miseTasks ? parseMiseTasks(p.miseTasks, p.root) : [];
  return [
    ...(mise.length || !p.miseToml ? mise : parseMiseToml(p.miseToml)),
    ...(p.justfile ? parseJustfile(p.justfile) : []),
    ...(p.makefile ? parseMakefile(p.makefile) : []),
    ...(p.packageJson ? parsePackageScripts(p.packageJson, p.packageRunner ?? "npm") : []),
  ];
}

/** Shorten a version for a title bar: "22.24.0" → "22.24". */
function shortVersion(v: string): string {
  const m = /^(\d+)\.(\d+)/.exec(v);
  return m ? `${m[1]}.${m[2]}` : v;
}

/**
 * The project's tools for a pane's title, from `mise ls --current --json`:
 * "node 22.24 · python 3.12". Tools from the global config (~/.config/mise,
 * ~/.tool-versions) are left out, since they'd show on every pane. One that
 * isn't installed yet shows what's asked for, with a "?".
 */
export function toolsLine(json: string, home: string): string {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return "";
  }
  if (!data || typeof data !== "object") return "";
  const h = slashes(home);
  const global = (p: string) => {
    const path = slashes(p);
    return !!h && (path.startsWith(`${h}/.config/`) || path === `${h}/.tool-versions` || path === `${h}/.mise.toml`);
  };
  const parts: string[] = [];
  for (const [tool, list] of Object.entries(data as Record<string, unknown>)) {
    if (!Array.isArray(list) || !list.length) continue;
    const v = list[0] as { version?: string; requested_version?: string; installed?: boolean; source?: { path?: string } };
    if (v.source?.path && global(v.source.path)) continue;
    const name = tool.replace(/^.*[:/]/, ""); // "aqua:cli/cli" → "cli"
    const version = v.installed === false ? `${v.requested_version ?? v.version ?? ""}?` : shortVersion(v.version ?? "");
    parts.push(version ? `${name} ${version}` : name);
  }
  return parts.join(" · ");
}
