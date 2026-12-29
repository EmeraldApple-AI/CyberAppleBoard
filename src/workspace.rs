//! Workspace resolution.
//!
//! A portable copy must keep working on a machine whose `Documents` folder is missing,
//! redirected, denied by security software, or otherwise unusable. Prefer the documented
//! `%USERPROFILE%\Documents\CyberAppleBoard` location, then fall back to per-user application
//! data / profile / temp locations rather than refusing to start.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_DIR_NAME: &str = "CyberAppleBoard";

/// Resolution result: the directory actually in use plus a human-readable note when the
/// documented default had to be skipped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Workspace {
    pub path: PathBuf,
    pub fallback_note: Option<String>,
}

fn env_dir(key: &str) -> Option<PathBuf> {
    std::env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn non_empty_abs(raw: &str, cwd: &Path) -> PathBuf {
    let p = PathBuf::from(raw.trim());
    if p.is_absolute() {
        p
    } else {
        cwd.join(p)
    }
}

/// Create the directory if needed and prove we can actually write into it. `create_dir_all`
/// alone is not enough on Windows: an existing folder may still deny writes (or a dangling
/// shell redirection may make child creation fail), which would break saving later.
fn prepare_dir(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| e.to_string())?;
    if !path.is_dir() {
        return Err("path exists but is not a directory".to_string());
    }
    probe_writable(path)
}

fn probe_writable(dir: &Path) -> Result<(), String> {
    for attempt in 0..4u32 {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let probe = dir.join(format!(
            ".cyberapple-write-probe-{}-{}-{}.tmp",
            std::process::id(),
            stamp,
            attempt
        ));
        match OpenOptions::new().write(true).create_new(true).open(&probe) {
            Ok(mut file) => {
                let written = file.write_all(b"probe").and_then(|_| file.flush());
                drop(file);
                let _ = fs::remove_file(&probe);
                return written.map_err(|e| e.to_string());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("could not allocate a write probe".to_string())
}

/// Resolve the workspace using explicit paths, so tests do not depend on real environment.
///
/// `explicit` is honored strictly (CLI `--data-dir`): no silent relocation for an explicit
/// automation path. Without it the documented default is preferred, then per-user fallbacks.
pub fn resolve_workspace_from(
    explicit: Option<&str>,
    home: &Path,
    local_app_data: &Path,
    roaming_app_data: &Path,
    temp: &Path,
    cwd: &Path,
) -> Result<Workspace, String> {
    if let Some(raw) = explicit {
        let path = non_empty_abs(raw, cwd);
        return match prepare_dir(&path) {
            Ok(()) => Ok(Workspace { path, fallback_note: None }),
            Err(e) => Err(format!("cannot create workspace {}: {e}", path.display())),
        };
    }

    let primary = home.join("Documents").join(DEFAULT_DIR_NAME);
    let candidates = [
        primary.clone(),
        local_app_data.join(DEFAULT_DIR_NAME).join("Workspace"),
        roaming_app_data.join(DEFAULT_DIR_NAME).join("Workspace"),
        home.join(DEFAULT_DIR_NAME),
        temp.join(DEFAULT_DIR_NAME).join("Workspace"),
    ];

    let mut seen = HashSet::new();
    let mut failures: Vec<String> = Vec::new();
    for candidate in candidates {
        if !seen.insert(candidate.clone()) {
            continue;
        }
        match prepare_dir(&candidate) {
            Ok(()) => {
                let note = if candidate == primary {
                    None
                } else {
                    Some(format!(
                        "{} unavailable ({}); using {}",
                        primary.display(),
                        failures.join("; "),
                        candidate.display()
                    ))
                };
                return Ok(Workspace { path: candidate, fallback_note: note });
            }
            Err(e) => failures.push(format!("{}: {e}", candidate.display())),
        }
    }

    Err(format!(
        "cannot create workspace directory; tried {}",
        failures.join("; ")
    ))
}

/// Resolve from the live environment.
pub fn resolve_workspace(explicit: Option<&str>) -> Result<Workspace, String> {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    if explicit.is_some() {
        return resolve_workspace_from(explicit, &cwd, &cwd, &cwd, &cwd, &cwd);
    }

    let home = env_dir("USERPROFILE")
        .or_else(|| env_dir("HOME"))
        .unwrap_or_else(|| cwd.clone());
    let local_app_data = env_dir("LOCALAPPDATA").unwrap_or_else(|| home.join("AppData").join("Local"));
    let roaming_app_data = env_dir("APPDATA").unwrap_or_else(|| home.join("AppData").join("Roaming"));
    let temp = std::env::temp_dir();

    resolve_workspace_from(None, &home, &local_app_data, &roaming_app_data, &temp, &cwd)
}

/// First candidate that currently exists as a directory. Used to seed native file dialogs
/// with a guaranteed-valid starting folder; an absent folder makes the OS dialog show a
/// "path was not found" warning instead of opening.
pub fn first_existing_dir(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|p| p.is_dir()).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "cyberapple-workspace-test-{}-{}-{}",
            name,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&base).unwrap();
        base
    }

    #[test]
    fn preferred_documents_workspace_is_created_when_possible() {
        let root = sandbox("preferred");
        let home = root.join("home");
        fs::create_dir_all(&home).unwrap();
        let local = root.join("local");
        let roaming = root.join("roaming");
        let temp = root.join("temp");
        let cwd = root.join("cwd");
        for p in [&local, &roaming, &temp, &cwd] {
            fs::create_dir_all(p).unwrap();
        }

        let got = resolve_workspace_from(None, &home, &local, &roaming, &temp, &cwd).unwrap();
        assert_eq!(got.path, home.join("Documents").join("CyberAppleBoard"));
        assert!(got.path.is_dir());
        assert!(got.fallback_note.is_none());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn falls_back_when_documents_entry_is_not_a_directory() {
        let root = sandbox("blocked-documents");
        let home = root.join("home");
        fs::create_dir_all(&home).unwrap();
        // Make `home\Documents` a file: this is the portable-PC failure mode where
        // create_dir_all cannot build the documented default.
        fs::write(home.join("Documents"), b"not a directory").unwrap();
        let local = root.join("local");
        let roaming = root.join("roaming");
        let temp = root.join("temp");
        let cwd = root.join("cwd");
        for p in [&local, &roaming, &temp, &cwd] {
            fs::create_dir_all(p).unwrap();
        }

        let got = resolve_workspace_from(None, &home, &local, &roaming, &temp, &cwd).unwrap();
        assert_eq!(got.path, local.join("CyberAppleBoard").join("Workspace"));
        assert!(got.path.is_dir());
        assert!(got.fallback_note.as_deref().unwrap_or("").contains("unavailable"));
        // Fallback remains writable.
        fs::write(got.path.join("probe-write"), b"ok").unwrap();
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn explicit_data_dir_failure_is_not_silently_relocated() {
        let root = sandbox("explicit");
        let cwd = root.join("cwd");
        fs::create_dir_all(&cwd).unwrap();
        fs::write(cwd.join("blocked"), b"file").unwrap();

        let err = resolve_workspace_from(Some("blocked/board"), &cwd, &cwd, &cwd, &cwd, &cwd).unwrap_err();
        assert!(err.contains("cannot create workspace"));
        assert!(err.contains("blocked"));
        assert_eq!(fs::read(cwd.join("blocked")).unwrap(), b"file");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn dialog_seed_never_returns_missing_directory() {
        let root = sandbox("dialog");
        let present = root.join("present");
        fs::create_dir_all(&present).unwrap();
        let gone = root.join("gone");

        let got = first_existing_dir(&[gone.clone(), present.clone()]).unwrap();
        assert_eq!(got, present);
        assert!(first_existing_dir(&[gone]).is_none());
        fs::remove_dir_all(&root).unwrap();
    }
}
