//! "Make Vormux my default terminal app" (Settings > Terminal).
//!
//! macOS has no single "default terminal" setting. Finder runs a script you
//! double-click (a Unix executable or a `.command` file) in whichever app is
//! the "shell" handler for that file type, and an `ssh://` link opens in the
//! app that handles the ssh URL scheme. Terminal holds both until another app
//! takes them, which is what iTerm2's "Make iTerm2 Default Term" does too.
//! Info.plist declares that Vormux can open them; this module asks Launch
//! Services to make Vormux the handler, or to give them back to Terminal.
//!
//! Opening one sends Vormux an "open" event (`RunEvent::Opened`). Those are
//! turned into requests here and queued, because a double-click can launch
//! Vormux before its window is ready to take them; the frontend drains the
//! queue when it starts and whenever a new one arrives.

// Only macOS sends "open" events, so elsewhere most of this goes unused.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::Serialize;
use std::path::Path;
use std::sync::Mutex;

/// File types Finder runs in a terminal: a Unix executable with no
/// extension, and Terminal's `.command`/`.tool` scripts.
const SHELL_TYPES: [&str; 2] = ["public.unix-executable", "com.apple.terminal.shell-script"];
/// URL schemes a terminal opens.
const URL_SCHEMES: [&str; 1] = ["ssh"];
/// Who gets them back.
const TERMINAL_APP: &str = "com.apple.Terminal";

/// What the Settings row shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// This system has the setting at all (macOS).
    pub supported: bool,
    /// Vormux is running from an installed app, which Launch Services can
    /// point at. A dev build (`npm run tauri dev`) is a bare binary.
    pub installed: bool,
    /// Vormux is the handler for scripts and ssh links.
    pub is_default: bool,
}

/// Something Finder or a link asked Vormux to open.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenRequest {
    /// Run a script, like Terminal does when you double-click one.
    Run {
        /// The script's full path.
        path: String,
        /// The folder it's in, where the shell starts.
        folder: String,
        /// Its file name, for the tab.
        name: String,
        /// The command typed at the shell's first prompt.
        command: String,
    },
    /// Connect to a host from an `ssh://[user@]host[:port]` link.
    Ssh {
        host: String,
        user: String,
        /// 0 when the link has none (ssh's default or ssh config decides).
        port: u16,
        /// The command typed at the shell's first prompt, for a host that
        /// isn't saved in the sidebar.
        command: String,
    },
}

/// Requests that arrived and haven't been picked up by the window yet.
#[derive(Default)]
pub struct OpenQueue(pub Mutex<Vec<OpenRequest>>);

/// Turn an opened URL into a request, or None for anything Vormux doesn't run.
pub fn request_for(url: &tauri::Url) -> Option<OpenRequest> {
    match url.scheme() {
        "file" => {
            let path = url.to_file_path().ok()?;
            if !path.is_file() {
                return None;
            }
            run_request(&path)
        }
        "ssh" => {
            let host = url.host_str()?;
            // An IPv6 address comes in brackets, which ssh doesn't want.
            let host = host.trim_start_matches('[').trim_end_matches(']');
            let user = percent_decode(url.username())?;
            ssh_request(host, &user, url.port().unwrap_or(0))
        }
        _ => None,
    }
}

fn run_request(path: &Path) -> Option<OpenRequest> {
    let full = path.to_str()?.to_string();
    let folder = path.parent()?.to_str()?.to_string();
    let name = path.file_name()?.to_str()?.to_string();
    // `exec` hands the shell over to the script, so the pane shows it ended
    // (with its output still on screen) when the script finishes.
    let command = format!("exec {}", shell_quote(&full));
    Some(OpenRequest::Run { path: full, folder, name, command })
}

fn ssh_request(host: &str, user: &str, port: u16) -> Option<OpenRequest> {
    // A link is anyone's text: only plain names go on the command line, and
    // nothing that starts with "-", which ssh would read as an option
    // (`ssh://-oProxyCommand=...` is the classic attack).
    if !plain_word(host, ".-_:") || !(user.is_empty() || plain_word(user, ".-_")) {
        return None;
    }
    let mut command = String::from("exec ssh");
    if port != 0 {
        command.push_str(&format!(" -p {port}"));
    }
    command.push(' ');
    if !user.is_empty() {
        command.push_str(user);
        command.push('@');
    }
    command.push_str(host);
    Some(OpenRequest::Ssh { host: host.to_string(), user: user.to_string(), port, command })
}

/// Letters, digits and the `extra` characters, not starting with "-".
fn plain_word(s: &str, extra: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

/// `%40` and friends in a URL's user name. None for bad escapes or non-UTF-8.
fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Quote a path for sh, zsh and bash: in single quotes, with each `'` as `'\''`.
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The Settings row's state.
pub fn status(bundle_id: &str) -> Status {
    #[cfg(target_os = "macos")]
    {
        Status {
            supported: true,
            installed: macos::app_bundle().is_some(),
            is_default: macos::is_default(bundle_id),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bundle_id;
        Status { supported: false, installed: false, is_default: false }
    }
}

/// Make Vormux the handler (`on`), or give the handlers back to Terminal,
/// then read the setting back so the caller can say whether it took.
/// Launch Services can take a moment to report a change, so look for up to
/// two seconds before giving up.
pub fn set_default(bundle_id: &str, on: bool) -> Result<Status, String> {
    #[cfg(target_os = "macos")]
    {
        macos::set_default(bundle_id, on)?;
        let mut now = status(bundle_id);
        for _ in 0..20 {
            if now.is_default == on {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
            now = status(bundle_id);
        }
        if now.is_default != on {
            return Err(if on {
                "macOS accepted the change but still opens scripts and ssh:// links in another app. Try again, or log out and back in.".into()
            } else {
                "macOS accepted the change but still lists Vormux as the handler. Try again in a moment.".into()
            });
        }
        Ok(now)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (bundle_id, on);
        Err("Only the Mac has a default terminal app setting.".into())
    }
}

#[cfg(target_os = "macos")]
mod macos {
    //! Launch Services calls. The role-handler functions are marked
    //! deprecated since macOS 12 but still work, and they're what other
    //! terminals use: the newer NSWorkspace calls only cover a few types.
    use super::{SHELL_TYPES, TERMINAL_APP, URL_SCHEMES};
    use std::ffi::c_void;
    use std::path::PathBuf;

    type CFStringRef = *const c_void;
    type CFURLRef = *const c_void;
    type OSStatus = i32;

    const UTF8: u32 = 0x0800_0100; // kCFStringEncodingUTF8
    const ROLES_SHELL: u32 = 0x0000_0008; // kLSRolesShell

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringCreateWithBytes(alloc: *const c_void, bytes: *const u8, len: isize, encoding: u32, external: u8) -> CFStringRef;
        fn CFStringGetLength(s: CFStringRef) -> isize;
        fn CFStringGetCString(s: CFStringRef, buf: *mut u8, size: isize, encoding: u32) -> u8;
        fn CFURLCreateFromFileSystemRepresentation(alloc: *const c_void, path: *const u8, len: isize, is_dir: u8) -> CFURLRef;
        fn CFRelease(cf: *const c_void);
    }

    #[link(name = "CoreServices", kind = "framework")]
    unsafe extern "C" {
        fn LSRegisterURL(url: CFURLRef, update: u8) -> OSStatus;
        fn LSSetDefaultRoleHandlerForContentType(content_type: CFStringRef, role: u32, bundle_id: CFStringRef) -> OSStatus;
        fn LSCopyDefaultRoleHandlerForContentType(content_type: CFStringRef, role: u32) -> CFStringRef;
        fn LSSetDefaultHandlerForURLScheme(scheme: CFStringRef, bundle_id: CFStringRef) -> OSStatus;
        fn LSCopyDefaultHandlerForURLScheme(scheme: CFStringRef) -> CFStringRef;
    }

    /// A CFString we own, released when dropped.
    struct CfString(CFStringRef);

    impl CfString {
        fn new(s: &str) -> Self {
            // SAFETY: the bytes are valid UTF-8 for the call's duration.
            CfString(unsafe { CFStringCreateWithBytes(std::ptr::null(), s.as_ptr(), s.len() as isize, UTF8, 0) })
        }
    }

    impl Drop for CfString {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: we own this reference (a Create or Copy function returned it).
                unsafe { CFRelease(self.0) }
            }
        }
    }

    /// Read (and release) a CFString that a Copy function returned.
    fn take_string(s: CFStringRef) -> Option<String> {
        if s.is_null() {
            return None;
        }
        let owned = CfString(s);
        // SAFETY: `owned.0` is a live CFString; the buffer is big enough for
        // any UTF-8 form of it (at most 4 bytes per UTF-16 unit) plus the NUL.
        unsafe {
            let size = CFStringGetLength(owned.0) * 4 + 1;
            let mut buf = vec![0u8; size as usize];
            if CFStringGetCString(owned.0, buf.as_mut_ptr(), size, UTF8) == 0 {
                return None;
            }
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            buf.truncate(end);
            String::from_utf8(buf).ok()
        }
    }

    /// The `.app` this binary runs from, if it's in one.
    pub fn app_bundle() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        // …/Vormux.app/Contents/MacOS/vormux
        let app = exe.parent()?.parent()?.parent()?;
        (app.extension()? == "app").then(|| app.to_path_buf())
    }

    fn shell_handler(content_type: &str) -> Option<String> {
        let t = CfString::new(content_type);
        // SAFETY: `t` is a live CFString; the result is ours to release.
        take_string(unsafe { LSCopyDefaultRoleHandlerForContentType(t.0, ROLES_SHELL) })
    }

    fn url_handler(scheme: &str) -> Option<String> {
        let s = CfString::new(scheme);
        // SAFETY: as above.
        take_string(unsafe { LSCopyDefaultHandlerForURLScheme(s.0) })
    }

    fn is(handler: Option<String>, bundle_id: &str) -> bool {
        handler.is_some_and(|h| h.eq_ignore_ascii_case(bundle_id))
    }

    pub fn is_default(bundle_id: &str) -> bool {
        SHELL_TYPES.iter().all(|t| is(shell_handler(t), bundle_id)) && URL_SCHEMES.iter().all(|s| is(url_handler(s), bundle_id))
    }

    pub fn set_default(bundle_id: &str, on: bool) -> Result<(), String> {
        let target = if on {
            // Make sure Launch Services knows this copy of the app and the
            // types its Info.plist declares (it usually does already).
            let app = app_bundle().ok_or("Open Vormux from your Applications folder to make it the default terminal app.")?;
            let path = app.to_str().ok_or("The app's path isn't valid UTF-8.")?;
            // SAFETY: the path bytes are valid for the call; we release the URL.
            unsafe {
                let url = CFURLCreateFromFileSystemRepresentation(std::ptr::null(), path.as_ptr(), path.len() as isize, 1);
                if !url.is_null() {
                    LSRegisterURL(url, 1);
                    CFRelease(url);
                }
            }
            bundle_id
        } else {
            TERMINAL_APP
        };
        let id = CfString::new(target);
        let mut failed = Vec::new();
        for t in SHELL_TYPES {
            let ct = CfString::new(t);
            // SAFETY: both are live CFStrings.
            let err = unsafe { LSSetDefaultRoleHandlerForContentType(ct.0, ROLES_SHELL, id.0) };
            if err != 0 {
                failed.push(format!("{t} ({err})"));
            }
        }
        for s in URL_SCHEMES {
            let scheme = CfString::new(s);
            // SAFETY: both are live CFStrings.
            let err = unsafe { LSSetDefaultHandlerForURLScheme(scheme.0, id.0) };
            if err != 0 {
                failed.push(format!("{s}:// ({err})"));
            }
        }
        if failed.is_empty() {
            Ok(())
        } else {
            Err(format!("macOS didn't change: {}", failed.join(", ")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> tauri::Url {
        tauri::Url::parse(s).unwrap()
    }

    #[test]
    fn ssh_links_become_ssh_commands() {
        assert_eq!(
            request_for(&url("ssh://admin@db1.example.com:2222")),
            Some(OpenRequest::Ssh {
                host: "db1.example.com".into(),
                user: "admin".into(),
                port: 2222,
                command: "exec ssh -p 2222 admin@db1.example.com".into(),
            })
        );
        assert_eq!(
            request_for(&url("ssh://router")),
            Some(OpenRequest::Ssh { host: "router".into(), user: "".into(), port: 0, command: "exec ssh router".into() })
        );
        let v6 = request_for(&url("ssh://[fe80::1]")).unwrap();
        assert!(matches!(v6, OpenRequest::Ssh { ref host, .. } if host == "fe80::1"));
    }

    #[test]
    fn ssh_links_cant_smuggle_options_or_commands() {
        assert_eq!(request_for(&url("ssh://-oProxyCommand=touch%20x")), None);
        assert_eq!(request_for(&url("ssh://-oProxyCommand=x@host")), None);
        assert_eq!(request_for(&url("ssh://a%3Bb@host")), None);
        assert_eq!(request_for(&url("ssh://a%20b@host")), None);
        assert_eq!(request_for(&url("ssh://host/;rm")).map(|r| matches!(r, OpenRequest::Ssh { .. })), Some(true));
        assert_eq!(request_for(&url("https://example.com")), None);
    }

    #[test]
    fn scripts_run_quoted_in_their_folder() {
        let dir = std::env::temp_dir().join("vormux default-term 'test'");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("hello.command");
        std::fs::write(&file, b"echo hi").unwrap();
        let req = request_for(&tauri::Url::from_file_path(&file).unwrap()).unwrap();
        match req {
            OpenRequest::Run { path, folder, name, command } => {
                assert_eq!(path, file.to_str().unwrap());
                assert_eq!(folder, dir.to_str().unwrap());
                assert_eq!(name, "hello.command");
                assert_eq!(command, format!("exec '{}'", file.to_str().unwrap().replace('\'', r"'\''")));
            }
            other => panic!("expected a run request, got {other:?}"),
        }
        // A folder isn't a script.
        assert_eq!(request_for(&tauri::Url::from_file_path(&dir).unwrap()), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn quoting_survives_single_quotes() {
        assert_eq!(shell_quote("/tmp/it's here"), r"'/tmp/it'\''s here'");
    }
}
