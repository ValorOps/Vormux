// Demo backend for the website screenshots (site/tools/shots.cjs).
// A copy of tests/e2e/mock-tauri.js with more sample hosts and canned command
// output. Every host and address is made up: names are invented and the IPs
// come from the documentation ranges (RFC 5737), so no real system appears.
(() => {
  const callbacks = new Map();
  let nextCb = 1;
  const sessions = new Map();
  let nextPty = 1;
  const log = (window.__mock = { calls: [], notifications: [], awake: null, hosts: null, sessions });

  const state = {
    hosts: [
      { id: "h1", name: "web-01", host: "192.0.2.30", port: 22, user: "root", shellIntegration: true, layout: null },
      { id: "h2", name: "db-01", host: "198.51.100.21", port: 22, user: "admin", shellIntegration: true, layout: null },
      { id: "h3", name: "pve-02", host: "203.0.113.12", port: 22, user: "root", shellIntegration: true, layout: null },
      { id: "h4", name: "backup-nas", host: "198.51.100.40", port: 22, user: "admin", shellIntegration: true, layout: null },
      { id: "h5", name: "edge-fw", host: "203.0.113.1", port: 22, user: "admin", shellIntegration: false, layout: null },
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
    const who = s.target ? `${s.target.user || "admin"}@${(state.hosts.find((h) => h.host === s.target.host) || {}).name || s.target.host}` : "alex@macbook";
    out(s, `\x1b]7;${url}\x07\x1b]133;A\x07\x1b[1;32m${who}\x1b[0m:\x1b[1;34m${s.cwd === "/Users/alex" || s.target ? "~" : s.cwd.replace("/Users/alex", "~")}\x1b[0m$ `);
  }
  function finish(s, code) {
    out(s, `\x1b]133;D;${code}\x07`);
    prompt(s);
  }

  // Canned output for the screenshots: [lines, then what happens]
  const CANNED = {
    "uptime": [" 14:02:11 up 41 days,  3:12,  2 users,  load average: 0.31, 0.28, 0.22"],
    "df -h /": ["Filesystem      Size  Used Avail Use% Mounted on", "/dev/sda2        98G   61G   33G  65% /"],
    "systemctl status nginx": ["\x1b[1;32m●\x1b[0m nginx.service - A high performance web server", "     Loaded: loaded (/lib/systemd/system/nginx.service; enabled)", "     Active: \x1b[1;32mactive (running)\x1b[0m since Mon 2026-11-02 09:14:20 UTC; 5 weeks ago", "   Main PID: 812 (nginx)", "      Tasks: 5 (limit: 9421)", "     Memory: 14.2M"],
    "zpool status tank": ["  pool: tank", " state: ONLINE", "  scan: scrub repaired 0B in 03:12:44 with 0 errors", "config:", "", "\tNAME        STATE     READ WRITE CKSUM", "\ttank        ONLINE       0     0     0", "\t  raidz1-0  ONLINE       0     0     0", "\t    sda     ONLINE       0     0     0", "\t    sdb     ONLINE       0     0     0", "\t    sdc     ONLINE       0     0     0", "", "errors: No known data errors"],
    "git status": ["On branch main", "Your branch is up to date with 'origin/main'.", "", "nothing to commit, working tree clean"],
  };
  const STUCK = {
    "apt-get upgrade -y": ["Reading package lists... Done", "Building dependency tree... Done", "Calculating upgrade... Done", "The following packages will be upgraded:", "  libssl3 openssl postgresql-16 postgresql-client-16", "4 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.", "Need to get 21.4 MB of archives.", "Get:1 http://deb.example.org/debian bookworm/main amd64 libssl3 [2,025 kB]", "Fetched 21.4 MB in 2s (10.7 MB/s)", "Preconfiguring packages ...", "Setting up postgresql-16 (16.6-1) ...", "Restarting postgresql@16-main.service ..."],
    "pvesh create /nodes/pve-02/qemu/104/migrate --target pve-01": ["2026-12-12 14:01:57 use dedicated network address for sending migration traffic (203.0.113.11)", "2026-12-12 14:01:57 starting migration of VM 104 to node 'pve-01' (203.0.113.11)", "2026-12-12 14:01:58 found local disk 'local-lvm:vm-104-disk-0' (in current VM config)", "2026-12-12 14:01:58 starting VM 104 on remote node 'pve-01'", "2026-12-12 14:02:01 start remote tunnel", "2026-12-12 14:02:02 ssh tunnel ver 1", "2026-12-12 14:02:02 starting storage migration"],
  };
  const STREAM = {
    "tail -f /var/log/nginx/access.log": () => {
      const paths = ["/", "/api/v1/status", "/login", "/assets/app.js", "/api/v1/orders?page=2", "/healthz"];
      const codes = [200, 200, 200, 304, 200, 201];
      const i = Math.floor(Math.random() * paths.length);
      const ip = `198.51.100.${10 + Math.floor(Math.random() * 80)}`;
      return `${ip} - - [12/Dec/2026:14:02:${String(Math.floor(Math.random() * 60)).padStart(2, "0")} +0000] "GET ${paths[i]} HTTP/2.0" ${codes[i]} ${500 + Math.floor(Math.random() * 9000)}\r\n`;
    },
    "rsync -a --info=progress2 /tank/vm/ backup:/vault/vm/": (s) => {
      s.bytes = (s.bytes ?? 4312889344) + 41000000 + Math.floor(Math.random() * 9000000);
      const pct = Math.min(99, Math.floor((s.bytes / 13900000000) * 100));
      return `${s.bytes === undefined ? "" : "\r"}${s.bytes.toLocaleString("en-US").padStart(16)}  ${pct}%   ${(80 + Math.random() * 12).toFixed(2)}MB/s    0:01:${String(40 - (pct % 40)).padStart(2, "0")}`;
    },
  };
  function run(s, line) {
    const cmd = line.trim();
    if (!cmd) return prompt(s);
    s.running = true;
    out(s, `\r\n\x1b]133;C;cmdline=${cmd}\x07`);
    if (CANNED[cmd]) {
      out(s, CANNED[cmd].join("\r\n") + "\r\n");
      return finish(s, 0);
    }
    if (STUCK[cmd]) {
      // Prints, then goes quiet: the heartbeat turns amber, then red.
      const lines = STUCK[cmd];
      lines.forEach((l, i) => setTimeout(() => out(s, l + "\r\n"), 60 * i));
      return;
    }
    if (STREAM[cmd]) {
      if (cmd.startsWith("rsync")) out(s, "sending incremental file list\r\n");
      const tick = () => {
        out(s, STREAM[cmd](s));
        s.timer = setTimeout(tick, 120 + Math.random() * 500);
      };
      return tick();
    }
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
      const AGENTS = { claude: "Claude Code", codex: "Codex", hermes: "Hermes Agent" };
      s.agentScript = [
        ["you", "Why does the health check on web-01 keep failing?"],
        ["agent", "/healthz goes to the upstream on port 8081, but the app listens on 8080."],
        ["agent", "I'll point the upstream at 8080 and reload nginx. Go ahead? (y/n)"],
      ];
      const name = AGENTS[args[0]] || args[0];
      const dir = s.cwd.replace("/Users/alex", "~");
      out(s, `\x1b[?25l\x1b[2m╭─────────────────────────────────────────────╮\x1b[0m\r\n`);
      out(s, `\x1b[2m│\x1b[0m \x1b[1;38;5;209m✦\x1b[0m \x1b[1m${name}\x1b[0m${" ".repeat(Math.max(1, 42 - name.length))}\x1b[2m│\x1b[0m\r\n`);
      out(s, `\x1b[2m│\x1b[0m   \x1b[2m${dir}${" ".repeat(Math.max(1, 42 - dir.length))}\x1b[0m\x1b[2m│\x1b[0m\r\n`);
      out(s, `\x1b[2m╰─────────────────────────────────────────────╯\x1b[0m\r\n\r\n`);
      for (const [who, text] of s.agentScript || []) out(s, who === "you" ? `\x1b[2m>\x1b[0m ${text}\r\n\r\n` : `\x1b[38;5;209m●\x1b[0m ${text}\r\n\r\n`);
      out(s, `\x1b[2m╭─────────────────────────────────────────────╮\x1b[0m\r\n\x1b[2m│\x1b[0m > \x1b[7m \x1b[0m${" ".repeat(41)}\x1b[2m│\x1b[0m\r\n\x1b[2m╰─────────────────────────────────────────────╯\x1b[0m\r\n`);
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
    pty_spawn({ target, shell, onOutput, onExit, command, cwd, persist, restore }) {
      const id = nextPty++;
      log.lastSpawn = { target, shell, cwd };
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
          else if (target) out(s, `Linux ${(state.hosts.find((h) => h.host === target.host) || {}).name || target.host} 6.1.0-28-amd64 #1 SMP Debian x86_64\r\nLast login: Fri Dec 11 22:40:03 2026 from 192.0.2.10\r\n`);
          prompt(s);
        }, 20);
        return { id, reattached, kept: true };
      }
      const s = { id, target, command, onOutput, onExit, alive: true, line: "", running: false, host: target?.host, cwd: (!target && cwd) || "/Users/alex" };
      sessions.set(id, s);
      setTimeout(() => {
        if (target) out(s, `Linux ${(state.hosts.find((h) => h.host === target.host) || {}).name || target.host} 6.1.0-28-amd64 #1 SMP Debian x86_64\r\nLast login: Fri Dec 11 22:40:03 2026 from 192.0.2.10\r\n`);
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
    pty_resize() {},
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
    // The agent CLIs "installed" on the demo Mac.
    agents_find: ({ names }) => names.filter((n) => ["claude", "codex", "hermes"].includes(n)),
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
