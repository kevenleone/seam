use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const CLI_NAME: &str = "seam-code";

const HELP: &str = "Open a folder or a file in Seam Code.

Usage:
  seam-code [path ...]

  seam-code             open the current folder
  seam-code .           the same
  seam-code src/app.ts  open the file, in its repository's window

Options:
  -h, --help     show this help
  -v, --version  print the version";

pub fn main() -> ! {
    let args: Vec<String> = std::env::args().skip(2).collect();
    std::process::exit(run(&args))
}

fn run(args: &[String]) -> i32 {
    if args.iter().any(|arg| arg == "-h" || arg == "--help") {
        println!("{HELP}");
        return 0;
    }
    if args.iter().any(|arg| arg == "-v" || arg == "--version") {
        println!("{CLI_NAME} {}", env!("CARGO_PKG_VERSION"));
        return 0;
    }
    if let Some(option) = args.iter().find(|arg| arg.starts_with('-')) {
        eprintln!("{CLI_NAME}: unknown option {option}\n\n{HELP}");
        return 2;
    }

    let Ok(cwd) = std::env::current_dir() else {
        eprintln!("{CLI_NAME}: the current folder no longer exists");
        return 1;
    };
    let requested: Vec<&str> = if args.is_empty() {
        vec!["."]
    } else {
        args.iter().map(String::as_str).collect()
    };

    let mut paths = Vec::new();
    for arg in requested {
        match cwd.join(arg).canonicalize() {
            Ok(path) => paths.push(path),
            Err(_) => {
                eprintln!("{CLI_NAME}: {arg}: No such file or directory");
                return 1;
            }
        }
    }

    launch(&paths)
}

fn launch(paths: &[PathBuf]) -> i32 {
    let Ok(exe) = std::env::current_exe() else {
        eprintln!("{CLI_NAME}: couldn't tell where Seam Code is installed");
        return 1;
    };

    if let Some(bundle) = bundle_of(&exe) {
        return match Command::new("/usr/bin/open")
            .arg("-a")
            .arg(&bundle)
            .args(paths)
            .status()
        {
            Ok(status) => status.code().unwrap_or(1),
            Err(error) => {
                eprintln!("{CLI_NAME}: couldn't open Seam Code: {error}");
                1
            }
        };
    }

    // A development build has no bundle for `open` to reach, so it starts another copy.
    let started = Command::new(&exe)
        .args(paths)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn();
    match started {
        Ok(_) => 0,
        Err(error) => {
            eprintln!("{CLI_NAME}: couldn't start Seam Code: {error}");
            1
        }
    }
}

/// `…/Seam Code.app` when `exe` is `…/Seam Code.app/Contents/MacOS/<binary>`.
fn bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let is_bundle = macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && bundle.extension()? == "app";
    is_bundle.then(|| bundle.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_bundle_only_for_a_bundled_binary() {
        assert_eq!(
            bundle_of(Path::new(
                "/Applications/Seam Code.app/Contents/MacOS/seam-code"
            )),
            Some(PathBuf::from("/Applications/Seam Code.app"))
        );
        assert_eq!(
            bundle_of(Path::new(
                "/repo/apps/code/src-tauri/target/debug/seam-code"
            )),
            None
        );
    }

    #[test]
    fn rejects_unknown_options_and_missing_paths() {
        assert_eq!(run(&["--wat".into()]), 2);
        assert_eq!(run(&["/definitely/not/here".into()]), 1);
    }
}
