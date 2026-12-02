pub mod cli;
pub mod files;
pub mod format;
pub mod git;
mod launcher;
mod link;
mod lsp;
mod watch;

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use seam_git::Repo;
use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, RunEvent, State, TitleBarStyle, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window,
};
use tauri_plugin_dialog::DialogExt;

use files::{Content, Eol, Listing, Query, Saved, SearchResult};
use format::Formatted;
use git::GitState;
use watch::Watchers;

const WELCOME: &str = "welcome";
const SETTINGS: &str = "settings";
const SEAM_BUNDLE_ID: &str = "app.seam.desktop";

/// The app background (`--app` in Seam Dark), painted before the page loads.
const BACKGROUND: tauri::window::Color = tauri::window::Color(18, 19, 23, 255);

/// Which folder each window shows, by window label. Commands look the folder up here rather
/// than taking it from the page, so a window can only ever reach its own folder.
#[derive(Default)]
struct Folders(Mutex<HashMap<String, PathBuf>>);

impl Folders {
    fn root(&self, window: &Window) -> Result<PathBuf, String> {
        self.0
            .lock()
            .unwrap()
            .get(window.label())
            .cloned()
            .ok_or_else(|| "This window has no folder open.".to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FolderInfo {
    root: String,
    name: String,
}

// MARK: Windows

fn folder_label(root: &Path) -> String {
    let mut hasher = DefaultHasher::new();
    root.hash(&mut hasher);
    format!("folder-{:x}", hasher.finish())
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

/// Windows start hidden and the page shows itself after its first paint, so nobody sees a
/// blank webview. Show it anyway if the page never gets that far.
fn reveal_later(window: WebviewWindow) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        if !window.is_visible().unwrap_or(true) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
}

fn build_window(
    app: &AppHandle,
    label: &str,
    url: String,
    title: &str,
    size: (f64, f64),
) -> Result<WebviewWindow, String> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(size.0, size.1)
        .min_inner_size(640.0, 420.0)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(16.0, 24.0))
        .background_color(BACKGROUND)
        .visible(false)
        .build()
        .inspect(|window| reveal_later(window.clone()))
        .map_err(|error| error.to_string())
}

fn show_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let _ = build_window(
        app,
        SETTINGS,
        "index.html?view=settings".into(),
        "Seam Code Settings",
        (1000.0, 700.0),
    )
    .map(|window| window.center());
}

#[tauri::command]
fn open_settings_window(app: AppHandle) {
    show_settings(&app);
}

fn show_welcome(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WELCOME) {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let _ = build_window(
        app,
        WELCOME,
        "index.html?view=welcome".into(),
        "Seam Code",
        (780.0, 480.0),
    );
}

/// Opens `path` in its folder's window: a folder as itself, a file in its repository (or, outside
/// one, its own folder). A window already showing that folder is focused instead.
async fn open_path(
    app: &AppHandle,
    path: &Path,
    position: Option<link::Position>,
) -> Result<(), String> {
    let path = path
        .canonicalize()
        .map_err(|_| format!("{} doesn’t exist.", path.display()))?;
    let (root, file) = if path.is_dir() {
        (path, None)
    } else {
        let parent = path.parent().unwrap_or(Path::new("/")).to_path_buf();
        let root = Repo::top_level(&parent)
            .await
            .and_then(|top| top.canonicalize().ok())
            .unwrap_or(parent);
        let file = path
            .strip_prefix(&root)
            .ok()
            .map(|relative| relative.to_string_lossy().into_owned());
        (root, file)
    };

    let label = folder_label(&root);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.show();
        let _ = window.set_focus();
        if let Some(file) = file {
            let _ = app.emit_to(
                &label,
                "open-file",
                OpenFile {
                    path: file,
                    position,
                },
            );
        }
    } else {
        let mut url = format!("index.html?folder={}", encode(&root.to_string_lossy()));
        if let Some(file) = &file {
            url.push_str(&format!("&file={}", encode(file)));
            if let Some(position) = position {
                url.push_str(&format!(
                    "&line={}&column={}",
                    position.line, position.column
                ));
            }
        }
        let name = root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| root.to_string_lossy().into_owned());
        app.state::<Folders>()
            .0
            .lock()
            .unwrap()
            .insert(label.clone(), root.clone());
        build_window(app, &label, url, &name, (1360.0, 860.0))?;
    }

    if let Some(window) = app.get_webview_window(WELCOME) {
        let _ = window.close();
    }
    Ok(())
}

#[derive(Clone, Serialize)]
struct OpenFile {
    path: String,
    position: Option<link::Position>,
}

fn spawn_open(app: &AppHandle, path: PathBuf, position: Option<link::Position>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(message) = open_path(&app, &path, position).await {
            app.dialog()
                .message(message)
                .title("Couldn’t open")
                .show(|_| {});
        }
    });
}

fn pick_folder(app: &AppHandle) {
    let handle = app.clone();
    app.dialog().file().pick_folder(move |folder| {
        if let Some(path) = folder.and_then(|folder| folder.into_path().ok()) {
            spawn_open(&handle, path, None);
        }
    });
}

fn focused_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
}

// MARK: Commands

#[tauri::command]
fn folder_info(window: Window, folders: State<'_, Folders>) -> Result<FolderInfo, String> {
    let root = folders.root(&window)?;
    Ok(FolderInfo {
        name: root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        root: root.to_string_lossy().into_owned(),
    })
}

#[tauri::command(async)]
fn list_files(window: Window, folders: State<'_, Folders>) -> Result<Listing, String> {
    Ok(files::list(&folders.root(&window)?))
}

#[tauri::command(async)]
fn read_file(window: Window, folders: State<'_, Folders>, path: String) -> Result<Content, String> {
    files::read(&folders.root(&window)?, &path)
}

#[tauri::command(async)]
fn write_file(
    window: Window,
    folders: State<'_, Folders>,
    path: String,
    text: String,
    expected: Option<String>,
    eol: Eol,
    bom: bool,
) -> Result<Saved, String> {
    files::write(
        &folders.root(&window)?,
        &path,
        &text,
        expected.as_deref(),
        eol,
        bom,
    )
}

#[tauri::command(async)]
fn create_path(
    window: Window,
    folders: State<'_, Folders>,
    path: String,
    text: String,
    dir: bool,
) -> Result<(), String> {
    files::create(&folders.root(&window)?, &path, &text, dir)
}

#[tauri::command(async)]
fn rename_path(
    window: Window,
    folders: State<'_, Folders>,
    from: String,
    to: String,
) -> Result<(), String> {
    files::rename(&folders.root(&window)?, &from, &to)
}

#[tauri::command(async)]
fn trash_path(window: Window, folders: State<'_, Folders>, path: String) -> Result<(), String> {
    files::trash(&folders.root(&window)?, &path)
}

#[tauri::command(async)]
fn read_texts(
    window: Window,
    folders: State<'_, Folders>,
    paths: Vec<String>,
) -> Result<Vec<Option<String>>, String> {
    Ok(files::read_texts(&folders.root(&window)?, &paths))
}

#[tauri::command(async)]
fn search_files(
    window: Window,
    folders: State<'_, Folders>,
    query: Query,
) -> Result<SearchResult, String> {
    files::search(&folders.root(&window)?, &query)
}

#[tauri::command]
async fn git_state(
    window: Window,
    folders: State<'_, Folders>,
) -> Result<Option<GitState>, String> {
    let root = folders.root(&window)?;
    Ok(git::state(&root).await)
}

#[tauri::command]
async fn head_text(
    window: Window,
    folders: State<'_, Folders>,
    path: String,
) -> Result<Option<String>, String> {
    let root = folders.root(&window)?;
    files::resolve(&root, &path)?;
    Ok(git::head_text(&root, &path).await)
}

#[tauri::command]
async fn blame_line(
    window: Window,
    folders: State<'_, Folders>,
    path: String,
    line: u32,
    text: String,
) -> Result<Option<git::Blame>, String> {
    let root = folders.root(&window)?;
    files::resolve(&root, &path)?;
    Ok(git::blame_line(&root, &path, line, &text).await)
}

#[tauri::command]
async fn format_file(
    window: Window,
    folders: State<'_, Folders>,
    path: String,
    text: String,
) -> Result<Formatted, String> {
    let root = folders.root(&window)?;
    files::resolve(&root, &path)?;
    Ok(format::format(&root, &path, &text).await)
}

/// Opens a web or mail link from a Markdown preview in the user's browser or mail app.
#[tauri::command]
async fn open_link(url: String) -> Result<(), String> {
    let url = link::external(&url).ok_or("Only web and mail links open from here.")?;
    tokio::process::Command::new("/usr/bin/open")
        .arg(url.as_str())
        .status()
        .await
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Shows the folder in Seam, a separate app and process, the way Finder would open it there.
#[tauri::command]
async fn open_in_seam(window: Window, folders: State<'_, Folders>) -> Result<(), String> {
    let root = folders.root(&window)?;
    let status = tokio::process::Command::new("/usr/bin/open")
        .args(["-b", SEAM_BUNDLE_ID])
        .arg(&root)
        .status()
        .await
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("Seam isn’t installed. Get it from github.com/kevenleone/seam, then try again.".into())
    }
}

#[tauri::command]
async fn watch_folder(
    app: AppHandle,
    window: Window,
    folders: State<'_, Folders>,
    watchers: State<'_, Watchers>,
) -> Result<(), String> {
    let root = folders.root(&window)?;
    let git_dir = Repo::new(&root).git_dir().await.ok();
    watch::start(&app, &watchers, window.label(), &root, git_dir)
}

#[tauri::command]
fn open_folder_dialog(app: AppHandle) {
    pick_folder(&app);
}

#[tauri::command]
fn open_recent(app: AppHandle, path: String) {
    spawn_open(&app, PathBuf::from(path), None);
}

#[tauri::command]
async fn lsp_start(
    app: AppHandle,
    window: Window,
    folders: State<'_, Folders>,
    servers: State<'_, lsp::Servers>,
    language: String,
) -> Result<lsp::Started, String> {
    let root = folders.root(&window)?;
    lsp::start(&app, &servers, window.label(), &root, &language).await
}

#[tauri::command]
async fn lsp_install(
    window: Window,
    folders: State<'_, Folders>,
    language: String,
) -> Result<(), String> {
    let root = folders.root(&window)?;
    lsp::install(&root, &language).await
}

#[tauri::command]
fn lsp_send(
    window: Window,
    servers: State<'_, lsp::Servers>,
    language: String,
    message: serde_json::Value,
) -> Result<(), String> {
    lsp::send(&servers, window.label(), &language, &message)
}

#[tauri::command]
fn reveal_folder(path: String) {
    if Path::new(&path).is_dir() {
        let _ = std::process::Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn();
    }
}

// MARK: Menu

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, title: &str, accelerator: Option<&str>| {
        MenuItem::with_id(app, id, title, true, accelerator)
    };
    let name = &app.package_info().name;

    let app_menu = Submenu::with_items(
        app,
        name,
        true,
        &[
            &PredefinedMenuItem::about(app, Some(&format!("About {name}")), None)?,
            &PredefinedMenuItem::separator(app)?,
            &item("settings", "Settings…", Some("CmdOrCtrl+,"))?,
            &item(
                "install-cli",
                &format!("Install '{}' Command in PATH", cli::CLI_NAME),
                None,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some(&format!("Hide {name}")))?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &item("quit", &format!("Quit {name}"), Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("new-file", "New File", Some("CmdOrCtrl+N"))?,
            &item("open-folder", "Open Folder…", Some("CmdOrCtrl+O"))?,
            &item("open-recent", "Open Recent…", Some("Ctrl+R"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("save", "Save", Some("CmdOrCtrl+S"))?,
            &item("save-all", "Save All", Some("CmdOrCtrl+Alt+S"))?,
            &item("format", "Format Document", Some("Shift+Alt+F"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("close-editor", "Close Editor", Some("CmdOrCtrl+W"))?,
            &item("close-window", "Close Window", Some("CmdOrCtrl+Shift+W"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &item("find", "Find", Some("CmdOrCtrl+F"))?,
            &item("find-in-files", "Find in Files", Some("CmdOrCtrl+Shift+F"))?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item("commands", "Command Palette…", Some("CmdOrCtrl+Shift+P"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("show-files", "Files", Some("CmdOrCtrl+Shift+E"))?,
            &item("show-search", "Search", None)?,
            &item("show-changes", "Changes", Some("CmdOrCtrl+Shift+G"))?,
            &item("toggle-sidebar", "Toggle Sidebar", Some("CmdOrCtrl+B"))?,
            &item(
                "toggle-preview",
                "Toggle Markdown Preview",
                Some("CmdOrCtrl+Shift+V"),
            )?,
            &item(
                "toggle-panel",
                "Toggle Terminal and Problems",
                Some("Ctrl+`"),
            )?,
            &item("show-problems", "Problems", Some("CmdOrCtrl+Shift+M"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("zoom-in", "Bigger Code Text", Some("CmdOrCtrl+Equal"))?,
            &item("zoom-out", "Smaller Code Text", Some("CmdOrCtrl+Minus"))?,
            &item("zoom-reset", "Reset Code Text Size", Some("CmdOrCtrl+0"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("toggle-theme", "Toggle Light and Dark", None)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let go = Submenu::with_items(
        app,
        "Go",
        true,
        &[
            &item("quick-open", "Go to File…", Some("CmdOrCtrl+P"))?,
            &item(
                "go-to-symbol",
                "Go to Symbol in File…",
                Some("CmdOrCtrl+Shift+O"),
            )?,
            &item(
                "workspace-symbols",
                "Go to Symbol in Workspace…",
                Some("CmdOrCtrl+T"),
            )?,
            &item("go-to-line", "Go to Line…", Some("Ctrl+G"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("open-changes", "Open Changes", None)?,
            &item("open-in-seam", "Open in Seam", None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &view, &go, &window])
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "quit" => app.exit(0),
        "open-folder" => pick_folder(app),
        "install-cli" => launcher::install_from_menu(app),
        _ => match focused_window(app) {
            Some(window) => {
                let _ = window.emit_to(window.label(), "menu", id);
            }
            None if id == "settings" => show_settings(app),
            None if matches!(id, "new-file" | "open-recent") => show_welcome(app),
            None => {}
        },
    }
}

/// Folder and file arguments a development build was started with by `seam-code`.
fn launch_paths() -> Vec<PathBuf> {
    std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(PathBuf::from)
        .filter(|path| path.exists())
        .collect()
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Folders::default())
        .manage(Watchers::default())
        .manage(lsp::Servers::default())
        .menu(build_menu)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let app = window.app_handle();
                app.state::<Folders>()
                    .0
                    .lock()
                    .unwrap()
                    .remove(window.label());
                app.state::<Watchers>().stop(window.label());
                app.state::<lsp::Servers>().stop(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            folder_info,
            list_files,
            read_file,
            read_texts,
            write_file,
            create_path,
            rename_path,
            trash_path,
            search_files,
            git_state,
            head_text,
            blame_line,
            format_file,
            open_in_seam,
            open_link,
            watch_folder,
            open_folder_dialog,
            open_recent,
            lsp_start,
            lsp_install,
            lsp_send,
            open_settings_window,
            reveal_folder,
            launcher::cli_status,
            launcher::set_cli_installed,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let paths = launch_paths();
            for path in paths.iter().cloned() {
                spawn_open(&handle, path, None);
            }
            // Folders sent by Finder or `open` arrive just after launch; show the welcome
            // window only if none did.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(400)).await;
                if handle.webview_windows().is_empty() {
                    show_welcome(&handle);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Seam Code");

    app.run(|app, event| match event {
        // Closing the last window keeps Seam Code running, like Seam; Quit exits.
        RunEvent::ExitRequested {
            api, code: None, ..
        } => api.prevent_exit(),
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            for url in urls {
                if let Some((path, position)) = link::target(&url) {
                    spawn_open(app, path, position);
                } else if let Ok(path) = url.to_file_path() {
                    spawn_open(app, path, None);
                }
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => show_welcome(app),
        _ => {}
    });
}
