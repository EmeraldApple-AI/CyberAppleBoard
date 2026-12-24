#![windows_subsystem = "windows"]

use std::env;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const APP_NAME: &str = "CyberApple Board";
const UNINSTALL_KEY: &str = r"HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CyberAppleBoard";

const BOARD_EXE: &[u8] = include_bytes!("../payload/CyberAppleBoard.exe");
const SAMPLE_BOARD: &[u8] = include_bytes!("../payload/cyberapple-welcome.cboard");
const README: &[u8] = include_bytes!("../../README.md");
const LICENSE: &[u8] = include_bytes!("../../LICENSE");
const DOC_MCP: &[u8] = include_bytes!("../../docs/MCP.md");
const DOC_HTTP: &[u8] = include_bytes!("../../docs/HTTP_API.md");
const DOC_ARCHIVE: &[u8] = include_bytes!("../../docs/ARCHIVE_FORMAT.md");
const DOC_PACKAGING: &[u8] = include_bytes!("../../docs/PACKAGING.md");
const DOC_SCREEN: &[u8] = include_bytes!("../../docs/cyberapple-board.png");

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: *mut c_void, text: *const u16, caption: *const u16, flags: u32) -> i32;
        fn GetForegroundWindow() -> *mut c_void;
    }

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    pub fn notify(text: &str, title: &str, error: bool) {
        let t = wide(text);
        let c = wide(title);
        let flags = 0x0 | if error { 0x10 } else { 0x40 };
        unsafe {
            MessageBoxW(GetForegroundWindow(), t.as_ptr(), c.as_ptr(), flags);
        }
    }
}

#[derive(Default, Debug)]
struct Args {
    silent: bool,
    uninstall: bool,
    help: bool,
    dir: Option<PathBuf>,
}

fn parse_args() -> Result<Args, String> {
    let argv: Vec<String> = env::args().skip(1).collect();
    let mut a = Args::default();
    let mut i = 0usize;
    while i < argv.len() {
        let arg = argv[i].as_str();
        let low = arg.to_ascii_lowercase();
        if low == "/s" || low == "/silent" || low == "--silent" {
            a.silent = true;
        } else if low == "/uninstall" || low == "--uninstall" || low == "-uninstall" {
            a.uninstall = true;
        } else if low == "/?" || low == "/help" || low == "--help" || low == "-h" {
            a.help = true;
        } else if let Some(v) = arg.strip_prefix("/D=").or_else(|| arg.strip_prefix("--dir=")).or_else(|| arg.strip_prefix("/dir=")) {
            let v = v.trim().trim_matches('"');
            if v.is_empty() {
                return Err("missing directory after /D= or --dir=".into());
            }
            a.dir = Some(PathBuf::from(v));
        } else if low == "/d" || low == "--dir" {
            i += 1;
            if i >= argv.len() {
                return Err("missing directory after --dir".into());
            }
            a.dir = Some(PathBuf::from(argv[i].trim().trim_matches('"')));
        } else {
            return Err(format!("unknown option '{arg}'"));
        }
        i += 1;
    }
    Ok(a)
}

fn default_install_dir() -> Result<PathBuf, String> {
    let base = env::var_os("LOCALAPPDATA").map(PathBuf::from).ok_or("LOCALAPPDATA is not set")?;
    Ok(base.join("Programs").join("CyberAppleBoard"))
}

fn clean_dir(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("install directory must be absolute: {}", path.display()));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err("install directory must not contain . or .. components".into());
    }
    if path.file_name().is_none() {
        return Err("install directory must name a folder".into());
    }
    if path.to_string_lossy().trim().is_empty() {
        return Err("install directory is empty".into());
    }
    Ok(path.to_path_buf())
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn powershell_hidden(script: &str) -> Result<String, String> {
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script])
        .output()
        .map_err(|e| format!("could not launch PowerShell: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if !out.status.success() {
        let msg = stderr.trim();
        return Err(format!("PowerShell failed: {}", if msg.is_empty() { stdout.trim() } else { msg }));
    }
    Ok(stdout.trim().to_string())
}

fn log_path() -> PathBuf {
    env::temp_dir().join("cyberapple-setup.log")
}

fn log(line: &str) {
    let path = log_path();
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{line}");
    }
}

fn write_file(path: &Path, bytes: &[u8]) -> Result<u64, String> {
    fs::write(path, bytes).map_err(|e| {
        let hint = if e.raw_os_error() == Some(5) || e.raw_os_error() == Some(32) {
            " (is CyberAppleBoard running? Close it and try again)"
        } else if e.raw_os_error() == Some(3) {
            " (folder missing or is a file)"
        } else {
            ""
        };
        format!("write {}: {}{hint}", path.display(), e)
    })?;
    Ok(bytes.len() as u64)
}

fn shortcuts_exist(dir: &Path) -> Result<bool, String> {
    let exe = dir.join("CyberAppleBoard.exe").to_string_lossy().to_string();
    let script = format!(
        "$ws = New-Object -ComObject WScript.Shell; $desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CyberApple Board.lnk'; $progs = Join-Path ([Environment]::GetFolderPath('Programs')) 'CyberApple Board.lnk'; $ok = $true; foreach ($s in @($desk, $progs)) {{ if (!(Test-Path -LiteralPath $s)) {{ $ok = $false }} else {{ $w = $ws.CreateShortcut($s); if ($w.TargetPath -ne {} ) {{ $ok = $false }} }} }}; if ($ok) {{ Write-Output 'OK' }} else {{ Write-Output 'MISSING' }}",
        ps_quote(&exe)
    );
    let out = powershell_hidden(&script)?;
    if out.trim() == "OK" {
        Ok(true)
    } else {
        Ok(false)
    }
}

fn install(args: &Args) -> Result<(), String> {
    let dir = match &args.dir {
        Some(p) => clean_dir(p)?,
        None => default_install_dir()?,
    };
    log(&format!("install start dir={}", dir.display()));
    fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let samples = dir.join("samples");
    fs::create_dir_all(&samples).map_err(|e| format!("create {}: {e}", samples.display()))?;

    let exe_path = dir.join("CyberAppleBoard.exe");
    let mut total: u64 = 0;
    total += write_file(&exe_path, BOARD_EXE)?;
    total += write_file(&samples.join("cyberapple-welcome.cboard"), SAMPLE_BOARD)?;
    total += write_file(&dir.join("README.md"), README)?;
    total += write_file(&dir.join("LICENSE"), LICENSE)?;
    let docs = dir.join("docs");
    fs::create_dir_all(&docs).map_err(|e| format!("create {}: {e}", docs.display()))?;
    total += write_file(&docs.join("MCP.md"), DOC_MCP)?;
    total += write_file(&docs.join("HTTP_API.md"), DOC_HTTP)?;
    total += write_file(&docs.join("ARCHIVE_FORMAT.md"), DOC_ARCHIVE)?;
    total += write_file(&docs.join("PACKAGING.md"), DOC_PACKAGING)?;
    total += write_file(&docs.join("cyberapple-board.png"), DOC_SCREEN)?;

    // Copy this installer binary as the installed uninstaller.
    let me = env::current_exe().map_err(|e| format!("locate running installer: {e}"))?;
    let uninst_exe = dir.join("Uninstall.exe");
    fs::copy(&me, &uninst_exe).map_err(|e| format!("copy uninstaller to {}: {e}", uninst_exe.display()))?;
    total += fs::metadata(&uninst_exe).map_err(|e| format!("stat uninstaller: {e}"))?.len();

    // Desktop + Start Menu shortcuts, using WScript.Shell so no extra tools are needed.
    let icon_loc = format!("{},0", exe_path.to_string_lossy());
    let shortcut_script = format!(
        "$ws = New-Object -ComObject WScript.Shell; \
         $exe = {}; $wd = {}; $icon = {}; \
         $names = @( (Join-Path ([Environment]::GetFolderPath('Desktop')) 'CyberApple Board.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'CyberApple Board.lnk') ); \
         foreach ($p in $names) {{ $s = $ws.CreateShortcut($p); $s.TargetPath = $exe; $s.WorkingDirectory = $wd; $s.IconLocation = $icon; $s.Description = 'CyberApple Board - local whiteboard, workflow and MCP automation'; $s.Save() }}",
        ps_quote(&exe_path.to_string_lossy()),
        ps_quote(&dir.to_string_lossy()),
        ps_quote(&icon_loc),
    );
    powershell_hidden(&shortcut_script)?;
    if !shortcuts_exist(&dir)? {
        return Err("shortcuts were created but failed verification".into());
    }

    // Add a per-user Apps & Features uninstall entry (HKCU, no admin).
    let uninstall_cmd = format!("\"{}\" /uninstall", uninst_exe.display());
    let quiet_cmd = format!("\"{}\" /uninstall /S", uninst_exe.display());
    let est_kb = std::cmp::max(1u64, total / 1024);
    let reg_script = format!(
        "$k = {}; New-Item -ItemType Directory -Path $k -Force | Out-Null; \
         $s = 'CyberApple Board'; $v = {}; $loc = {}; $icon = {}; $u = {}; $q = {}; \
         New-ItemProperty -Path $k -Name 'DisplayName' -Value $s -PropertyType String -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'DisplayVersion' -Value $v -PropertyType String -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'Publisher' -Value 'CyberApple Board contributors' -PropertyType String -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'DisplayIcon' -Value $icon -PropertyType String -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'InstallLocation' -Value $loc -PropertyType String -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'UninstallString' -Value $u -PropertyType String -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'QuietUninstallString' -Value $q -PropertyType String -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'EstimatedSize' -Value {} -PropertyType DWord -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'VersionMajor' -Value 0 -PropertyType DWord -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'VersionMinor' -Value 1 -PropertyType DWord -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'NoModify' -Value 1 -PropertyType DWord -Force | Out-Null; \
         New-ItemProperty -Path $k -Name 'NoRepair' -Value 1 -PropertyType DWord -Force | Out-Null",
        ps_quote(UNINSTALL_KEY),
        ps_quote(VERSION),
        ps_quote(&dir.to_string_lossy()),
        ps_quote(&exe_path.to_string_lossy()),
        ps_quote(&uninstall_cmd),
        ps_quote(&quiet_cmd),
        est_kb
    );
    powershell_hidden(&reg_script)?;

    let status = Command::new("reg.exe")
        .args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\CyberAppleBoard", "/v", "InstallLocation"])
        .output();
    match status {
        Ok(o) if o.status.success() => {}
        _ => return Err("could not verify uninstall registration".into()),
    }

    log(&format!("install ok dir={} bytes={}", dir.display(), total));
    Ok(())
}

fn uninstall(args: &Args) -> Result<(), String> {
    let dir = match &args.dir {
        Some(p) => clean_dir(p)?,
        None => {
            // Prefer the folder that actually contains this Uninstall.exe so custom /D= installs
            // uninstall themselves correctly even when invoked directly (without /D=).
            let me = env::current_exe().map_err(|e| format!("locate uninstaller: {e}"))?;
            let is_uninstaller = me
                .file_name()
                .map(|n| n.to_string_lossy().eq_ignore_ascii_case("Uninstall.exe"))
                .unwrap_or(false);
            if is_uninstaller {
                let parent = me.parent().ok_or("uninstaller has no parent folder")?.to_path_buf();
                clean_dir(&parent)?
            } else {
                default_install_dir()?
            }
        }
    };
    log(&format!("uninstall start dir={}", dir.display()));

    // Safety: only delete a folder that actually holds our installation marker.
    let marker = dir.join("CyberAppleBoard.exe");
    if dir.exists() && !marker.exists() {
        return Err(format!(
            "refusing to remove {}: CyberAppleBoard.exe is not present there",
            dir.display()
        ));
    }

    // Remove shortcuts and Add/Remove Programs entry now (synchronous, verifiable).
    let sync_script = format!(
        "$ws = New-Object -ComObject WScript.Shell; \
         $desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CyberApple Board.lnk'; \
         $progs = Join-Path ([Environment]::GetFolderPath('Programs')) 'CyberApple Board.lnk'; \
         foreach ($p in @($desk, $progs)) {{ if (Test-Path -LiteralPath $p) {{ Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }} }}; \
         $key = {}; \
         if (Test-Path -LiteralPath $key) {{ Remove-Item -LiteralPath $key -Recurse -Force -ErrorAction SilentlyContinue }}; \
         $cache = Join-Path $env:LOCALAPPDATA 'CyberAppleBoard'; \
         if (Test-Path -LiteralPath $cache) {{ Remove-Item -LiteralPath $cache -Recurse -Force -ErrorAction SilentlyContinue }}",
        ps_quote(UNINSTALL_KEY)
    );
    powershell_hidden(&sync_script)?;

    // Verify registry + shortcuts are gone.
    let reg_gone = Command::new("reg.exe")
        .args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\CyberAppleBoard"])
        .output()
        .map(|o| !o.status.success())
        .unwrap_or(false);
    if !reg_gone {
        return Err("uninstaller could not remove the Apps & Features registry entry".into());
    }
    if shortcuts_exist(&dir).unwrap_or(false) {
        return Err("uninstaller could not remove shortcuts".into());
    }

    if dir.exists() {
        // Let this process exit before the folder disappears; cleanup retries until locks release.
        let cache = std::env::var_os("LOCALAPPDATA")
            .map(|d| PathBuf::from(d).join("CyberAppleBoard"))
            .unwrap_or_default();
        let cleanup = format!(
            "$targets = @({}, {}); for($i=0;$i -lt 30;$i++){{ Start-Sleep -Milliseconds 250; foreach($t in $targets){{ if(Test-Path -LiteralPath $t){{ Remove-Item -LiteralPath $t -Recurse -Force -ErrorAction SilentlyContinue }} }} }}",
            ps_quote(&dir.to_string_lossy()),
            ps_quote(&cache.to_string_lossy())
        );
        let spawned = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", &cleanup])
            .spawn()
            .map_err(|e| format!("schedule folder cleanup: {e}"))?;
        log(&format!("cleanup scheduled pid={}", spawned.id()));
        let _ = spawned; // allow process to outlive this one
    } else {
        log("install dir already absent");
    }
    Ok(())
}

fn usage() -> &'static str {
    "Usage:\n  CyberAppleBoard-Setup.exe [/S] [/D=<folder>]\n  CyberAppleBoard-Setup.exe /uninstall [/S] [/D=<folder>]\n\n  /S            silent (no completion dialog)\n  /D=<folder>   install location (default %LOCALAPPDATA%\\Programs\\CyberAppleBoard)\n  /uninstall    remove program files, shortcuts and Apps & Features entry\n\nYour boards in Documents\\CyberAppleBoard are never deleted."
}

fn main() {
    let args = match parse_args() {
        Ok(a) => a,
        Err(e) => {
            log(&format!("args error: {e}"));
            if !env::args().any(|x| x.eq_ignore_ascii_case("/S") || x.eq_ignore_ascii_case("--silent")) {
                notify_dialog(&format!("{e}\n\n{}", usage()), APP_NAME, true);
            }
            std::process::exit(4);
        }
    };
    if args.help {
        notify_dialog(&usage(), &format!("{APP_NAME} Setup {VERSION}"), false);
        return;
    }
    let _ = fs::remove_file(log_path());

    let result = if args.uninstall { uninstall(&args) } else { install(&args) };

    match result {
        Ok(()) => {
            log("exit=0");
            if !args.silent {
                let text = if args.uninstall {
                    "CyberApple Board was disconnected.\n\nProgram files, shortcuts and the Apps & Features entry were removed.\nYour boards in Documents\\CyberAppleBoard were kept.".to_string()
                } else {
                    let dir = args.dir.clone().unwrap_or_else(|| default_install_dir().unwrap_or_default());
                    format!(
                        "CyberApple Board {VERSION} is installed at:\n{}\n\nOpen it from the Desktop or Start Menu shortcut.\nIts local MCP endpoint lives at http://127.0.0.1:47821/mcp whenever a board is open.\n\nUninstall later from Apps & Features or the Uninstall.exe in that folder.",
                        dir.display()
                    )
                };
                notify_dialog(&text, APP_NAME, false);
            }
        }
        Err(e) => {
            log(&format!("exit=2 error={e}"));
            if !args.silent {
                notify_dialog(&format!("CyberApple Board setup failed:\n\n{e}"), APP_NAME, true);
            }
            std::process::exit(2);
        }
    }
}

fn notify_dialog(text: &str, title: &str, error: bool) {
    #[cfg(windows)]
    win::notify(text, title, error);
    #[cfg(not(windows))]
    {
        let _ = (text, title, error);
        eprintln!("{title}: {text}");
    }
}
