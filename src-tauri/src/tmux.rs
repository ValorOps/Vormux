//! Sessions that outlive the app (RKTTY-11), using the tmux on this Mac.
//!
//! A session's shell (or its `ssh`) runs inside a tmux session on a private
//! tmux server (`tmux -L vormux`), so it keeps running when Vormux quits
//! and is picked up again on the next launch. Nothing is installed on remote
//! hosts: an SSH session is the local `ssh` process kept alive by tmux here.
//!
//! Vormux talks to tmux in *control mode* (`tmux -C`), a line protocol on
//! stdin/stdout: tmux reports the program's output byte for byte
//! (`%output %0 ...`), and we send keystrokes with `send-keys -H`. tmux never
//! draws anything itself, so xterm.js still sees the raw stream, including
//! the OSC 133 markers the heartbeat depends on, and keeps its own scrollback.
//!
//! tmux must be installed by the user (`brew install tmux`); without it
//! sessions simply run on a plain PTY as before. Windows has no tmux, so
//! there sessions always run on a plain PTY.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

/// The private tmux server's socket name (`tmux -L`), so we never touch the
/// user's own tmux sessions or config.
const SOCKET: &str = "vormux";

/// The socket name from before the rename. Sessions can't be moved between
/// tmux servers, so while that server still has sessions we keep using it;
/// once it is gone (every session closed, or a restart) the new name is used.
const OLD_SOCKET: &str = "racktty";

static CHOSEN: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();

fn has_sessions(path: &Path, socket: &str) -> bool {
    Command::new(path)
        .args(["-L", socket, "has-session"])
        .env_remove("TMUX")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Picked once per run, so every command of this run talks to one server.
fn socket(path: &Path) -> &'static str {
    CHOSEN.get_or_init(|| if has_sessions(path, OLD_SOCKET) { OLD_SOCKET } else { SOCKET })
}

/// Our tmux config: no status bar, no key bindings (every key belongs to the
/// program in the pane), and the size follows the attached window.
const CONF: &str = "\
set -g status off
set -g prefix None
set -g prefix2 None
unbind-key -a
set -s escape-time 0
set -g history-limit 20000
set -g default-terminal \"xterm-256color\"
set -g window-size latest
set -g destroy-unattached off
set -g mouse off
set -g set-titles off
set -g allow-rename off
set -g monitor-bell off
set -g remain-on-exit off
";

/// Where tmux lives. Apps started from Finder get a short PATH without
/// Homebrew, so the usual install folders are checked too.
pub fn find() -> Option<PathBuf> {
    // There's no native tmux on Windows (RKTTY-10): sessions there run on a
    // plain ConPTY and restart, with their saved scrollback, on relaunch.
    if cfg!(windows) {
        return None;
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    for d in ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"] {
        dirs.push(PathBuf::from(d));
    }
    dirs.into_iter().map(|d| d.join("tmux")).find(|p| p.is_file())
}

/// tmux's version as (major, minor) from `tmux -V` ("tmux 3.5a", "tmux next-3.6").
pub fn parse_version(text: &str) -> Option<(u32, u32)> {
    let v = text.trim().rsplit(' ').next()?;
    let v = v.trim_start_matches(|c: char| !c.is_ascii_digit());
    let mut parts = v.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor: String = parts.next().unwrap_or("0").chars().take_while(char::is_ascii_digit).collect();
    Some((major, minor.parse().unwrap_or(0)))
}

/// What Settings shows about tmux.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// tmux was found and is new enough (3.2+, for `new-session -e`).
    pub available: bool,
    /// "3.5a", or "" when tmux wasn't found.
    pub version: String,
    /// Vormux sessions running in tmux now.
    pub sessions: usize,
}

/// A usable tmux: its path, if it's installed and new enough.
pub fn usable() -> Option<PathBuf> {
    let path = find()?;
    let out = Command::new(&path).arg("-V").output().ok()?;
    let (major, minor) = parse_version(&String::from_utf8_lossy(&out.stdout))?;
    ((major, minor) >= (3, 2)).then_some(path)
}

pub fn status() -> Status {
    let Some(path) = find() else {
        return Status { available: false, version: String::new(), sessions: 0 };
    };
    let text = Command::new(&path)
        .arg("-V")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    let available = parse_version(&text).is_some_and(|v| v >= (3, 2));
    let sessions = if available { list(&path).len() } else { 0 };
    Status {
        available,
        version: text.trim_start_matches("tmux ").to_string(),
        sessions,
    }
}

fn tmux(path: &Path) -> Command {
    let mut c = Command::new(path);
    c.args(["-L", socket(path)]);
    // Never inherit a TMUX from the environment (Vormux started from inside tmux).
    c.env_remove("TMUX");
    c
}

/// Names of Vormux's sessions on the private server.
pub fn list(path: &Path) -> Vec<String> {
    tmux(path)
        .args(["list-sessions", "-F", "#{session_name}"])
        .stderr(Stdio::null())
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).lines().map(str::to_string).collect())
        .unwrap_or_default()
}

/// The tmux session name for a sidebar key ("local-2", a host's id). tmux
/// names can't hold '.' or ':', so anything unusual becomes '_'.
pub fn session_name(key: &str) -> String {
    let safe: String = key
        .chars()
        .take(64)
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    format!("rk-{safe}")
}

fn has_session(path: &Path, name: &str) -> bool {
    tmux(path)
        .args(["has-session", "-t", &format!("={name}")])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// End a session and everything running in it.
pub fn kill_session(path: &Path, name: &str) {
    let _ = tmux(path)
        .args(["kill-session", "-t", &format!("={name}")])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// End every kept session (Settings > Workspaces).
pub fn kill_all(path: &Path) {
    let _ = tmux(path).arg("kill-server").stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// One line of `display-message -p` for a session's pane.
fn query(path: &Path, name: &str, format: &str) -> Option<String> {
    let out = tmux(path)
        .args(["display-message", "-p", "-t", &format!("={name}:"), format])
        .stderr(Stdio::null())
        .output()
        .ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

/// The pane state `replay` reads, in one `display-message`. `|` separates
/// the fields because some are empty: `bracket_paste_flag` and
/// `pane_private_modes` only exist from tmux 3.7, and older versions print
/// nothing for a name they don't know.
const STATE_FORMAT: &str = "#{alternate_on}|#{cursor_x}|#{cursor_y}|#{keypad_cursor_flag}|#{keypad_flag}|\
#{mouse_standard_flag}|#{mouse_button_flag}|#{mouse_all_flag}|#{mouse_utf8_flag}|#{mouse_sgr_flag}|\
#{cursor_flag}|#{wrap_flag}|#{insert_flag}|#{bracket_paste_flag}|#{pane_private_modes}";

/// A pane's screen and input state, from `STATE_FORMAT`.
#[derive(Debug, Default, PartialEq)]
struct PaneState {
    alternate: bool,
    cursor_x: usize,
    cursor_y: usize,
    /// The terminal modes to switch on (or off) in a fresh terminal so it
    /// behaves like the pane: arrow keys, keypad, mouse reports, paste...
    modes: Vec<u8>,
    /// Whether tmux could say if bracketed paste is on (3.7 and later).
    paste_known: bool,
}

fn parse_state(line: &str) -> PaneState {
    let f: Vec<&str> = line.split('|').collect();
    let get = |i: usize| f.get(i).copied().unwrap_or("");
    let on = |i: usize| get(i) == "1";
    let private: Vec<&str> = get(14).split(',').filter(|m| !m.is_empty()).collect();
    let mut modes = Vec::new();
    let mut set = |seq: &str| modes.extend_from_slice(seq.as_bytes());
    if on(3) {
        set("\x1b[?1h"); // application cursor keys
    }
    if on(4) {
        set("\x1b="); // application keypad
    }
    // Mouse tracking: one mode, the widest wins; then the encoding.
    if on(7) {
        set("\x1b[?1003h");
    } else if on(6) {
        set("\x1b[?1002h");
    } else if on(5) {
        set("\x1b[?1000h");
    }
    if on(8) {
        set("\x1b[?1005h");
    }
    if on(9) {
        set("\x1b[?1006h");
    }
    if get(10) == "0" {
        set("\x1b[?25l"); // cursor hidden
    }
    if get(11) == "0" {
        set("\x1b[?7l"); // no autowrap
    }
    if on(12) {
        set("\x1b[4h"); // insert mode
    }
    if private.contains(&"1004") {
        set("\x1b[?1004h"); // focus reports
    }
    let paste_known = matches!(get(13), "0" | "1");
    if on(13) {
        set("\x1b[?2004h");
    }
    PaneState {
        alternate: on(0),
        cursor_x: get(1).parse().unwrap_or(0),
        cursor_y: get(2).parse().unwrap_or(0),
        modes,
        paste_known,
    }
}

/// What an attached terminal should show first when picking a session back
/// up: its scrollback and screen down to the cursor line, colors included,
/// with the cursor put back in its column, then the input modes the program
/// had set (a fresh xterm.js starts with them all off, so a multi-line paste
/// at a reattached prompt could run line by line). A full-screen program
/// (vim, htop) gets a blank alternate screen instead and is asked to redraw.
///
/// Call it once the window is at the size the terminal will be: wrapped lines
/// are joined (`-J`) so xterm.js wraps them again at its own width, and the
/// cursor position has to be the one at that width.
fn replay(path: &Path, name: &str) -> (Vec<u8>, PaneState) {
    let state = parse_state(&query(path, name, STATE_FORMAT).unwrap_or_default());
    if state.alternate {
        let mut bytes = b"\x1b[?1049h\x1b[H".to_vec();
        bytes.extend_from_slice(&state.modes);
        return (bytes, state);
    }
    let y = state.cursor_y;
    let out = tmux(path)
        .args(["capture-pane", "-p", "-e", "-J", "-S", "-", "-E", &y.to_string(), "-t", &format!("={name}:")])
        .stderr(Stdio::null())
        .output();
    let Ok(out) = out else { return (state.modes.clone(), state) };
    let mut bytes = Vec::with_capacity(out.stdout.len() + 64);
    let text = out.stdout.strip_suffix(b"\n").unwrap_or(&out.stdout);
    for &b in text {
        if b == b'\n' {
            bytes.extend_from_slice(b"\x1b[0m\r\n");
        } else {
            bytes.push(b);
        }
    }
    bytes.extend_from_slice(b"\x1b[0m\r");
    if state.cursor_x > 0 {
        bytes.extend_from_slice(format!("\x1b[{}C", state.cursor_x).as_bytes());
    }
    bytes.extend_from_slice(&state.modes);
    (bytes, state)
}

/// Put a session's window at `cols` x `rows` before reading its screen, then
/// let its size follow the attached client again (`resize-window` pins it).
fn resize_for_replay(path: &Path, name: &str, rows: u16, cols: u16) {
    let target = format!("={name}:");
    let _ = tmux(path)
        .args(["resize-window", "-t", &target, "-x", &cols.to_string(), "-y", &rows.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn unpin_size(path: &Path, name: &str) {
    let _ = tmux(path)
        .args(["set-option", "-w", "-u", "-t", &format!("={name}:"), "window-size"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// A control-mode client attached to one session.
pub struct Control {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
    /// The latest size asked for and not yet sent (see `request_resize`).
    resize_to: Arc<Mutex<Option<(u16, u16)>>>,
    path: PathBuf,
    name: String,
    /// The pane's terminal device (/dev/ttys012), found on first use; the
    /// heartbeat reads its input mode from it.
    #[cfg_attr(not(unix), allow(dead_code))]
    tty: Mutex<Option<String>>,
}

/// What `start` hands back besides the client.
pub struct Started {
    pub control: Control,
    /// tmux's stdout: the control protocol (see `pump`).
    pub stdout: Box<dyn Read + Send>,
    /// The session was already running (picked up from an earlier launch).
    pub reattached: bool,
    /// Bytes to show before live output (see `replay`).
    pub prelude: Vec<u8>,
    /// Whether the prelude says for sure if bracketed paste is on: tmux
    /// before 3.7 can't tell, so the frontend falls back to what it saw last.
    pub paste_known: bool,
}

/// Start (or pick up) the tmux session `name` running `argv` with the extra
/// environment `env`, in `cwd`, at `cols` x `rows`.
pub fn start(
    path: &Path,
    data_dir: &Path,
    name: &str,
    argv: &[String],
    env: &[(String, String)],
    cwd: Option<&str>,
    rows: u16,
    cols: u16,
) -> anyhow::Result<Started> {
    let conf = data_dir.join("tmux.conf");
    std::fs::create_dir_all(data_dir)?;
    if std::fs::read_to_string(&conf).ok().as_deref() != Some(CONF) {
        std::fs::write(&conf, CONF)?;
    }
    let reattached = has_session(path, name);
    let (prelude, state) = if reattached {
        resize_for_replay(path, name, rows, cols);
        let r = replay(path, name);
        unpin_size(path, name);
        r
    } else {
        (Vec::new(), PaneState::default())
    };
    let redraw = state.alternate;

    // `new-session -A` attaches when the session exists and creates it
    // otherwise. Attaching from the start means no output is missed.
    let mut cmd = tmux(path);
    cmd.arg("-f").arg(&conf).args(["-C", "new-session", "-A", "-s", name]);
    cmd.args(["-x", &cols.to_string(), "-y", &rows.to_string()]);
    if let Some(dir) = cwd {
        cmd.args(["-c", dir]);
    }
    for (k, v) in env {
        cmd.arg("-e").arg(format!("{k}={v}"));
    }
    cmd.arg("--").args(argv);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn()?;
    let stdin = child.stdin.take().ok_or_else(|| anyhow::anyhow!("tmux has no stdin"))?;
    let stdout = child.stdout.take().ok_or_else(|| anyhow::anyhow!("tmux has no stdout"))?;
    let control = Control {
        child,
        stdin: Arc::new(Mutex::new(stdin)),
        resize_to: Arc::new(Mutex::new(None)),
        path: path.to_path_buf(),
        name: name.to_string(),
        tty: Mutex::new(None),
    };
    if redraw {
        // A size change makes a full-screen program repaint itself.
        let _ = control.resize(rows, cols.saturating_sub(1).max(2));
    }
    control.resize(rows, cols)?;
    Ok(Started { control, stdout: Box::new(stdout), reattached, prelude, paste_known: state.paste_known })
}

impl Control {
    fn send(&self, line: &str) -> std::io::Result<()> {
        let mut stdin = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
        stdin.write_all(line.as_bytes())?;
        stdin.write_all(b"\n")?;
        stdin.flush()
    }

    /// Type bytes into the session, exactly as given.
    #[cfg(test)]
    pub fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        (self.writer())(bytes)
    }

    /// A handle for the writer thread. Short lines: tmux reads commands a
    /// line at a time. Each call first sends the size `request_resize` last
    /// asked for, if any, so an empty call just does that.
    pub fn writer(&self) -> impl Fn(&[u8]) -> std::io::Result<()> + Send + 'static {
        let stdin = Arc::clone(&self.stdin);
        let resize_to = Arc::clone(&self.resize_to);
        move |bytes: &[u8]| {
            let size = resize_to.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some((rows, cols)) = size {
                let mut s = stdin.lock().unwrap_or_else(|e| e.into_inner());
                s.write_all(format!("refresh-client -C {cols},{rows}\n").as_bytes())?;
                s.flush()?;
            }
            for chunk in bytes.chunks(256) {
                let mut s = stdin.lock().unwrap_or_else(|e| e.into_inner());
                s.write_all(keys_command(chunk).as_bytes())?;
                s.write_all(b"\n")?;
                s.flush()?;
            }
            Ok(())
        }
    }

    /// Resize now, writing to tmux on this thread. Only while starting, before
    /// the writer thread runs; afterwards use `request_resize`.
    pub fn resize(&self, rows: u16, cols: u16) -> std::io::Result<()> {
        self.send(&format!("refresh-client -C {cols},{rows}"))
    }

    /// Note a new size for the writer thread to send. It never blocks: a
    /// resize used to write to tmux right away, while the caller held the
    /// lock on every session, so a stalled tmux pipe could hold up all of
    /// them. Sizes asked for before the writer gets to them collapse into
    /// the latest. Wake the writer afterwards (an empty write).
    pub fn request_resize(&self, rows: u16, cols: u16) {
        *self.resize_to.lock().unwrap_or_else(|e| e.into_inner()) = Some((rows, cols));
    }

    /// The pane's terminal device, looked up once.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub fn tty(&self) -> Option<String> {
        let mut tty = self.tty.lock().unwrap_or_else(|e| e.into_inner());
        if tty.is_none() {
            *tty = query(&self.path, &self.name, "#{pane_tty}").filter(|t| t.starts_with("/dev/"));
        }
        tty.clone()
    }

    /// Leave the session running and let go of it (the app is quitting).
    pub fn detach(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    /// End the session and everything in it (End Session in the sidebar).
    pub fn end(&mut self) {
        kill_session(&self.path, &self.name);
        self.detach();
    }

    /// Wait for the client to finish, once its output has ended.
    pub fn wait(&mut self) {
        let _ = self.child.wait();
    }
}

/// `send-keys -H 1b 5b 41`: each byte in hex, so nothing is interpreted.
fn keys_command(bytes: &[u8]) -> String {
    let mut line = String::with_capacity(13 + bytes.len() * 3);
    line.push_str("send-keys -H");
    for b in bytes {
        line.push_str(&format!(" {b:02x}"));
    }
    line
}

/// Undo control mode's escaping of `%output` data: bytes below space and the
/// backslash arrive as a backslash and three octal digits.
pub fn unescape(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut i = 0;
    while i < data.len() {
        if data[i] == b'\\' && i + 3 < data.len() && data[i + 1..i + 4].iter().all(|d| (b'0'..=b'7').contains(d)) {
            let v = data[i + 1..i + 4].iter().fold(0u32, |acc, d| acc * 8 + u32::from(d - b'0'));
            out.push(v as u8);
            i += 4;
        } else {
            out.push(data[i]);
            i += 1;
        }
    }
    out
}

/// Read tmux's control output until the session ends or we detach, handing
/// the program's output to `on_output`. Returns when there is no more.
pub fn pump(stdout: Box<dyn Read + Send>, mut on_output: impl FnMut(Vec<u8>) -> bool) {
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let l = line.strip_suffix(b"\n").unwrap_or(&line);
        let l = l.strip_suffix(b"\r").unwrap_or(l);
        if let Some(rest) = l.strip_prefix(b"%output ") {
            // "%output %<pane> <data>"; a session here has a single pane.
            if let Some(space) = rest.iter().position(|&b| b == b' ') {
                if !on_output(unescape(&rest[space + 1..])) {
                    break;
                }
            }
        } else if l.starts_with(b"%exit") {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn versions() {
        assert_eq!(parse_version("tmux 3.4"), Some((3, 4)));
        assert_eq!(parse_version("tmux 3.5a\n"), Some((3, 5)));
        assert_eq!(parse_version("tmux next-3.6"), Some((3, 6)));
        assert_eq!(parse_version("tmux 2.9a"), Some((2, 9)));
        assert_eq!(parse_version("nope"), None);
    }

    #[test]
    fn names_are_safe_for_tmux() {
        assert_eq!(session_name("local-2"), "rk-local-2");
        assert_eq!(session_name("a.b:c d"), "rk-a_b_c_d");
        assert_eq!(session_name("3f2c9a1e-77aa-4c1d-9a8e-0d6a1b2c3d4e"), "rk-3f2c9a1e-77aa-4c1d-9a8e-0d6a1b2c3d4e");
    }

    #[test]
    fn unescapes_octal() {
        assert_eq!(unescape(br"hi\015\012"), b"hi\r\n");
        assert_eq!(unescape(br"\033]133;A\007$ "), b"\x1b]133;A\x07$ ");
        assert_eq!(unescape(br"a\134b"), br"a\b");
        // Not an escape: left alone.
        assert_eq!(unescape(br"a\9zz"), br"a\9zz");
        assert_eq!(unescape("caf\u{e9}".as_bytes()), "caf\u{e9}".as_bytes());
    }

    #[test]
    fn keys_are_hex() {
        assert_eq!(keys_command(b"ls\r"), "send-keys -H 6c 73 0d");
        assert_eq!(keys_command("é".as_bytes()), "send-keys -H c3 a9");
    }

    #[test]
    fn pane_state_becomes_modes() {
        // tmux 3.4: no bracket_paste_flag or pane_private_modes.
        let s = parse_state("0|4|10|1|0|0|1|0|0|1|1|1|0||");
        assert!(!s.alternate);
        assert_eq!((s.cursor_x, s.cursor_y), (4, 10));
        assert_eq!(s.modes, b"\x1b[?1h\x1b[?1002h\x1b[?1006h");
        assert!(!s.paste_known);
        // tmux 3.7+: bracketed paste and focus reports, hidden cursor.
        let s = parse_state("1|0|0|0|1|1|0|0|0|0|0|1|0|1|1,25,1000,1004,2004");
        assert!(s.alternate);
        assert!(s.paste_known);
        assert_eq!(s.modes, b"\x1b=\x1b[?1000h\x1b[?25l\x1b[?1004h\x1b[?2004h");
        // Bracketed paste known to be off.
        let s = parse_state("0|0|0|0|0|0|0|0|0|0|1|1|0|0|");
        assert!(s.paste_known);
        assert!(s.modes.is_empty());
        // Nothing read at all.
        assert_eq!(parse_state(""), PaneState::default());
    }

    /// Picking a session back up brings back the input modes the program
    /// set, and lines wrapped at the old width are joined so they wrap again
    /// at the new one. Skipped where tmux isn't installed.
    #[test]
    fn reattach_restores_modes_and_rewraps() {
        let Some(path) = usable() else { return };
        let tmp = std::env::temp_dir().join(format!("vormux-tmux-modes-{}", std::process::id()));
        let name = format!("rk-modes-{}", std::process::id());
        kill_session(&path, &name);
        let argv = ["/bin/sh".to_string(), "-i".to_string()];
        let env = [("PS1".to_string(), "$ ".to_string())];
        let mut a = start(&path, &tmp, &name, &argv, &env, Some("/tmp"), 24, 40).unwrap();
        let mut out = Out::new(a.stdout);
        // A 60-character line in a 40-column window wraps.
        a.control.write(b"printf 'x%.0s' $(seq 60); echo; printf '\\033[?1h\\033[?1000h\\033[?1006h\\033[?2004h'; echo mo\"\"des\r").unwrap();
        out.until("modes");
        a.control.detach();

        let mut b = start(&path, &tmp, &name, &argv, &env, None, 24, 100).unwrap();
        assert!(b.reattached);
        let shown = String::from_utf8_lossy(&b.prelude).into_owned();
        assert!(shown.contains(&"x".repeat(60)), "{shown:?}");
        let tail = shown.rsplit("modes").next().unwrap();
        assert!(tail.contains("\x1b[?1h") && tail.contains("\x1b[?1000h") && tail.contains("\x1b[?1006h"), "{tail:?}");
        let version = Command::new(&path).arg("-V").output().unwrap();
        if parse_version(&String::from_utf8_lossy(&version.stdout)).is_some_and(|v| v >= (3, 7)) {
            assert!(b.paste_known && tail.contains("\x1b[?2004h"), "{tail:?}");
        } else {
            assert!(!b.paste_known);
        }
        // The window follows the attached client again.
        let pinned = Command::new(&path)
            .args(["-L", socket(&path), "show-options", "-w", "-t", &format!("={name}:"), "window-size"])
            .output()
            .unwrap();
        assert!(String::from_utf8_lossy(&pinned.stdout).trim().is_empty());
        b.control.end();
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// Resizes wait for the writer, and only the latest is sent.
    #[test]
    fn resizes_go_through_the_writer() {
        let Some(path) = usable() else { return };
        let tmp = std::env::temp_dir().join(format!("vormux-tmux-size-{}", std::process::id()));
        let name = format!("rk-size-{}", std::process::id());
        kill_session(&path, &name);
        let argv = ["/bin/sh".to_string()];
        let mut a = start(&path, &tmp, &name, &argv, &[], None, 24, 80).unwrap();
        let mut out = Out::new(a.stdout);
        let size = || query(&path, &name, "#{window_width}x#{window_height}").unwrap_or_default();
        a.control.write(b"echo up\"\"\r").unwrap();
        out.until("up");
        a.control.request_resize(30, 50);
        a.control.request_resize(20, 60);
        assert_eq!(size(), "80x24", "nothing sent before the writer runs");
        (a.control.writer())(&[]).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while size() != "60x20" && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(size(), "60x20");
        a.control.end();
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// Collects a session's output on a thread, like the app's reader.
    struct Out(mpsc::Receiver<Vec<u8>>, Vec<u8>);
    impl Out {
        fn new(stdout: Box<dyn Read + Send>) -> Self {
            let (tx, rx) = mpsc::channel();
            std::thread::spawn(move || pump(stdout, |b| tx.send(b).is_ok()));
            Out(rx, Vec::new())
        }
        /// Wait until the output so far contains `needle`.
        fn until(&mut self, needle: &str) -> String {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            loop {
                let text = String::from_utf8_lossy(&self.1).into_owned();
                if text.contains(needle) {
                    return text;
                }
                let left = deadline.saturating_duration_since(std::time::Instant::now());
                match self.0.recv_timeout(left) {
                    Ok(b) => self.1.extend(b),
                    Err(_) => panic!("never saw {needle:?} in {text:?}"),
                }
            }
        }
    }

    /// The whole life of a kept session against a real tmux: start, type,
    /// see raw escape sequences, detach, pick it up with its scrollback,
    /// and end it. Skipped where tmux isn't installed.
    #[test]
    fn session_survives_detach_and_comes_back() {
        let Some(path) = usable() else { return };
        let tmp = std::env::temp_dir().join(format!("vormux-tmux-test-{}", std::process::id()));
        let name = format!("rk-test-{}", std::process::id());
        kill_session(&path, &name);
        let argv = ["/bin/sh".to_string(), "-i".to_string()];
        let env = [("VORMUX_TEST".to_string(), "kept".to_string()), ("PS1".to_string(), "$ ".to_string())];

        let mut a = start(&path, &tmp, &name, &argv, &env, Some("/tmp"), 24, 80).unwrap();
        assert!(!a.reattached);
        let mut out = Out::new(a.stdout);
        // The environment and folder arrive, and an OSC marker passes through untouched.
        a.control.write(b"echo env=$VORMUX_TEST dir=$PWD; printf '\\033]133;A\\007mark\\n'\r").unwrap();
        out.until("env=kept dir=/tmp");
        let text = out.until("mark\r\n");
        assert!(text.contains("\x1b]133;A\x07mark"), "{text:?}");
        assert!(a.control.tty().is_some_and(|t| t.starts_with("/dev/")));
        a.control.write(b"sleep 300 & echo star\"\"ted\r").unwrap();
        out.until("started");

        // Quit: the session keeps running.
        a.control.detach();
        assert!(list(&path).contains(&name));

        // Relaunch: picked up, with what was on screen.
        let mut b = start(&path, &tmp, &name, &argv, &env, None, 24, 80).unwrap();
        assert!(b.reattached);
        let shown = String::from_utf8_lossy(&b.prelude).into_owned();
        assert!(shown.contains("env=kept dir=/tmp"), "{shown:?}");
        assert!(shown.contains("started"), "{shown:?}");
        let mut out = Out::new(b.stdout);
        // Still the same shell: its background job is there.
        b.control.write(b"jobs; echo ag\"\"ain\r").unwrap();
        let text = out.until("again\r\n");
        assert!(text.contains("sleep 300"), "{text:?}");

        // End Session: gone.
        b.control.end();
        assert!(!list(&path).contains(&name));
        std::fs::remove_dir_all(&tmp).ok();
    }
}
