use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Formatted {
    Text {
        text: String,
    },
    /// No formatter for this kind of file.
    Unsupported,
    Missing {
        tool: String,
    },
    Failed {
        message: String,
    },
}

/// Formats Rust, Go and (when the folder configures it) Python with the tools installed for the user (rustfmt, gofmt, ruff or
/// black), read from the login shell's PATH. Directories inside the project are left out of
/// that PATH, so opening a folder never runs a program the folder itself provides.
pub async fn format(root: &Path, relative: &str, text: &str) -> Formatted {
    let file = root.join(relative);
    let dir = file.parent().unwrap_or(root).to_path_buf();
    let extension = file.extension().and_then(|ext| ext.to_str()).unwrap_or("");
    let env = seam_git::process::base_env().await;
    let search_path = env.get("PATH").cloned().unwrap_or_default();

    let candidates: Vec<(&str, Vec<String>)> = match extension {
        "rs" => vec![(
            "rustfmt",
            vec![
                "--edition".into(),
                rust_edition(root, &dir),
                "--emit".into(),
                "stdout".into(),
            ],
        )],
        "go" => vec![("gofmt", vec![])],
        "py" | "pyi" if !uses_python_formatter(root) => return Formatted::Unsupported,
        "py" | "pyi" => vec![
            (
                "ruff",
                vec![
                    "format".into(),
                    "--stdin-filename".into(),
                    relative.into(),
                    "-".into(),
                ],
            ),
            (
                "black",
                vec![
                    "--quiet".into(),
                    "--stdin-filename".into(),
                    relative.into(),
                    "-".into(),
                ],
            ),
        ],
        _ => return Formatted::Unsupported,
    };

    let Some((tool, program, args)) = candidates.iter().find_map(|(tool, args)| {
        which(tool, &search_path, root).map(|program| (*tool, program, args))
    }) else {
        return Formatted::Missing {
            tool: candidates
                .iter()
                .map(|(tool, _)| *tool)
                .collect::<Vec<_>>()
                .join(" or "),
        };
    };

    let child = Command::new(&program)
        .args(args)
        .current_dir(&dir)
        .env_clear()
        .envs(env.iter())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(error) => {
            return Formatted::Failed {
                message: format!("{tool}: {error}"),
            }
        }
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(text.as_bytes()).await;
    }

    match tokio::time::timeout(Duration::from_secs(10), child.wait_with_output()).await {
        Err(_) => Formatted::Failed {
            message: format!("{tool} took longer than 10 seconds."),
        },
        Ok(Err(error)) => Formatted::Failed {
            message: format!("{tool}: {error}"),
        },
        Ok(Ok(output)) if !output.status.success() => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let first = stderr
                .lines()
                .find(|line| !line.trim().is_empty())
                .unwrap_or("failed");
            Formatted::Failed {
                message: format!("{tool}: {first}"),
            }
        }
        Ok(Ok(output)) => match String::from_utf8(output.stdout) {
            Ok(text) => Formatted::Text { text },
            Err(_) => Formatted::Failed {
                message: format!("{tool} wrote something that isn’t UTF-8."),
            },
        },
    }
}

pub(crate) fn which(tool: &str, search_path: &str, root: &Path) -> Option<PathBuf> {
    search_path
        .split(':')
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .filter(|dir| !dir.canonicalize().is_ok_and(|real| real.starts_with(root)))
        .map(|dir| dir.join(tool))
        .find(|candidate| candidate.is_file())
}

/// Python has no one canonical style, so a folder is formatted only when it configures one.
fn uses_python_formatter(root: &Path) -> bool {
    if root.join("ruff.toml").is_file() || root.join(".ruff.toml").is_file() {
        return true;
    }
    std::fs::read_to_string(root.join("pyproject.toml"))
        .is_ok_and(|manifest| manifest.contains("[tool.ruff") || manifest.contains("[tool.black"))
}

/// rustfmt alone assumes the 2015 edition; cargo fmt would use the crate's. Read it from the
/// nearest Cargo.toml inside the folder.
fn rust_edition(root: &Path, dir: &Path) -> String {
    let edition = regex::Regex::new(r#"(?m)^\s*edition\s*=\s*"(\d{4})""#).expect("valid pattern");
    let mut current = Some(dir);
    while let Some(folder) = current {
        if !folder.starts_with(root) {
            break;
        }
        if let Ok(manifest) = std::fs::read_to_string(folder.join("Cargo.toml")) {
            if let Some(found) = edition.captures(&manifest) {
                return found[1].to_string();
            }
        }
        current = folder.parent();
    }
    "2021".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tools_inside_the_project_are_never_picked() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let inside = root.join("bin");
        std::fs::create_dir_all(&inside).unwrap();
        std::fs::write(inside.join("gofmt"), "").unwrap();

        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("gofmt"), "").unwrap();

        let path = format!("{}:{}", inside.display(), outside.path().display());
        assert_eq!(
            which("gofmt", &path, &root),
            Some(outside.path().join("gofmt"))
        );
        assert_eq!(which("gofmt", &inside.display().to_string(), &root), None);
    }

    #[test]
    fn the_edition_comes_from_the_nearest_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join("crate/src")).unwrap();
        std::fs::write(
            root.join("crate/Cargo.toml"),
            "[package]\nedition = \"2024\"\n",
        )
        .unwrap();

        assert_eq!(rust_edition(&root, &root.join("crate/src")), "2024");
        assert_eq!(rust_edition(&root, &root), "2021");
    }
}
