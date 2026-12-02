use std::collections::HashMap;
use std::path::Path;

use seam_git::models::{ChangeKind, FileChange};
use seam_git::process::RunOptions;
use seam_git::Repo;
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: String,
    pub status: &'static str,
    pub from: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitState {
    pub branch: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub changes: Vec<Change>,
}

/// The repository's state as the folder sees it: paths relative to the folder, which may be
/// a subfolder of the work tree. None outside a repository.
pub async fn state(root: &Path) -> Option<GitState> {
    let top = Repo::top_level(root).await?;
    let prefix = root
        .strip_prefix(&top)
        .ok()?
        .to_string_lossy()
        .replace('\\', "/");
    let status = Repo::new(&top).status().await.ok()?;

    // One letter per file; a conflict outranks what is unstaged, which outranks the index.
    let mut by_path: HashMap<String, Change> = HashMap::new();
    let groups = [
        &status.untracked,
        &status.staged,
        &status.unstaged,
        &status.conflicted,
    ];
    for change in groups.into_iter().flatten() {
        let Some(path) = inside(&prefix, &change.path) else {
            continue;
        };
        by_path.insert(path.clone(), to_change(path, &prefix, change));
    }

    let mut changes: Vec<Change> = by_path.into_values().collect();
    changes.sort_by(|left, right| left.path.cmp(&right.path));

    Some(GitState {
        branch: status.branch.head.clone(),
        ahead: status.branch.ahead,
        behind: status.branch.behind,
        changes,
    })
}

/// The file as it is in HEAD, with `\n` line breaks; None when HEAD doesn't have it.
pub async fn head_text(root: &Path, relative: &str) -> Option<String> {
    let spec = format!("HEAD:./{relative}");
    let output = Repo::new(root)
        .run_with(
            &["show", &spec],
            RunOptions {
                read: true,
                allow_failure: true,
                ..Default::default()
            },
        )
        .await
        .ok()?;
    if output.code != 0 {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    Some(
        text.strip_prefix('\u{feff}')
            .unwrap_or(&text)
            .replace("\r\n", "\n"),
    )
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Blame {
    pub author: String,
    pub commit: String,
    /// Seconds since the epoch.
    pub time: i64,
    pub summary: String,
    pub uncommitted: bool,
}

/// Who last changed `line` (1-based) of the buffer `text`, which may hold unsaved edits.
pub async fn blame_line(root: &Path, relative: &str, line: u32, text: &str) -> Option<Blame> {
    let range = format!("{line},{line}");
    let output = Repo::new(root)
        .run_with(
            &[
                "blame",
                "--porcelain",
                "-L",
                &range,
                "--contents",
                "-",
                "--",
                relative,
            ],
            RunOptions {
                read: true,
                allow_failure: true,
                stdin: Some(text),
                ..Default::default()
            },
        )
        .await
        .ok()?;
    if output.code != 0 {
        return None;
    }
    parse_blame(&String::from_utf8_lossy(&output.stdout))
}

fn parse_blame(porcelain: &str) -> Option<Blame> {
    let mut lines = porcelain.lines();
    let commit = lines.next()?.split(' ').next()?.to_string();
    let mut blame = Blame {
        uncommitted: commit.bytes().all(|byte| byte == b'0'),
        commit,
        author: String::new(),
        time: 0,
        summary: String::new(),
    };
    for line in lines {
        if line.starts_with('\t') {
            break;
        }
        match line.split_once(' ') {
            Some(("author", value)) => blame.author = value.to_string(),
            Some(("author-time", value)) => blame.time = value.parse().unwrap_or(0),
            Some(("summary", value)) => blame.summary = value.to_string(),
            _ => {}
        }
    }
    Some(blame)
}

fn inside(prefix: &str, path: &str) -> Option<String> {
    if prefix.is_empty() {
        return Some(path.to_string());
    }
    path.strip_prefix(prefix)?
        .strip_prefix('/')
        .map(str::to_string)
}

fn to_change(path: String, prefix: &str, change: &FileChange) -> Change {
    let status = match change.kind {
        ChangeKind::Added | ChangeKind::Copied => "A",
        ChangeKind::Modified | ChangeKind::TypeChanged => "M",
        ChangeKind::Deleted => "D",
        ChangeKind::Renamed => "R",
        ChangeKind::Untracked => "U",
        ChangeKind::Conflicted => "C",
    };
    let from = change
        .original_path
        .as_deref()
        .map(|original| inside(prefix, original).unwrap_or_else(|| original.to_string()));
    Change { path, status, from }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blame_reads_author_time_and_summary() {
        let porcelain = "4f1c2e0a 3 3 1\nauthor Ada\nauthor-mail <ada@example.com>\nauthor-time 1700000000\nauthor-tz +0000\nsummary feat: add parser\nfilename src/a.rs\n\tlet x = 1;\n";
        assert_eq!(
            parse_blame(porcelain),
            Some(Blame {
                author: "Ada".into(),
                commit: "4f1c2e0a".into(),
                time: 1_700_000_000,
                summary: "feat: add parser".into(),
                uncommitted: false,
            })
        );
    }

    #[test]
    fn a_line_not_yet_committed_says_so() {
        let porcelain = "0000000000000000000000000000000000000000 1 1 1\nauthor Not Committed Yet\nauthor-time 1700000000\nsummary Version of src/a.rs from src/a.rs\n\tx\n";
        assert!(parse_blame(porcelain).unwrap().uncommitted);
    }
}
