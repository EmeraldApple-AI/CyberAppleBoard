use std::path::PathBuf;

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let icon = root.join("../assets/cyberapple.ico");
    let board = root.join("payload/CyberAppleBoard.exe");
    let sample = root.join("payload/cyberapple-welcome.cboard");
    assert!(icon.exists(), "missing icon {}", icon.display());
    assert!(board.exists(), "missing payload/CyberAppleBoard.exe — run scripts/package.py first");
    assert!(sample.exists(), "missing payload/cyberapple-welcome.cboard — run scripts/package.py first");

    let mut res = winresource::WindowsResource::new();
    res.set_icon(icon.to_str().expect("icon path UTF-8"));
    res.set("FileDescription", "CyberApple Board Setup 0.1.1 — local whiteboard, workflow and MCP automation");
    res.set("ProductName", "CyberApple Board");
    res.set("ProductVersion", "0.1.1");
    res.set("FileVersion", "0.1.1.0");
    res.set("OriginalFilename", "CyberAppleBoard-Setup-0.1.1-win64.exe");
    res.set("LegalCopyright", "Copyright (c) 2026 CyberApple Board contributors");
    res.compile().expect("compile Windows resources (rc.exe from Windows SDK required)");

    println!("cargo:rerun-if-changed=payload/CyberAppleBoard.exe");
    println!("cargo:rerun-if-changed=payload/cyberapple-welcome.cboard");
    println!("cargo:rerun-if-changed=../assets/cyberapple.ico");
    println!("cargo:rerun-if-changed=../README.md");
    println!("cargo:rerun-if-changed=../LICENSE");
    println!("cargo:rerun-if-changed=../docs/MCP.md");
    println!("cargo:rerun-if-changed=../docs/HTTP_API.md");
    println!("cargo:rerun-if-changed=../docs/ARCHIVE_FORMAT.md");
    println!("cargo:rerun-if-changed=../docs/PACKAGING.md");
    println!("cargo:rerun-if-changed=../docs/cyberapple-board.png");
}
