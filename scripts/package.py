#!/usr/bin/env python3
"""Build CyberApple Board deliverables reproducibly.

Stages the release board binary, generates a clean welcome sample from it,
builds the portable zip and the per-user installer, and writes machine-readable
release metadata + SHA-256 checksums under dist/.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
BUILD = ROOT / "build"
DOCS = ["README.md", "docs/MCP.md", "docs/HTTP_API.md", "docs/ARCHIVE_FORMAT.md", "docs/PACKAGING.md", "docs/cyberapple-board.png"]


def cargo() -> str:
    exe = "cargo.exe" if os.name == "nt" else "cargo"
    candidates = [shutil.which("cargo"), os.path.expanduser(f"~/.cargo/bin/{exe}")]
    for c in candidates:
        if c and Path(c).exists():
            return c
    raise SystemExit("cargo not found (install Rust or add ~/.cargo/bin to PATH)")


def version() -> str:
    for line in (ROOT / "Cargo.toml").read_text(encoding="utf-8").splitlines():
        if line.strip().startswith("version") and "=" in line:
            return line.split("=", 1)[1].strip().strip('"')
    raise SystemExit("version missing from Cargo.toml")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def run(cmd: list[str], cwd: Path, env_extra: dict[str, str] | None = None, quiet: bool = True) -> int:
    env = os.environ.copy()
    if env_extra:
        env.update(env_extra)
    print("$", " ".join(str(c) for c in cmd), flush=True)
    proc = subprocess.run([str(c) for c in cmd], cwd=str(cwd), env=env, capture_output=quiet, text=True)
    if quiet:
        tail = "\n".join((proc.stdout + "\n" + proc.stderr).splitlines()[-12:])
        if tail.strip():
            print(tail, flush=True)
    if proc.returncode != 0:
        raise SystemExit(f"command failed ({proc.returncode}): {' '.join(cmd)}\n{proc.stderr}")
    return proc.returncode


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def get_json(url: str, timeout: float = 2.0) -> dict:
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def generate_welcome_sample(exe: Path) -> dict:
    """Run the release binary headless on a fresh workspace, save and copy welcome.cboard."""
    with tempfile.TemporaryDirectory(prefix="cboard-pack-") as td:
        port = free_port()
        proc = subprocess.Popen(
            [str(exe), "--server", "--port", str(port), "--data-dir", td, "--reset-welcome"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        base = f"http://127.0.0.1:{port}"
        try:
            deadline = time.time() + 15
            while True:
                try:
                    get_json(base + "/api/info", 1.5)
                    break
                except Exception:
                    if time.time() > deadline or proc.poll() is not None:
                        err = proc.stderr.read().decode(errors="replace") if proc.stderr else ""
                        raise SystemExit(f"sample server failed to start: {err}")
                    time.sleep(0.15)
            req = urllib.request.Request(
                base + "/api/file/save",
                data=json.dumps({"path": str(Path(td) / "welcome.cboard")}).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as r:
                saved = json.loads(r.read().decode())
            if not saved.get("saved"):
                raise SystemExit(f"sample save refused: {saved}")
            state = get_json(base + "/api/state")
            board_file = Path(td) / "welcome.cboard"
            if not board_file.exists():
                raise SystemExit("sample archive missing after save")
            target = ROOT / "samples" / "cyberapple-welcome.cboard"
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(board_file, target)
            with zipfile.ZipFile(target) as z:
                man = json.loads(z.read("manifest.json"))
                assert man["app"] == "CyberAppleBoard" and man["schema"] == 1
                assert man["title"] == "CYBERAPPLE // BOARD"
                assert len(man["items"]) == 11, f"welcome sample items={len(man['items'])}"
                assert len(man["workflow"]["issues"]) == 2
                assert len(man["assets"]) == 0
            summary = {
                "file": "samples/cyberapple-welcome.cboard",
                "bytes": target.stat().st_size,
                "sha256": sha256(target),
                "items": len(man["items"]),
                "issues": len(man["workflow"]["issues"]),
                "rev": state["rev"],
            }
            print(f"welcome sample: {summary['bytes']} B, items={summary['items']}, issues={summary['issues']}, rev={summary['rev']}", flush=True)
            return summary
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)


def copy_tree_files(dest: Path, files: list[str]) -> None:
    for rel in files:
        src = ROOT / rel
        if not src.exists():
            raise SystemExit(f"missing packaging input: {src}")
        dst = dest / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--skip-board-build", action="store_true", help="reuse an existing target/release build")
    ap.add_argument("--skip-installer-build", action="store_true", help="reuse an existing installer target")
    ap.add_argument("--skip-sample", action="store_true", help="reuse samples/cyberapple-welcome.cboard")
    args = ap.parse_args()

    ver = version()
    cargox = cargo()
    board_exe = ROOT / "target" / "release" / "cyberapple-board.exe"
    if not args.skip_board_build:
        run([cargox, "build", "--release", "--message-format=short"], ROOT)
    if not board_exe.exists():
        raise SystemExit(f"release binary missing: {board_exe} (run without --skip-board-build)")
    print(f"board exe: {board_exe.stat().st_size} B sha256={sha256(board_exe)}", flush=True)

    sample_rel = ROOT / "samples" / "cyberapple-welcome.cboard"
    if not args.skip_sample:
        sample_info = generate_welcome_sample(board_exe)
    else:
        if not sample_rel.exists():
            raise SystemExit(f"sample missing: {sample_rel}")
        sample_info = {"file": "samples/cyberapple-welcome.cboard", "bytes": sample_rel.stat().st_size, "sha256": sha256(sample_rel)}

    # --- Portable staging ---
    top = f"CyberAppleBoard-{ver}-win64"
    stage_root = BUILD / "portable"
    if stage_root.exists():
        shutil.rmtree(stage_root)
    stage = stage_root / top
    stage.mkdir(parents=True)
    shutil.copy2(board_exe, stage / "CyberAppleBoard.exe")
    copy_tree_files(stage, DOCS + ["LICENSE"])
    (stage / "samples").mkdir(exist_ok=True)
    shutil.copy2(sample_rel, stage / "samples" / "cyberapple-welcome.cboard")

    DIST.mkdir(parents=True, exist_ok=True)
    portable_zip = DIST / f"CyberAppleBoard-{ver}-portable-win64.zip"
    if portable_zip.exists():
        portable_zip.unlink()
    with zipfile.ZipFile(portable_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for p in sorted(stage.rglob("*")):
            if p.is_file():
                z.write(p, (Path(top) / p.relative_to(stage)).as_posix())
    print(f"portable zip: {portable_zip.stat().st_size} B sha256={sha256(portable_zip)}", flush=True)

    # --- Installer payload ---
    payload = ROOT / "installer" / "payload"
    payload.mkdir(parents=True, exist_ok=True)
    shutil.copy2(board_exe, payload / "CyberAppleBoard.exe")
    shutil.copy2(sample_rel, payload / "cyberapple-welcome.cboard")
    icon = ROOT / "assets" / "cyberapple.ico"
    if not icon.exists():
        raise SystemExit(f"icon missing: {icon}")

    installer_target = ROOT / "target" / "installer-build"
    if not args.skip_installer_build:
        run(
            [cargox, "build", "--release", "--manifest-path", str(ROOT / "installer" / "Cargo.toml"), "--message-format=short"],
            ROOT / "installer",
            env_extra={"CARGO_TARGET_DIR": str(installer_target)},
        )
    installer_built = installer_target / "release" / "cyberapple-setup.exe"
    if not installer_built.exists():
        raise SystemExit(f"installer binary missing: {installer_built}")
    installer_exe = DIST / f"CyberAppleBoard-Setup-{ver}-win64.exe"
    shutil.copy2(installer_built, installer_exe)
    print(f"installer exe: {installer_exe.stat().st_size} B sha256={sha256(installer_exe)}", flush=True)

    artifacts = {
        "portable_zip": {
            "file": portable_zip.name,
            "bytes": portable_zip.stat().st_size,
            "sha256": sha256(portable_zip),
            "contains": {
                "exe": f"{top}/CyberAppleBoard.exe",
                "exe_bytes": (stage / "CyberAppleBoard.exe").stat().st_size,
                "exe_sha256": sha256(stage / "CyberAppleBoard.exe"),
                "docs": DOCS + ["LICENSE"],
                "sample": f"{top}/samples/cyberapple-welcome.cboard",
            },
        },
        "installer": {
            "file": installer_exe.name,
            "bytes": installer_exe.stat().st_size,
            "sha256": sha256(installer_exe),
            "mode": "per-user x64; no admin elevation",
            "install_dir_default": "%LOCALAPPDATA%\\Programs\\CyberAppleBoard",
            "installed_files": ["CyberAppleBoard.exe", "Uninstall.exe", "README.md", "LICENSE", "samples/cyberapple-welcome.cboard", "docs/MCP.md", "docs/HTTP_API.md", "docs/ARCHIVE_FORMAT.md", "docs/PACKAGING.md", "docs/cyberapple-board.png"],
        },
        "sample_board": {
            "file": "samples/cyberapple-welcome.cboard",
            "bytes": sample_rel.stat().st_size,
            "sha256": sha256(sample_rel),
        },
    }
    release = {
        "app": "CyberAppleBoard",
        "product": "CyberApple Board",
        "version": ver,
        "schema": 1,
        "platform": "windows-x64",
        "minimum_windows": "Windows 10 / 11 (WebView2 Runtime for GUI)",
        "mcp_default_url": "http://127.0.0.1:47821/mcp",
        "generated_at_ms": int(time.time() * 1000),
        "artifacts": artifacts,
        "docs": DOCS,
    }
    # Write bytes with LF endings: Windows text-mode write_text would produce CRLF, which GNU sha256sum -c rejects.
    (DIST / "release.json").write_bytes((json.dumps(release, indent=2) + "\n").encode("utf-8"))
    sums = []
    # Every checksum path is relative to dist/ so `cd dist && sha256sum -c SHA256SUMS.txt` verifies all entries.
    paths = [(portable_zip.name, portable_zip), (installer_exe.name, installer_exe), ("../samples/cyberapple-welcome.cboard", ROOT / "samples" / "cyberapple-welcome.cboard")]
    for rel_name, target in paths:
        sums.append(f"{sha256(target)}  {rel_name}")
    (DIST / "SHA256SUMS.txt").write_bytes(("\n".join(sums) + "\n").encode("utf-8"))

    print("\n== release summary ==", flush=True)
    for name in [portable_zip.name, installer_exe.name, "release.json", "SHA256SUMS.txt"]:
        p = DIST / name
        print(f"  {p}  ({p.stat().st_size} B)", flush=True)


if __name__ == "__main__":
    main()
