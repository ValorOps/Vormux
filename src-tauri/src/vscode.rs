//! "Open in VS Code" on a pane's folder.
//!
//! VS Code is found where its installers put it; nothing is installed. On the
//! Mac it's opened by bundle id through Launch Services, so it works wherever
//! the app sits. On Windows Code.exe is started directly with the folder as
//! its argument (no cmd.exe, so a folder name can't be read as a command).
//! The stable release is preferred; Insiders is used when it's the only one.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// What the frontend shows when VS Code can't be found.
pub const NOT_INSTALLED: &str = "VS Code isn't installed";

#[cfg(target_os = "macos")]
const BUNDLES: [(&str, &str); 2] = [
    ("com.microsoft.VSCode", "Visual Studio Code.app"),
    ("com.microsoft.VSCodeInsiders", "Visual Studio Code - Insiders.app"),
];

/// Is VS Code on this computer? Decides whether panes show the button.
pub fn installed() -> bool {
    #[cfg(target_os = "macos")]
    {
        mac_bundle().is_some()
    }
    #[cfg(not(target_os = "macos"))]
    {
        executable().is_some()
    }
}

/// Open `folder` (an absolute path to a folder) in VS Code.
pub fn open(folder: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let bundle = mac_bundle().ok_or(NOT_INSTALLED)?;
        let out = Command::new("open")
            .args(["-b", bundle])
            .arg(folder)
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let exe = executable().ok_or(NOT_INSTALLED)?;
        let mut cmd = Command::new(exe);
        cmd.arg(folder).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            cmd.creation_flags(DETACHED_PROCESS);
        }
        cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

/// The bundle id of the VS Code on this Mac: in /Applications or
/// ~/Applications, or anywhere Spotlight knows of.
#[cfg(target_os = "macos")]
fn mac_bundle() -> Option<&'static str> {
    let home = crate::platform::home_dir();
    for (id, app) in BUNDLES {
        let mut dirs = vec![PathBuf::from("/Applications")];
        if let Some(h) = &home {
            dirs.push(h.join("Applications"));
        }
        if dirs.iter().any(|d| d.join(app).is_dir()) {
            return Some(id);
        }
    }
    // Somewhere else (Setapp, a Downloads folder): ask Spotlight.
    BUNDLES.into_iter().map(|(id, _)| id).find(|id| {
        Command::new("mdfind")
            .arg(format!("kMDItemCFBundleIdentifier == '{id}'"))
            .stderr(Stdio::null())
            .output()
            .is_ok_and(|o| o.status.success() && !o.stdout.trim_ascii().is_empty())
    })
}

/// Code.exe (Windows) or `code` (Linux).
#[cfg(not(target_os = "macos"))]
fn executable() -> Option<PathBuf> {
    candidates(
        |k| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from),
        std::env::var_os("PATH").as_deref(),
    )
    .into_iter()
    .find(|p| p.is_file())
}

/// Where VS Code may be, best first. `var` reads an environment variable.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn candidates(var: impl Fn(&str) -> Option<PathBuf>, path: Option<&std::ffi::OsStr>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let path_dirs: Vec<PathBuf> = path.map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
    if cfg!(windows) {
        // The user installer, then the system one (64- and 32-bit).
        for (folder, exe) in [("Microsoft VS Code", "Code.exe"), ("Microsoft VS Code Insiders", "Code - Insiders.exe")] {
            if let Some(d) = var("LOCALAPPDATA") {
                out.push(d.join("Programs").join(folder).join(exe));
            }
            for root in ["ProgramFiles", "ProgramFiles(x86)"] {
                if let Some(d) = var(root) {
                    out.push(d.join(folder).join(exe));
                }
            }
            // Installed somewhere else but on PATH: PATH holds its bin folder
            // (with code.cmd), and Code.exe sits one level up.
            let cmd = if exe == "Code.exe" { "code.cmd" } else { "code-insiders.cmd" };
            for d in &path_dirs {
                let named_bin = d.ends_with("bin") && d.parent().is_some_and(|p| p.ends_with(folder));
                if d.join(cmd).is_file() || named_bin {
                    if let Some(parent) = d.parent() {
                        out.push(parent.join(exe));
                    }
                }
            }
        }
    } else {
        for name in ["code", "code-insiders"] {
            out.extend(path_dirs.iter().map(|d| d.join(name)));
            out.push(Path::new("/snap/bin").join(name));
            out.push(Path::new("/usr/bin").join(name));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn windows_user_install_comes_first() {
        let var = |k: &str| match k {
            "LOCALAPPDATA" => Some(PathBuf::from(r"C:\Users\d\AppData\Local")),
            "ProgramFiles" => Some(PathBuf::from(r"C:\Program Files")),
            _ => None,
        };
        let c = candidates(var, None);
        assert_eq!(c[0], PathBuf::from(r"C:\Users\d\AppData\Local\Programs\Microsoft VS Code\Code.exe"));
        assert_eq!(c[1], PathBuf::from(r"C:\Program Files\Microsoft VS Code\Code.exe"));
    }

    #[test]
    #[cfg(windows)]
    fn windows_code_on_path_finds_code_exe() {
        let path = std::ffi::OsString::from(r"D:\Tools\VSCode\bin;C:\Windows");
        // No code.cmd on this machine at D:\Tools, so only the bin-folder rule
        // applies when the parent is named like the installer's folder.
        let path2 = std::ffi::OsString::from(r"D:\Microsoft VS Code\bin");
        let c = candidates(|_| None, Some(&path2));
        assert!(c.contains(&PathBuf::from(r"D:\Microsoft VS Code\Code.exe")));
        let c = candidates(|_| None, Some(&path));
        assert!(c.is_empty());
    }

    #[test]
    #[cfg(all(unix, not(target_os = "macos")))]
    fn linux_looks_on_path_first() {
        let path = std::ffi::OsString::from("/opt/a:/opt/b");
        let c = candidates(|_| None, Some(&path));
        assert_eq!(c[0], PathBuf::from("/opt/a/code"));
        assert_eq!(c[1], PathBuf::from("/opt/b/code"));
        assert!(c.contains(&PathBuf::from("/snap/bin/code")));
    }
}
