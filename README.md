<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/banner-still.svg">
    <img src="docs/readme/banner.svg" width="100%" alt="Vormux: every session has a pulse. A sidebar of four hosts whose borders glow green while output flows, amber when a command goes quiet and red when it may be stuck.">
  </picture>
</p>

# Vormux

**A host-first terminal for sysadmins and netadmins and devs alike.** Your hosts and local workspaces live in a sidebar, every session keeps running in the background, and each one shows a live heartbeat, so a command that hangs on one host is visible while you work on another.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/demo-still.webp">
  <img src="docs/readme/demo.webp" width="100%" alt="Vormux at work, sped up four times: commands run on web-01 and db-01 in split panes while backup-nas and pve-02 work in the background. Each sidebar entry glows green while output flows, db-01 turns amber and then red as apt-get goes quiet, and rack view then shows every session as a glowing tile.">
</picture>

<sub>Sped up 4x. Hosts and addresses are made up.</sub>

## What it does

- **Heartbeat on every session.** A line on each pane and a glow around each sidebar entry show output flowing (green), a quiet command (amber), a possibly stuck one (red) and a waiting password prompt (violet). Sessions that need you float to the top and can notify you.
- **Hosts, workspaces and AI agents in a sidebar.** Saved SSH hosts with live reachability badges, import from `~/.ssh/config`, local shells named after the folder they are in, and one-click sessions for the AI coding agents you have installed (Claude Code, Codex, Hermes and more).
- **Panes, drawers and floats.** Split right or down, float a pane, and give each host its own bottom and right drawers (say, `journalctl -f` and `htop`).
- **Rack view.** Every open session as a live, glowing tile on a board you can pan and zoom.
- **Sessions that survive quitting.** With tmux on your Mac, shells and SSH connections carry on after you quit and are picked up when you reopen. Scrollback comes back even after a reboot.
- **Command palette (⌘K), sticky notes with colors, remappable shortcuts.** The palette also runs your project's mise tasks, just recipes, make targets and npm scripts in a new pane, and title bars show the tool versions mise sets up.
- **21 themes**, light and dark following macOS, plus iTerm2 and Ghostty theme import.
- **Nothing installed on remote hosts.** Vormux uses your system `ssh` and your `~/.ssh/config`, stores no passwords or keys, and leaves no files behind on the hosts you connect to.

Status: early development, version 0.2.0, for macOS and Windows. Download it from [Releases](https://github.com/ValorOps/Vormux/releases), or build it from source as below.

## Contents

- [Build and run](#build-and-run)
- [Windows](#windows)
- [The sidebar: workspaces, agents and hosts](#the-sidebar-workspaces-agents-and-hosts)
- [The heartbeat](#the-heartbeat)
- [Panes](#panes)
- [Drawers, tools and the scratch shell](#drawers-tools-and-the-scratch-shell)
- [Rack view](#rack-view)
- [Command palette](#command-palette)
- [Sticky notes](#sticky-notes)
- [Picking up where you left off](#picking-up-where-you-left-off)
- [Finder and Get Info](#finder-and-get-info)
- [Default terminal app](#default-terminal-app)
- [Settings and themes](#settings-and-themes)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Where your data lives](#where-your-data-lives)
- [Turning shell integration off](#turning-shell-integration-off)
- [Development](#development)
- [Code signing policy](#code-signing-policy)
- [License](#license)

## Build and run

Vormux is built with Tauri 2 (Rust backend), a vanilla TypeScript and Vite frontend, xterm.js for rendering and portable-pty for the pseudo-terminal.

### Prerequisites (macOS)

1. **Xcode Command Line Tools**

   ```bash
   xcode-select --install
   ```

2. **Rust** via rustup (stable toolchain)

   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   ```

   Then open a new terminal (or run `. "$HOME/.cargo/env"`) and check with `rustc --version`.

3. **Node.js LTS** (v22 or newer) with npm. For example with Homebrew: `brew install node`.

4. **tmux** (optional, version 3.2 or newer), for sessions that keep running after you quit: `brew install tmux`.

### Build

```bash
npm install          # frontend + Tauri CLI dependencies
npm run tauri dev    # dev build with hot reload; opens the app window
```

The first `tauri dev` compiles every Rust dependency and takes a few minutes. Later runs are incremental.

To produce a release build and a `.app` / `.dmg` bundle:

```bash
npm run tauri build
```

Output lands in `src-tauri/target/release/bundle/`.

After pulling new changes, run `npm install` again in case a package was added.

To publish a release: set the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, add notes in `docs/releases/v<version>.md`, and push a `v<version>` tag. The Release workflow builds the Windows installers and a universal Mac `.dmg` and attaches them to a draft release, which goes public when you publish it on the Releases page.

Updates: from 0.2.0 on, installed copies look for `latest.json` on the newest published release and offer to install it (Settings > About also has Check for Updates). The workflow signs the update files with the updater key in the repo secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and writes `latest.json` into the draft. Keep a backup of that key: installed copies only accept updates signed with it, and its public half is in `src-tauri/tauri.conf.json`. A draft or prerelease reaches nobody, so an update goes out the moment the draft is published.

Mac signing: when these repo secrets are set, the workflow signs the Mac app with a Developer ID certificate, has Apple notarize the app and the `.dmg`, and staples both. With none of them set, the Mac build is signed ad hoc and macOS warns the first time it's opened. With only some set, the build stops and names the missing ones.

| Secret | What it holds |
| --- | --- |
| `APPLE_CERTIFICATE` | The Developer ID Application certificate and its private key, exported as a `.p12` and base64-encoded: `base64 -i Certificates.p12 \| pbcopy`. Export only that certificate. |
| `APPLE_CERTIFICATE_PASSWORD` | The password set when exporting the `.p12` |
| `APPLE_API_ISSUER` | The Issuer ID from App Store Connect > Users and Access > Integrations > App Store Connect API (Team Keys) |
| `APPLE_API_KEY_ID` | The key's Key ID, from the same page. The Developer role is enough. |
| `APPLE_API_KEY_P8` | The key's `.p8` file, base64-encoded: `base64 -i AuthKey_<Key ID>.p8 \| pbcopy` |

The entitlements the hardened runtime needs are in `src-tauri/Entitlements.plist`.

## Windows

Vormux runs on Windows 10 and 11. Download the `.exe` installer (installs for your user, no admin needed) or the `.msi` from the [latest release](https://github.com/ValorOps/Vormux/releases/latest). Every push to `main` and every pull request also builds the installers on GitHub Actions: open the **Windows build** run on the [Actions tab](https://github.com/ValorOps/Vormux/actions/workflows/windows.yml) and download **Vormux-Windows-installers** under Artifacts. The installers aren't signed yet, so Windows SmartScreen warns the first time: choose **More info**, then **Run anyway**. Signing through the SignPath Foundation is in progress; see the [code signing policy](#code-signing-policy).

What's different on Windows:

- **Shell:** PowerShell 7 if it's installed, otherwise Windows PowerShell. Settings > Terminal > Shell switches to Command Prompt or WSL. PowerShell gets the same heartbeat and folder tracking as zsh, loaded after your profile with nothing written to disk. Command Prompt reports its folder only, and WSL has no integration yet.
- **SSH** uses Windows' own OpenSSH client (`ssh.exe`) and your `%USERPROFILE%\.ssh\config`. As on the Mac, nothing is installed on your hosts.
- **Shortcuts** use Ctrl+Shift where the Mac uses ⌘, because Ctrl with a letter belongs to the shell: Ctrl+Shift+P palette, Ctrl+Shift+D split right, Ctrl+Alt+Shift+D split down, Ctrl+Shift+B and Ctrl+Shift+\\ drawers, Ctrl+Shift+J scratch, Ctrl+Shift+F find, Ctrl+Shift+R rack view, Ctrl+Shift+S sidebar, Ctrl+, Settings, Ctrl+Shift+1 to 9 tools.
- **Copy and paste** work like Windows Terminal: Ctrl+C copies when text is selected (and interrupts when nothing is), Ctrl+Shift+C copies, Ctrl+V and Ctrl+Shift+V paste.
- **File Explorer and Properties** replace Finder and Get Info. **Keep Awake** asks Windows to stay awake the way a video player does. The sidebar uses Windows 11's Mica backdrop; on Windows 10 it's solid.
- **Kept sessions** need tmux, which Windows doesn't have, so shells restart when Vormux reopens (their scrollback is shown again). Keeping them running through WSL may come later.
- The heartbeat can't spot password prompts on Windows (ConPTY doesn't expose the terminal mode), so a `sudo` waiting for a password inside an SSH session reads as a quiet command.

To build on Windows yourself: install the [Tauri prerequisites](https://tauri.app/start/prerequisites/) (Microsoft C++ Build Tools and WebView2, which Windows 11 already has), Rust and Node.js, then `npm install` and `npm run tauri build`.

## The sidebar: workspaces, agents and hosts

The sidebar on the left has three sections, and clicking a section's name collapses or expands its list (Vormux remembers which). **Workspaces** lists your local shells, each named after the folder it is in (`myproject`, with `~/code/myproject` below); **+** there opens another one. Workspaces are saved: one stays listed with its folder after its shell ends, and clicking it starts a shell there again (right-click, **Remove from Sidebar** to drop it). **⌃⌘S** or the button beside the window buttons hides and shows the sidebar.

Right-click a workspace and choose **Environment Variables…** (or use the ⌘K palette) to give it its own variables, like mise's `[env]` or a direnv `.envrc`. Write them as `.env` lines, `NAME=value`; `$NAME` and a leading `~` are expanded, so `PATH=~/proj/bin:$PATH` works, and single quotes keep a value as written. Every new local shell the workspace opens gets them, drawers and tools included. A shell that's already running keeps its old variables until you restart it, which the dialog offers. Remote hosts don't get them, since most SSH servers refuse variables sent from the client.

**Agents** lists the AI coding agents installed on this computer, such as Claude Code (`claude`), Codex, Gemini CLI, Copilot CLI, Hermes Agent, opencode and Aider. Vormux only checks which of these commands exist; it installs nothing and sends nothing anywhere, and the section just says so when none is found. Click one to run it in its own local session, in the folder of the workspace you're in, with the same heartbeat, title and keep-alive as any other session; quitting the agent ends the session. **+** adds your own agent command (say `aider --model sonnet` or `ollama run llama3`), and right-click hides one you don't use. Known agents show their own logo ([where the logos come from](docs/agent-logos.md)).

**Remote Hosts** lists your saved hosts. A pane's title bar reads like a Mac terminal tab: the shell (`zsh`) or the running command, then the folder or host.

- **Add a host** with **+** next to the Remote Hosts heading: a display name, the host name or IP (an alias from `~/.ssh/config` works too), an optional user and the SSH port (default 22).
- **Edit or delete** with the pencil that appears when you hover a host. Delete asks for a second click.
- **Connect** by clicking a host. The terminal switches to `ssh` to that host. Other sessions keep running in the background: click a host again to go back to its session (or to reconnect if it ended). Hover a host with an open session and click **×** to close it.
- **Track commands on this host** (in the add/edit dialog, on by default) loads Vormux's shell integration over SSH so the heartbeat works there too; see below. Turn it off for switches, firewalls and other devices whose login isn't a bash or zsh shell, or the connection will close straight away.
- **Import** (the arrow next to **+**) reads `~/.ssh/config` (and the files it `Include`s) and lists its `Host` aliases, skipping wildcard entries and ones already in the sidebar. Tick the ones you want. An imported host connects by its alias, so ssh still applies the rest of its config; its status check goes to the alias's `HostName`.
- **Status badge**: every 5 seconds, and again as soon as Vormux comes to the front, it connects to each host's SSH port and reads the server's greeting (before any login). Green means sshd answered, amber means the port is open but it isn't answering as SSH, red means no answer (hover for the reason and the SSH version), grey means not checked yet. A ring around the badge means you have a session open to that host. If the host name is an alias that doesn't resolve by itself, set **Status check → Check address** in the host dialog.

Connecting runs the system `ssh` command, so everything in `~/.ssh/config` (aliases, `ProxyJump`, keys, the SSH agent, `known_hosts`) works the same as in Terminal.app. Password and host-key prompts appear in the terminal.

## The heartbeat

A thin line along the top of the terminal shows whether the session is doing something:

| Line | Meaning |
| --- | --- |
| dim grey, or none | at the prompt, nothing running |
| green pulse | output is arriving right now |
| green | a command is running and went quiet only briefly |
| amber | a command has printed nothing for 5 seconds |
| red | a command has printed nothing for 30 seconds; it may be stuck |
| breathing violet | a password prompt is waiting for you |

Hover the line for the reason (for example "no output for 42s"). Try `sleep 60` to see it go green, amber, then red.

### On every host in the sidebar

Each host with an open session shows the same heartbeat as a light around its box in the sidebar, so you can start a long job on one host, move to another, and still see it: a light runs around the box while output flows, and the box turns amber, red or violet like the line. When a background session gets stuck, asks for a password, or finishes a command that ran 10 seconds or more, its host floats to the top of the sidebar until you open it. If Vormux isn't the app in front, macOS also shows a notification (allow it the first time macOS asks).

Amber and red need to know when a command starts and ends. For the local shell Vormux gets that from zsh: it starts zsh with `ZDOTDIR` pointing at a small shim (`src-tauri/shell-integration/zsh/.zshenv`) that loads your own startup files and adds OSC 133 prompt markers. Nothing in your home folder changes. Password prompts are detected from the terminal's echo setting, so they also work for `ssh` and `sudo`.

For SSH sessions to hosts with **Track commands on this host** on, Vormux asks `ssh` to run a short bootstrap instead of the bare login shell. It writes the zsh shim, or a bash equivalent (`src-tauri/shell-integration/bash/rc`), to a temporary folder on the host, starts your login shell with it, and the shell deletes the folder as soon as it has read the file. Nothing is installed on the host and your dotfiles aren't touched. Other shells (fish, sh, csh) get a plain login. Inside SSH a password prompt is recognized from the text before the cursor ("Password:", "[sudo] password for ..."), and interactive programs started from the remote shell (a nested `ssh`, `psql`, `tail -f`, `docker exec -it`...) only react to output, so an idle one isn't shown as stuck. If you already use a bash DEBUG trap (bash-preexec, starship, atuin), the bash hooks stay off.

In other shells, sessions without integration, and full-screen programs like `vim` or `htop`, the line only reacts to output and never turns amber or red. The pulse respects the macOS "Reduce motion" setting.

## Panes

Right-click any entry in the sidebar to open it in a **split right**, a **split down** or a **floating pane**. Each pane shows a whole session: its own title bar (what's running and where), its own heartbeat line along the bottom of that bar, and its own ⌘B/⌘\\ drawers. Clicking a sidebar entry opens it in the pane you last clicked or typed in, or jumps to it if it's already on screen.

- ⌘D opens a new local shell in a split to the right; ⌘⇧D opens one below.
- Drag a divider to resize a split.
- Move a floating pane by its title bar and resize it from its bottom-right corner.
- Hover a title bar for buttons to split, float or dock, and close the pane. Closing a pane leaves its session running in the background; **End Session** in the right-click menu (or the sidebar's ×) ends it.

## Drawers, tools and the scratch shell

Drawers belong to the host you're on, keep running while closed, and have their own heartbeat line. By default a drawer is a shell on this Mac. In the host dialog, **Drawers** sets what each drawer runs for that host (for example `journalctl -f` on the host in the bottom drawer, `htop` on the right), and whether it opens when you connect. Typing `exit` in a drawer closes it.

**Tools** (the grid icon in the sidebar footer) are named commands that open in a floating terminal over the current session, on this Mac or on the host you're looking at. Hiding a float leaves it running, so it's ready the next time you press its key. Vormux starts with `top` (⌘⌥1) and `df -h` (⌘⌥2) as examples.

**Awake** (the cup icon in the sidebar footer) keeps the Mac from idle-sleeping: off, on while Vormux is open, or only while a command is running in any session. It uses macOS's `caffeinate` and lets go when Vormux quits. Closing a laptop lid still sleeps it.

The **scratch shell** (⌘J) is a throwaway local shell in a float, opened in the folder your current terminal is in. Closing it (⌘J again, ×, or `exit`) ends it. Handy for a quick `git pull` while the main shell is busy.

**Find** (⌘F) searches the focused terminal's scrollback. Enter goes to the next older match, Shift+Enter to the next newer one, Esc closes.

## Rack view

**⇧⌘R**, the rack icon in the sidebar footer, or "Rack view" in the ⌘K palette lays every open session out as a tile on one board. The tiles hold the real terminals, so you can click one and type, and each tile glows with its heartbeat like its sidebar entry, which makes a stuck or waiting session easy to spot among many. Drag a tile by its title to move it and by its corner to resize it; scroll outside a terminal or drag the background to pan; pinch or ⌘-scroll to zoom, or use the − / + / **Fit All** buttons. Picking a host or workspace in the sidebar adds it to the board. Double-click a tile's title, or press **Back to Panes**, to return to your panes exactly as you left them. Where each tile sits, its size and the zoom are remembered. Two limits: drawers aren't shown on the board, and selecting text with the mouse is only exact at 100% zoom.

## Command palette

**⌘K** opens the command palette: type a few letters to jump to a host or workspace, switch theme, open a Settings page, or run any action (splits, drawers, tools, Keep Awake). Arrow keys and Return pick; Esc closes.

### Project tasks

In a local pane inside a project, ⌘K also lists the project's tasks: [mise](https://mise.jdx.dev) tasks, `justfile` recipes, `Makefile` targets and `package.json` scripts (run with npm, pnpm, yarn or bun, whichever lockfile the project has). Pick one and it runs in a new pane split off the current one, in the project's folder. The project is the nearest folder, going up from the pane's, with one of those files or a `.git` folder (never your home folder).

Task files come with whatever you clone, so the first task from a folder asks first: **Run once**, or **Trust folder & run** to stop asking for that folder. mise keeps its own trust list too: a `mise.toml` that mise hasn't trusted yet still lists its tasks, and mise asks you to trust it in the pane when the task runs. Listing tasks reads the files and asks mise (`mise tasks ls`); it never runs them.

### Tool versions on title bars

In a mise project, a local pane's title bar shows the tools mise sets up there next to the folder, like `~/app · node 24.1 · python 3.12` (a `?` means mise hasn't installed that version yet). Tools from your global mise config are left out, since they would be on every pane. Turn it off in Settings > Workspaces > Show project tool versions.

## Sticky notes

Right-click a host or workspace and choose **Add Note…** to pin a sticky note to it ("UPS on circuit B"). Its first line shows under the entry in the sidebar and in the pane's title bar; click it to read or edit. Each note has its own color: pick one of the eight swatches under the text, or any other color from the rainbow dot. Notes are kept on this Mac only and are searched by the palette.

![A blue sticky note being edited, with green and red notes on other entries](docs/note-colors.png)

## Picking up where you left off

**Layout.** When you quit and reopen Vormux, your panes come back: splits and their sizes, floating panes and their positions, open drawers, and workspaces running in the background. The scratch shell and tool floats aren't brought back.

**Running sessions.** With tmux on this Mac (`brew install tmux`, version 3.2 or newer), workspaces and host sessions keep running after you quit Vormux and are picked up, with what they were doing, when you open it again. Vormux runs them in its own private tmux server with no status bar and no key bindings, so nothing looks or behaves like tmux, and nothing is installed on remote hosts. Without tmux, shells start fresh in their saved folder and hosts reconnect. Running programs can't outlive a restart of the Mac; after one, each pane shows its earlier scrollback above a "restored" line and a fresh shell below. To make that possible the last 2,000 lines of each kept pane are saved in a file only you can read, under `~/Library/Application Support/com.valorops.vormux/scrollback/`, and deleted when you close the pane. Turn it off, or end everything that's still running, in Settings under Workspaces.

## Finder and Get Info

Hover a pane's title bar for two more buttons. The folder button opens the shell's current folder in Finder. The **i** button opens Finder's Get Info window for that folder; the first time, macOS asks whether Vormux may control Finder. On a remote host's pane there's no Finder button, and **i** shows the host's address, user, port, connection and status. Right-clicking a workspace in the sidebar offers **Show in Finder** and **Get Info** too.

## Default terminal app

Settings > Terminal > **Make Vormux my default terminal app** hands Vormux what Terminal opens on a Mac: scripts you double-click in Finder (Unix executables and `.command` files) and `ssh://` links. A script runs in a new workspace in its own folder, and the pane stays open with its output when it finishes. An `ssh://` link to a host in your sidebar opens that host; any other link opens a new workspace running `ssh`. Links can only name a plain host, user and port, so a link can't slip ssh options or commands in. **Give Back to Terminal** undoes it. It works from the installed app, not from `npm run tauri dev`. Windows has no equivalent yet: its default terminal setting only lists apps that implement Windows Terminal's console handoff.

## Settings and themes

The gear at the top right of the sidebar (or **⌘,**) opens Settings in its own window, so you can move it aside and watch themes and fonts change live in the main window (Esc or ⌘W closes it):

- **Appearance:** 21 themes (Vormux Charcoal, Dracula, Nord, Catppuccin Latte/Frappé/Macchiato/Mocha, Tokyo Night, Gruvbox Dark/Light, Solarized Dark/Light, One Dark, Rosé Pine/Moon/Dawn, and Vormux's own Midnight Hairline, Ember Den, Indigo Grid, Void Emerald and Paper Mono), following macOS light and dark with a theme for each, importing iTerm2 (`.itermcolors`) and Ghostty theme files, accent color and sidebar frost.
- **Terminal:** font, size, line height, cursor, scrollback, copy on select, Option as Meta, and **Make Vormux my default terminal app** (see below).
- **Heartbeat:** when the line turns amber and red, the sidebar glow, and which events need you.
- **Remote Hosts:** default user and command tracking for new hosts, import from `~/.ssh/config`.
- **Workspaces:** reopen where you left off, keep sessions running after quitting (and end the kept ones), and whether new shells start at home or in the current folder.
- **Shortcuts:** click a shortcut and press the new keys to change it. Esc cancels, Delete removes it, Reset brings the default back. A shortcut needs ⌘ or ⌃, and one that's already taken is refused.
- **About:** what Vormux is, version, Report an Issue.

Theme palettes are MIT licensed; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Vormux aims for a quiet, native Mac look: a frosted sidebar (macOS vibrancy), a title bar over the terminal showing what's running and where, soft charcoal colors and Apple's system colors. The heartbeat line and the host glow are meant to be the only bright color on screen. The frosted sidebar needs the window to be transparent, which Tauri enables through `macOSPrivateApi`. That's fine for a direct download but not allowed in the Mac App Store.

## Keyboard shortcuts

These are the defaults. All but the tool keys can be changed in Settings under Shortcuts.

| Keys | What it does |
| --- | --- |
| ⌘K | Command palette |
| ⌘D | New local shell in a split to the right |
| ⇧⌘D | New local shell in a split below |
| ⌘B | Bottom drawer: open it, go to it, or close it from inside |
| ⌘\\ | Right drawer |
| ⌘J | Scratch shell |
| ⌘F | Find in scrollback |
| ⇧⌘R | Rack view |
| ⌃⌘S | Hide or show the sidebar |
| ⌘, | Settings |
| ⌘⌥1 to ⌘⌥9 | Open or hide a tool float |

## Where your data lives

Everything stays on your Mac, in folders named after the app's identifier, `com.valorops.vormux`. Vormux stores no passwords or keys and has no telemetry or accounts.

| What | Where |
| --- | --- |
| Saved hosts | `~/Library/Application Support/com.valorops.vormux/hosts.json` (plain JSON; back it up or copy it to another Mac) |
| Saved scrollback of kept panes | `~/Library/Application Support/com.valorops.vormux/scrollback/`, readable only by you, deleted when a pane is closed |
| Settings, layout, workspaces, notes, rack layout | The app's own web storage, under the same identifier |
| Kept sessions | A private tmux server on this Mac (`tmux -L vormux`) |

Builds up to 0.1.0 used the identifier `com.valorops.racktty`. The first time a newer build starts, it copies those folders to the new name, so hosts, settings, layout, notes and the rack layout carry over; the old folders are left in place and can be deleted once you're happy.

On remote hosts, the only thing Vormux writes is a small shell-integration file in a temporary folder, which the shell deletes as soon as it has read it (see [The heartbeat](#the-heartbeat)).

## Turning shell integration off

To turn the shell integration off everywhere (local and SSH), start Vormux with `VORMUX_SHELL_INTEGRATION=0` in its environment, for example:

```bash
VORMUX_SHELL_INTEGRATION=0 npm run tauri dev
VORMUX_SHELL_INTEGRATION=0 /Applications/Vormux.app/Contents/MacOS/vormux
```

zsh then starts with your normal startup files only, and the line falls back to reacting to output.

## Development

### Tests

```bash
cd src-tauri && cargo test   # Rust unit tests (probe, ssh command line, shell integration, tmux, scrollback)
npm test                     # heartbeat, command classification, palette search and rack layout tests
npx tsc --noEmit             # frontend type check
node tests/e2e/run.cjs       # UI checks in Chromium against a fake backend (needs Playwright)
```

### Layout

```
index.html, src/     main window (TypeScript, Vite)
  main.ts            workspaces in panes, drawers, tool floats, rack view, hotkeys
  panes.ts           pane view, split tree, floating panes
  rack.ts            rack view: tiles on a pan-and-zoom board
  rack-layout.ts     tile placement and zoom math
  palette.ts         command palette and its search
  notes.ts           sticky notes and their colors
  shortcuts.ts       remappable shortcuts
  menu.ts            right-click menu
  find.ts            find in scrollback
  awake.ts           Keep Awake control
  tools.ts           tool floats: list and dialog
  importer.ts        import hosts from ~/.ssh/config
  session.ts         one terminal + PTY + heartbeat per session
  attention.ts       needs-you hoisting and notifications
  sidebar.ts         workspaces and hosts, add/edit/delete dialog
  status.ts          reachability badges
  commands.ts        command state from OSC 133 markers
  beat.ts            heartbeat state machine
  heartbeat.ts       per-session heartbeat, draws the line
  interactive.ts     which command lines are interactive programs
  settings.ts        settings store
  themes.ts          built-in themes and theme import
settings.html        Settings window
  settings-window.ts, settings-ui.ts, settings-sync.ts
tests/               frontend unit tests (node --test)
  e2e/               UI checks with a fake Tauri backend
docs/                screenshots for this README
src-tauri/           Rust backend (Tauri app, PTY handling)
  src/lib.rs         app setup and commands
  src/pty.rs         local shell or ssh on a PTY, or through tmux
  src/tmux.rs        sessions kept in a private tmux server (control mode)
  src/scrollback.rs  saved scrollback for after a restart
  src/hosts.rs       hosts.json load/save
  src/probe.rs       reachability probe and SSH greeting
  src/ssh_config.rs  reads ~/.ssh/config for the import
  src/keep_awake.rs  caffeinate power assertion
  src/shell_integration.rs  zsh shim setup, SSH bootstrap
  shell-integration/ zsh and bash OSC 133 hooks
  icons/             app icon set (source: icon.svg)
  tauri.conf.json    window and bundle config
```

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). Vormux has applied, and Windows releases are unsigned until the application is approved. Team roles, what gets signed and the privacy policy are in [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).

## License

MIT, see [LICENSE](LICENSE).
