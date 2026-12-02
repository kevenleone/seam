use std::path::PathBuf;

use serde::Serialize;
use tauri::Url;

pub const SCHEME: &str = "seam-code";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Position {
    pub line: u32,
    pub column: u32,
}

/// What a `seam-code://` link asks to open. Any web page can fire one, so a link names a file or
/// folder to show and at most a line to show it at; it never carries anything to run.
///
/// Two forms are read:
/// - `seam-code://open?path=/abs/file.py&line=12&column=3`
/// - `seam-code://file/abs/file.py:12:3`, the shape editors' `vscode://file/…` links use
pub fn target(url: &Url) -> Option<(PathBuf, Option<Position>)> {
    if url.scheme() != SCHEME {
        return None;
    }
    match url.host_str()? {
        "open" => {
            let query = |key: &str| {
                url.query_pairs()
                    .find(|(name, _)| name == key)
                    .map(|(_, value)| value.into_owned())
            };
            let path = PathBuf::from(query("path")?);
            let line = query("line").and_then(|line| line.parse().ok());
            let column = query("column").and_then(|column| column.parse().ok());
            absolute(path, line, column)
        }
        "file" => {
            let decoded = Url::parse(&format!("file://{}", url.path()))
                .ok()?
                .to_file_path()
                .ok()?;
            let text = decoded.to_string_lossy().into_owned();
            if decoded.exists() {
                return absolute(decoded, None, None);
            }
            let mut parts = text.rsplitn(3, ':');
            let last = parts.next()?.parse::<u32>().ok();
            let middle = parts.next();
            match (middle.map(|part| part.parse::<u32>()), parts.next()) {
                (Some(Ok(line)), Some(path)) => absolute(path.into(), Some(line), last),
                _ => match text.rsplit_once(':') {
                    Some((path, _)) if last.is_some() => absolute(path.into(), last, None),
                    _ => absolute(decoded, None, None),
                },
            }
        }
        _ => None,
    }
}

/// A link from a page that may go to the browser or mail app: web and mail addresses only, never
/// a file, an app's own scheme, or anything `open` would run.
pub fn external(link: &str) -> Option<Url> {
    let url = Url::parse(link).ok()?;
    matches!(url.scheme(), "http" | "https" | "mailto").then_some(url)
}

fn absolute(
    path: PathBuf,
    line: Option<u32>,
    column: Option<u32>,
) -> Option<(PathBuf, Option<Position>)> {
    path.is_absolute().then(|| {
        let position = line.filter(|line| *line > 0).map(|line| Position {
            line,
            column: column.filter(|column| *column > 0).unwrap_or(1),
        });
        (path, position)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(link: &str) -> Option<(PathBuf, Option<Position>)> {
        target(&Url::parse(link).unwrap())
    }

    #[test]
    fn an_open_link_names_a_path_and_a_line() {
        assert_eq!(
            read("seam-code://open?path=/tmp/my%20project/a.py&line=12"),
            Some((
                "/tmp/my project/a.py".into(),
                Some(Position {
                    line: 12,
                    column: 1
                })
            ))
        );
        assert_eq!(
            read("seam-code://open?path=/tmp/a.py"),
            Some(("/tmp/a.py".into(), None))
        );
    }

    #[test]
    fn a_file_link_carries_line_and_column_after_the_path() {
        assert_eq!(
            read("seam-code://file/tmp/a%20b/main.rs:40:7"),
            Some((
                "/tmp/a b/main.rs".into(),
                Some(Position {
                    line: 40,
                    column: 7
                })
            ))
        );
        assert_eq!(
            read("seam-code://file/tmp/missing.rs"),
            Some(("/tmp/missing.rs".into(), None))
        );
        assert_eq!(
            read("seam-code://file/tmp/main.rs:40"),
            Some((
                "/tmp/main.rs".into(),
                Some(Position {
                    line: 40,
                    column: 1
                })
            ))
        );
    }

    #[test]
    fn only_web_and_mail_links_leave_the_app() {
        assert!(external("https://example.com/a?b=c").is_some());
        assert!(external("mailto:someone@example.com").is_some());
        assert!(external("file:///Applications/Calculator.app").is_none());
        assert!(external("seam-code://open?path=/tmp/a").is_none());
        assert!(external("/etc/passwd").is_none());
        assert!(external("-a Terminal").is_none());
    }

    #[test]
    fn links_without_an_absolute_path_or_from_elsewhere_open_nothing() {
        assert_eq!(read("seam-code://open?path=relative/a.py"), None);
        assert_eq!(read("seam-code://open?line=3"), None);
        assert_eq!(read("seam-code://run?path=/tmp/a.py"), None);
        assert_eq!(read("cursor://file/tmp/a.py:3"), None);
    }
}
