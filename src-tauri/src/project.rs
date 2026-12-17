//! Project tasks and tool versions for a local pane's folder: what ⌘K offers
//! to run (mise tasks, just recipes, make targets, package.json scripts) and
//! the tool versions mise sets up there (shown on the pane's title bar).
//!
//! Nothing here runs the project's own commands. It reads a few small files
//! and, when mise is installed, asks mise what it knows (`mise tasks ls`,
//! `mise ls --current`). mise refuses to read a config file the user hasn't
//! trusted yet, so an untrusted mise.toml gets read as text instead. The
//! frontend turns all of this into palette entries (see src/project.ts).

use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// How long mise gets to answer. It usually takes a few milliseconds.
const MISE_TIMEOUT: Duration = Duration::from_secs(4);

/// Bigger task files than this aren't read (nobody writes a 256 KB Makefile
/// by hand, and the palette doesn't need it).
const MAX_FILE: u64 = 256 * 1024;

/// Files that make a folder a project. The first folder going up from the
/// pane's folder that has one of these is the project's root.
const MARKERS: &[&str] = &[
    "mise.toml",
    ".mise.toml",
    "mise.local.toml",
    ".config/mise.toml",
    ".config/mise/config.toml",
    "mise/config.toml",
    ".mise/config.toml",
    "justfile",
    "Justfile",
    ".justfile",
    "Makefile",
    "makefile",
    "GNUmakefile",
    "package.json",
    ".git",
];

/// What a project folder offers. File contents are passed as text for the
/// frontend to parse; any of them may be missing.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    /// The project's folder ("" when the pane isn't in a project).
    pub root: String,
    /// `mise tasks ls --json`, when mise is installed and trusts the config.
    pub mise_tasks: Option<String>,
    /// The project's mise.toml as text, for when mise can't list its tasks
    /// (not installed, or the file isn't trusted yet).
    pub mise_toml: Option<String>,
    pub justfile: Option<String>,
    pub makefile: Option<String>,
    pub package_json: Option<String>,
    /// Which package manager the lockfile points at: npm, pnpm, yarn or bun.
    pub package_runner: Option<String>,
}

/// The project root for `dir`: the nearest folder (itself or a parent) with
/// one of `MARKERS`, stopping before the home folder, which is never a
/// project (it has ~/.config/mise and dotfiles of every kind).
pub fn find_root(dir: &Path, home: Option<&Path>) -> Option<PathBuf> {
    let mut at = Some(dir);
    while let Some(d) = at {
        if home.is_some_and(|h| d == h) || d.parent().is_none() {
            return None;
        }
        if MARKERS.iter().any(|m| d.join(m).exists()) {
            return Some(d.to_path_buf());
        }
        at = d.parent();
    }
    None
}

/// A small text file in `dir`, if there is one by any of `names`.
fn read_first(dir: &Path, names: &[&str]) -> Option<String> {
    names.iter().find_map(|n| {
        let p = dir.join(n);
        let meta = std::fs::metadata(&p).ok()?;
        if !meta.is_file() || meta.len() > MAX_FILE {
            return None;
        }
        std::fs::read_to_string(p).ok()
    })
}

/// The package manager a project uses, from its lockfile.
fn package_runner(dir: &Path) -> &'static str {
    if dir.join("pnpm-lock.yaml").exists() {
        "pnpm"
    } else if dir.join("yarn.lock").exists() {
        "yarn"
    } else if dir.join("bun.lockb").exists() || dir.join("bun.lock").exists() {
        "bun"
    } else {
        "npm"
    }
}

/// Run mise with `args` in `dir`; its stdout if it succeeded in time.
fn mise(dir: &Path, args: &[&str]) -> Option<String> {
    let bin = crate::agents::which("mise")?;
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .current_dir(dir)
        .env("NO_COLOR", "1")
        // No input: mise never waits on a question no one can answer here.
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window flashing up for a background command.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + MISE_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let out = reader.join().ok()?;
    status.success().then(|| String::from_utf8_lossy(&out).into_owned())
}

/// Everything ⌘K needs to list `dir`'s project tasks.
pub fn load(dir: &Path) -> Project {
    let home = crate::platform::home_dir();
    let Some(root) = find_root(dir, home.as_deref()) else {
        return Project::default();
    };
    let package_json = read_first(&root, &["package.json"]);
    Project {
        root: root.to_string_lossy().into_owned(),
        mise_tasks: mise(&root, &["tasks", "ls", "--json"]),
        mise_toml: read_first(&root, &["mise.toml", ".mise.toml", ".config/mise.toml", ".config/mise/config.toml", "mise/config.toml", ".mise/config.toml"]),
        justfile: read_first(&root, &["justfile", "Justfile", ".justfile"]),
        makefile: read_first(&root, &["GNUmakefile", "makefile", "Makefile"]),
        package_runner: package_json.as_ref().map(|_| package_runner(&root).to_string()),
        package_json,
    }
}

/// `mise ls --current --json` in `dir`: the tools and versions mise sets up
/// there. None when mise isn't installed, `dir` isn't in a project, or mise
/// doesn't trust the project's config yet.
pub fn tools(dir: &Path) -> Option<String> {
    let home = crate::platform::home_dir();
    find_root(dir, home.as_deref())?;
    mise(dir, &["ls", "--current", "--json"])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("vormux-project-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn root_is_the_nearest_folder_with_a_marker() {
        let home = temp("root");
        let proj = home.join("code/app");
        std::fs::create_dir_all(proj.join("src/deep")).unwrap();
        std::fs::write(proj.join("mise.toml"), "").unwrap();
        assert_eq!(find_root(&proj.join("src/deep"), Some(&home)), Some(proj.clone()));
        assert_eq!(find_root(&proj, Some(&home)), Some(proj.clone()));
        // Outside any project, and never the home folder itself.
        std::fs::write(home.join("Makefile"), "").unwrap();
        assert_eq!(find_root(&home.join("code"), Some(&home)), None);
        assert_eq!(find_root(&home, Some(&home)), None);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn reads_task_files_and_lockfiles() {
        let home = temp("load");
        let proj = home.join("app");
        std::fs::create_dir_all(&proj).unwrap();
        std::fs::write(proj.join("Makefile"), "build:\n\tcc x.c\n").unwrap();
        std::fs::write(proj.join("package.json"), "{\"scripts\":{\"dev\":\"vite\"}}").unwrap();
        std::fs::write(proj.join("pnpm-lock.yaml"), "").unwrap();
        assert_eq!(read_first(&proj, &["GNUmakefile", "makefile", "Makefile"]).as_deref(), Some("build:\n\tcc x.c\n"));
        assert_eq!(package_runner(&proj), "pnpm");
        assert_eq!(read_first(&proj, &["justfile"]), None);
        std::fs::remove_dir_all(home).unwrap();
    }
}
