use std::path::{Path, PathBuf};
use std::process::Command;

pub const BIN_DIR: &str = "/usr/local/bin";

// The first argument is the prompt; the rest are one command, each quoted here
// so a path with a space or a quote in it cannot become a second command.
const ELEVATE: &str = r#"on run argv
    set command to ""
    repeat with part in rest of argv
        set command to command & quoted form of (part as text) & " "
    end repeat
    do shell script command with prompt (item 1 of argv) with administrator privileges
end run"#;

const LINK: &str = r#"/bin/mkdir -p "$1" && /bin/ln -sfn "$2" "$3""#;

pub enum Failure {
    /// The password prompt was dismissed: nothing changed and nothing to report.
    Cancelled,
    Reason(String),
}

pub fn link(name: &str) -> PathBuf {
    Path::new(BIN_DIR).join(name)
}

/// Whether `link` is a symlink that reaches `script`, not another copy's launcher.
pub fn points_at(link: &Path, script: &Path) -> bool {
    let is_link = std::fs::symlink_metadata(link)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false);

    match (std::fs::canonicalize(link), std::fs::canonicalize(script)) {
        (Ok(target), Ok(script)) => is_link && target == script,
        _ => false,
    }
}

pub fn is_installed(script: &Path, name: &str) -> bool {
    points_at(&link(name), script)
}

/// Links `name` in [`BIN_DIR`] to `script`, asking for a password only when it has to.
pub fn install(script: &Path, name: &str, app_name: &str) -> Result<PathBuf, Failure> {
    let link = link(name);

    // Only ever replace a link, which is what an earlier install or a moved app
    // leaves behind. A real file there is somebody else's program.
    let stale = match std::fs::symlink_metadata(&link) {
        Ok(metadata) if metadata.file_type().is_symlink() => true,
        Ok(_) => {
            return Err(Failure::Reason(format!(
                "{} already exists and is not a link {app_name} made, so it was left alone.",
                link.display()
            )));
        }
        Err(_) => false,
    };

    let _ = std::fs::create_dir_all(BIN_DIR);

    let plain = if stale {
        std::fs::remove_file(&link)
    } else {
        Ok(())
    }
    .and_then(|()| std::os::unix::fs::symlink(script, &link));

    if plain.is_err() {
        let (script, link) = (script.to_string_lossy(), link.to_string_lossy());

        elevate(
            &format!("{app_name} wants to add the “{name}” command to {BIN_DIR}."),
            &["/bin/sh", "-c", LINK, "sh", BIN_DIR, &script, &link],
        )?;
    }

    Ok(link)
}

pub fn uninstall(script: &Path, name: &str, app_name: &str) -> Result<(), Failure> {
    // A link to some other copy, or a program of the same name, is not ours.
    if !is_installed(script, name) {
        return Ok(());
    }

    let link = link(name);

    if std::fs::remove_file(&link).is_ok() {
        return Ok(());
    }

    elevate(
        &format!("{app_name} wants to remove the “{name}” command from {BIN_DIR}."),
        &["/bin/rm", "-f", &link.to_string_lossy()],
    )
}

/// Runs one command as an administrator, behind the system's password prompt.
fn elevate(prompt: &str, command: &[&str]) -> Result<(), Failure> {
    let output = Command::new("/usr/bin/osascript")
        .args(["-e", ELEVATE, prompt])
        .args(command)
        .output()
        .map_err(|error| Failure::Reason(manual(command, &error.to_string())))?;

    if output.status.success() {
        return Ok(());
    }

    let reason = String::from_utf8_lossy(&output.stderr);

    // AppleScript's `userCanceledErr`.
    if reason.contains("-128") {
        return Err(Failure::Cancelled);
    }

    Err(Failure::Reason(manual(command, reason.trim())))
}

fn manual(command: &[&str], reason: &str) -> String {
    let line = match command {
        [.., script, link] if command.contains(&LINK) => {
            format!("sudo mkdir -p {BIN_DIR} && sudo ln -sfn \"{script}\" \"{link}\"")
        }
        [.., link] => format!("sudo rm -f \"{link}\""),
        [] => String::new(),
    };

    format!("Could not write to {BIN_DIR} ({reason}).\n\nRun this in a terminal instead:\n\n{line}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_counts_only_when_it_reaches_this_script() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();

        let script = dir.join("seam");
        let other = dir.join("other");
        std::fs::write(&script, "").unwrap();
        std::fs::write(&other, "").unwrap();

        let ours = dir.join("ours");
        let theirs = dir.join("theirs");
        let dangling = dir.join("dangling");
        std::os::unix::fs::symlink(&script, &ours).unwrap();
        std::os::unix::fs::symlink(&other, &theirs).unwrap();
        std::os::unix::fs::symlink(dir.join("gone"), &dangling).unwrap();

        assert!(points_at(&ours, &script));
        assert!(!points_at(&theirs, &script));
        assert!(!points_at(&dangling, &script));
        assert!(!points_at(&script, &script));
        assert!(!points_at(&dir.join("absent"), &script));
    }
}
