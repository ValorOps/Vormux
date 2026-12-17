//! Local shell on a pseudo-terminal (PTY).
//!
//! portable-pty gives one interface over a Unix PTY (macOS/Linux) and ConPTY
//! (Windows). A PTY is a pair: the *slave* end looks like a real terminal to
//! the shell, and we hold the *master* end to read its output and write input.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::thread;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager};

use crate::platform;
use crate::scrollback;
use crate::shell_integration;
use crate::tmux;

/// The handles for one running shell.
pub struct PtySession {
    /// Queue of keystrokes for the writer thread (see `spawn_writer`).
    /// `Sender` is the sending half of a channel; sending never blocks.
    pub input: Sender<Vec<u8>>,
    pub backend: Backend,
}

/// Where a session's program runs.
pub enum Backend {
    /// On a PTY we own: it ends with the app.
    Pty {
        /// Master side of the PTY, kept for resizing.
        master: Box<dyn MasterPty + Send>,
        /// The shell process, so we can wait on it or kill it later.
        child: Box<dyn Child + Send>,
    },
    /// In a tmux session (see tmux.rs): it keeps running after the app quits.
    Tmux(tmux::Control),
}

/// What `pty_spawn` tells the frontend.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Spawned {
    pub id: SessionId,
    /// The session was already running from an earlier launch (tmux).
    pub reattached: bool,
    /// The session will keep running after the app quits.
    pub kept: bool,
    /// Reattached, and tmux could say whether bracketed paste is on (see
    /// tmux::Started). False otherwise.
    pub paste_known: bool,
}

/// A session's id: a small number handed to the frontend by `pty_spawn` and
/// passed back with every write, resize and kill. Ids are never reused while
/// the app runs, so a late message about a closed session can't hit a new one.
pub type SessionId = u32;

/// App-wide PTY state, registered with `app.manage(...)`.
///
/// Tauri hands managed state out as a shared reference (`&PtyState`), and it
/// is touched from several threads: commands (sync commands run on the main
/// thread), the reader threads, and the shutdown hook. A `Mutex` makes that
/// safe: `lock()` waits until no one else holds it. Keep each lock short and
/// never block while holding it, or the window freezes.
///
/// Several sessions run at once (RKTTY-29): one per host you've opened, so a
/// long command on one host keeps going while you work on another. The map
/// goes from session id to its handles.
#[derive(Default)]
pub struct PtyState {
    pub sessions: Mutex<HashMap<SessionId, PtySession>>,
    /// The next id to hand out. An atomic counter needs no lock.
    next_id: AtomicU32,
}

impl PtyState {
    /// Reserve a fresh session id (starting at 1).
    pub fn new_id(&self) -> SessionId {
        self.next_id.fetch_add(1, Ordering::Relaxed) + 1
    }
}

/// The user's shell. macOS and Linux: `$SHELL`, falling back to zsh (the
/// macOS default). Windows (RKTTY-10): `choice` from Settings > Terminal,
/// one of "pwsh" (PowerShell 7), "powershell" (Windows PowerShell 5.1), "cmd"
/// or "wsl"; anything else, or a shell that isn't installed, means PowerShell 7
/// if it's installed, otherwise Windows PowerShell.
pub fn user_shell(choice: Option<&str>) -> String {
    #[cfg(windows)]
    {
        let first = match choice {
            Some(c @ ("pwsh" | "powershell" | "cmd" | "wsl")) => c,
            _ => "pwsh",
        };
        [first, "pwsh", "powershell", "cmd"]
            .into_iter()
            .find_map(windows_shell_path)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "cmd.exe".to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = choice;
        std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/zsh".to_string())
    }
}

/// A local shell Settings > Terminal can offer (Windows).
#[derive(Debug, Clone, serde::Serialize)]
pub struct ShellChoice {
    pub id: &'static str,
    pub name: &'static str,
    pub path: String,
}

/// The Windows shells that are installed, in the order Settings lists them.
/// Empty on macOS and Linux, where the login shell is used.
pub fn shell_choices() -> Vec<ShellChoice> {
    #[cfg(windows)]
    {
        [
            ("pwsh", "PowerShell 7"),
            ("powershell", "Windows PowerShell"),
            ("cmd", "Command Prompt"),
            ("wsl", "WSL (default Linux distribution)"),
        ]
        .into_iter()
        .filter_map(|(id, name)| {
            windows_shell_path(id).map(|p| ShellChoice { id, name, path: p.to_string_lossy().into_owned() })
        })
        .collect()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// Where a Windows shell is installed, if it is.
#[cfg(windows)]
fn windows_shell_path(id: &str) -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    // App execution aliases (PowerShell from the Microsoft Store) are reparse
    // points that `is_file` can't follow, so a link counts too.
    let exists = |p: &PathBuf| p.is_file() || p.symlink_metadata().is_ok();
    let env_dir = |var: &str| std::env::var_os(var).map(PathBuf::from);
    let system32 = env_dir("SystemRoot").unwrap_or_else(|| PathBuf::from(r"C:\Windows")).join("System32");
    let on_path = |exe: &str| {
        std::env::var_os("PATH")
            .into_iter()
            .flat_map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
            .map(|d| d.join(exe))
            .find(exists)
    };
    match id {
        "pwsh" => on_path("pwsh.exe").or_else(|| {
            ["ProgramFiles", "ProgramW6432"]
                .into_iter()
                .filter_map(env_dir)
                .map(|d| d.join(r"PowerShell\7\pwsh.exe"))
                .find(exists)
        }),
        "powershell" => Some(system32.join(r"WindowsPowerShell\v1.0\powershell.exe")).filter(exists),
        "cmd" => env_dir("ComSpec").filter(exists).or_else(|| Some(system32.join("cmd.exe")).filter(exists)),
        "wsl" => Some(system32.join("wsl.exe")).filter(exists),
        _ => None,
    }
}

/// The ssh program: the first `ssh` on PATH (Git for Windows' or the
/// system's), or Windows' built-in OpenSSH client where PATH doesn't have it.
fn ssh_program() -> String {
    #[cfg(windows)]
    {
        let on_path = std::env::var_os("PATH")
            .is_some_and(|p| std::env::split_paths(&p).any(|d| d.join("ssh.exe").is_file()));
        if !on_path {
            let builtin = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()))
                .join(r"System32\OpenSSH\ssh.exe");
            if builtin.is_file() {
                return builtin.to_string_lossy().into_owned();
            }
        }
    }
    "ssh".to_string()
}

/// The shell's program name ("zsh", "pwsh"), for pane titles.
pub fn shell_name(shell: &str) -> String {
    let name = shell.rsplit(['/', '\\']).next().unwrap_or(shell);
    let name = match name.len().checked_sub(4) {
        Some(i) if name.get(i..).is_some_and(|ext| ext.eq_ignore_ascii_case(".exe")) => &name[..i],
        _ => name,
    };
    if name.is_empty() { "shell".to_string() } else { name.to_string() }
}

/// What to run on the PTY.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshTarget {
    pub host: String,
    pub port: u16,
    /// Empty means "let ssh decide" (ssh config or the local user name).
    #[serde(default)]
    pub user: String,
    /// Load Vormux's shell integration on the host (RKTTY-32), so the
    /// heartbeat can tell a running command from an idle prompt there. Off for
    /// hosts whose login isn't a Unix shell (switches, firewalls, appliances).
    #[serde(default)]
    pub integration: bool,
}

/// The command line for a target: the user's login shell (or, on Windows,
/// the shell chosen in Settings), or `ssh` to a host.
///
/// SSH uses the system `ssh` binary, not a Rust SSH library, so everything in
/// ~/.ssh/config (aliases, ProxyJump, keys, agent, known_hosts) works exactly
/// as it does in Terminal.app. Password and host-key prompts appear in the
/// terminal like any other output.
///
/// `data_dir` is the app data folder, where the zsh integration shim is
/// written (see shell_integration.rs); `None` starts a plain shell.
fn command_for(
    target: Option<&SshTarget>,
    shell_choice: Option<&str>,
    data_dir: Option<&Path>,
) -> anyhow::Result<CommandBuilder> {
    let Some(t) = target else {
        let shell = user_shell(shell_choice);
        let mut cmd = CommandBuilder::new(&shell);
        if cfg!(windows) {
            shell_integration::apply_windows(&mut cmd, &shell);
        } else {
            // `-l` = login shell, so ~/.zprofile etc. run like in Terminal.app.
            cmd.arg("-l");
            shell_integration::apply(&mut cmd, &shell, data_dir);
        }
        return Ok(cmd);
    };
    // The frontend validates these too; check again here because a value
    // starting with '-' would be read by ssh as an option.
    if t.host.is_empty() || t.host.starts_with('-') || t.host.chars().any(char::is_whitespace) {
        anyhow::bail!("invalid host name {:?}", t.host);
    }
    if t.user.starts_with('-') || t.user.contains('@') || t.user.chars().any(char::is_whitespace) {
        anyhow::bail!("invalid user name {:?}", t.user);
    }
    let dest = if t.user.is_empty() {
        t.host.clone()
    } else {
        format!("{}@{}", t.user, t.host)
    };
    let mut cmd = CommandBuilder::new(ssh_program());
    if t.integration && !shell_integration::opted_out() {
        // Run our bootstrap instead of the bare login shell. Giving ssh a
        // command turns off its automatic terminal, so ask for one with -t.
        cmd.args(["-t", "-p", &t.port.to_string(), "--", &dest]);
        cmd.arg(shell_integration::remote_command());
    } else {
        cmd.args(["-p", &t.port.to_string(), "--", &dest]);
    }
    Ok(cmd)
}

/// Open a PTY at the given size and start the target on it: the user's login
/// shell when `target` is None, otherwise `ssh` to that host.
///
/// With `persist` (the session's sidebar key) and tmux installed, the target
/// runs in a tmux session instead and outlives the app (RKTTY-11); a session
/// by that name still running from last time is picked up, scrollback and all.
#[allow(clippy::too_many_arguments)]
pub fn spawn_session(
    app: AppHandle,
    id: SessionId,
    target: Option<&SshTarget>,
    shell_choice: Option<&str>,
    cwd: Option<&str>,
    persist: Option<&str>,
    restore: Option<&str>,
    env: &[(String, String)],
    rows: u16,
    cols: u16,
    on_output: Channel<InvokeResponseBody>,
    on_exit: Channel<Option<u32>>,
) -> anyhow::Result<(PtySession, bool, bool)> {
    let data_dir = app.path().app_data_dir().ok();
    let mut cmd = command_for(target, shell_choice, data_dir.as_deref())?;

    cmd.env("TERM", "xterm-256color");
    // xterm.js renders 24-bit color; tools check this to use it.
    cmd.env("COLORTERM", "truecolor");
    // Don't pass on the identity of whatever terminal launched us (e.g.
    // `npm run tauri dev` from Terminal.app). Otherwise macOS's
    // /etc/zshrc_Apple_Terminal kicks in and prints "Restored session".
    for var in ["TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID"] {
        cmd.env_remove(var);
    }
    cmd.env("TERM_PROGRAM", "Vormux");
    // Apps launched from Finder/Dock may have no LANG; without it zsh treats
    // input as ASCII and mangles UTF-8 (accents, box-drawing, emoji).
    if cfg!(not(windows)) && std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    // The workspace's own variables, for local shells only: ssh would need
    // the server to accept them (AcceptEnv), so hosts don't get them.
    if target.is_none() {
        let mut set: Vec<(String, String)> = Vec::new();
        for (name, value) in env {
            if !valid_env_name(name) || value.contains('\0') {
                continue;
            }
            let v = expand_env(value, |k| {
                set.iter().rev().find(|(n, _)| n == k).map(|(_, v)| v.clone()).or_else(|| std::env::var(k).ok())
            });
            cmd.env(name, &v);
            set.push((name.clone(), v));
        }
    }
    // Start in the folder asked for (a scratch shell opens where the current
    // session is), if it still exists; otherwise in home.
    let dir: Option<String> = match cwd.filter(|d| target.is_none() && Path::new(d).is_dir()) {
        Some(dir) => Some(dir.to_string()),
        None => platform::home_dir().map(|h| h.to_string_lossy().into_owned()),
    };

    if let (Some(key), Some(tmux_path), Some(base)) = (persist, tmux::usable(), data_dir.as_deref()) {
        let argv: Vec<String> = cmd.get_argv().iter().map(|a| a.to_string_lossy().into_owned()).collect();
        let env: Vec<(String, String)> = cmd
            .iter_extra_env_as_str()
            .filter(|(k, _)| !matches!(*k, "TERM" | "TERM_PROGRAM"))
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        match tmux::start(&tmux_path, base, &tmux::session_name(key), &argv, &env, dir.as_deref(), rows, cols) {
            Ok(started) => {
                // Picked up: tmux has the real scrollback. Fresh: show what
                // was saved before the last quit or reboot.
                let first = if started.reattached { Some(started.prelude) } else { saved(restore, Some(base)) };
                if let Some(bytes) = first.filter(|b| !b.is_empty()) {
                    let _ = on_output.send(InvokeResponseBody::Raw(bytes));
                }
                spawn_tmux_reader(app, id, started.stdout, on_output, on_exit);
                let input = spawn_tmux_writer(started.control.writer());
                return Ok((PtySession { input, backend: Backend::Tmux(started.control) }, started.reattached, started.paste_known));
            }
            // tmux wouldn't start: run on a plain PTY as before.
            Err(err) => eprintln!("tmux unavailable, session won't be kept: {err}"),
        }
    }

    let pair = native_pty_system().openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })?;
    if let Some(bytes) = saved(restore, data_dir.as_deref()) {
        let _ = on_output.send(InvokeResponseBody::Raw(bytes));
    }
    if let Some(dir) = dir {
        cmd.cwd(dir);
    }

    let child = pair.slave.spawn_command(cmd)?;
    // Drop our copy of the slave end now that the shell owns it. Otherwise the
    // master never sees EOF when the shell exits (needed in RKTTY-6).
    drop(pair.slave);

    // Reader and writer are separate handles onto the same master fd, so each
    // background thread can own one while `master` stays in managed state.
    let reader = pair.master.try_clone_reader()?;
    spawn_reader(app, id, reader, on_output, on_exit);
    let input = spawn_writer(pair.master.take_writer()?);

    Ok((PtySession { input, backend: Backend::Pty { master: pair.master, child } }, false, false))
}

/// A name a shell accepts as a variable: letters, digits and _, not starting with a digit.
fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c == '_' || c.is_ascii_alphabetic()) && chars.all(|c| c == '_' || c.is_ascii_alphanumeric())
}

/// Expand `$NAME`, `${NAME}` and a leading `~` in a workspace variable's
/// value; `$$` is a plain `$`. Unknown names expand to nothing, as in a shell.
fn expand_env(value: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    if let Some(home) = platform::home_dir().filter(|_| rest == "~" || rest.starts_with("~/")) {
        out.push_str(&home.to_string_lossy());
        rest = &rest[1..];
    }
    let mut chars = rest.char_indices().peekable();
    while let Some((_, c)) = chars.next() {
        if c != '$' {
            out.push(c);
            continue;
        }
        match chars.peek().copied() {
            Some((_, '$')) => {
                chars.next();
                out.push('$');
            }
            Some((j, '{')) => match rest[j + 1..].find('}') {
                Some(end) if valid_env_name(&rest[j + 1..j + 1 + end]) => {
                    out.push_str(&lookup(&rest[j + 1..j + 1 + end]).unwrap_or_default());
                    let stop = j + 1 + end;
                    while chars.peek().is_some_and(|(k, _)| *k <= stop) {
                        chars.next();
                    }
                }
                _ => out.push('$'),
            },
            Some((j, n)) if n == '_' || n.is_ascii_alphabetic() => {
                let len = rest[j..].find(|ch: char| ch != '_' && !ch.is_ascii_alphanumeric()).unwrap_or(rest.len() - j);
                out.push_str(&lookup(&rest[j..j + len]).unwrap_or_default());
                while chars.peek().is_some_and(|(k, _)| *k < j + len) {
                    chars.next();
                }
            }
            _ => out.push('$'),
        }
    }
    out
}

/// The scrollback saved for the workspace `restore` names, if any.
fn saved(restore: Option<&str>, data_dir: Option<&Path>) -> Option<Vec<u8>> {
    scrollback::load(data_dir?, restore?)
}

/// Like `spawn_reader`, for a tmux session: tmux's control output is decoded
/// back into the program's own bytes (see tmux::pump).
fn spawn_tmux_reader(
    app: AppHandle,
    id: SessionId,
    stdout: Box<dyn Read + Send>,
    on_output: Channel<InvokeResponseBody>,
    on_exit: Channel<Option<u32>>,
) {
    thread::spawn(move || {
        tmux::pump(stdout, |bytes| on_output.send(InvokeResponseBody::Raw(bytes)).is_ok());
        let state = app.state::<PtyState>();
        let session = state.sessions.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        if let Some(PtySession { backend: Backend::Tmux(mut control), .. }) = session {
            control.wait();
        }
        // tmux doesn't report the program's exit code.
        let _ = on_exit.send(None);
    });
}

/// Like `spawn_writer`, for a tmux session: keystrokes go to tmux as commands.
fn spawn_tmux_writer(write: impl Fn(&[u8]) -> std::io::Result<()> + Send + 'static) -> Sender<Vec<u8>> {
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        for bytes in rx {
            if write(&bytes).is_err() {
                break; // tmux is gone
            }
        }
    });
    tx
}

/// Start a background thread that copies PTY output to the frontend.
///
/// `read` blocks until the shell prints something, so it can't run on a Tauri
/// command thread or the UI thread; a dedicated OS thread is the simple fix.
/// `move` hands ownership of everything it uses to the thread.
///
/// When the shell exits the read hits EOF; the thread then reaps the shell and
/// reports its exit code on `on_exit`.
fn spawn_reader(
    app: AppHandle,
    id: SessionId,
    mut reader: Box<dyn Read + Send>,
    on_output: Channel<InvokeResponseBody>,
    on_exit: Channel<Option<u32>>,
) {
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                // 0 bytes or an error means the shell side is gone.
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    // Send raw bytes, not a String: a UTF-8 character can be split
                    // across two reads, and xterm.js reassembles it correctly.
                    // `Raw` arrives in JS as an ArrayBuffer (no JSON encoding).
                    let chunk = InvokeResponseBody::Raw(buf[..n].to_vec());
                    if on_output.send(chunk).is_err() {
                        break; // frontend went away
                    }
                }
            }
        }

        // Reap the shell so it doesn't linger as a zombie. Only if the session
        // is still in the map: it may already have been closed (`kill`) or shut
        // down with the window. `app.state()` is how a thread without a
        // command's `State<...>` argument reaches managed state.
        let state = app.state::<PtyState>();
        let mut session = {
            let mut map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&id)
            // The lock is released here, before the (possibly slow) wait below.
        };
        let code = match session.as_mut().map(|s| &mut s.backend) {
            Some(Backend::Pty { child, .. }) => child.wait().ok().map(|status| status.exit_code()),
            _ => None,
        };
        let _ = on_exit.send(code);
    });
}

/// Start a background thread that writes keystrokes to the PTY.
///
/// A write to the PTY blocks if the shell isn't reading input (e.g. a large
/// paste while `sleep 30` runs). Doing that write inside a command would
/// freeze the UI and hold the state lock, so commands just queue bytes on an
/// mpsc channel and this thread does the blocking write. The thread ends when
/// the session (and with it the `Sender`) is dropped, or the write fails.
fn spawn_writer(mut writer: Box<dyn Write + Send>) -> Sender<Vec<u8>> {
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        // `rx` yields messages until every Sender is dropped.
        for bytes in rx {
            if writer
                .write_all(&bytes)
                .and_then(|_| writer.flush())
                .is_err()
            {
                break; // shell is gone
            }
        }
    });
    tx
}

/// Resize the PTY so full-screen programs (vim, htop) redraw at the new size.
/// The kernel sends the shell's foreground job a SIGWINCH for us.
pub fn resize(session: &PtySession, rows: u16, cols: u16) -> anyhow::Result<()> {
    match &session.backend {
        Backend::Pty { master, .. } => master.resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        }),
        Backend::Tmux(control) => {
            // Queued for the writer thread, which never blocks this caller
            // (see tmux::Control::request_resize).
            control.request_resize(rows, cols);
            let _ = session.input.send(Vec::new());
            Ok(())
        }
    }
}

/// How the program in the foreground is reading the terminal, from the PTY's
/// termios flags. On a Unix PTY the master side sees the same settings the
/// program set on its side, so this works without asking the program.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(not(unix), allow(dead_code))] // ConPTY doesn't expose the modes
pub enum InputMode {
    /// Normal line editing with echo: a shell running a command, `cat`, ...
    Line,
    /// Line mode with echo off: a password prompt (sudo, ssh, getpass()).
    Password,
    /// Raw (non-canonical) mode: vim, htop, less, ssh's live session, or a
    /// shell's own line editor while it sits at the prompt.
    Raw,
}

#[cfg(unix)]
fn classify(lflag: libc::tcflag_t) -> InputMode {
    if lflag & libc::ICANON == 0 {
        InputMode::Raw
    } else if lflag & libc::ECHO == 0 {
        InputMode::Password
    } else {
        InputMode::Line
    }
}

/// Read the PTY's current input mode. `None` where it can't be known
/// (Windows ConPTY, or the PTY already closed).
#[cfg(unix)]
pub fn input_mode(session: &PtySession) -> Option<InputMode> {
    match &session.backend {
        Backend::Pty { master, .. } => mode_of_fd(master.as_raw_fd()?),
        // tmux owns the PTY; read the settings from the pane's terminal device.
        Backend::Tmux(control) => {
            use std::os::fd::AsRawFd;
            use std::os::unix::fs::OpenOptionsExt;
            let tty = control.tty()?;
            let file = std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK)
                .open(tty)
                .ok()?;
            mode_of_fd(file.as_raw_fd())
        }
    }
}

#[cfg(unix)]
fn mode_of_fd(fd: std::os::fd::RawFd) -> Option<InputMode> {
    // SAFETY: tcgetattr only writes into the struct we pass; a zeroed termios
    // is a valid starting value and is fully overwritten on success.
    let mut t: libc::termios = unsafe { std::mem::zeroed() };
    if unsafe { libc::tcgetattr(fd, &mut t) } != 0 {
        return None;
    }
    Some(classify(t.c_lflag))
}

#[cfg(not(unix))]
pub fn input_mode(_session: &PtySession) -> Option<InputMode> {
    None
}

/// Hang up one session and wait for it. Its reader thread then sees EOF and
/// reports the exit on the session's `on_exit` channel.
///
/// A tmux session is ended for good when `end` is set (End Session), and
/// otherwise only let go of, so it keeps running for the next launch.
fn stop(s: PtySession, end: bool) {
    match s.backend {
        Backend::Pty { mut child, .. } => {
            // portable-pty sends SIGHUP (what a terminal closing normally does),
            // waits briefly, then SIGKILLs if the shell ignores it.
            let _ = child.kill();
            let _ = child.wait();
            // Dropping the master hangs up anything else still attached to
            // the PTY (e.g. a vim the shell started).
        }
        Backend::Tmux(mut control) => {
            if end {
                control.end();
            } else {
                control.detach();
            }
        }
    }
}

/// Close one session (the sidebar's close button). Unknown ids are ignored:
/// the session may have exited on its own a moment ago.
pub fn kill(state: &PtyState, id: SessionId) {
    let session = state
        .sessions
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);
    if let Some(s) = session {
        stop(s, true);
    }
}

/// Stop every shell and wait for them, so no process outlives the window,
/// except sessions kept in tmux: those are left running for next time.
pub fn shutdown(state: &PtyState) {
    // Take them all out first, then stop them without holding the lock.
    let sessions: Vec<PtySession> = {
        let mut map = state.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.drain().map(|(_, s)| s).collect()
    };
    for s in sessions {
        stop(s, false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expand(v: &str) -> String {
        expand_env(v, |k| match k {
            "PATH" => Some("/usr/bin:/bin".into()),
            "PROJ" => Some("/work/proj".into()),
            _ => None,
        })
    }

    #[test]
    fn workspace_env_values_expand() {
        assert_eq!(expand("plain"), "plain");
        assert_eq!(expand("$PROJ/bin:$PATH"), "/work/proj/bin:/usr/bin:/bin");
        assert_eq!(expand("${PROJ}_x"), "/work/proj_x");
        assert_eq!(expand("a$UNSET-b"), "a-b");
        assert_eq!(expand("$$5 and $"), "$5 and $");
        assert_eq!(expand("${not closed"), "${not closed");
        assert_eq!(expand("price: $9"), "price: $9");
        if let Some(home) = platform::home_dir() {
            assert_eq!(expand("~/bin"), format!("{}/bin", home.to_string_lossy()));
        }
        assert_eq!(expand("a~b"), "a~b");
    }

    #[test]
    fn workspace_env_names() {
        assert!(valid_env_name("NODE_ENV"));
        assert!(valid_env_name("_x1"));
        assert!(!valid_env_name("1X"));
        assert!(!valid_env_name("MY-VAR"));
        assert!(!valid_env_name(""));
    }

    fn argv(t: &SshTarget) -> Vec<String> {
        command_for(Some(t), None, None)
            .unwrap()
            .get_argv()
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .enumerate()
            // The program may be a full path on Windows (System32\OpenSSH).
            .map(|(i, a)| if i == 0 { shell_name(&a) } else { a })
            .collect()
    }

    fn target(host: &str, port: u16, user: &str) -> SshTarget {
        SshTarget {
            host: host.into(),
            port,
            user: user.into(),
            integration: false,
        }
    }

    #[test]
    fn shell_name_is_the_program() {
        assert_eq!(shell_name("/bin/zsh"), "zsh");
        assert_eq!(shell_name("/opt/homebrew/bin/fish"), "fish");
        assert_eq!(shell_name("bash"), "bash");
        assert_eq!(shell_name("/"), "shell");
        assert_eq!(shell_name(r"C:\Program Files\PowerShell\7\pwsh.exe"), "pwsh");
        assert_eq!(shell_name(r"C:\WINDOWS\system32\cmd.EXE"), "cmd");
    }

    #[test]
    fn ssh_with_user_and_port() {
        assert_eq!(
            argv(&target("web-01.lan", 2222, "root")),
            ["ssh", "-p", "2222", "--", "root@web-01.lan"]
        );
    }

    #[test]
    fn ssh_with_integration_runs_the_bootstrap() {
        let mut t = target("web-01.lan", 22, "root");
        t.integration = true;
        let a = argv(&t);
        assert_eq!(a[..6], ["ssh", "-t", "-p", "22", "--", "root@web-01.lan"]);
        assert!(a[6].starts_with("exec /bin/sh -c '"), "{}", a[6]);
        assert_eq!(a.len(), 7);
    }

    #[test]
    fn ssh_without_user() {
        assert_eq!(
            argv(&target("198.51.100.5", 22, "")),
            ["ssh", "-p", "22", "--", "198.51.100.5"]
        );
    }

    /// Spawn `sh -c script` on a real PTY and return the input modes seen
    /// from the master side while it runs (one sample every 50 ms).
    #[cfg(unix)]
    fn modes_while_running(script: &str) -> Vec<InputMode> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", script]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        // Drain output so the child never blocks on a full PTY buffer.
        let mut reader = pair.master.try_clone_reader().unwrap();
        thread::spawn(move || {
            let mut buf = [0u8; 1024];
            while matches!(reader.read(&mut buf), Ok(n) if n > 0) {}
        });
        let mut seen = Vec::new();
        for _ in 0..20 {
            if let Some(m) = pair.master.as_raw_fd().and_then(mode_of_fd) {
                seen.push(m);
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
        seen
    }

    #[cfg(unix)]
    #[test]
    fn sees_password_prompt_mode() {
        let seen = modes_while_running("stty -echo; sleep 2");
        assert!(seen.contains(&InputMode::Password), "{seen:?}");
    }

    #[cfg(unix)]
    #[test]
    fn sees_raw_mode() {
        let seen = modes_while_running("stty raw; sleep 2");
        assert!(seen.contains(&InputMode::Raw), "{seen:?}");
    }

    #[cfg(unix)]
    #[test]
    fn sees_line_mode() {
        let seen = modes_while_running("sleep 2");
        assert!(seen.iter().all(|m| *m == InputMode::Line), "{seen:?}");
    }

    #[test]
    fn rejects_option_like_values() {
        assert!(command_for(Some(&target("-oProxyCommand=x", 22, "")), None, None).is_err());
        assert!(command_for(Some(&target("host", 22, "-x")), None, None).is_err());
        assert!(command_for(Some(&target("a b", 22, "")), None, None).is_err());
    }
}
