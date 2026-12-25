# Packaging, installing and verifying

Everything in `dist/` is produced by one reproducible Python helper plus Cargo; no private signing keys or network fetches are involved at package time (Cargo dependencies must already be cached in `~/.cargo`).

```text
python scripts/package.py              # release build + clean sample + portable zip + installer
python scripts/package.py --skip-board-build --skip-installer-build --skip-sample
python scripts/smoke.py                # unpack portable zip into Temp and exercise API/MCP/archive
```

## What `package.py` does

1. **Board release build** — `cargo build --release --message-format=short` uses the release profile in `Cargo.toml`: `opt-level="s"`, thin LTO, one codegen unit, stripped symbols. `build.rs` embeds `ui/` and `assets/cyberapple.ico`; any UI change triggers a rebuild.
   **Privacy:** release builds set `RUSTFLAGS` with `--remap-path-prefix` for the cargo registry and the checkout (both slash variants) so the exe carries no user-specific absolute paths. See `build_release_remap.sh` for the exact flags; after building, scan the exe for your username — it must be 0 hits.
2. **Clean welcome sample** — launches the release binary headless against a throwaway workspace with `--reset-welcome`, saves via `/api/file/save`, verifies the archive (`app`, schema, 11 seed items, 2 issues, zero assets), then copies it to `samples/cyberapple-welcome.cboard`.
3. **Portable zip** — stages `CyberAppleBoard-<version>-win64/CyberAppleBoard.exe` alongside README, LICENSE, `docs/` and `samples/`; zips them with a top-level folder so extraction is tidy.
4. **Installer** — copies the same release exe and clean sample into `installer/payload/` (embedded with `include_bytes!` plus README/LICENSE/docs/screenshot), then builds `installer/Cargo.toml` with `CARGO_TARGET_DIR=target/installer-build` and writes `dist/CyberAppleBoard-Setup-<version>-win64.exe`. Its Rust `build.rs` attaches the icon and version resources.
5. **Release metadata** — writes `dist/release.json` (machine-readable artifact names, sizes, SHA-256, install defaults, docs) and `dist/SHA256SUMS.txt`. Every checksum path is relative to `dist/`; verify with `cd dist && sha256sum -c SHA256SUMS.txt` (Git Bash/WSL).

The portable zip includes the docs, LICENSE and screenshot; the installer installs the same offline docs alongside the exe. `samples/cyberapple-welcome.cboard` in the repo is the exact clean seed board the portable archive ships.

## Installer behavior (per-user, no admin)

- Default install folder: `%LOCALAPPDATA%\Programs\CyberAppleBoard` (override with `/D=<folder>` or `--dir <folder>` when scripting).
- Writes `CyberAppleBoard.exe`, `Uninstall.exe`, `README.md`, `LICENSE`, `samples\cyberapple-welcome.cboard` and the offline `docs\` folder (MCP, API, archive, packaging notes + screenshot).
- Creates shortcuts `CyberApple Board.lnk` on the Desktop and in the Start Menu Programs folder using `WScript.Shell` (no extra runtime). Working directory and icon point at the installed exe.
- Registers `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CyberAppleBoard` with DisplayName, version, publisher, display icon, install location, uninstall/quiet strings, estimated size and `NoModify`/`NoRepair`, so Apps & Features shows it.
- **Silent:** `/S` (also `--silent`). Errors exit `2` (install) / `4` (usage); success `0`. A setup log is written to `%TEMP%\cyberapple-setup.log`.
- **Uninstall:** run the installed `Uninstall.exe /uninstall` (or Windows Settings → Apps → CyberApple Board). It removes both shortcuts and the registry key immediately, then a hidden cleanup process deletes the program folder after the uninstaller exits, retrying until Windows releases the executable lock. Program files and shortcuts go; `Documents\CyberAppleBoard\` boards are kept by design.
- SmartScreen may warn on a locally-built, unsigned setup; it is a local deliverable and needs no download. If a board is running from the install folder, close it before upgrading.

### CLI summary

```text
CyberAppleBoard-Setup-0.1.1-win64.exe                 # interactive install (dialog on finish/error)
CyberAppleBoard-Setup-0.1.1-win64.exe /S               # silent install
CyberAppleBoard-Setup-0.1.1-win64.exe /D=C:\Somewhere  # custom folder
CyberAppleBoard-Setup-0.1.1-win64.exe /uninstall [/S]  # remove using same /D when custom
```

### How it is verified

Packaging and install checks cover:

- `scripts/smoke.py` extracts the portable zip into `%TEMP%`, serves it headless and checks UI shell, info/state + tab strip, atomic op + rollback, asset upload dedupe and dimensions, archive save + blob SHA, reopen, SSE `reset`, undo/redo, all MCP resources and the 28-tool surface, plus a live multi-tab cycle (new/save/switch/re-open existing/close).
- `scripts/installer_smoke.ps1` installs silently into a throwaway folder via `/D=`, confirms files (program + docs + sample) + shortcuts + Apps & Features registry values, runs the installed exe `--version`, then invokes installed `Uninstall.exe /uninstall /S` and waits for shortcut, registry and folder removal (user Documents untouched).
- Final machine verification installs into the default per-user folder and leaves the app ready to launch from Start Menu/Desktop.

## Manual quick checks

```powershell
# inspect embedded UI/version of a built binary without starting a window
CyberAppleBoard.exe --version

# headless automation on a custom port and throwaway workspace
CyberAppleBoard.exe --server --port 47822 --data-dir D:\cboard-scratch --reset-welcome
curl.exe -s http://127.0.0.1:47822/api/info
curl.exe -s http://127.0.0.1:47822/api/state
```

WebView2 runtime is required only for the GUI window; `--server` and automated tests run without it. The installer does not download anything and does not bundle WebView2 (Windows 10/11 ships it).

## Update / rollback notes

- `.cboard` schema stays `1` during 0.1.x patch releases. Assets are validated before load; a newer unknown schema errors clearly instead of silently stripping data.
- Re-running setup overwrites the install folder; close a running board from that folder first. The registry entry and shortcuts are replaced in place.
- To revert a build, keep the previous portable zip or installer next to it; both are self-contained and read schema-1 boards.
- Do not commit `target/`, `build/`, `dist/`, or `installer/payload/` into source control if a repository is later initialized; `scripts/package.py` recreates them.
