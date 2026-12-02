use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

const MAX_PATHS: usize = 300;

#[derive(Default)]
pub struct Watchers(Mutex<HashMap<String, Debouncer<RecommendedWatcher>>>);

impl Watchers {
    pub fn stop(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FsChanged {
    /// Changed paths relative to the folder; empty with `overflow` when too many changed to list.
    paths: Vec<String>,
    overflow: bool,
    /// HEAD, the index or a ref moved: the change gutter and statuses need git again.
    git: bool,
}

pub fn start(
    app: &AppHandle,
    watchers: &Watchers,
    label: &str,
    root: &Path,
    git_dir: Option<PathBuf>,
) -> Result<(), String> {
    let emitter = app.clone();
    let target = label.to_string();
    let folder = root.to_path_buf();
    let repository = git_dir.clone();

    let mut debouncer = new_debouncer(
        Duration::from_millis(200),
        move |result: DebounceEventResult| {
            let Ok(events) = result else { return };
            let mut change = FsChanged {
                paths: Vec::new(),
                overflow: false,
                git: false,
            };

            for event in events {
                if let Some(inside) = repository
                    .as_ref()
                    .and_then(|dir| event.path.strip_prefix(dir).ok())
                {
                    let inside = inside.to_string_lossy();
                    // Object writes and lock files are noise; the ref or index update that follows matters.
                    if !(inside.starts_with("objects")
                        || inside.starts_with("logs")
                        || inside.ends_with(".lock"))
                    {
                        change.git = true;
                    }
                    continue;
                }
                let Ok(relative) = event.path.strip_prefix(&folder) else {
                    continue;
                };
                let relative = relative.to_string_lossy().replace('\\', "/");
                if relative.is_empty()
                    || relative.ends_with(".seam-code")
                    || relative.split('/').any(|part| part == ".git")
                {
                    continue;
                }
                if change.paths.len() >= MAX_PATHS {
                    change.overflow = true;
                    continue;
                }
                change.paths.push(relative);
            }

            if change.overflow {
                change.paths.clear();
            }
            if change.git || change.overflow || !change.paths.is_empty() {
                let _ = emitter.emit_to(&target, "fs-changed", change);
            }
        },
    )
    .map_err(|error| error.to_string())?;

    debouncer
        .watcher()
        .watch(root, RecursiveMode::Recursive)
        .map_err(|error| error.to_string())?;
    if let Some(dir) = git_dir.filter(|dir| !dir.starts_with(root)) {
        let _ = debouncer.watcher().watch(&dir, RecursiveMode::Recursive);
    }

    watchers
        .0
        .lock()
        .unwrap()
        .insert(label.to_string(), debouncer);
    Ok(())
}
