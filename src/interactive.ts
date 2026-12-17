// Which command lines start an interactive program (RKTTY-32). Kept free of
// DOM and Tauri imports so tests/interactive.test.ts can run in plain Node.
//
// Over SSH Vormux can't read the remote terminal's mode, so a nested `ssh`
// or a `psql` prompt sitting idle would look like a command that went
// silent, and turn the heartbeat red. Commands listed here are shown from
// output only instead (like vim or htop locally).

/** Programs that are interactive whatever their arguments. */
const ALWAYS = new Set([
  "ssh", "mosh", "telnet", "sftp", "ftp", "lftp", "su", "screen", "tmux", "byobu",
  "mysql", "mariadb", "psql", "sqlite3", "redis-cli", "mongo", "mongosh", "cqlsh",
  "minicom", "picocom", "cu", "nc", "ncat", "socat", "ipython", "ghci", "irb",
  "vi", "vim", "nvim", "nano", "emacs", "less", "more", "man", "top", "htop", "btop",
  "watch", "journalctl", "mc", "ranger", "nmtui", "alsamixer", "visudo", "crontab",
  "passwd", "read",
  // AI coding agents: they sit at their own prompt waiting for you.
  "claude", "codex", "gemini", "agy", "copilot", "cursor-agent", "hermes", "opencode", "aider",
  "crush", "amp", "droid", "qwen", "kimi", "kiro-cli", "cline", "goose",
  "junie", "openhands", "qodercli",
]);

/** Shells and REPLs: interactive when started without a script or -c. */
const REPLS = new Set(["bash", "zsh", "sh", "dash", "ksh", "fish", "python", "python3", "node", "lua", "perl"]);

/** Wrappers to look past: `sudo -u x cmd`, `env A=1 cmd`, `time cmd`... */
const WRAPPERS = new Set(["sudo", "doas", "env", "time", "nice", "nohup", "exec", "command", "builtin"]);

/** Tools that are interactive with certain subcommands or flags. */
function interactiveSubcommand(prog: string, args: string[]): boolean {
  switch (prog) {
    case "docker":
    case "podman":
    case "nerdctl":
      return (args[0] === "exec" || args[0] === "run") ? args.some((a) => /^-\w*[it]/.test(a)) : args[0] === "attach";
    case "kubectl":
    case "oc":
      return (args[0] === "exec" || args[0] === "run") && args.some((a) => /^-\w*[it]/.test(a)) || args[0] === "attach";
    case "virsh":
      return args[0] === "console";
    case "ipmitool":
      return args.includes("sol") && args.includes("activate");
    case "tail":
      return args.some((a) => a === "-f" || a === "-F" || a === "--follow" || /^-\w*f/.test(a));
    default:
      return false;
  }
}

/** True when the first command of `cmdline` runs an interactive program. */
export function isInteractive(cmdline: string): boolean {
  // Only the first command of a pipeline or list matters for the terminal...
  // except the last stage of a pipeline is what talks to it, e.g. `cat x | less`.
  const first = cmdline.split(/&&|\|\||;/)[0];
  const stages = first.split("|");
  return stages.some((stage, i) => checkStage(stage, i === stages.length - 1));
}

function checkStage(stage: string, last: boolean): boolean {
  const words = stage.trim().split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++; // VAR=value prefix
      continue;
    }
    const prog = w.replace(/^.*\//, ""); // /usr/bin/ssh -> ssh
    if (WRAPPERS.has(prog)) {
      // `sudo -i` / `sudo -s` start a shell.
      if ((prog === "sudo" || prog === "doas") && words.slice(i + 1).some((a) => a === "-i" || a === "-s")) {
        return true;
      }
      i++;
      // Skip the wrapper's own options (and `-u user`-style values).
      while (i < words.length && words[i].startsWith("-")) {
        if (/^-[ugCDhprtT]$/.test(words[i])) i++;
        i++;
      }
      continue;
    }
    const args = words.slice(i + 1);
    // A pager or editor only counts at the end of a pipeline.
    if (ALWAYS.has(prog)) return last || !["less", "more"].includes(prog);
    if (REPLS.has(prog)) return args.length === 0 || args.every((a) => /^-[il]+$/.test(a) || a === "--login");
    return interactiveSubcommand(prog, args);
  }
  return false;
}
