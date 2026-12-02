use std::path::{Path, PathBuf};

use seam_launch::Failure;
use serde::Serialize;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::git::GitError;

pub const CLI_NAME: &str = "seam";

#[derive(Serialize)]
pub struct CliStatus {
    installed: bool,
    name: &'static str,
}

pub fn install<R: Runtime>(app: &AppHandle<R>) {
    let (kind, message) = match try_install(app) {
        Ok(link) => (
            MessageDialogKind::Info,
            format!(
                "Installed {}.\n\nRun `{CLI_NAME}` in a repository to open its changes, or `{CLI_NAME} --help` for the rest.",
                link.display()
            ),
        ),
        Err(Failure::Cancelled) => return,
        Err(Failure::Reason(reason)) => (MessageDialogKind::Warning, reason),
    };

    app.dialog()
        .message(message)
        .title(format!("'{CLI_NAME}' Command"))
        .kind(kind)
        .show(|_| {});
}

#[tauri::command]
pub fn cli_status(app: AppHandle) -> CliStatus {
    status(&app)
}

// `async` because the password prompt blocks until it is answered.
#[tauri::command(async)]
pub fn set_cli_installed(app: AppHandle, installed: bool) -> Result<CliStatus, GitError> {
    let outcome = if installed {
        try_install(&app).map(|_| ())
    } else {
        script(&app)
            .and_then(|script| seam_launch::uninstall(&script, CLI_NAME, &app.package_info().name))
    };

    match outcome {
        Ok(()) | Err(Failure::Cancelled) => Ok(status(&app)),
        Err(Failure::Reason(reason)) => Err(GitError::new(reason)),
    }
}

fn status<R: Runtime>(app: &AppHandle<R>) -> CliStatus {
    CliStatus {
        installed: script(app).is_ok_and(|script| seam_launch::is_installed(&script, CLI_NAME)),
        name: CLI_NAME,
    }
}

pub(super) fn link() -> PathBuf {
    seam_launch::link(CLI_NAME)
}

pub(super) fn points_at(link: &Path, script: &Path) -> bool {
    seam_launch::points_at(link, script)
}

fn script<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, Failure> {
    app.path()
        .resolve("resources/seam", BaseDirectory::Resource)
        .map_err(|error| {
            Failure::Reason(format!("The launcher is missing from this build: {error}"))
        })
}

fn try_install<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, Failure> {
    seam_launch::install(&script(app)?, CLI_NAME, &app.package_info().name)
}
