use std::path::PathBuf;

use seam_launch::Failure;
use serde::Serialize;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::cli::CLI_NAME;

#[derive(Serialize)]
pub struct CliStatus {
    installed: bool,
    name: &'static str,
}

pub fn install_from_menu<R: Runtime>(app: &AppHandle<R>) {
    let (kind, message) = match script(app).and_then(|script| {
        seam_launch::install(&script, CLI_NAME, &app.package_info().name)
    }) {
        Ok(link) => (
            MessageDialogKind::Info,
            format!(
                "Installed {}.\n\nRun `{CLI_NAME} .` in any folder to open it, or `{CLI_NAME} --help` for the rest.",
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
pub fn set_cli_installed(app: AppHandle, installed: bool) -> Result<CliStatus, String> {
    let name = app.package_info().name.clone();
    let outcome = script(&app).and_then(|script| {
        if installed {
            seam_launch::install(&script, CLI_NAME, &name).map(|_| ())
        } else {
            seam_launch::uninstall(&script, CLI_NAME, &name)
        }
    });

    match outcome {
        Ok(()) | Err(Failure::Cancelled) => Ok(status(&app)),
        Err(Failure::Reason(reason)) => Err(reason),
    }
}

fn status<R: Runtime>(app: &AppHandle<R>) -> CliStatus {
    CliStatus {
        installed: script(app).is_ok_and(|script| seam_launch::is_installed(&script, CLI_NAME)),
        name: CLI_NAME,
    }
}

fn script<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, Failure> {
    app.path()
        .resolve("resources/seam-code", BaseDirectory::Resource)
        .map_err(|error| {
            Failure::Reason(format!("The launcher is missing from this build: {error}"))
        })
}
