// The sidebar's Agents section: AI coding agents you can open with one click.
// Kept free of DOM and Tauri imports so tests/agents.test.ts can run in Node.
//
// Vormux looks for the well-known agent commands on this computer (see
// agents_find in src-tauri/src/agents.rs) and lists the ones it finds, plus
// any you add yourself. Opening one starts a local shell and runs the agent
// in it, so it gets the same heartbeat, title and keep-alive as any session.
// Nothing is installed and nothing is sent anywhere.

export interface Agent {
  /** Stable id: the command for a known agent, a random one for your own. */
  id: string;
  name: string;
  /** Typed at the shell prompt, e.g. "claude" or "aider --model sonnet". */
  command: string;
  /** Added by you (editable, removable) rather than found on this computer. */
  custom?: boolean;
}

/**
 * Agents Vormux looks for, by the command each one installs. Commands that
 * are common words for other tools (Goose's `goose` is also a database
 * migration tool, Cursor's is now just `agent`) are left out: add those
 * with + instead.
 */
export const KNOWN_AGENTS: readonly Agent[] = [
  { id: "claude", name: "Claude Code", command: "claude" },
  { id: "codex", name: "Codex", command: "codex" },
  { id: "gemini", name: "Gemini CLI", command: "gemini" },
  { id: "agy", name: "Antigravity CLI", command: "agy" },
  { id: "copilot", name: "Copilot CLI", command: "copilot" },
  { id: "cursor-agent", name: "Cursor CLI", command: "cursor-agent" },
  { id: "hermes", name: "Hermes Agent", command: "hermes" },
  { id: "opencode", name: "opencode", command: "opencode" },
  { id: "aider", name: "Aider", command: "aider" },
  { id: "crush", name: "Crush", command: "crush" },
  { id: "amp", name: "Amp", command: "amp" },
  { id: "droid", name: "Droid", command: "droid" },
  { id: "qwen", name: "Qwen Code", command: "qwen" },
  { id: "kimi", name: "Kimi Code", command: "kimi" },
  { id: "kiro-cli", name: "Kiro CLI", command: "kiro-cli" },
  { id: "cline", name: "Cline CLI", command: "cline" },
  { id: "junie", name: "Junie CLI", command: "junie" },
  { id: "openhands", name: "OpenHands CLI", command: "openhands" },
  { id: "qodercli", name: "Qoder CLI", command: "qodercli" },
];

/** The sidebar key for an agent's session ("agent:claude"). */
export function agentKey(id: string): string {
  return `agent:${id}`;
}

export function isAgentKey(key: string): boolean {
  return key.startsWith("agent:");
}

/** What the user has changed: their own agents, and found ones they hid. */
export interface AgentPrefs {
  custom: Agent[];
  hidden: string[];
}

/** Read saved prefs, dropping anything malformed. */
export function parsePrefs(raw: string | null): AgentPrefs {
  try {
    const p = JSON.parse(raw ?? "{}") as Partial<AgentPrefs>;
    const custom = Array.isArray(p.custom)
      ? p.custom
          .filter((a) => a && typeof a.id === "string" && typeof a.command === "string" && a.command.trim())
          .map((a) => ({ id: a.id, name: String(a.name || a.command.trim().split(/\s+/)[0]), command: a.command, custom: true }))
      : [];
    const hidden = Array.isArray(p.hidden) ? p.hidden.filter((h): h is string => typeof h === "string") : [];
    return { custom, hidden };
  } catch {
    return { custom: [], hidden: [] };
  }
}

/**
 * The agents to list: the known ones found on this computer (in the order
 * above, minus hidden ones), then your own.
 */
export function listAgents(found: Iterable<string>, prefs: AgentPrefs): Agent[] {
  const have = new Set(found);
  const hidden = new Set(prefs.hidden);
  return [...KNOWN_AGENTS.filter((a) => have.has(a.command) && !hidden.has(a.id)), ...prefs.custom];
}

/** An agent by id, known or your own, whether or not it was found. */
export function agentById(id: string, prefs: AgentPrefs): Agent | undefined {
  return prefs.custom.find((a) => a.id === id) ?? KNOWN_AGENTS.find((a) => a.id === id);
}

/** The program a command line starts ("aider" in "aider --model x"), for the second line. */
export function programOf(command: string): string {
  const words = command.trim().split(/\s+/);
  const prog = words.find((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) ?? words[0] ?? "";
  return prog.replace(/^.*[\\/]/, "");
}
