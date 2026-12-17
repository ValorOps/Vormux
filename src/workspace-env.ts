/**
 * Environment variables per workspace, like mise's [env] or a direnv .envrc:
 * set on every new local shell the workspace opens (its main session, drawers
 * and tool floats). Written as .env-style lines, `NAME=value`, one per line.
 *
 * Values may use $NAME or ${NAME} (from your environment, or a line above)
 * and a leading ~; the app expands them when the shell starts. Single quotes
 * keep a value exactly as written.
 */

/** localStorage key: workspace key -> the text you typed. */
export const WORKSPACE_ENV_KEY = "vormux.workspaceEnv";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ParsedEnv {
  /** In order. A `$` the app should keep as-is is written `$$`. */
  vars: [string, string][];
  /** One per line that couldn't be read, with its line number. */
  errors: string[];
}

/** Read .env-style text: blank lines and # comments are skipped, `export ` is allowed. */
export function parseEnv(text: string): ParsedEnv {
  const vars: [string, string][] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const body = line.replace(/^export\s+/, "");
    const eq = body.indexOf("=");
    const name = (eq < 0 ? body : body.slice(0, eq)).trim();
    if (eq < 0) {
      errors.push(`Line ${i + 1}: write it as NAME=value`);
      return;
    }
    if (!NAME.test(name)) {
      errors.push(`Line ${i + 1}: "${name}" isn't a variable name (letters, digits and _, not starting with a digit)`);
      return;
    }
    let value = body.slice(eq + 1).trim();
    if (value.length >= 2 && value[0] === "'" && value.endsWith("'")) {
      value = value.slice(1, -1).replace(/\$/g, "$$$$");
    } else if (value.length >= 2 && value[0] === '"' && value.endsWith('"')) {
      value = value.slice(1, -1);
    } else {
      // An unquoted value ends at a comment, as in a shell.
      value = value.replace(/\s+#.*$/, "");
    }
    if (value.includes("\0")) {
      errors.push(`Line ${i + 1}: values can't contain a NUL character`);
      return;
    }
    vars.push([name, value]);
  });
  return { vars, errors };
}

function load(): Record<string, string> {
  try {
    const all = JSON.parse(localStorage.getItem(WORKSPACE_ENV_KEY) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

/** What you typed for a workspace ("" when nothing). */
export function envText(key: string): string {
  const t = load()[key];
  return typeof t === "string" ? t : "";
}

/** Save (or with "" forget) a workspace's variables. */
export function setEnvText(key: string, text: string): void {
  const all = load();
  if (text.trim()) all[key] = text;
  else delete all[key];
  localStorage.setItem(WORKSPACE_ENV_KEY, JSON.stringify(all));
}

/** The variables for new shells in a workspace; lines with mistakes are left out. */
export function envFor(key: string): [string, string][] {
  return parseEnv(envText(key)).vars;
}

/** How many variables a workspace sets. */
export function envCount(key: string): number {
  return envFor(key).length;
}
