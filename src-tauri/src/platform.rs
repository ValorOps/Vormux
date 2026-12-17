//! The few things that work differently on macOS and Windows (RKTTY-10):
//! the home folder, opening a folder or a web page, a folder's info window,
//! and the window's see-through backdrop.

use std::path::{Path, PathBuf};

/// The user's home folder: `$HOME` on macOS and Linux, `%USERPROFILE%` on
/// Windows (where `HOME` is usually unset, or set by Git for Windows).
pub fn home_dir() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Open a folder in Finder or File Explorer, or a URL in the browser.
pub fn open(target: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        win::shell_execute("open", target)
    }
    #[cfg(not(windows))]
    {
        #[cfg(target_os = "macos")]
        let opener = "open";
        #[cfg(not(target_os = "macos"))]
        let opener = "xdg-open";
        std::process::Command::new(opener)
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

/// Finder's Get Info window, or the Properties dialog on Windows, for a folder.
pub fn show_info(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // The path goes to the script as an argument, never into its text.
        let out = std::process::Command::new("osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "tell application \"Finder\"",
                "-e",
                "open information window of (POSIX file (item 1 of argv) as alias)",
                "-e",
                "activate",
                "-e",
                "end tell",
                "-e",
                "end run",
            ])
            .arg(path)
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }
    #[cfg(windows)]
    {
        win::shell_execute("properties", &path.to_string_lossy())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = path;
        Err("Folder info isn't available on this system.".into())
    }
}

/// What's behind the window's background, for the frontend to make the
/// sidebar see-through: "vibrancy" (macOS frosted glass), "mica" (Windows 11)
/// or "none" (an opaque window).
pub fn backdrop(window: &tauri::WebviewWindow) -> &'static str {
    #[cfg(target_os = "macos")]
    {
        let _ = window;
        "vibrancy"
    }
    #[cfg(windows)]
    {
        use tauri::utils::config::WindowEffectsConfig;
        use tauri::window::Effect;
        // Mica needs Windows 11 (build 22000). On Windows 10 the window stays
        // opaque: the page paints its own background.
        if win::build_number() < 22000 {
            return "none";
        }
        let effects = WindowEffectsConfig { effects: vec![Effect::Mica], ..Default::default() };
        match window.set_effects(effects) {
            Ok(()) => "mica",
            Err(err) => {
                eprintln!("Mica unavailable: {err}");
                "none"
            }
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = window;
        "none"
    }
}

/// Windows' build number, for xterm.js's ConPTY handling; None elsewhere.
pub fn windows_build() -> Option<u32> {
    #[cfg(windows)]
    {
        Some(win::build_number()).filter(|&b| b > 0)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(windows)]
mod win {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    /// A NUL-terminated UTF-16 string for the Windows API.
    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Run a shell verb on a file, folder or URL: "open" (Explorer or the
    /// browser) or "properties" (the Properties dialog). The target is passed
    /// as data, never through a command line.
    pub fn shell_execute(verb: &str, target: &str) -> Result<(), String> {
        use windows_sys::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx,
        };
        use windows_sys::Win32::UI::Shell::{
            SEE_MASK_INVOKEIDLIST, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let verb = wide(verb);
        let file = wide(target);
        // ShellExecuteEx may use COM. Already initialized on this thread is
        // fine (S_FALSE, or RPC_E_CHANGED_MODE on an MTA thread).
        unsafe {
            CoInitializeEx(std::ptr::null(), (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32);
        }
        // SAFETY: an all-zero SHELLEXECUTEINFOW is valid (null pointers and
        // handles); the strings outlive the call.
        let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        // INVOKEIDLIST lets verbs like "properties" that live on the shell
        // item (not in the registry) run.
        info.fMask = SEE_MASK_INVOKEIDLIST | SEE_MASK_NOASYNC;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.nShow = SW_SHOWNORMAL;
        if unsafe { ShellExecuteExW(&mut info) } != 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error().to_string())
        }
    }

    /// Windows' build number (22000 and up is Windows 11). RtlGetVersion
    /// reports the real version, whatever the app's manifest says.
    pub fn build_number() -> u32 {
        use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
        use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
        // SAFETY: RtlGetVersion fills the struct we pass; it only needs the size set.
        let mut info: OSVERSIONINFOW = unsafe { std::mem::zeroed() };
        info.dwOSVersionInfoSize = std::mem::size_of::<OSVERSIONINFOW>() as u32;
        if unsafe { RtlGetVersion(&mut info) } == 0 { info.dwBuildNumber } else { 0 }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn home_is_found() {
        assert!(super::home_dir().is_some_and(|h| h.is_absolute()));
    }
}
