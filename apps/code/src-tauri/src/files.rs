use std::collections::hash_map::DefaultHasher;
use std::hash::Hasher;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};

const MAX_EDITABLE: u64 = 10 * 1024 * 1024;
const MAX_SEARCHED: u64 = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 50_000;
const MAX_MATCHES: usize = 2_000;
const MAX_MATCHES_PER_FILE: usize = 200;
const BOM: &[u8] = b"\xEF\xBB\xBF";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub dir: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub entries: Vec<Entry>,
    pub truncated: bool,
}

/// A file as the editor holds it: text with `\n` line breaks, plus what it takes to write
/// it back byte for byte the way it was (line endings, byte-order mark).
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Content {
    #[serde(rename_all = "camelCase")]
    Text {
        text: String,
        hash: String,
        eol: Eol,
        bom: bool,
        read_only: bool,
    },
    Binary,
    #[serde(rename_all = "camelCase")]
    TooLarge {
        size: u64,
    },
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Saved {
    Saved {
        hash: String,
    },
    /// The file changed on disk since the editor read it; nothing was written.
    Conflict {
        hash: Option<String>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub text: String,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineMatch {
    pub line: usize,
    pub text: String,
    /// Start and end of each match in UTF-16 code units, the editor's own offsets.
    pub ranges: Vec<(usize, usize)>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMatches {
    pub path: String,
    pub lines: Vec<LineMatch>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub files: Vec<FileMatches>,
    pub truncated: bool,
}

pub fn hash(bytes: &[u8]) -> String {
    let mut hasher = DefaultHasher::new();
    hasher.write(bytes);
    format!("{:016x}-{}", hasher.finish(), bytes.len())
}

/// The absolute path for `relative` inside `root`, refusing anything that would land outside
/// it: `..`, absolute paths, and symlinks that lead out of the folder. `root` is canonical.
pub fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative_path = Path::new(relative);
    let plain = relative
        .split('/')
        .all(|part| !part.is_empty() && part != "." && part != "..");
    if !plain
        || relative_path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(format!("“{relative}” is not a path inside this folder."));
    }

    let joined = root.join(relative_path);
    let mut existing = joined.clone();
    let mut missing = Vec::new();
    while std::fs::symlink_metadata(&existing).is_err() {
        let Some(name) = existing.file_name().map(|name| name.to_os_string()) else {
            break;
        };
        missing.push(name);
        if !existing.pop() {
            break;
        }
    }

    let real = existing
        .canonicalize()
        .map_err(|error| format!("Couldn't read {relative}: {error}"))?;
    if !real.starts_with(root) {
        return Err(format!("{relative} leads outside this folder."));
    }

    Ok(missing
        .into_iter()
        .rev()
        .fold(real, |path, name| path.join(name)))
}

pub fn list(root: &Path) -> Listing {
    let mut entries = Vec::new();
    let mut truncated = false;

    for entry in walker(root).build().flatten() {
        if entry.depth() == 0 {
            continue;
        }
        if entries.len() >= MAX_ENTRIES {
            truncated = true;
            break;
        }
        let Some(path) = relative(root, entry.path()) else {
            continue;
        };
        let dir = entry.file_type().is_some_and(|kind| kind.is_dir());
        entries.push(Entry { path, dir });
    }

    entries.sort_by(|left, right| left.path.cmp(&right.path));
    Listing { entries, truncated }
}

pub fn read(root: &Path, relative: &str) -> Result<Content, String> {
    let path = resolve(root, relative)?;
    let size = std::fs::metadata(&path)
        .map_err(|error| format!("Couldn't read {relative}: {error}"))?
        .len();
    if size > MAX_EDITABLE {
        return Ok(Content::TooLarge { size });
    }

    let bytes =
        std::fs::read(&path).map_err(|error| format!("Couldn't read {relative}: {error}"))?;
    let read_only =
        std::fs::metadata(&path).is_ok_and(|metadata| metadata.permissions().readonly());
    Ok(decode(&bytes, read_only))
}

fn decode(bytes: &[u8], read_only: bool) -> Content {
    let bom = bytes.starts_with(BOM);
    let body = if bom { &bytes[BOM.len()..] } else { bytes };
    if body.iter().take(8000).any(|byte| *byte == 0) {
        return Content::Binary;
    }
    let Ok(text) = std::str::from_utf8(body) else {
        return Content::Binary;
    };
    let eol = if text.contains("\r\n") {
        Eol::Crlf
    } else {
        Eol::Lf
    };

    Content::Text {
        text: text.replace("\r\n", "\n"),
        hash: hash(bytes),
        eol,
        bom,
        read_only,
    }
}

fn encode(text: &str, eol: Eol, bom: bool) -> Vec<u8> {
    let mut bytes = if bom { BOM.to_vec() } else { Vec::new() };
    match eol {
        Eol::Lf => bytes.extend_from_slice(text.as_bytes()),
        Eol::Crlf => bytes.extend_from_slice(text.replace('\n', "\r\n").as_bytes()),
    }
    bytes
}

/// Writes through a temporary file and a rename, so a crash never leaves half a file, and
/// refuses when the file on disk is no longer the one the editor read (`expected`).
pub fn write(
    root: &Path,
    relative: &str,
    text: &str,
    expected: Option<&str>,
    eol: Eol,
    bom: bool,
) -> Result<Saved, String> {
    let mut path = resolve(root, relative)?;

    // Writing through a symlink keeps the link and changes the file it points at.
    if std::fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        path = path
            .canonicalize()
            .map_err(|error| format!("Couldn't follow {relative}: {error}"))?;
        if !path.starts_with(root) {
            return Err(format!("{relative} leads outside this folder."));
        }
    }

    let current = std::fs::read(&path).ok();
    let current_hash = current.as_deref().map(hash);
    if let Some(expected) = expected {
        if current_hash.as_deref() != Some(expected) {
            return Ok(Saved::Conflict { hash: current_hash });
        }
    }

    let bytes = encode(text, eol, bom);
    let dir = path
        .parent()
        .ok_or_else(|| format!("{relative} has no folder."))?;
    std::fs::create_dir_all(dir).map_err(|error| format!("Couldn't save {relative}: {error}"))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let temporary = dir.join(format!(".{name}.{}.seam-code", uuid::Uuid::new_v4()));

    let written = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        if let Ok(metadata) = std::fs::metadata(&path) {
            std::fs::set_permissions(&temporary, metadata.permissions())?;
        }
        std::fs::rename(&temporary, &path)
    })();

    if let Err(error) = written {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("Couldn't save {relative}: {error}"));
    }

    Ok(Saved::Saved { hash: hash(&bytes) })
}

const MAX_TYPE_SOURCE: u64 = 4 * 1024 * 1024;

/// The text of each path, or None for a path that is missing, binary, too large or outside the
/// folder. The TypeScript engine reads a project's sources and declaration files this way,
/// ignored folders such as node_modules included.
pub fn read_texts(root: &Path, paths: &[String]) -> Vec<Option<String>> {
    paths
        .iter()
        .map(|relative| {
            let path = resolve(root, relative).ok()?;
            let metadata = std::fs::metadata(&path).ok()?;
            if !metadata.is_file() || metadata.len() > MAX_TYPE_SOURCE {
                return None;
            }
            match decode(&std::fs::read(&path).ok()?, false) {
                Content::Text { text, .. } => Some(text),
                _ => None,
            }
        })
        .collect()
}

pub fn create(root: &Path, relative: &str, text: &str, dir: bool) -> Result<(), String> {
    let path = resolve(root, relative)?;
    if std::fs::symlink_metadata(&path).is_ok() {
        return Err(format!("{relative} already exists."));
    }
    if dir {
        return std::fs::create_dir_all(&path)
            .map_err(|error| format!("Couldn't create {relative}: {error}"));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Couldn't create {relative}: {error}"))?;
    }
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .and_then(|mut file| file.write_all(text.as_bytes()))
        .map_err(|error| format!("Couldn't create {relative}: {error}"))
}

pub fn rename(root: &Path, from: &str, to: &str) -> Result<(), String> {
    let source = resolve(root, from)?;
    let target = resolve(root, to)?;
    if std::fs::symlink_metadata(&target).is_ok() {
        return Err(format!("{to} already exists."));
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Couldn't rename {from}: {error}"))?;
    }
    std::fs::rename(&source, &target).map_err(|error| format!("Couldn't rename {from}: {error}"))
}

/// Moves `relative` to the Trash, where Finder can put it back.
pub fn trash(root: &Path, relative: &str) -> Result<(), String> {
    let path = resolve(root, relative)?;
    trash::delete(&path).map_err(|error| format!("Couldn't move {relative} to the Trash: {error}"))
}

pub fn search(root: &Path, query: &Query) -> Result<SearchResult, String> {
    let mut pattern = if query.regex {
        query.text.clone()
    } else {
        regex::escape(&query.text)
    };
    if query.whole_word {
        pattern = format!(r"\b(?:{pattern})\b");
    }
    let matcher = RegexBuilder::new(&pattern)
        .case_insensitive(!query.case_sensitive)
        .build()
        .map_err(|_| "That regular expression doesn’t parse.".to_string())?;

    let mut files = Vec::new();
    let mut total = 0;
    let mut truncated = false;

    for entry in walker(root).build().flatten() {
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        if entry
            .metadata()
            .is_ok_and(|metadata| metadata.len() > MAX_SEARCHED)
        {
            continue;
        }
        let Ok(bytes) = std::fs::read(entry.path()) else {
            continue;
        };
        let Content::Text { text, .. } = decode(&bytes, false) else {
            continue;
        };
        let Some(path) = relative(root, entry.path()) else {
            continue;
        };

        let mut lines = Vec::new();
        for (index, line) in text.split('\n').enumerate() {
            let ranges: Vec<(usize, usize)> = matcher
                .find_iter(line)
                .filter(|found| !found.is_empty())
                .map(|found| {
                    let start = line[..found.start()].encode_utf16().count();
                    (start, start + found.as_str().encode_utf16().count())
                })
                .collect();
            if ranges.is_empty() {
                continue;
            }
            total += ranges.len();
            lines.push(LineMatch {
                line: index + 1,
                text: line.chars().take(400).collect(),
                ranges,
            });
            if lines.len() >= MAX_MATCHES_PER_FILE || total >= MAX_MATCHES {
                break;
            }
        }

        if !lines.is_empty() {
            files.push(FileMatches { path, lines });
        }
        if total >= MAX_MATCHES {
            truncated = true;
            break;
        }
    }

    files.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(SearchResult { files, truncated })
}

/// Everything a developer would see in the folder: hidden files included, but not `.git`
/// and not what the repository ignores.
fn walker(root: &Path) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(true)
        .require_git(false)
        .filter_entry(|entry| entry.file_name() != ".git");
    builder
}

fn relative(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    Some(
        relative
            .components()
            .map(|component| component.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        (dir, root)
    }

    #[test]
    fn paths_stay_inside_the_folder() {
        let (_dir, root) = folder();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("escape")).unwrap();

        assert!(resolve(&root, "src/new.ts").is_ok());
        assert!(resolve(&root, "../secret").is_err());
        assert!(resolve(&root, "/etc/hosts").is_err());
        assert!(resolve(&root, "a/./b").is_err());
        assert!(resolve(&root, "escape/file").is_err());
    }

    #[test]
    fn saving_keeps_line_endings_bom_and_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let (_dir, root) = folder();
        let file = root.join("script.sh");
        std::fs::write(&file, b"\xEF\xBB\xBFecho one\r\necho two\r\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();

        let Content::Text {
            text,
            hash,
            eol,
            bom,
            ..
        } = read(&root, "script.sh").unwrap()
        else {
            panic!("expected text");
        };
        assert_eq!(text, "echo one\necho two\n");
        assert_eq!((eol, bom), (Eol::Crlf, true));

        let saved = write(&root, "script.sh", "echo three\n", Some(&hash), eol, bom).unwrap();
        assert!(matches!(saved, Saved::Saved { .. }));
        assert_eq!(std::fs::read(&file).unwrap(), b"\xEF\xBB\xBFecho three\r\n");
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o755
        );
    }

    #[test]
    fn a_file_changed_on_disk_is_not_overwritten() {
        let (_dir, root) = folder();
        std::fs::write(root.join("notes.md"), "mine\n").unwrap();
        let Content::Text { hash, .. } = read(&root, "notes.md").unwrap() else {
            panic!("expected text");
        };
        std::fs::write(root.join("notes.md"), "theirs\n").unwrap();

        let saved = write(
            &root,
            "notes.md",
            "mine, edited\n",
            Some(&hash),
            Eol::Lf,
            false,
        )
        .unwrap();
        assert!(matches!(saved, Saved::Conflict { .. }));
        assert_eq!(
            std::fs::read_to_string(root.join("notes.md")).unwrap(),
            "theirs\n"
        );
    }

    #[test]
    fn saving_through_a_symlink_changes_its_target() {
        let (_dir, root) = folder();
        std::fs::write(root.join("real.txt"), "old\n").unwrap();
        std::os::unix::fs::symlink(root.join("real.txt"), root.join("link.txt")).unwrap();

        write(&root, "link.txt", "new\n", None, Eol::Lf, false).unwrap();
        assert!(std::fs::symlink_metadata(root.join("link.txt"))
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(
            std::fs::read_to_string(root.join("real.txt")).unwrap(),
            "new\n"
        );
    }

    #[test]
    fn binary_files_are_not_opened_as_text() {
        let (_dir, root) = folder();
        std::fs::write(root.join("image.png"), [0x89, b'P', b'N', b'G', 0, 1, 2]).unwrap();
        assert!(matches!(read(&root, "image.png").unwrap(), Content::Binary));
    }

    #[test]
    fn listing_and_search_skip_git_and_ignored_files() {
        let (_dir, root) = folder();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join(".git/config"), "needle").unwrap();
        std::fs::write(root.join(".gitignore"), "build/\n").unwrap();
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(root.join("build/out.js"), "needle").unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(
            root.join("src/main.rs"),
            "fn main() {\n    let needle = \"é needle\";\n}\n",
        )
        .unwrap();

        let paths: Vec<String> = list(&root)
            .entries
            .into_iter()
            .map(|entry| entry.path)
            .collect();
        assert_eq!(paths, vec![".gitignore", "src", "src/main.rs"]);

        let query = Query {
            text: "needle".into(),
            case_sensitive: true,
            whole_word: true,
            regex: false,
        };
        let result = search(&root, &query).unwrap();
        assert_eq!(result.files.len(), 1);
        assert_eq!(result.files[0].path, "src/main.rs");
        assert_eq!(result.files[0].lines[0].line, 2);
        assert_eq!(result.files[0].lines[0].ranges, vec![(8, 14), (20, 26)]);
    }

    #[test]
    fn batch_reads_answer_none_for_anything_unreadable() {
        let (_dir, root) = folder();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("node_modules/pkg/index.d.ts"), "export {};\r\n").unwrap();
        std::fs::write(root.join("blob.bin"), [0, 1, 2]).unwrap();

        let texts = read_texts(
            &root,
            &[
                "node_modules/pkg/index.d.ts".into(),
                "missing.ts".into(),
                "blob.bin".into(),
                "../x".into(),
                "node_modules".into(),
            ],
        );
        assert_eq!(
            texts,
            vec![Some("export {};\n".into()), None, None, None, None]
        );
    }

    #[test]
    fn create_and_rename_refuse_to_replace_a_file() {
        let (_dir, root) = folder();
        create(&root, "src/a.ts", "a\n", false).unwrap();
        create(&root, "src/b.ts", "b\n", false).unwrap();
        assert!(create(&root, "src/a.ts", "", false).is_err());
        assert!(rename(&root, "src/a.ts", "src/b.ts").is_err());
        rename(&root, "src/a.ts", "lib/a.ts").unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("lib/a.ts")).unwrap(),
            "a\n"
        );
    }
}
