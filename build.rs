fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=assets/cyberapple.ico");
    // The web UI is embedded into the binary with rust-embed; rebuild whenever an asset changes.
    println!("cargo:rerun-if-changed=ui");

    if std::env::var("CARGO_CFG_TARGET_OS").map(|v| v == "windows").unwrap_or(false) {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/cyberapple.ico");
        res.set("FileDescription", "CyberApple Board - local-first whiteboard, workflow and MCP automation");
        res.set("ProductName", "CyberApple Board");
        res.set("OriginalFilename", "cyberapple-board.exe");
        res.set("LegalCopyright", "MIT licensed - CyberApple Board contributors");
        if let Err(e) = res.compile() {
            panic!("failed to compile Windows resources: {e}");
        }
    }
}
