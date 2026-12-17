//! The sidebar's Agents section: which AI coding agent CLIs (claude, codex,
//! hermes...) are installed on this computer.
//!
//! It only looks for files. The one program it runs is the user's own login
//! shell, once, to learn the PATH it sets up: apps started from Finder get a
//! short PATH without ~/.local/bin, Homebrew or npm's global folder, which is
//! where these tools usually live. Nothing is installed or sent anywhere.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// How long the login shell gets to print its environment. A slow .zshrc
/// still leaves the process PATH and the usual install folders.
const SHELL_TIMEOUT: Duration = Duration::from_secs(4);

/// A command name we look for: a plain file name, nothing that could reach
/// outside a folder ("../x", "a/b") or read as an option.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with(['.', '-'])
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// The value of PATH in `env` output (the last PATH= line wins, in case a
/// startup file printed something that looks like one first).
pub fn path_from_env(output: &str) -> Option<String> {
    output
        .lines()
        .rev()
        .find_map(|l| l.strip_prefix("PATH="))
        .map(str::to_string)
        .filter(|p| !p.is_empty())
}

/// The PATH the user's login shell sets up, or None if it can't be read in
/// time. Asking for `env` works the same in zsh, bash and fish.
fn login_path() -> Option<String> {
    if cfg!(windows) {
        return None;
    }
    let shell = crate::pty::user_shell(None);
    let mut cmd = Command::new(&shell);
    // -i too: many people set PATH in ~/.zshrc or ~/.bashrc, which only
    // interactive shells read.
    cmd.args(["-l", "-i", "-c", "/usr/bin/env"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    without_terminal(&mut cmd);
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + SHELL_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = reader.join().ok()?;
    path_from_env(&String::from_utf8_lossy(&out))
}

/// Run `cmd` in a session of its own, with no controlling terminal.
///
/// An interactive shell (`-i`) takes over the terminal it finds: it makes
/// itself the foreground job and doesn't hand the terminal back when it exits.
/// Vormux inherits a terminal when it is started from one (`npm run tauri dev`),
/// so asking the login shell for PATH left that terminal's foreground job
/// pointing at a process that was gone, and Ctrl+C there reached nothing.
fn without_terminal(cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: setsid is async-signal-safe and touches no memory of ours.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(not(unix))]
    let _ = cmd;
}

/// Folders where these tools' own installers put them, for when no PATH
/// we can read has them.
fn usual_folders() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = crate::platform::home_dir() {
        if cfg!(windows) {
            if let Some(appdata) = std::env::var_os("APPDATA") {
                dirs.push(PathBuf::from(appdata).join("npm"));
            }
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join("scoop").join("shims"));
        } else {
            for d in [".local/bin", ".claude/local", "bin", ".npm-global/bin", ".bun/bin", ".cargo/bin", ".opencode/bin", ".amp/bin"] {
                dirs.push(home.join(d));
            }
        }
    }
    if !cfg!(windows) {
        for d in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
            dirs.push(PathBuf::from(d));
        }
    }
    dirs
}

/// An installed program by this name in `dir`.
fn found_in(dir: &Path, name: &str) -> bool {
    if cfg!(windows) {
        ["exe", "cmd", "bat", "com"].iter().any(|ext| dir.join(format!("{name}.{ext}")).is_file())
    } else {
        executable(&dir.join(name))
    }
}

#[cfg(unix)]
fn executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn executable(p: &Path) -> bool {
    p.is_file()
}

/// Which of `names` are in one of `dirs`, in the order asked.
pub fn find_in(names: &[String], dirs: &[PathBuf]) -> Vec<String> {
    names
        .iter()
        .filter(|n| valid_name(n))
        .filter(|n| dirs.iter().any(|d| found_in(d, n)))
        .cloned()
        .collect()
}

/// Where to look for installed programs: the login shell's PATH, this app's
/// PATH, then the usual install folders.
fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for path in [login_path(), std::env::var("PATH").ok()].into_iter().flatten() {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs.extend(usual_folders());
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| d.is_absolute() && seen.insert(d.clone()));
    dirs
}

/// Which of `names` are installed: on the login shell's PATH, this app's
/// PATH, or in the usual install folders.
pub fn find(names: &[String]) -> Vec<String> {
    find_in(names, &search_dirs())
}

/// The full path of an installed program, for running it ourselves (mise,
/// for project tasks). The folders are worked out once per run of Vormux,
/// since asking the login shell takes a moment.
pub fn which(name: &str) -> Option<PathBuf> {
    static DIRS: std::sync::OnceLock<Vec<PathBuf>> = std::sync::OnceLock::new();
    if !valid_name(name) {
        return None;
    }
    let dirs = DIRS.get_or_init(search_dirs);
    dirs.iter().find_map(|d| {
        if cfg!(windows) {
            ["exe", "cmd", "bat", "com"].iter().map(|ext| d.join(format!("{name}.{ext}"))).find(|p| p.is_file())
        } else {
            let p = d.join(name);
            executable(&p).then_some(p)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The PATH lookup's shell must not be able to take over the terminal
    /// Vormux was started from (Ctrl+C stopped working in `tauri dev`).
    #[cfg(unix)]
    #[test]
    fn path_shell_runs_without_a_terminal() {
        let mut cmd = Command::new("/bin/sleep");
        cmd.arg("5");
        without_terminal(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let pid = child.id() as libc::pid_t;
        // SAFETY: getsid only reads the process table.
        let sid = unsafe { libc::getsid(pid) };
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(sid, pid, "should lead its own session");

        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "(: </dev/tty) 2>/dev/null && echo tty || echo none"]).stderr(Stdio::null());
        without_terminal(&mut cmd);
        let out = cmd.output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "none");
    }

    #[test]
    fn names_stay_plain() {
        assert!(valid_name("claude"));
        assert!(valid_name("kiro-cli"));
        assert!(valid_name("cursor-agent"));
        assert!(!valid_name(""));
        assert!(!valid_name("../bin/sh"));
        assert!(!valid_name("a/b"));
        assert!(!valid_name("-rf"));
        assert!(!valid_name(".hidden"));
        assert!(!valid_name("two words"));
    }

    #[test]
    fn reads_path_from_env_output() {
        let out = "Welcome!\nHOME=/Users/alex\nPATH=/opt/homebrew/bin:/usr/bin\nSHELL=/bin/zsh\n";
        assert_eq!(path_from_env(out).as_deref(), Some("/opt/homebrew/bin:/usr/bin"));
        assert_eq!(path_from_env("HOME=/x\n"), None);
    }

    #[cfg(unix)]
    #[test]
    fn finds_executables_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("vormux-agents-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bin = dir.join("claude");
        std::fs::write(&bin, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(dir.join("codex"), "not executable").unwrap();
        let names: Vec<String> = ["codex", "claude", "hermes", "../claude"].map(String::from).to_vec();
        assert_eq!(find_in(&names, &[dir.clone()]), vec!["claude".to_string()]);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
