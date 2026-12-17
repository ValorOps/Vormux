// A fake Tauri backend for driving the UI in a plain browser (Playwright).
// It stands in for window.__TAURI_INTERNALS__ and answers the app's commands
// with a toy shell that prints OSC 133 markers like the real zsh integration.
// Only for tests: see tests/e2e/run.cjs.
(() => {
  const callbacks = new Map();
  let nextCb = 1;
  const sessions = new Map();
  let nextPty = 1;
  const log = (window.__mock = { calls: [], writes: [], sizes: {}, notifications: [], awake: null, hosts: null, sessions });

  const state = {
    hosts: [
      { id: "h1", name: "web-01", host: "192.0.2.30", port: 22, user: "root", shellIntegration: true, layout: null },
      { id: "h2", name: "db-01", host: "198.51.100.21", port: 22, user: "", shellIntegration: true, layout: null },
    ],
  };
  log.hosts = state.hosts;

  function send(ch, message) {
    const cb = callbacks.get(ch.id);
    if (!cb) return;
    cb({ index: ch.__i = (ch.__i ?? -1) + 1, message });
  }
  const enc = new TextEncoder();
  function out(s, text) {
    if (!s.alive) return;
    send(s.onOutput, Array.from(enc.encode(text)));
  }
  function prompt(s) {
    s.running = false;
    // A Windows run (tests/e2e/windows-checks.cjs) reports folders the way the
    // PowerShell integration does: file://HOST/C:/Users/...
    const url = /Windows/.test(navigator.userAgent) ? `file://DESKTOP-1/C:${encodeURI(s.cwd)}` : `file://macbook${encodeURI(s.cwd)}`;
    out(s, `\x1b]7;${url}\x07\x1b]133;A\x07${s.host ? s.host : "alex@macbook"} $ `);
  }
  function finish(s, code) {
    out(s, `\x1b]133;D;${code}\x07`);
    prompt(s);
  }
  function run(s, line) {
    const cmd = line.trim();
    if (!cmd) return prompt(s);
    s.running = true;
    out(s, `\r\n\x1b]133;C;cmdline=${cmd}\x07`);
    const [prog, ...args] = cmd.split(/\s+/);
    if (prog === "sleep") {
      s.timer = setTimeout(() => finish(s, 0), Number(args[0]) * 1000);
    } else if (prog === "echo") {
      out(s, args.join(" ") + "\r\n");
      finish(s, 0);
    } else if (prog === "seq") {
      let t = "";
      for (let i = 1; i <= Number(args[0]); i++) t += `line ${i}\r\n`;
      out(s, t);
      finish(s, 0);
    } else if (prog === "cd") {
      s.cwd = args[0] ?? "/Users/alex";
      finish(s, 0);
    } else if (prog === "pwd") {
      out(s, s.cwd + "\r\n");
      finish(s, 0);
    } else if (prog === "false") {
      finish(s, 1);
    } else if (prog === "sudo") {
      out(s, "[sudo] password for alex: ");
      s.password = true;
    } else if (prog === "exec") {
      // An agent from the sidebar (exec claude): it takes over the session,
      // keeps the terminal in raw mode, and ^C quits it, ending the session.
      s.agent = args[0];
      out(s, `${args[0]} is ready\r\n> `);
    } else if (prog === "bpaste") {
      // A line editor turning on bracketed paste, as zsh and bash do.
      out(s, "\x1b[?2004h");
      finish(s, 0);
    } else if (prog === "query") {
      // Terminal queries: device attributes, status, cursor position.
      out(s, "\x1b[c\x1b[>c\x1b[5n\x1b[6n");
      finish(s, 0);
    } else if (prog === "tui" || prog === "tui-x10") {
      // A full-screen program that turns on mouse reports, like vim with
      // mouse=a: SGR-encoded, or the older encoding with tui-x10. It keeps
      // the terminal until it gets a "q".
      s.tui = true;
      out(s, `\x1b[?1049h\x1b[?1000h${prog === "tui" ? "\x1b[?1006h" : ""}\x1b[Hfull screen`);
    } else if (prog === "exit") {
      s.alive = false;
      sessions.delete(s.id);
      if (s.persist) localStorage.setItem("mock.kept", JSON.stringify(kept().filter((k) => k !== s.persist)));
      send(s.onExit, 0);
    } else {
      out(s, `zsh: command not found: ${prog}\r\n`);
      finish(s, 127);
    }
  }

  const tmuxOn = () => localStorage.getItem("mock.tmux") === "1";
  const kept = () => JSON.parse(localStorage.getItem("mock.kept") ?? "[]");

  const handlers = {
    pty_kill_all() {
      for (const s of sessions.values()) clearTimeout(s.timer);
      sessions.clear();
    },
    kept_sessions_status: () => ({ available: tmuxOn(), version: tmuxOn() ? "3.5a" : "", sessions: kept().length }),
    kept_sessions_end_all() {
      localStorage.setItem("mock.kept", "[]");
      for (const s of [...sessions.values()]) if (s.persist) handlers.pty_kill({ id: s.id });
    },
    scrollback_save({ key, data }) {
      const all = JSON.parse(localStorage.getItem("mock.scrollback") ?? "{}");
      all[key] = data;
      localStorage.setItem("mock.scrollback", JSON.stringify(all));
      log.scrollbackSaves = (log.scrollbackSaves ?? 0) + 1;
    },
    scrollback_forget({ key }) {
      const all = JSON.parse(localStorage.getItem("mock.scrollback") ?? "{}");
      delete all[key];
      localStorage.setItem("mock.scrollback", JSON.stringify(all));
    },
    pty_spawn(args) {
      // A test can make starting slow (__mock.spawnDelay, in ms), or make the
      // program end before the answer arrives (__mock.dieOnSpawn).
      if (log.dieOnSpawn) {
        const id = nextPty++;
        send(args.onExit, 1);
        return new Promise((res) => setTimeout(() => res(id), 50));
      }
      if (log.spawnDelay) {
        const r = handlers.__spawn(args);
        return new Promise((res) => setTimeout(() => res(r), log.spawnDelay));
      }
      return handlers.__spawn(args);
    },
    __spawn({ target, shell, onOutput, onExit, command, cwd, persist, restore, env }) {
      const id = nextPty++;
      log.lastSpawn = { target, shell, cwd, env };
      // Scrollback saved before the "restart", shown before a fresh shell's output.
      const savedText = restore && !(persist && tmuxOn() && kept().includes(persist)) ? JSON.parse(localStorage.getItem("mock.scrollback") ?? "{}")[restore] : null;
      if (savedText) setTimeout(() => send(onOutput, Array.from(enc.encode(savedText + "\r\n[restored]\r\n"))), 5);
      // With "tmux installed" (a test sets mock.tmux), sessions asked to
      // persist are remembered across reloads, like tmux keeps them.
      if (persist && tmuxOn()) {
        const names = kept();
        const reattached = names.includes(persist);
        if (!reattached) localStorage.setItem("mock.kept", JSON.stringify([...names, persist]));
        const s = { id, target, onOutput, onExit, alive: true, line: "", running: false, host: target?.host, cwd: cwd || "/Users/alex", persist };
        sessions.set(id, s);
        setTimeout(() => {
          if (reattached) out(s, "kept-scrollback\r\n");
          else if (target) out(s, `Welcome to ${target.host}\r\n`);
          prompt(s);
        }, 20);
        return { id, reattached, kept: true };
      }
      const s = { id, target, command, onOutput, onExit, alive: true, line: "", running: false, host: target?.host, cwd: (!target && cwd) || "/Users/alex" };
      sessions.set(id, s);
      setTimeout(() => {
        if (target) out(s, `Welcome to ${target.host}\r\n`);
        prompt(s);
        if (command) {
          out(s, command);
          run(s, command);
        }
      }, 20);
      return id;
    },
    pty_write({ id, data }) {
      const s = sessions.get(id);
      if (!s) throw "session not running";
      log.writes.push({ id, data });
      // Escape sequences (terminal replies, bracketed paste marks) aren't
      // echoed: echoing a reply would read as a new query.
      data = data.replace(/\x1b\[[\d;?>]*[~a-zA-Z]/g, "");
      if (s.tui) {
        if (data === "q") {
          s.tui = false;
          out(s, "\x1b[?1006l\x1b[?1000l\x1b[?1049l");
          finish(s, 0);
        }
        return;
      }
      for (const ch of data) {
        if (s.password) {
          if (ch === "\r") {
            s.password = false;
            out(s, "\r\n");
            finish(s, 0);
          }
          continue;
        }
        if (s.running) {
          if (ch === "\x03" && s.agent) {
            s.alive = false;
            sessions.delete(s.id);
            send(s.onExit, 0);
            return;
          }
          if (ch === "\x03") {
            clearTimeout(s.timer);
            out(s, "^C");
            finish(s, 130);
          }
          continue;
        }
        if (ch === "\r") {
          const line = s.line;
          s.line = "";
          run(s, line);
        } else if (ch === "\x7f") {
          if (s.line) {
            s.line = s.line.slice(0, -1);
            out(s, "\b \b");
          }
        } else {
          s.line += ch;
          out(s, ch);
        }
      }
    },
    pty_write_bytes({ id, data }) {
      log.bytes = [...(log.bytes ?? []), { id, data }];
    },
    pty_resize({ id, rows, cols }) {
      log.sizes[id] = { rows, cols };
    },
    pty_input_mode({ id }) {
      const s = sessions.get(id);
      if (!s) return null;
      if (s.password && !s.target) return "password";
      return s.running && !s.agent ? "line" : "raw";
    },
    pty_kill({ id }) {
      const s = sessions.get(id);
      if (!s) return;
      if (s.persist) localStorage.setItem("mock.kept", JSON.stringify(kept().filter((k) => k !== s.persist)));
      clearTimeout(s.timer);
      s.alive = false;
      sessions.delete(id);
      send(s.onExit, null);
    },
    hosts_list: () => structuredClone(state.hosts),
    hosts_save({ hosts }) {
      state.hosts = hosts;
      log.hosts = hosts;
    },
    host_probe({ host }) {
      if (host.startsWith("198.51.100.99")) return { up: false, ms: null, error: "timed out", ssh: false, banner: null };
      if (host === "198.51.100.80") return { up: true, ms: 3, error: null, ssh: false, banner: "HTTP/1.1 400 Bad Request" };
      if (host === "198.51.100.21") return { up: true, ms: 4, error: null, ssh: true, banner: "SSH-2.0-OpenSSH_9.2p1 Debian-2+deb12u3" };
      return { up: true, ms: 2, error: null, ssh: true, banner: "SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.5" };
    },
    // Agent CLIs "installed": none unless a test sets mock.agents.
    agents_find: ({ names }) => names.filter((n) => JSON.parse(localStorage.getItem("mock.agents") ?? "[]").includes(n)),
    ssh_config_hosts: () => [
      { alias: "nas", hostName: "198.51.100.40", user: "admin", port: 22 },
      { alias: "jump-fw", hostName: "fw.example.net", user: "", port: 2222 },
      { alias: "web-01", hostName: "192.0.2.30", user: "root", port: 22 },
    ],
    shell_name: ({ shell }) => (/Windows/.test(navigator.userAgent) ? (shell === "cmd" ? "cmd" : "pwsh") : "zsh"),
    local_shells: () =>
      /Windows/.test(navigator.userAgent)
        ? [
            { id: "pwsh", name: "PowerShell 7", path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe" },
            { id: "powershell", name: "Windows PowerShell", path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" },
            { id: "cmd", name: "Command Prompt", path: "C:\\Windows\\System32\\cmd.exe" },
          ]
        : [],
    windows_build: () => (/Windows/.test(navigator.userAgent) ? 22631 : null),
    window_backdrop: () => (/Windows/.test(navigator.userAgent) ? "mica" : "vibrancy"),
    open_issue_page() {
      log.openedIssues = (log.openedIssues ?? 0) + 1;
    },
    "plugin:app|version": () => "0.1.0",
    reveal_folder({ path }) {
      log.revealed = path;
    },
    folder_info({ path }) {
      log.infoFor = path;
    },
    // VS Code is installed unless a check says otherwise (__mock.noVSCode).
    vscode_installed: () => !log.noVSCode,
    open_in_vscode({ path }) {
      if (log.noVSCode) throw "VS Code isn't installed";
      log.vscodeOpened = path;
    },
    // A mise project at ~/app (src/project.ts reads these).
    project_tasks({ path }) {
      if (!/^\/Users\/alex\/app(\/|$)/.test(path)) return { root: "" };
      return {
        root: "/Users/alex/app",
        miseTasks: JSON.stringify([
          { name: "build", description: "Build the app", source: "/Users/alex/app/mise.toml" },
          { name: "test:unit", description: "", source: "/Users/alex/app/mise.toml" },
        ]),
        makefile: "# Check the code\nlint:\n\tgolangci-lint run\n",
        packageJson: null,
      };
    },
    project_tools({ path }) {
      if (!/^\/Users\/alex\/app(\/|$)/.test(path)) return null;
      return JSON.stringify({
        node: [{ version: "24.1.0", requested_version: "24", installed: true, source: { path: "/Users/alex/app/mise.toml" } }],
        jq: [{ version: "1.7.1", installed: true, source: { path: "/Users/alex/.config/mise/config.toml" } }],
      });
    },
    open_settings({ section }) {
      // The app opens a native window; here a popup stands in (and is reused).
      if (log.settingsWindow && !log.settingsWindow.closed) return log.settingsWindow.focus();
      log.settingsWindow = window.open(`/settings.html${section ? `#${section}` : ""}`, "vormux-settings", "popup,width=780,height=560");
    },
    "plugin:window|set_focus"() {
      log.focused = (log.focused ?? 0) + 1;
    },
    "plugin:window|close"() {
      window.close();
    },
    // Windows talk over a BroadcastChannel in tests; Tauri events are no-ops.
    "plugin:event|listen": () => nextCb++,
    "plugin:event|emit"() {},
    "plugin:event|unlisten"() {},
    "plugin:window|set_theme"({ value }) {
      log.windowTheme = value;
    },
    keep_awake({ on }) {
      log.awake = on;
    },
    "plugin:notification|is_permission_granted": () => true,
    "plugin:notification|request_permission": () => "granted",
    "plugin:notification|notify"({ options }) {
      log.notifications.push(options);
    },
  };

  window.__TAURI_INTERNALS__ = {
    transformCallback(cb, once) {
      const id = nextCb++;
      callbacks.set(id, (m) => {
        if (once) callbacks.delete(id);
        cb(m);
      });
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    async invoke(cmd, args = {}) {
      log.calls.push(cmd);
      const h = handlers[cmd];
      if (!h) throw `mock: no handler for ${cmd}`;
      return h(args);
    },
    convertFileSrc: (p) => p,
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
})();
