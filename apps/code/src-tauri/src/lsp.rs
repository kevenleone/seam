use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;

use crate::format::which;

/// The language servers Seam Code speaks to, first installed one wins.
pub fn candidates(language: &str) -> &'static [(&'static str, &'static [&'static str])] {
    match language {
        "rust" => &[("rust-analyzer", &[])],
        "go" => &[("gopls", &[])],
        "python" => &[
            ("basedpyright-langserver", &["--stdio"]),
            ("pyright-langserver", &["--stdio"]),
            ("pylsp", &[]),
        ],
        _ => &[],
    }
}

/// The official command that installs `language`'s server, and the toolchain it comes with.
pub fn installer(language: &str) -> Option<(&'static str, &'static [&'static str], &'static str)> {
    match language {
        "rust" => Some((
            "rustup",
            &["component", "add", "rust-analyzer"],
            "Rust (rustup)",
        )),
        "go" => Some(("go", &["install", "golang.org/x/tools/gopls@latest"], "Go")),
        "python" => Some(("npm", &["install", "-g", "pyright"], "Node.js")),
        _ => None,
    }
}

/// Variables a server runs with on top of the login shell's. rust-analyzer runs `cargo check`,
/// which would otherwise create `target/` inside the project; its builds go to `cache` instead,
/// unless the user already chose a target folder for every project.
fn analysis_env(
    language: &str,
    cache: &Path,
    root: &Path,
    env: &HashMap<String, String>,
) -> Vec<(String, String)> {
    if language != "rust" || env.contains_key("CARGO_TARGET_DIR") {
        return Vec::new();
    }
    let folder = crate::files::hash(root.to_string_lossy().as_bytes());
    let target = cache.join("rust-analyzer").join(folder);
    vec![(
        "CARGO_TARGET_DIR".to_string(),
        target.to_string_lossy().into_owned(),
    )]
}

/// PATH plus where `go install` puts programs, which is often left off PATH.
fn server_path(env: &HashMap<String, String>) -> String {
    let mut path = env.get("PATH").cloned().unwrap_or_default();
    let home = env.get("HOME").cloned().unwrap_or_default();
    let go_bin = env.get("GOBIN").cloned().or_else(|| {
        env.get("GOPATH")
            .and_then(|gopath| gopath.split(':').next().map(|first| format!("{first}/bin")))
    });
    for extra in go_bin.into_iter().chain([format!("{home}/go/bin")]) {
        if !extra.is_empty() && !path.split(':').any(|dir| dir == extra) {
            path.push(':');
            path.push_str(&extra);
        }
    }
    path
}

/// Runs the official install command for `language`'s server from the login shell, in the home
/// folder so nothing in the opened project takes part.
pub async fn install(root: &Path, language: &str) -> Result<(), String> {
    let (tool, args, toolchain) = installer(language).ok_or("No installer for this language.")?;
    let env = seam_git::process::base_env().await;
    let search_path = env.get("PATH").cloned().unwrap_or_default();
    let program = which(tool, &search_path, root)
        .ok_or_else(|| format!("{tool} isn’t on your PATH. Install {toolchain} first."))?;
    let home = env.get("HOME").cloned().unwrap_or_else(|| "/".into());
    let run = Command::new(program)
        .args(args)
        .current_dir(home)
        .env_clear()
        .envs(env)
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(std::time::Duration::from_secs(600), run)
        .await
        .map_err(|_| format!("{tool} took longer than ten minutes and was stopped."))?
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&output.stderr);
    let last = text.lines().rev().find(|line| !line.trim().is_empty());
    Err(last.unwrap_or("The install failed.").trim().to_string())
}

struct Server {
    // Held so the process lives as long as its entry; dropping it kills the server.
    _child: Child,
    send: mpsc::UnboundedSender<Vec<u8>>,
}

/// Running servers by window label and language; dropping one kills its process.
#[derive(Default)]
pub struct Servers(Mutex<HashMap<(String, String), Server>>);

impl Servers {
    pub fn stop(&self, label: &str) {
        self.0
            .lock()
            .unwrap()
            .retain(|(owner, _), _| owner != label);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Started {
    Running { name: String },
    Missing { names: Vec<String> },
}

#[derive(Clone, Serialize)]
struct Incoming {
    language: String,
    message: Value,
}

#[derive(Clone, Serialize)]
struct Exited {
    language: String,
    name: String,
    error: String,
}

/// Starts the language server for `language` in `root` for this window.
/// The server comes from the login shell's PATH, never from a folder inside the project.
pub async fn start(
    app: &AppHandle,
    servers: &Servers,
    label: &str,
    root: &Path,
    language: &str,
) -> Result<Started, String> {
    let key = (label.to_string(), language.to_string());
    // A page that reloads starts over, so whatever server it had before is replaced.
    servers.0.lock().unwrap().remove(&key);

    let env = seam_git::process::base_env().await;
    let search_path = server_path(env);
    let options = candidates(language);
    let Some((name, program, args)) = options.iter().find_map(|(name, args)| {
        which(name, &search_path, root).map(|program| (*name, program, *args))
    }) else {
        return Ok(Started::Missing {
            names: options.iter().map(|(name, _)| name.to_string()).collect(),
        });
    };

    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;
    let extra = analysis_env(language, &cache, root, env);
    let mut child = spawn(&program, args, root, env, &extra).map_err(|error| error.to_string())?;
    let stdout = child.stdout.take().ok_or("The server has no output.")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("The server has no error output.")?;
    let mut stdin = child.stdin.take().ok_or("The server has no input.")?;
    let (send, mut outgoing) = mpsc::unbounded_channel::<Vec<u8>>();

    tauri::async_runtime::spawn(async move {
        while let Some(bytes) = outgoing.recv().await {
            if stdin.write_all(&bytes).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
    });

    let errors = tauri::async_runtime::spawn(async move {
        let mut text = String::new();
        let _ = BufReader::new(stderr).read_to_string(&mut text).await;
        let mut start = text.len().saturating_sub(2000);
        while !text.is_char_boundary(start) {
            start += 1;
        }
        text[start..].trim().to_string()
    });

    let (app, owner, language_id) = (app.clone(), label.to_string(), language.to_string());
    tauri::async_runtime::spawn(async move {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(message)) = read_message(&mut reader).await {
            let _ = app.emit_to(
                &owner,
                "lsp",
                Incoming {
                    language: language_id.clone(),
                    message,
                },
            );
        }
        let error = errors.await.unwrap_or_default();
        let _ = app.emit_to(
            &owner,
            "lsp-exit",
            Exited {
                language: language_id,
                name: name.to_string(),
                error,
            },
        );
    });

    servers.0.lock().unwrap().insert(
        key,
        Server {
            _child: child,
            send,
        },
    );
    Ok(Started::Running {
        name: name.to_string(),
    })
}

pub fn send(servers: &Servers, label: &str, language: &str, message: &Value) -> Result<(), String> {
    let running = servers.0.lock().unwrap();
    let server = running
        .get(&(label.to_string(), language.to_string()))
        .ok_or("The language server isn’t running.")?;
    server
        .send
        .send(frame(message))
        .map_err(|_| "The language server stopped.".to_string())
}

fn spawn(
    program: &PathBuf,
    args: &[&str],
    root: &Path,
    env: &HashMap<String, String>,
    extra: &[(String, String)],
) -> std::io::Result<Child> {
    Command::new(program)
        .args(args)
        .current_dir(root)
        .env_clear()
        .envs(env)
        .envs(extra.iter().map(|(key, value)| (key, value)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
}

/// The base protocol's framing: a Content-Length header, a blank line, then the JSON body.
pub fn frame(message: &Value) -> Vec<u8> {
    let body = message.to_string();
    let mut bytes = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    bytes.extend_from_slice(body.as_bytes());
    bytes
}

/// Reads one framed message; `None` once the stream ends. A body that isn't JSON is skipped.
pub async fn read_message<R: AsyncBufRead + Unpin>(
    reader: &mut R,
) -> std::io::Result<Option<Value>> {
    loop {
        let mut length = None;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).await? == 0 {
                return Ok(None);
            }
            let line = line.trim_end();
            if line.is_empty() {
                if length.is_some() {
                    break;
                }
                continue;
            }
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("content-length") {
                    length = value.trim().parse::<usize>().ok();
                }
            }
        }
        let mut body = vec![0; length.unwrap_or(0)];
        reader.read_exact(&mut body).await?;
        if let Ok(message) = serde_json::from_slice(&body) {
            return Ok(Some(message));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn messages_survive_framing_including_multibyte_text() {
        let first = json!({ "id": 1, "result": { "contents": "fn größe() → u8" } });
        let second = json!({ "method": "textDocument/publishDiagnostics", "params": {} });
        let mut bytes = frame(&first);
        bytes.extend(b"Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n");
        bytes.extend(frame(&second));
        let mut reader = BufReader::new(bytes.as_slice());

        assert_eq!(read_message(&mut reader).await.unwrap(), Some(first));
        assert_eq!(read_message(&mut reader).await.unwrap(), Some(second));
        assert_eq!(read_message(&mut reader).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_body_that_is_not_json_is_skipped() {
        let mut bytes = b"Content-Length: 5\r\n\r\nhello".to_vec();
        bytes.extend(frame(&json!({ "id": 2 })));
        let mut reader = BufReader::new(bytes.as_slice());

        assert_eq!(
            read_message(&mut reader).await.unwrap(),
            Some(json!({ "id": 2 }))
        );
    }

    #[test]
    fn go_install_output_is_searched_even_when_off_path() {
        let env = HashMap::from([
            ("PATH".to_string(), "/usr/bin".to_string()),
            ("HOME".to_string(), "/Users/me".to_string()),
            ("GOPATH".to_string(), "/opt/go:/other".to_string()),
        ]);

        assert_eq!(server_path(&env), "/usr/bin:/opt/go/bin:/Users/me/go/bin");
    }

    #[test]
    fn rust_analyzer_builds_outside_the_project() {
        let env = HashMap::new();
        let extra = analysis_env("rust", Path::new("/cache"), Path::new("/work/app"), &env);

        assert_eq!(extra.len(), 1);
        assert_eq!(extra[0].0, "CARGO_TARGET_DIR");
        assert!(extra[0].1.starts_with("/cache/rust-analyzer/"));
        assert!(analysis_env("go", Path::new("/cache"), Path::new("/work/app"), &env).is_empty());

        let chosen = HashMap::from([("CARGO_TARGET_DIR".to_string(), "/builds".to_string())]);
        assert!(
            analysis_env("rust", Path::new("/cache"), Path::new("/work/app"), &chosen).is_empty()
        );
    }

    #[test]
    fn each_language_names_its_servers() {
        assert_eq!(candidates("rust")[0].0, "rust-analyzer");
        assert_eq!(candidates("go")[0].0, "gopls");
        assert!(candidates("python")
            .iter()
            .any(|(name, args)| *name == "pyright-langserver" && args == &["--stdio"]));
        assert!(candidates("markdown").is_empty());
    }
}
