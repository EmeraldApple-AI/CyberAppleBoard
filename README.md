# CyberApple Board

**CyberApple Board** is a local-first, single-process whiteboard and Jira-style workflow studio for Windows 10/11. It is built for people who collect screenshots and need to organize them into maps, flowcharts and shipping plans without a cloud account, a server subscription or a browser tab tax.

The engine is one compact Rust binary: an embedded WebView2 desktop window, a loopback HTTP/SSE automation engine, and a stateless **MCP Streamable HTTP** endpoint live at `http://127.0.0.1:47821/mcp` while any board is open. Boards travel in one efficient `.cboard` archive — a machine-readable ZIP with all image bytes embedded and SHA-256 verified.

![CyberApple Board desktop window](docs/cyberapple-board.png)

<sub>CyberApple Board 0.1.3 on Windows: the infinite canvas, live inspector and local MCP endpoint.</sub>

---

## Quick start

Release binaries are generated locally and excluded from Git. Build and package them with `python scripts/package.py`:

| Build | How to run |
|---|---|
| **Installer** | Run `python scripts/package.py`, then run `dist/CyberAppleBoard-Setup-0.1.3-win64.exe`. Per-user install into `%LOCALAPPDATA%\Programs\CyberAppleBoard`; no admin prompt. Creates Start Menu + Desktop shortcuts and an Apps & Features uninstall entry. |
| **Portable** | Run `python scripts/package.py`, extract `dist/CyberAppleBoard-0.1.3-portable-win64.zip` anywhere and run `CyberAppleBoard.exe`. Nothing is installed; boards default to `%USERPROFILE%\Documents\CyberAppleBoard` and fall back to `%LOCALAPPDATA%\CyberAppleBoard\Workspace` when that folder is unavailable. |
| **Source checkout** | `cargo build --release` → `target/release/cyberapple-board.exe`. Or headless for automation: `cyberapple-board.exe --server --port 47821 --data-dir <dir>`. |

Windows 10/11 ships the WebView2 Runtime; if a GUI launch reports it missing, install the Microsoft Edge WebView2 Evergreen Runtime once. Headless `--server` mode does not need WebView2.

On first launch the workspace (`Documents\CyberAppleBoard\welcome.cboard`) is seeded with a compact operator board and two workflow issues. If that folder cannot be created or written (missing/redirected `Documents`, denied by security software, portable copy on a locked-down PC), the app automatically relocates the workspace under `%LOCALAPPDATA%\CyberAppleBoard\Workspace` and keeps going — no startup failure. No telemetry leaves the machine; the status bar shows real local round-trip latency.

---

## What is in the box

### Infinite canvas

- **White mega board** rendered on one HTML canvas with a world camera — 10 tools in the left rail: `select`, `pan`, `sticky`, `text`, `title`, `shape`, `link`, `image`, `connect`, `arrow`.
- **Magnet snapping** — drags and resizes snap to the 32-unit grid and to nearby edges/centers with live glitch-cyan guide lines. Toggle it or change grid size in Board context.
- **Items** — rich text headings, monospace/body notes, sticky notes (gold/cyan/pink/lime/violet/red/steel), shapes (`rounded`, `rect`, `pill`, `diamond`), links with open-in-browser action (inline `https://` or `mailto:` text fills a new card's URL), images (`cover` or `contain`), free arrows (`auto`/`elbow`/`straight` routes), and connected arrows attached to any two items.
- **Direct editing** — double-click text/nodes/sticky/link cards; `Enter` commits single-line fields; `Ctrl+Enter` or `Tab` commits body text; `Esc` cancels. Typing a full `https://` or `mailto:` address into a new Link card sets its clickable URL directly. The inspector edits every field without a modal.
- **Selection craft** — click or Shift-click, marquee drag on empty canvas, `Ctrl+A`, group/ungroup (`Ctrl+G` / `Ctrl+Shift+G`), lock, duplicate (`Ctrl+D`), delete, copy/paste (`Ctrl+C` / `Ctrl+V`), arrow-key nudge (`Shift` = 16 units), align/distribute/grid via selection bar.
- **Auto collage (`Ctrl+E`, or COLLAGE on a multi-selection bar)** — mops 2+ selected images/sticky/shape tiles into a tight, uniform `356×268` grid, grouped as one cluster, images forced to `cover`; one `Ctrl+Z` reverses the whole collage.
- **Auto flow** — wires left-to-right selected nodes with new elbow connectors (`from_side=right`, `to_side=left`), skipping pairs already connected. Useful for flowchart assembly.
- **Arrows that understand geometry** — connected arrows choose the nearest side pair (or use explicit sides), hug corners, and redraw live when either endpoint moves or resizes. Free arrows support dashed strokes.
- **Images** — paste screenshots (`Ctrl+V` with the image on the OS clipboard), drop image files onto the canvas, or use the Image tool. PNG / JPEG / WEBP / GIF / BMP up to 64 MiB each; duplicate bytes dedupe by SHA-256 so the archive stores each image once. Fit is `cover` or `contain`.
- **In-canvas image editing (PowerPoint-style handles, no popups)** — select one image: `Shift+C` turns its box handles into lime crop handles (drag edges/corners to trim the native image pixels non-destructively; `Shift+C` or `Esc` exits). `Shift+R` turns them into lime rotation grips plus the top stalk knob (`Shift` snaps to 15°; `Shift+R` or `Esc` exits). `Esc`/`V` restores normal cyan resize handles. The same toggles are buttons in the inspector.
- **Image frames, captions and effects** — inspector controls for frame designs (`classic`, `none`, `polaroid`, `tape`, `corner`), optional caption (≤ 256 chars), brightness / contrast / colour saturation (0–200%), hue shift (−180°..180°), and an editable vignette (strength 0–100 with inner-radius 0–100); crop and rotation are non-destructive and saved inside `.cboard`.
- **Zoom & navigation** — wheel scroll pans, `Ctrl`+wheel / `+` / `-` zooms about the cursor (8%–320%), `0` resets to 100%, `F` fits the whole board. The HUD minimap shows the world and viewport; click it to recenter. `Space`-drag or the `pan` tool grabs the canvas.
- **Board context** — rename the board in the top bar; toggle magnet snap and minimap; switch backgrounds (`dots`, `grid`, `circuit`, `plain`); pick grid units (`8,16,24,32,48,64,96,128`).
- **Multi-board tabs** — up to 16 boards open at once in a strip under the top bar. Click a tab (or `Ctrl+Tab` / `Ctrl+PageDown`, `Ctrl+Shift+Tab` backwards) to switch; each tab keeps its own items, assets, workflow and undo history. `+` / `Ctrl+T` opens a new blank tab, `×` / `Ctrl+W` closes one (dirty tabs ask first), and closing the active tab returns to its neighbor. Untouched blank tabs close without a prompt.

### Jira-style workflow

`Ctrl+1` canvas, `Ctrl+2` workflow board. Lanes are configurable (name, colour, WIP limit); issues are `task` / `story` / `bug` / `epic` with priorities, labels, assignee, story points, description and board-item references.

- Create/edit/delete issues with full modals; move cards by drag-and-drop, `Alt+←/→` between lanes, or the inspector.
- `Alt+↑/↓` reorders a card inside its lane; WIP breaches are highlighted.
- Link selected canvas items to an issue so the workflow card carries the board context.
- Deleting a lane with cards asks where to move them, and applies the move atomically.
- Issues carry stable keys `CAB-101`, `CAB-102`, … and appear in every MCP/API readback for automation.

### Automation and machine-readable surfaces

- **MCP Streamable HTTP** endpoint (`POST/GET /mcp`) speaking JSON-RPC 2.0: 28 tools for board + workflow editing and multi-tab control, resources `cyberapple://state`, `cyberapple://format`, `cyberapple://tool-reference`, with human docs at `GET /mcp`.
- **Local HTTP + SSE API** (`/api/*`, `/api/events`) mirrors every operation to live clients with sub-millisecond latency telemetry.
- **`.cboard` archive** — `manifest.json` + un-recompressed `blobs/<sha256>.<ext>` inside a ZIP; strict caps and validation make it safe to exchange.
- `.cboard` files are deterministic JSON inside the container; no proprietary binary database or lock files. See [docs/ARCHIVE_FORMAT.md](docs/ARCHIVE_FORMAT.md).

Detailed references: [MCP automation](docs/MCP.md) · [HTTP + SSE API](docs/HTTP_API.md) · [Archive format](docs/ARCHIVE_FORMAT.md).

---

## Connect Hermes Agent

CyberApple Board exposes an MCP Streamable HTTP server at `http://127.0.0.1:47821/mcp`. Add it to your Hermes profile:

```yaml
mcp_servers:
  cyberapple:
    url: "http://127.0.0.1:47821/mcp"
    timeout: 60
```

When CyberApple Board is running, start (or restart) Hermes once; the native MCP client discovers the server into tools prefixed `mcp_cyberapple_*` — e.g. `mcp_cyberapple_board_add_items`, `mcp_cyberapple_workflow_create_issue`. That restart is only needed after changing configuration or port; a board restart at the same port reconnects automatically.

Try it from a Hermes conversation while the app is open:

```text
Use the CyberApple Board tools to add a pink sticky note at (900, 220)
that says "Ship the release checklist", then create a high-priority bug
in the workflow lane doing called "Installer shortcuts missing".
```

The status bar MCP pill and the inspector `MCP // CONNECT` panel show the live URL and tool count. A UI edit from either a human or an agent streams over SSE to every open window without reload.

## CLI

```text
cyberapple-board [OPTIONS] [FILE.cboard]

FILE.cboard        Open this board (created when a path is supplied)
--port <u16>      Loopback port for UI + MCP (default 47821; 0 auto-picks free)
--data-dir <dir>  Workspace directory for dialogs + welcome board
--server          Headless: serve UI + MCP only (no WebView window)
--reset-welcome   Rebuild the seeded welcome board in the workspace
--help, --version
```

Default workspace: `%USERPROFILE%\Documents\CyberAppleBoard\` (a running app opens `welcome.cboard` there unless another file is passed). If that default cannot be created or written, the app falls back in order to `%LOCALAPPDATA%\CyberAppleBoard\Workspace\`, `%APPDATA%\CyberAppleBoard\Workspace\`, `%USERPROFILE%\CyberAppleBoard\`, then `%TEMP%\CyberAppleBoard\Workspace\`, and reports the relocated path on stderr. Opening or exporting a board never depends on the missing folder existing. An explicit `--data-dir` is honored strictly and never relocated. A supplied `FILE.cboard` need not exist yet: it is created when the app opens. Relative paths resolve against the process working directory; use an absolute path to choose a specific folder.

## Keyboard map

| Keys | Action |
|---|---|
| `V` `H` `S` `T` `R` `O` `L` `I` `C` `A` | select · pan · sticky · text · title · shape · link · image · connect · arrow |
| `Ctrl+1` / `Ctrl+2` | Canvas / Workflow |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / Save As |
| `Ctrl+O` / `Ctrl+N` | Open board / New board |
| `Ctrl+Z` / `Ctrl+Shift+Z` or `Ctrl+Y` | Undo / Redo |
| `Ctrl+D` / `Ctrl+C` / `Ctrl+V` | Duplicate / Copy / Paste selection |
| `Ctrl+A` / `Delete` | Select all / Delete selected |
| `Ctrl+G` / `Ctrl+Shift+G` | Group / Ungroup |
| `Ctrl+E` | Auto collage |
| `Ctrl`+wheel, `+`, `-`, `0`, `F` | Zoom, reset 100%, fit all |
| `Space`+drag | Pan canvas |
| Arrow keys, `Shift`+arrows | Nudge 1 / 16 units |
| `Alt+←/→`, `Alt+↑/↓` (workflow) | Move issue lane / reorder in lane |
| `Shift+C` / `Shift+R` (one image selected) | Toggle in-canvas crop handles / rotation handles (again or `Esc` exits) |
| `Esc` | Close menus, cancel an edit or exit image handles (normal resize handles return) |
| `F1` | Help panel |

## Project map

```text
src/          Rust core: model · archive (zip) · store (ops/undo/workflow) · server (axum+SSE) · mcp (JSON-RPC) · ui_assets · main (GUI/CLI)
ui/           Embedded no-build web UI: index.html · styles.css · js/{app,api,actions,geo,...,workflow}.js
assets/       App icon (multi-size .ico + preview PNGs); favicon served at /favicon.ico
installer/    Per-user Windows installer/uninstaller crate (embeds the portable build)
scripts/      Reproducible packaging + verification helpers
samples/      Clean welcome board archive (open with File → Open)
tests/        Rust integration suite for archive integrity, undo/redo, workflow engine, guardrails
docs/         MCP contract, HTTP API, archive format, packaging notes
dist/         Locally generated deliverables: portable zip, installer, manifest + checksums (ignored by Git)
```

## Build & test

```bash
cargo build --release                                   # compact LTO build → target/release/cyberapple-board.exe
cargo test                                              # 9 integration tests: engine + multi-tab lifecycle
python scripts/package.py                              # sample + portable + installer + dist/release.json
python scripts/smoke.py                               # unpack portable zip and exercise API, archive, MCP
powershell -ExecutionPolicy Bypass -File scripts/installer_smoke.ps1   # install → verify → uninstall in a throwaway folder
```

Build prerequisites: Windows 10/11, Rust MSVC toolchain (`rustup`), the Windows SDK `rc.exe` for the embedded icon (present with a standard Visual Studio Build Tools install), Python 3 only for the packaging/verification helpers.

The packaging script embeds the current icon and UI into the binary; any change inside `ui/` triggers a rebuild through `build.rs`, so a stale embedded UI cannot be served after a rebuild.

---

## Limits & privacy

- All servers bind loopback only. There is no cloud sync, account or analytics. The workspace lives on local disk and is never uploaded.
- A running board exposes MCP and `/api/*` to local processes without authentication; treat it as a localhost trust boundary. URL fields accept only `http://`, `https://`, `mailto:` up to 2048 chars.
- Guardrails: items ≤ 20 000, issues ≤ 20 000, assets ≤ 8 000, single image ≤ 64 MiB, manifest ≤ 64 MiB, request body ≤ 68 MiB, text ≤ 1 000 000 chars, history cap 200. Oversized or malformed ops roll back atomically.
- The `.cboard` loader rejects foreign manifests, duplicate/traversal asset ids and blob checksum mismatches before loading bytes.
- Uninstalling removes program files, shortcuts and registry entry; your `Documents\CyberAppleBoard\` boards are intentionally kept.

MIT licensed — see [LICENSE](LICENSE).
