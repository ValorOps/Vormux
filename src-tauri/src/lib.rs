mod agents;
mod default_terminal;
mod hosts;
mod keep_awake;
mod migrate;
mod platform;
mod probe;
mod project;
mod scrollback;
mod pty;
mod shell_integration;
mod ssh_config;
mod tmux;
mod vscode;

use keep_awake::KeepAwake;
use pty::PtyState;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, RunEvent, State, WindowEvent};

/// Start a session: the local shell, or `ssh` to a saved host when `target`
/// is given, and return its id. The frontend calls this after it has measured
/// the terminal, so the PTY starts at the right size. Other sessions keep
/// running (RKTTY-29). `on_output` and `on_exit` are Tauri channels: streaming
/// pipes from Rust to one JS callback, cheaper than global events for
/// high-volume data like terminal output.
///
/// `State<PtyState>` is Tauri dependency injection: it looks up the value
/// we registered with `.manage()` and passes a reference in. `AppHandle` is
/// injected the same way; the reader thread keeps a clone of it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn pty_spawn(
    app: AppHandle,
    state: State<PtyState>,
    target: Option<pty::SshTarget>,
    shell: Option<String>,
    cwd: Option<String>,
    persist: Option<String>,
    restore: Option<String>,
    env: Option<Vec<(String, String)>>,
    rows: u16,
    cols: u16,
    on_output: Channel<InvokeResponseBody>,
    on_exit: Channel<Option<u32>>,
) -> Result<pty::Spawned, String> {
    let id = state.new_id();
    // Hold the lock while spawning (a few milliseconds). If the shell exited
    // straight away, its reader thread would otherwise look for the entry
    // before we insert it, and the dead session would never be reaped.
    let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
    let (session, reattached, paste_known) = pty::spawn_session(
        app,
        id,
        target.as_ref(),
        shell.as_deref(),
        cwd.as_deref(),
        persist.as_deref(),
        restore.as_deref(),
        env.as_deref().unwrap_or_default(),
        rows,
        cols,
        on_output,
        on_exit,
    )
    .map_err(|e| e.to_string())?;
    let kept = matches!(session.backend, pty::Backend::Tmux(_));
    map.insert(id, session);
    Ok(pty::Spawned { id, reattached, kept, paste_known })
}

/// Save a workspace's recent scrollback, to show again after a restart.
#[tauri::command]
async fn scrollback_save(app: AppHandle, key: String, data: String) -> Result<(), String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    scrollback::save(&base, &key, &data).map_err(|e| e.to_string())
}

/// Forget a workspace's saved scrollback (its session was ended).
#[tauri::command]
async fn scrollback_forget(app: AppHandle, key: String) {
    if let Ok(base) = app.path().app_data_dir() {
        scrollback::forget(&base, &key);
    }
}

/// Whether sessions can be kept running after quitting (tmux installed), and
/// how many are running now, for Settings > Workspaces.
#[tauri::command]
async fn kept_sessions_status() -> tmux::Status {
    tmux::status()
}

/// End every kept session that isn't open in this window (Settings >
/// Workspaces). Open ones end too: their panes show the session closed.
#[tauri::command]
async fn kept_sessions_end_all() {
    if let Some(path) = tmux::find() {
        tmux::kill_all(&path);
    }
}

/// Keystrokes from xterm.js (`term.onData`) are queued for the session's
/// writer thread, so this returns immediately even if the shell isn't reading.
#[tauri::command]
fn pty_write(state: State<PtyState>, id: pty::SessionId, data: String) -> Result<(), String> {
    let map = state.sessions.lock().map_err(|e| e.to_string())?;
    let session = map.get(&id).ok_or("session not running")?;
    session
        .input
        .send(data.into_bytes())
        .map_err(|_| "shell input closed".to_string())
}

/// Bytes that aren't text (xterm.js's `onBinary`: older-style mouse reports,
/// with coordinates as single bytes up to 255), queued like `pty_write`.
#[tauri::command]
fn pty_write_bytes(state: State<PtyState>, id: pty::SessionId, data: Vec<u8>) -> Result<(), String> {
    let map = state.sessions.lock().map_err(|e| e.to_string())?;
    let session = map.get(&id).ok_or("session not running")?;
    session.input.send(data).map_err(|_| "shell input closed".to_string())
}

/// Called whenever a session's xterm.js refits to a new size.
#[tauri::command]
fn pty_resize(
    state: State<PtyState>,
    id: pty::SessionId,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    let map = state.sessions.lock().map_err(|e| e.to_string())?;
    match map.get(&id) {
        Some(session) => pty::resize(session, rows, cols).map_err(|e| e.to_string()),
        None => Ok(()), // shell already exited; nothing to resize
    }
}

/// A session's input mode (line, password prompt or raw), polled by the
/// heartbeat. `None` when the session isn't running or it can't be read.
#[tauri::command]
fn pty_input_mode(state: State<PtyState>, id: pty::SessionId) -> Option<pty::InputMode> {
    let map = state.sessions.lock().ok()?;
    pty::input_mode(map.get(&id)?)
}

/// Close one session. Its `on_exit` channel still fires.
#[tauri::command]
fn pty_kill(state: State<PtyState>, id: pty::SessionId) {
    pty::kill(&state, id);
}

/// Close every session. The frontend calls this when it starts, so a page
/// reload in dev doesn't leave the previous page's shells running unseen.
#[tauri::command]
fn pty_kill_all(state: State<PtyState>) {
    pty::shutdown(&state);
}

/// Saved hosts for the sidebar (see hosts.rs).
#[tauri::command]
fn hosts_list(app: AppHandle) -> Result<Vec<hosts::Host>, String> {
    hosts::load(&app).map_err(|e| e.to_string())
}

#[tauri::command]
fn hosts_save(app: AppHandle, hosts: Vec<hosts::Host>) -> Result<(), String> {
    hosts::save(&app, hosts).map_err(|e| e.to_string())
}

/// TCP probe for a sidebar badge. `async` + `spawn_blocking` keeps the
/// (possibly 2 s) blocking connect off the main thread, and lets the frontend
/// probe many hosts at once.
#[tauri::command]
async fn host_probe(host: String, port: u16) -> Result<probe::ProbeResult, String> {
    tauri::async_runtime::spawn_blocking(move || probe::probe(&host, port))
        .await
        .map_err(|e| e.to_string())
}

/// Which AI coding agent commands (claude, codex...) are installed, for the
/// sidebar's Agents section. Blocking (it asks the login shell for its PATH),
/// so it runs off the main thread.
#[tauri::command]
async fn agents_find(names: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || agents::find(&names))
        .await
        .map_err(|e| e.to_string())
}

/// Aliases from ~/.ssh/config for the import dialog (RKTTY-44).
#[tauri::command]
async fn ssh_config_hosts() -> Result<Vec<ssh_config::SshConfigHost>, String> {
    tauri::async_runtime::spawn_blocking(ssh_config::load)
        .await
        .map_err(|e| e.to_string())
}

/// Hold or release the Keep Awake power assertion (RKTTY-42). The frontend
/// decides when (always, or while commands run).
#[tauri::command]
fn keep_awake(state: State<KeepAwake>, on: bool) -> Result<(), String> {
    state.set(on).map_err(|e| e.to_string())
}

/// The local shell's name ("zsh", "pwsh"), shown in a pane's title while it
/// idles. `shell` is the Windows choice from Settings (see `pty::user_shell`).
#[tauri::command]
fn shell_name(shell: Option<String>) -> String {
    pty::shell_name(&pty::user_shell(shell.as_deref()))
}

/// The shells Settings > Terminal offers (Windows): which are installed.
#[tauri::command]
async fn local_shells() -> Vec<pty::ShellChoice> {
    pty::shell_choices()
}

/// What's behind the window: "vibrancy" (macOS), "mica" (Windows 11) or
/// "none". The frontend makes the sidebar see-through when it isn't "none".
#[tauri::command]
fn window_backdrop(backdrop: State<Backdrop>) -> &'static str {
    backdrop.0
}

/// The Windows build number (None on other systems). xterm.js needs it to
/// handle resizes the way ConPTY redraws the screen.
#[tauri::command]
fn windows_build() -> Option<u32> {
    platform::windows_build()
}

/// Set once at startup, when the main window's backdrop is applied.
struct Backdrop(&'static str);

/// A folder from a pane (its shell's OSC 7 path): must be an absolute path
/// to a folder that exists, so nothing else gets opened.
fn checked_folder(path: &str) -> Result<std::path::PathBuf, String> {
    let p = std::path::PathBuf::from(path);
    if !p.is_absolute() {
        return Err(format!("not an absolute path: {path}"));
    }
    if !p.is_dir() {
        return Err(format!("no such folder: {path}"));
    }
    Ok(p)
}

/// What ⌘K can run in a pane's folder: its project's mise tasks, just
/// recipes, make targets and package.json scripts (see project.rs).
#[tauri::command]
async fn project_tasks(path: String) -> Result<project::Project, String> {
    let p = checked_folder(&path)?;
    tauri::async_runtime::spawn_blocking(move || project::load(&p))
        .await
        .map_err(|e| e.to_string())
}

/// The tool versions mise sets up in a pane's folder, as mise's JSON, for
/// the pane's title bar. None outside a mise project.
#[tauri::command]
async fn project_tools(path: String) -> Result<Option<String>, String> {
    let p = checked_folder(&path)?;
    tauri::async_runtime::spawn_blocking(move || project::tools(&p))
        .await
        .map_err(|e| e.to_string())
}

/// Open a pane's folder in Finder or File Explorer.
#[tauri::command]
fn reveal_folder(path: String) -> Result<(), String> {
    let p = checked_folder(&path)?;
    platform::open(&p.to_string_lossy())
}

/// Open a pane's folder in VS Code. Fails with vscode::NOT_INSTALLED when
/// it can't be found.
#[tauri::command]
async fn open_in_vscode(path: String) -> Result<(), String> {
    let p = checked_folder(&path)?;
    tauri::async_runtime::spawn_blocking(move || vscode::open(&p))
        .await
        .map_err(|e| e.to_string())?
}

/// Is VS Code installed? Panes show "Open in VS Code" only when it is.
#[tauri::command]
async fn vscode_installed() -> bool {
    tauri::async_runtime::spawn_blocking(vscode::installed).await.unwrap_or(false)
}

/// Show Finder's Get Info window (macOS) or the Properties dialog (Windows)
/// for a pane's folder.
#[tauri::command]
fn folder_info(path: String) -> Result<(), String> {
    let p = checked_folder(&path)?;
    platform::show_info(&p)
}

/// The Settings window (gear or Cmd+,): its own window, so it can sit beside
/// the main one while themes change live. Opens it, or brings it to the front.
/// Async so the window is built off the main thread's command handler.
#[tauri::command]
async fn open_settings(app: AppHandle, section: Option<String>) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        w.show().map_err(|e| e.to_string())?;
        return w.set_focus().map_err(|e| e.to_string());
    }
    let page = match section_anchor(section.as_deref()) {
        Some(s) => format!("settings.html#{s}"),
        None => "settings.html".to_string(),
    };
    let builder = tauri::WebviewWindowBuilder::new(&app, "settings", tauri::WebviewUrl::App(page.into()))
        .title("Settings")
        .inner_size(780.0, 560.0)
        .min_inner_size(620.0, 420.0);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    builder.build().map(|_| ()).map_err(|e| e.to_string())
}

/// A settings section name is a short lowercase word; anything else is dropped.
fn section_anchor(section: Option<&str>) -> Option<&str> {
    section.filter(|s| !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_lowercase()))
}

/// Settings > About > Report an Issue: open the issue page in the browser.
/// The URL is fixed here, so the frontend can't open anything else.
#[tauri::command]
fn open_issue_page() -> Result<(), String> {
    const URL: &str = "https://github.com/ValorOps/Vormux/issues/new";
    platform::open(URL)
}

/// Settings > Terminal: is Vormux the Mac's default terminal app?
#[tauri::command]
fn default_terminal_status(app: AppHandle) -> default_terminal::Status {
    default_terminal::status(&app.config().identifier)
}

/// Settings > Terminal: make Vormux the default terminal app (`on`), or give
/// scripts and ssh links back to Terminal. Returns the setting as it is now.
/// Async so the read-back wait (up to two seconds) runs off the main thread.
#[tauri::command]
async fn default_terminal_set(app: AppHandle, on: bool) -> Result<default_terminal::Status, String> {
    default_terminal::set_default(&app.config().identifier, on)
}

/// Scripts and ssh links Finder or a browser asked Vormux to open, oldest
/// first. Taking them empties the queue, so each one opens once.
#[tauri::command]
fn open_requests_take(queue: State<default_terminal::OpenQueue>) -> Vec<default_terminal::OpenRequest> {
    queue.0.lock().map(|mut q| std::mem::take(&mut *q)).unwrap_or_default()
}

// Shared entry point. `main.rs` calls `run()` on desktop; keeping the app in
// a library crate is the Tauri 2 convention so mobile targets can reuse it.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Bring saved data over from the old identifier before any window opens.
    migrate::run();
    tauri::Builder::default()
        // Notifications for sessions that need you (RKTTY-33).
        .plugin(tauri_plugin_notification::init())
        // Updates from GitHub Releases, checked against the public key in
        // tauri.conf.json, and the restart that finishes installing one.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Register app-wide state; any command can ask for it via State<PtyState>.
        .manage(PtyState::default())
        .manage(KeepAwake::default())
        .manage(default_terminal::OpenQueue::default())
        // The see-through backdrop behind the sidebar (vibrancy or Mica).
        .setup(|app| {
            let backdrop = app.get_webview_window("main").map_or("none", |w| platform::backdrop(&w));
            app.manage(Backdrop(backdrop));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty_spawn,
            pty_write,
            pty_write_bytes,
            pty_resize,
            pty_input_mode,
            pty_kill,
            pty_kill_all,
            kept_sessions_status,
            kept_sessions_end_all,
            scrollback_save,
            scrollback_forget,
            hosts_list,
            hosts_save,
            host_probe,
            ssh_config_hosts,
            agents_find,
            keep_awake,
            shell_name,
            local_shells,
            window_backdrop,
            windows_build,
            open_issue_page,
            open_settings,
            reveal_folder,
            folder_info,
            open_in_vscode,
            vscode_installed,
            project_tasks,
            project_tools,
            default_terminal_status,
            default_terminal_set,
            open_requests_take
        ])
        // `generate_context!` reads tauri.conf.json at compile time.
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        // `run` takes a callback for app lifecycle events. Kill the shells when
        // the window is destroyed and again (a no-op by then) on app exit, so
        // closing the window or quitting with Cmd+Q both clean up.
        .run(|app, event| match event {
            // Closing the main window closes Settings too, so the app quits.
            RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } if label == "main" => {
                if let Some(w) = app.get_webview_window("settings") {
                    let _ = w.close();
                }
                pty::shutdown(&app.state::<PtyState>());
                let _ = app.state::<KeepAwake>().set(false);
            }
            // A script double-clicked in Finder or an ssh:// link, when Vormux
            // is the default terminal app. Queue it for the window, which may
            // still be starting, and tell it there's something to open.
            #[cfg(target_os = "macos")]
            RunEvent::Opened { urls } => {
                use tauri::Emitter;
                let found: Vec<_> = urls.iter().filter_map(default_terminal::request_for).collect();
                if found.is_empty() {
                    return;
                }
                if let Ok(mut q) = app.state::<default_terminal::OpenQueue>().0.lock() {
                    q.extend(found);
                }
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
                let _ = app.emit_to("main", "open-requests", ());
            }
            RunEvent::Exit => {
                pty::shutdown(&app.state::<PtyState>());
                // Release Keep Awake; caffeinate's -w would too, a moment later.
                let _ = app.state::<KeepAwake>().set(false);
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::{checked_folder, section_anchor};

    #[test]
    fn settings_sections_are_plain_words() {
        assert_eq!(section_anchor(Some("hosts")), Some("hosts"));
        assert_eq!(section_anchor(Some("")), None);
        assert_eq!(section_anchor(Some("../x")), None);
        assert_eq!(section_anchor(None), None);
    }

    #[test]
    fn folders_must_be_absolute_and_exist() {
        let tmp = std::env::temp_dir();
        assert!(checked_folder(tmp.to_str().unwrap()).is_ok());
        assert!(checked_folder("relative/path").is_err());
        assert!(checked_folder("/no/such/folder/vormux-test").is_err());
        // A file is not a folder.
        let file = std::env::temp_dir().join("vormux-checked-folder-test");
        std::fs::write(&file, b"x").unwrap();
        assert!(checked_folder(file.to_str().unwrap()).is_err());
        let _ = std::fs::remove_file(file);
    }
}
