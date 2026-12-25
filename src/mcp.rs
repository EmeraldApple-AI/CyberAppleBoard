use crate::archive::Asset;
use crate::model::*;
use crate::server::{
    file_string, normalize_cboard_path, perform_close_tab, perform_new, perform_open, perform_redo,
    perform_save, perform_switch_tab, perform_undo, workspace_json, AppState, ServerEvent,
    SERVER_VERSION,
};
use crate::store::{read_image_file, Op, OpsOutcome, MAX_IMAGE_BYTES};
use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::Engine;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;

const PROTOCOL_FALLBACK: &str = "2025-06-18";
const TOOL_ITEM_FIELDS: &str = "Item fields (all optional except kind for creation): id, kind (text|sticky|shape|image|link|arrow), x, y, w, h (world units; text default 360x64, title 560x56, sticky 280x170, shape 200x86, link 300x100; arrow connected ignores w/h, free arrow uses x,y as start and x2,y2 as end), text (sticky/shape/link title/text body), color (cyan|pink|lime|gold|violet|red|steel), style (body|title|mono for text), shape (rounded|rect|pill|diamond for shape), asset (SHA-256 asset id for image), fit (cover|contain), crop (x,y,w,h in native asset pixels; image only; empty = whole image), frame (none|classic|polaroid|tape|corner; image only), caption (image only, up to 256 chars), rotate (0..360 degrees, image only), brightness/contrast/saturation (0..200 percent, image only, 100 = identity), hue (-180..180 degrees, image only), vignette (0..100 strength, image only, 0 = off), vignette_radius (0..100 inner radius, image only, 50 default), url (link target), group (group id for multi-element selection/move), from/to (item ids for connected arrows), from_side/to_side (top|right|bottom|left; omit for auto), route (auto|elbow|straight), dashed (bool), tags (string array), x2/y2 (free arrow end), locked (bool). Text with style=title is a board heading; use kind=text + style=title.";

const PATCH_FIELDS: [&str; 33] = [
    "kind", "x", "y", "w", "h", "text", "color", "style", "shape", "asset", "fit", "url", "group",
    "from", "to", "from_side", "to_side", "route", "dashed", "tags", "x2", "y2", "locked",
    "crop", "frame", "caption", "rotate", "brightness", "contrast", "saturation", "hue", "vignette", "vignette_radius",
];

pub fn mcp_docs(port: u16) -> String {
    let mcp = format!("http://127.0.0.1:{port}/mcp");
    format!(
        r#"# CyberApple Board // MCP interface

Endpoint (Streamable HTTP, JSON-RPC 2.0): {mcp}
Board UI + REST API: http://127.0.0.1:{port}/
Human-readable tool reference: this page. Machine schema: POST /mcp with tools/list.
Tools: 28 live tools covering items, assets, collage, flowcharts, workflow and multi-board tabs.

## Register with Hermes Agent
URL transport (while CyberApple Board is running):
```yaml
mcp_servers:
  cyberapple:
    url: "{mcp}"
    timeout: 60
```
Then call tools such as mcp_cyberapple_board_get_state, mcp_cyberapple_board_add_items,
mcp_cyberapple_board_add_image, mcp_cyberapple_board_make_collage, mcp_cyberapple_workflow_create_issue.
Core engine: Rust (Axum local HTTP + SSE sync), single-file archive `.cboard` (ZIP).

## What the tools can do
- Read/copy the whole board as JSON (items, workflow, assets, view settings, revision).
- Create/save/open/undo/redo boards and files, and manage up to 16 open board tabs
  (board_list_tabs, board_switch_tab, board_close_tab). Inactive tabs keep their own manifest,
  assets and undo history in memory; new/open never discard an unsaved tab.
- Batch-create text, titles, sticky notes, shapes, links, connected elbow arrows, free arrows and
  images from local paths/base64. Images live inside the current BoardStore and are deduplicated by
  SHA-256. Add image bytes with board_add_image; position existing assets with board_add_items.
- Update any field of an item, delete items (connectors and issue links cascade cleanly).
- Auto collage from selected image items (grid / editorial / justified), align/distribute/grid
  selection, and auto-layout a connector graph into a top-to-bottom flow chart.
- Full Jira-style workflow: columns, issues (task|story|bug|epic, priority, points, labels,
  linked board item ids), move across columns, update/delete.
- Escape hatch: board_apply_ops accepts raw operations (upsert, delete, set_meta, set_workflow,
  issue_create, issue_upsert, issue_delete, issue_move, column_add, column_update, column_delete).
- Resources: `cyberapple://state` (current manifest JSON), `cyberapple://format` (format spec)
  and `cyberapple://tool-reference` (this reference).

## Coordinates & conventions
- World units are pixels at 100% zoom; y grows downward, x grows rightward. The board is infinite.
- Every UI edit is an immutable Op batch; MCP edits broadcast over SSE to the live window instantly.
- View/camera changes never enter undo history; content edits do (undo depth up to 200).
- Palette names: cyan, pink, lime, gold, violet, red, steel.
- Links: http://, https://, mailto:. MCP never silently fetches remote URLs; board_add_image accepts
  local file paths or base64, so automations can inspect screenshots with standard file tools first.

## Machine-readable archive (.cboard)
ZIP container with two namespaces:
- `manifest.json` — pretty-printed JSON: app, schema=1, id, title, timestamps, rev, view
  (camera+settings),  items[], workflow{{next_number,columns[],issues[]}}, assets[] metadata.
- `blobs/<sha256>.<ext>` — original PNG/JPEG/WebP/GIF/BMP bytes stored uncompressed so screenshots
  and photos keep their exact bytes. No separate sidecar folders; one file is the whole board.
The archive can be opened by any ZIP reader or `curl`/Python zipfile; asset ids are SHA-256 of the
blob bytes and manifest bytes are checksum-verified on load. A running app exposes
`GET /api/state` (snapshot JSON including workspace tabs), `GET /api/events` (SSE), `GET /api/blob/<id>` (image bytes) and
`POST /api/op` (the same operation batch API the UI uses).

## Example automation flow
1. board_get_state -> read items + workflow.
2. board_add_image(source_path="C:/shots/screen.png", x=100, y=100) -> returns asset + item_id.
3. board_add_items(items=[...sticky/title/shape...]) -> returns created ids.
4. board_connect_items(from="it_a", to="it_b") -> elbow arrow that follows both nodes forever.
5. board_make_collage(ids=[...], layout="grid", gap=10, width=1000) -> grouped image tiles.
6. workflow_create_issue(title="Review board", item_ids=[...], status="doing", priority="high").
7. board_save() -> atomic .cboard flush; verify with board_get_state or zipfile.
8. board_list_tabs -> board_create(title="Variant B") -> edit B -> board_switch_tab(id="tab_1") restores A with its own undo stack; board_close_tab(id="tab_2") releases B (save it or force=true to discard).
"#
    )
}

pub fn format_docs() -> String {
    r#"# .cboard format v1 (CyberApple Board)

Container: ZIP (deflate manifest, STORED blobs). No database, no cloud.
Entries:
  manifest.json                      UTF-8 pretty JSON, schema below
  blobs/<asset id>.<ext>             original PNG/JPEG/WebP/GIF/BMP bytes, id = SHA-256 hex
manifest:
{
  "app": "CyberAppleBoard", "schema": 1, "id": "brd_...", "title": "Board title",
  "created_ms": 1700000000000, "updated_ms": 1700000000000, "rev": 12,
  "view": {"camera":{"x":0.0,"y":0.0,"zoom":1.0},
           "settings":{"snap":true,"grid":32.0,"background":"dots","show_minimap":true}},
  "items": [{
      "id":"it_...", "kind":"text|sticky|shape|image|link|arrow",
      "x":0.0, "y":0.0, "w":240.0, "h":120.0,
      "text":"body or label", "color":"cyan", "style":"body|title|mono",
      "shape":"rounded|rect|pill|diamond", "asset":"<sha256 or empty>",
      "fit":"cover|contain", "url":"https://...", "group":"grp_... or empty",
      "from":"item id", "to":"item id", "from_side":"right", "to_side":"left",
      "route":"auto|elbow|straight", "dashed":false, "tags":[],
      "x2":null, "y2":null, "locked":false
  }],
  "workflow": {
    "next_number": 103,
    "columns":[{"id":"todo","name":"TO DO","color":"cyan","wip_limit":0}],
    "issues":[{"key":"CAB-101","title":"...","description":"...","status":"todo",
      "priority":"critical|high|medium|low|none","kind":"task|story|bug|epic",
      "assignee":"","labels":[],"points":3.0,"item_ids":["it_..."],"order":0.0,
      "created_ms":0,"updated_ms":0}]
  },
  "assets":[{"id":"<sha256>","ext":"png","mime":"image/png","width":1920,"height":1080,
             "bytes":123456,"name":"screenshot.png","added_ms":0}]
}
Rules:
- item ids unique; connectors reference existing from/to ids; image items reference an asset id present
  in both assets[] and blobs/; group ids group items for selection/move/resize/collage.
- arrows with from+to are anchored connectors and store no geometry (drawing derives from endpoints);
  arrows with empty from/to are free arrows and store x,y start + x2,y2 end.
- workflow columns have unique ids; issues reference an existing column id in status.
- view.settings.background: dots|grid|circuit|plain; camera translation in CSS pixels + zoom 0.05..8.
- Save is atomic (temp sibling + rename). Load checks every blob's SHA-256 against its id.
"#
    .to_string()
}

fn tools_spec() -> Value {
    let item_fields_doc = format!("{TOOL_ITEM_FIELDS} Use omit id to auto-generate; ids may be referenced by later items in the same batch (e.g. arrow from/to).");
    json!([
        {
            "name": "board_get_state",
            "description": "Read the live board as JSON. Returns title, rev, file, dirty, undo_depth, redo_depth, saved stats, mcp_url and the full manifest state (items, workflow, assets metadata, view). Does not return image bytes; asset ids are SHA-256 blob keys. Use include_workflow=false or include_assets=false to trim large responses.",
            "inputSchema": {"type":"object","properties":{
                "include_workflow":{"type":"boolean","description":"Include workflow (columns + issues). Default true."},
                "include_assets":{"type":"boolean","description":"Include assets metadata array. Default true."}
            }}
        },
        {
            "name": "board_summary",
            "description": "Fast counts and health: items by kind, images/assets/image bytes, issue totals and done count, undo/redo depth, dirty flag, file path, title, rev, plus workspace tabs.",
            "inputSchema": {"type":"object","properties":{}}
        },
        {
            "name": "board_list_tabs",
            "description": "List open board tabs in order with the active tab id. Each tab keeps its own items, workflow, asset set and undo history in memory; inactive tabs are not auto-saved until switched or the app closes.",
            "inputSchema": {"type":"object","properties":{}}
        },
        {
            "name": "board_create",
            "description": "Create and activate a new blank board tab. The current tab is preserved in memory (dirty or clean) and is never discarded. With no path the new tab is unsaved in memory until board_save(path=...). Returns rev/path; call board_list_tabs to find its tab id. force is accepted only for backwards compatibility.",
            "inputSchema": {"type":"object","properties":{
                "title":{"type":"string"},
                "path":{"type":"string","description":"Optional destination .cboard path; extension is appended if omitted. Rejected if that path is already open in another tab."},
                "force":{"type":"boolean","description":"Accepted for compatibility; ignored because new always opens a tab."}
            }}
        },
        {
            "name": "board_open",
            "description": "Open an existing .cboard archive in a new tab (or switch to its existing tab if already open). Validates manifest and every image checksum. The previous tab is preserved in memory, so an unsaved board is not discarded and no auto-save is needed.",
            "inputSchema": {"type":"object","required":["path"],"properties":{
                "path":{"type":"string","description":"Path to a .cboard file."}
            }}
        },
        {
            "name": "board_switch_tab",
            "description": "Make another open tab active. Everything after this call (ops, assets, workflow tools, saves) targets that tab. Preserves each tab's undo/redo history and unsaved edits.",
            "inputSchema": {"type":"object","required":["id"],"properties":{
                "id":{"type":"string","description":"Tab id from board_list_tabs (e.g. tab_1)."}
            }}
        },
        {
            "name": "board_close_tab",
            "description": "Close an open tab. Refuses to discard a tab with unsaved changes unless force=true; closing the active tab activates its left/right neighbour (or a fresh blank tab when it was the last one).",
            "inputSchema": {"type":"object","required":["id"],"properties":{
                "id":{"type":"string","description":"Tab id from board_list_tabs."},
                "force":{"type":"boolean","description":"Discard this tab's unsaved changes. Default false."}
            }}
        },
        {
            "name": "board_save",
            "description": "Atomically save the whole board (manifest + embedded image blobs) to the given path, or the current file when omitted. Returns bytes written and save/rev status.",
            "inputSchema": {"type":"object","properties":{
                "path":{"type":"string","description":"Optional destination path (Save As)."}
            }}
        },
        {
            "name": "board_undo",
            "description": "Undo the last content edit batch. View-only camera changes are not on the undo stack. All clients receive a reset snapshot.",
            "inputSchema": {"type":"object","properties":{}}
        },
        {
            "name": "board_redo",
            "description": "Redo the last undone content edit batch.",
            "inputSchema": {"type":"object","properties":{}}
        },
        {
            "name": "board_apply_ops",
            "description": "Escape hatch: apply raw operation batches. Ops are JSON objects tagged op=upsert|delete|set_meta|set_workflow|issue_create|issue_upsert|issue_delete|issue_move|column_add|column_update|column_delete. Validation is atomic; failures leave the board unchanged. IssueCreate returns a canonical IssueUpsert in applied.",
            "inputSchema": {"type":"object","required":["ops"],"properties":{
                "ops":{"type":"array","items":{"type":"object"},"description":"Operation objects, e.g. [{\"op\":\"upsert\",\"items\":[...]}, {\"op\":\"delete\",\"ids\":[\"it_x\"]}, {\"op\":\"issue_create\",\"title\":\"...\"}]. See board_get_docs."},
                "label":{"type":"string","description":"Undo label."}
            }}
        },
        {
            "name": "board_add_items",
            "description": format!("Create one or more board items in one atomic batch (works for text headings, sticky notes, shapes, links, images using existing asset ids, connected arrows and free arrows). {item_fields_doc}"),
            "inputSchema": {"type":"object","required":["items"],"properties":{
                "items":{"type":"array","items":{"type":"object","description":item_fields_doc.clone()}},
                "label":{"type":"string"}
            }}
        },
        {
            "name": "board_add_image",
            "description": "Import an image (PNG/JPEG/WebP/GIF/BMP) from a local file path or base64, validate dimensions, store its original bytes deduplicated by SHA-256, and place it on the board as an image item. Returns asset metadata and item id. Use this for screenshots, AI art, photos; reuse returned asset ids in board_add_items if duplicating.",
            "inputSchema": {"type":"object","properties":{
                "source_path":{"type":"string","description":"Local image file path (safe image extensions)."},
                "base64":{"type":"string","description":"Raw base64 bytes or data:image/...;base64,... URL."},
                "filename":{"type":"string","description":"Display file name; also used for archive metadata."},
                "x":{"type":"number"},"y":{"type":"number"},"w":{"type":"number"},"h":{"type":"number"},
                "fit":{"type":"string","enum":["cover","contain"]},
                "group":{"type":"string"},"tags":{"type":"array","items":{"type":"string"}},
                "locked":{"type":"boolean"}
            }}
        },
        {
            "name": "board_add_link",
            "description": "Place a link card on the board. URL must be http://, https:// or mailto:. Title is optional (defaults to domain); the UI opens it in the default browser.",
            "inputSchema": {"type":"object","required":["url"],"properties":{
                "url":{"type":"string"},"title":{"type":"string"},
                "x":{"type":"number"},"y":{"type":"number"},"w":{"type":"number"},"h":{"type":"number"},
                "color":{"type":"string"},"group":{"type":"string"},"tags":{"type":"array","items":{"type":"string"}}
            }}
        },
        {
            "name": "board_connect_items",
            "description": "Create a live anchored connector arrow between two existing items. The arrow follows both nodes on every move/resize, reroutes as a clean elbow by default, and auto-picks sides when omitted. Endpoints must exist; deleting an endpoint cascades the connector.",
            "inputSchema": {"type":"object","required":["from","to"],"properties":{
                "from":{"type":"string","description":"Source item id."},
                "to":{"type":"string","description":"Target item id."},
                "from_side":{"type":"string","enum":["top","right","bottom","left"]},
                "to_side":{"type":"string","enum":["top","right","bottom","left"]},
                "route":{"type":"string","enum":["auto","elbow","straight"]},
                "color":{"type":"string"},"dashed":{"type":"boolean"}
            }}
        },
        {
            "name": "board_update_item",
            "description": "Update any subset of fields on an existing item atomically. `patch` may contain kind, x, y, w, h, text, color, style, shape, asset, fit, crop, frame, caption, rotate, brightness, contrast, saturation, hue, vignette, vignette_radius, url, group, from, to, from_side, to_side, route, dashed, tags, x2, y2, locked. Returns the updated item. Coordinates are world units.",
            "inputSchema": {"type":"object","required":["id","patch"],"properties":{
                "id":{"type":"string"},
                "patch":{"type":"object","description":"Partial item JSON; only listed fields are accepted."}
            }}
        },
        {
            "name": "board_delete_items",
            "description": "Delete items by id. Backend cascade removes connectors referencing those endpoints and strips dangling issue item links; undo restores everything.",
            "inputSchema": {"type":"object","required":["ids"],"properties":{
                "ids":{"type":"array","items":{"type":"string"}}
            }}
        },
        {
            "name": "board_make_collage",
            "description": "Take selected image item ids and replace them with one grouped, automatically aligned collage. Layouts: grid (uniform cover-cropped tiles), editorial (large feature left + stacked right for 3-4 images), justified (aspect-exact rows, last row partial). Default grid, gap 8, width 1000. Returns new grouped item ids; pass replace=false to keep originals.",
            "inputSchema": {"type":"object","required":["ids"],"properties":{
                "ids":{"type":"array","items":{"type":"string"},"description":"Existing image item ids (>=2)."},
                "layout":{"type":"string","enum":["grid","editorial","justified"]},
                "gap":{"type":"number","description":"Gutter, 0-64. Default 8."},
                "width":{"type":"number","description":"Total collage width, 200-2400. Default 1000."},
                "x":{"type":"number","description":"Top-left x; default selection bounds left."},
                "y":{"type":"number"},"replace":{"type":"boolean","description":"Delete originals; default true."}
            }}
        },
        {
            "name": "board_arrange_items",
            "description": "Magnet-align or distribute selected items. Groups count as one moveable unit. Actions: align_left, align_center_x, align_right, align_top, align_middle_y, align_bottom, distribute_x, distribute_y, grid (gap default 24, cols default ceil(sqrt(n))). Returns updated item count and bounding box.",
            "inputSchema": {"type":"object","required":["ids","action"],"properties":{
                "ids":{"type":"array","items":{"type":"string"}},
                "action":{"type":"string","enum":["align_left","align_center_x","align_right","align_top","align_middle_y","align_bottom","distribute_x","distribute_y","grid"]},
                "gap":{"type":"number"},"cols":{"type":"integer"},
                "x":{"type":"number","description":"Anchor for grid."},"y":{"type":"number"}
            }}
        },
        {
            "name": "board_auto_flow",
            "description": "Auto-layout connector graphs into a left-to-right layered flow chart. Uses connectors among the given node ids (or all nodes if ids omitted), expands groups, assigns layers by graph depth (cycles are capped), moves nodes, and resets connectors to auto-elbow routing. gap defaults 72 horizontal / 28 vertical.",
            "inputSchema": {"type":"object","properties":{
                "ids":{"type":"array","items":{"type":"string"},"description":"Node ids to include; omit to use every connector endpoint."},
                "x":{"type":"number"},"y":{"type":"number"},
                "hgap":{"type":"number"},"vgap":{"type":"number"}
            }}
        },
        {
            "name": "workflow_list",
            "description": "Read the Jira-style workflow: columns (id, name, color, wip_limit), issues sorted by order per column, per-column counts, open/done totals, next_number.",
            "inputSchema": {"type":"object","properties":{}}
        },
        {
            "name": "workflow_create_issue",
            "description": "Create a Jira-style issue. Backend assigns the next key (e.g. CAB-103) and appends to the column's order. status accepts a column id or a column name (case-insensitive); default todo. Returns the created issue.",
            "inputSchema": {"type":"object","required":["title"],"properties":{
                "title":{"type":"string"},"description":{"type":"string"},
                "status":{"type":"string","description":"Column id or name; default todo."},
                "priority":{"type":"string","enum":["critical","high","medium","low","none"]},
                "kind":{"type":"string","enum":["task","story","bug","epic"]},
                "assignee":{"type":"string"},"labels":{"type":"array","items":{"type":"string"}},
                "points":{"type":"number"},"item_ids":{"type":"array","items":{"type":"string"}},
                "order":{"type":"number"}
            }}
        },
        {
            "name": "workflow_update_issue",
            "description": "Patch fields of an existing issue: title, description, status (id or case-insensitive column name), priority, kind, assignee, labels, points, item_ids, order. Key is immutable; created_ms is preserved, updated_ms refreshes.",
            "inputSchema": {"type":"object","required":["key","patch"],"properties":{
                "key":{"type":"string"},"patch":{"type":"object"}
            }}
        },
        {
            "name": "workflow_move_issue",
            "description": "Move an issue to a workflow column (status id or case-insensitive name), appending to the end of that column unless order is passed. Returns the moved issue.",
            "inputSchema": {"type":"object","required":["key","status"],"properties":{
                "key":{"type":"string"},"status":{"type":"string"},"order":{"type":"number"}
            }}
        },
        {
            "name": "workflow_delete_issue",
            "description": "Delete an issue by key. Board items themselves are untouched.",
            "inputSchema": {"type":"object","required":["key"],"properties":{"key":{"type":"string"}}}
        },
        {
            "name": "workflow_add_column",
            "description": "Add a workflow column. Provide name; color (cyan|pink|lime|gold|violet|red|steel) defaults cyan; id is generated when omitted; wip_limit optional advisory. Returns the created column.",
            "inputSchema": {"type":"object","required":["name"],"properties":{
                "name":{"type":"string"},"id":{"type":"string"},"color":{"type":"string"},"wip_limit":{"type":"integer"}
            }}
        },
        {
            "name": "workflow_update_column",
            "description": "Rename/recolor an existing workflow column or set its advisory wip_limit.",
            "inputSchema": {"type":"object","required":["id"],"properties":{
                "id":{"type":"string"},"name":{"type":"string"},"color":{"type":"string"},"wip_limit":{"type":"integer"}
            }}
        },
        {
            "name": "workflow_delete_column",
            "description": "Delete a workflow column (at least one must remain). Its issues move to move_to (id or case-insensitive name) or to the first remaining column, appended in order.",
            "inputSchema": {"type":"object","properties":{
                "id":{"type":"string"},"move_to":{"type":"string"}
            }}
        }
    ])
}

fn resources_list() -> Value {
    json!([
        {"uri":"cyberapple://state","name":"Current board manifest","description":"Live JSON board state (items, workflow, assets metadata, view). Re-read after edits.","mimeType":"application/json"},
        {"uri":"cyberapple://format","name":".cboard format v1","description":"Complete machine-readable archive format and data model.","mimeType":"text/markdown"},
        {"uri":"cyberapple://tool-reference","name":"MCP tool reference","description":"Generated catalogue of live MCP tools, arguments, limits and automation recipes.","mimeType":"text/markdown"}
    ])
}

pub async fn mcp_get(State(state): State<AppState>) -> Response {
    let docs = mcp_docs(state.port);
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    (h, docs).into_response()
}

/// Streamable HTTP MCP endpoint (JSON-RPC 2.0). Stateless is deliberate: every request is
/// self-contained, so Hermes and other harnesses can call tools in any order, and notification
/// messages are acknowledged with HTTP 202.
pub async fn mcp_post(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let method = body.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let id = body.get("id").cloned();
    if id.is_none() || id.as_ref().map(|v| v.is_null()).unwrap_or(false) {
        return StatusCode::ACCEPTED.into_response();
    }
    let id = id.unwrap();
    let params = body.get("params").cloned().unwrap_or(Value::Null);

    match method {
        "initialize" => {
            let negotiated = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty() && s.len() <= 32)
                .unwrap_or(PROTOCOL_FALLBACK)
                .to_string();
            let result = json!({
                "protocolVersion": negotiated,
                "capabilities": {"tools":{"listChanged":false}, "resources":{"subscribe":false,"listChanged":false}, "logging":{}},
                "serverInfo": {"name": APP_NAME, "version": SERVER_VERSION},
                "instructions": "Local-first cyberpunk whiteboard engine. Call board_get_state first. Use board_add_image for screenshots, board_add_items for text/sticky/shape/link/arrows, board_make_collage for selected images, and workflow_* for Jira-style project management. All edits broadcast live to the app over SSE. Save with board_save."
            });
            rpc_ok(id, result)
        }
        "ping" => rpc_ok(id, json!({})),
        "tools/list" => rpc_ok(id, json!({"tools": tools_spec()})),
        "tools/call" => {
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match call_tool(&state, "mcp", name, args).await {
                Ok(text) => rpc_ok(
                    id,
                    json!({"content":[{"type":"text","text":text}],"isError":false}),
                ),
                Err(msg) => rpc_ok(
                    id,
                    json!({"content":[{"type":"text","text":format!("error: {msg}")}],"isError":true}),
                ),
            }
        }
        "resources/list" => rpc_ok(id, json!({"resources": resources_list()})),
        "resources/read" => {
            let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
            match read_resource(&state, uri) {
                Ok((mime, text)) => rpc_ok(
                    id,
                    json!({"contents":[{"uri":uri,"mimeType":mime,"text":text}]}),
                ),
                Err(msg) => rpc_err(id, -32602, &msg),
            }
        }
        "resources/templates/list" => rpc_ok(id, json!({"resourceTemplates":[]})),
        "logging/setLevel" => rpc_ok(id, json!({})),
        "" => rpc_err(id, -32600, "JSON-RPC request has no method"),
        other => rpc_err(id, -32601, &format!("method not found: {other}")),
    }
}

fn rpc_ok(id: Value, result: Value) -> Response {
    let payload = json!({"jsonrpc":"2.0","id":id,"result":result});
    json_response(payload)
}
fn rpc_err(id: Value, code: i64, message: &str) -> Response {
    let payload = json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}});
    json_response(payload)
}
fn json_response(payload: Value) -> Response {
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (h, serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into())).into_response()
}

fn read_resource(state: &AppState, uri: &str) -> Result<(String, String), String> {
    match uri {
        "cyberapple://format" => Ok(("text/markdown".into(), format_docs())),
        "cyberapple://state" => {
            let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
            let payload = json!({
                "rev": s.board.rev, "file": file_string(&s), "dirty": s.dirty,
                "undo_depth": s.undo.len(), "redo_depth": s.redo.len(), "state": s.board
            });
            Ok(("application/json".into(), serde_json::to_string_pretty(&payload).unwrap_or_default()))
        }
        "cyberapple://tool-reference" => Ok(("text/markdown".into(), mcp_docs(state.port))),
        _ => Err(format!("unknown resource uri: {uri}")),
    }
}

fn emit_ops(shared: &AppState, client: &str, label: &str, outcome: OpsOutcome) {
    let Ok(s) = shared.store.lock() else { return };
    let Ok(bank) = shared.tabs.lock() else { return };
    let file = file_string(&s);
    let dirty = s.dirty;
    let undo = s.undo.len();
    let redo = s.redo.len();
    let workspace = workspace_json(&s, &bank);
    shared.broadcast(ServerEvent::Ops {
        rev: outcome.rev,
        origin: "mcp".into(),
        client: client.to_string(),
        label: label.to_string(),
        ops: outcome.applied,
        history: outcome.history,
        file,
        dirty,
        undo,
        redo,
        workspace,
    });
}

fn apply_mcp(shared: &AppState, client: &str, label: &str, ops: Vec<Op>) -> Result<OpsOutcome, String> {
    let outcome = {
        let mut s = shared.store.lock().map_err(|_| "board store poisoned".to_string())?;
        s.apply_batch("mcp", client, label, ops)?
    };
    emit_ops(shared, client, label, outcome.clone());
    Ok(outcome)
}

fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).unwrap_or_else(|_| "{}".into())
}
fn err<T>(msg: impl Into<String>) -> Result<T, String> {
    Err(msg.into())
}

fn string_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(|v| v.as_str()).map(|s| s.to_string())
}
fn f64_arg(args: &Value, key: &str) -> Option<f64> {
    args.get(key).and_then(|v| v.as_f64())
}
fn bool_arg(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(|v| v.as_bool())
}
fn string_vec_arg(args: &Value, key: &str) -> Vec<String> {
    args.get(key)
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default()
}
fn required_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("missing required string argument '{key}'"))
}

fn resolve_column(wf: &Workflow, raw: &str) -> Result<String, String> {
    let q = raw.trim();
    if let Some(c) = wf.column(q) {
        return Ok(c.id.clone());
    }
    if let Some(c) = wf.columns.iter().find(|c| c.name.eq_ignore_ascii_case(q)) {
        return Ok(c.id.clone());
    }
    Err(format!(
        "unknown workflow column '{}'; available ids/names: {}",
        raw,
        wf.columns.iter().map(|c| format!("{} ({})", c.id, c.name)).collect::<Vec<_>>().join(", ")
    ))
}

/// Overlay a whitelisted partial item patch onto a full Item. Accepts a convenient alias
/// `asset_id` for `asset` so discovery prompts can avoid confusion.
fn apply_item_patch(item: &mut Item, patch: &Value) -> Result<(), String> {
    let obj = patch.as_object().ok_or_else(|| "patch must be a JSON object".to_string())?;
    let mut base = serde_json::to_value(&*item).map_err(|e| e.to_string())?;
    let map = base.as_object_mut().unwrap();
    for (k, v) in obj {
        let key = if k == "asset_id" || k == "assetId" { "asset" } else { k.as_str() };
        if !PATCH_FIELDS.contains(&key) {
            return Err(format!("unknown/read-only item field '{}'; allowed: {}", k, PATCH_FIELDS.join(", ")));
        }
        map.insert(key.to_string(), v.clone());
    }
    let updated: Item = serde_json::from_value(base).map_err(|e| format!("invalid item patch: {e}"))?;
    *item = updated;
    Ok(())
}

fn base_item_for_kind(kind: &str) -> Item {
    let mut it = Item::default();
    it.kind = kind.to_string();
    match kind {
        "sticky" => {
            it.w = 280.0;
            it.h = 170.0;
            it.color = "gold".into();
        }
        "shape" => {
            it.w = 200.0;
            it.h = 86.0;
            it.color = "cyan".into();
            it.shape = "rounded".into();
        }
        "image" => {
            it.w = 420.0;
            it.h = 280.0;
            it.color = "steel".into();
            it.fit = "cover".into();
        }
        "link" => {
            it.w = 300.0;
            it.h = 100.0;
            it.color = "violet".into();
        }
        "arrow" => {
            it.w = 0.0;
            it.h = 0.0;
            it.color = "lime".into();
            it.route = "auto".into();
        }
        "text" => {
            it.w = 360.0;
            it.h = 64.0;
            it.color = "cyan".into();
            it.style = "body".into();
        }
        _ => {}
    }
    it
}

fn normalize_spec_kind(spec_obj: &Map<String, Value>) -> String {
    match spec_obj.get("kind").and_then(|v| v.as_str()).unwrap_or("text") {
        "title" | "heading" => "text".into(),
        other => other.into(),
    }
}

fn item_from_spec(spec: &Value, assets: &HashMap<String, Asset>, allow_id: bool) -> Result<Item, String> {
    let obj = spec.as_object().ok_or_else(|| "each item must be a JSON object".to_string())?;
    let kind = normalize_spec_kind(obj);
    let mut item = base_item_for_kind(&kind);
    if matches!(obj.get("kind").and_then(|v| v.as_str()), Some("title") | Some("heading")) {
        item.style = "title".into();
        item.w = 560.0;
        item.h = 56.0;
    }
    let has_w = obj.contains_key("w");
    let has_h = obj.contains_key("h");
    if let Some(id) = obj.get("id").and_then(|v| v.as_str()) {
        if !allow_id && id.trim().is_empty() {
            return Err("item id cannot be empty".into());
        }
        item.id = id.to_string();
    } else {
        item.id = new_id("it");
    }
    let mut patch = Map::new();
    for (k, v) in obj {
        if k == "id" {
            if !allow_id { return Err("cannot change item id; omit id when updating".into()); }
            continue;
        }
        if k == "kind" {
            if let Some(raw) = v.as_str() {
                let normalized = if matches!(raw, "title" | "heading") { "text" } else { raw };
                patch.insert("kind".into(), json!(normalized));
            } else {
                return Err("kind must be a string".into());
            }
            continue;
        }
        patch.insert(k.clone(), v.clone());
    }
    apply_item_patch(&mut item, &Value::Object(patch))?;
    if item.id.is_empty() {
        item.id = new_id("it");
    }
    if item.kind == "image" {
        if let Some(a) = assets.get(&item.asset) {
            let want_w = if has_w { item.w } else { 420.0_f64.min(a.meta.width as f64) };
            let aspect = a.meta.width.max(1) as f64 / a.meta.height.max(1) as f64;
            if !has_w {
                item.w = want_w;
            }
            if !has_h {
                let mut h = item.w / aspect;
                if h > 520.0 {
                    h = 520.0;
                    item.w = h * aspect;
                }
                item.h = h.max(40.0);
            }
        }
    }
    Ok(item)
}

async fn call_tool(state: &AppState, client: &str, name: &str, args: Value) -> Result<String, String> {
    let t0 = std::time::Instant::now();
    let out = match name {
        "board_get_state" => tool_get_state(state, &args),
        "board_summary" => tool_summary(state),
        "board_list_tabs" => tool_list_tabs(state),
        "board_create" => tool_create(state, &args).await,
        "board_open" => tool_open(state, &args).await,
        "board_switch_tab" => tool_switch_tab(state, &args).await,
        "board_close_tab" => tool_close_tab(state, &args).await,
        "board_save" => tool_save(state, &args).await,
        "board_undo" => tool_undo(state).await,
        "board_redo" => tool_redo(state).await,
        "board_apply_ops" => tool_apply_ops(state, client, &args),
        "board_add_items" => tool_add_items(state, client, &args),
        "board_add_image" => tool_add_image(state, client, &args).await,
        "board_add_link" => tool_add_link(state, client, &args),
        "board_connect_items" => tool_connect_items(state, client, &args),
        "board_update_item" => tool_update_item(state, client, &args),
        "board_delete_items" => tool_delete_items(state, client, &args),
        "board_make_collage" => tool_make_collage(state, client, &args),
        "board_arrange_items" => tool_arrange(state, client, &args),
        "board_auto_flow" => tool_auto_flow(state, client, &args),
        "workflow_list" => tool_workflow_list(state),
        "workflow_create_issue" => tool_wf_create(state, client, &args),
        "workflow_update_issue" => tool_wf_update(state, client, &args),
        "workflow_move_issue" => tool_wf_move(state, client, &args),
        "workflow_delete_issue" => tool_wf_delete(state, client, &args),
        "workflow_add_column" => tool_wf_add_col(state, client, &args),
        "workflow_update_column" => tool_wf_update_col(state, client, &args),
        "workflow_delete_column" => tool_wf_delete_col(state, client, &args),
        "board_get_docs" => Ok((json!({"format": format_docs(), "tools": mcp_docs(state.port)}), String::new())),
        _ => Err(format!("unknown tool '{name}'; call tools/list to discover available tools")),
    };
    state.last_latency_us.store(t0.elapsed().as_micros() as u64, Ordering::Relaxed);
    match out {
        Ok((v, _)) => Ok(pretty(&v)),
        Err(e) => Err(e),
    }
}

fn tool_get_state(state: &AppState, args: &Value) -> Result<(Value, String), String> {
    let inc_wf = bool_arg(args, "include_workflow").unwrap_or(true);
    let inc_assets = bool_arg(args, "include_assets").unwrap_or(true);
    let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
    let bank = state.tabs.lock().map_err(|_| "tab store poisoned".to_string())?;
    let workspace = workspace_json(&s, &bank);
    let mut st = serde_json::to_value(&s.board).map_err(|e| e.to_string())?;
    if let Some(o) = st.as_object_mut() {
        if !inc_wf { o.remove("workflow"); }
        if !inc_assets { o.remove("assets"); }
    }
    let v = json!({
        "title": s.board.title, "rev": s.board.rev, "file": file_string(&s), "dirty": s.dirty,
        "tab_id": bank.active_id,
        "undo_depth": s.undo.len(), "redo_depth": s.redo.len(),
        "saved_at_ms": s.last_saved_ms, "saved_bytes": s.last_saved_bytes,
        "mcp_url": format!("http://127.0.0.1:{}/mcp", state.port),
        "workspace": workspace,
        "state": st
    });
    Ok((v, String::new()))
}

fn tool_summary(state: &AppState) -> Result<(Value, String), String> {
    let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
    let bank = state.tabs.lock().map_err(|_| "tab store poisoned".to_string())?;
    let mut v = s.summary_json();
    v["server_version"] = json!(SERVER_VERSION);
    v["mcp_url"] = json!(format!("http://127.0.0.1:{}/mcp", state.port));
    v["tab_id"] = json!(bank.active_id);
    v["workspace"] = workspace_json(&s, &bank);
    Ok((v, String::new()))
}

fn tool_list_tabs(state: &AppState) -> Result<(Value, String), String> {
    let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
    let bank = state.tabs.lock().map_err(|_| "tab store poisoned".to_string())?;
    Ok((workspace_json(&s, &bank), String::new()))
}

async fn tool_switch_tab(state: &AppState, args: &Value) -> Result<(Value, String), String> {
    let id = required_str(args, "id")?;
    perform_switch_tab(state, id).await?;
    let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
    let bank = state.tabs.lock().map_err(|_| "tab store poisoned".to_string())?;
    Ok((json!({ "active_id": bank.active_id, "rev": s.board.rev, "file": file_string(&s), "workspace": workspace_json(&s, &bank) }), String::new()))
}

async fn tool_close_tab(state: &AppState, args: &Value) -> Result<(Value, String), String> {
    let id = required_str(args, "id")?;
    let force = bool_arg(args, "force").unwrap_or(false);
    let info = perform_close_tab(state, id, force).await?;
    let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
    let bank = state.tabs.lock().map_err(|_| "tab store poisoned".to_string())?;
    Ok((json!({ "closed": info.closed, "active_id": info.active_id, "rev": info.rev, "file": info.path, "workspace": workspace_json(&s, &bank) }), String::new()))
}

async fn tool_create(state: &AppState, args: &Value) -> Result<(Value, String), String> {
    let title = string_arg(args, "title").unwrap_or_else(|| "Untitled Board".into());
    let force = bool_arg(args, "force").unwrap_or(false);
    let path = string_arg(args, "path");
    let info = perform_new(state, &title, path.as_deref(), force).await?;
    Ok((serde_json::to_value(info).unwrap_or(Value::Null), String::new()))
}

async fn tool_open(state: &AppState, args: &Value) -> Result<(Value, String), String> {
    let raw = required_str(args, "path")?;
    let target = normalize_cboard_path(raw, &state.data_dir)?;
    let info = perform_open(state, &target).await?;
    Ok((serde_json::to_value(info).unwrap_or(Value::Null), String::new()))
}

async fn tool_save(state: &AppState, args: &Value) -> Result<(Value, String), String> {
    let target = if let Some(raw) = string_arg(args, "path") {
        normalize_cboard_path(&raw, &state.data_dir)?
    } else {
        let cur = state
            .store
            .lock()
            .map_err(|_| "board store poisoned".to_string())?
            .path
            .clone()
            .ok_or_else(|| "current board has never been saved; pass path=\"/.../name.cboard\"".to_string())?;
        cur
    };
    let info = perform_save(state, &target).await?;
    Ok((serde_json::to_value(info).unwrap_or(Value::Null), String::new()))
}

async fn tool_undo(state: &AppState) -> Result<(Value, String), String> {
    let label = perform_undo(state).await?;
    let (rev, undo, redo, dirty) = {
        let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        (s.board.rev, s.undo.len(), s.redo.len(), s.dirty)
    };
    Ok((json!({"undone": true, "label": label, "rev": rev, "undo_depth": undo, "redo_depth": redo, "dirty": dirty}), String::new()))
}

async fn tool_redo(state: &AppState) -> Result<(Value, String), String> {
    perform_redo(state).await?;
    let (rev, undo, redo, dirty) = {
        let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        (s.board.rev, s.undo.len(), s.redo.len(), s.dirty)
    };
    Ok((json!({"redone": true, "rev": rev, "undo_depth": undo, "redo_depth": redo, "dirty": dirty}), String::new()))
}

fn tool_apply_ops(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let ops_raw = args
        .get("ops")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "missing required array argument 'ops'".to_string())?;
    let ops: Vec<Op> = serde_json::from_value(Value::Array(ops_raw.clone()))
        .map_err(|e| format!("invalid operation in ops: {e}"))?;
    let label = string_arg(args, "label").unwrap_or_else(|| "mcp apply ops".into());
    let outcome = apply_mcp(state, client, &label, ops)?;
    let mut v = serde_json::to_value(&outcome).map_err(|e| e.to_string())?;
    v["undo_depth"] = json!(state.store.lock().map(|s| s.undo.len()).unwrap_or(0));
    Ok((v, String::new()))
}

fn tool_add_items(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let specs = args
        .get("items")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "missing required array argument 'items'".to_string())?;
    if specs.is_empty() {
        return err("items array cannot be empty");
    }
    let label = string_arg(args, "label").unwrap_or_else(|| "mcp add items".into());
    let (ids, count, outcome) = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let mut items = Vec::with_capacity(specs.len());
        let existing: HashSet<String> = s.board.items.iter().map(|i| i.id.clone()).collect();
        let assets = s.assets.clone();
        let mut batch_ids = HashSet::new();
        for spec in specs {
            // User-supplied ids must be fresh and unique within this batch; generated ids are always unique.
            let user_id = spec.get("id").and_then(|v| v.as_str()).map(|x| x.to_string());
            if let Some(uid) = &user_id {
                if existing.contains(uid) || !batch_ids.insert(uid.clone()) {
                    return err(format!("item id '{uid}' already exists or is duplicated in this batch"));
                }
            }
            let item = item_from_spec(spec, &assets, true)?;
            batch_ids.insert(item.id.clone());
            items.push(item);
        }
        let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
        let count = ids.len();
        let outcome = s.apply_batch("mcp", client, &label, vec![Op::Upsert { items }])?;
        (ids, count, outcome)
    };
    emit_ops(state, client, &label, outcome.clone());
    Ok((
        json!({"created": count, "ids": ids, "rev": outcome.rev, "applied": outcome.applied, "undo_depth": state.store.lock().map(|s| s.undo.len()).unwrap_or(0)}),
        String::new(),
    ))
}

async fn tool_add_image(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let data: Vec<u8> = if let Some(path_raw) = string_arg(args, "source_path") {
        let p = std::path::PathBuf::from(path_raw.trim().trim_matches('"'));
        tokio::task::spawn_blocking(move || read_image_file(&p))
            .await
            .map_err(|e| format!("image reader failed: {e}"))??
    } else if let Some(b64) = string_arg(args, "base64") {
        let payload = b64.split_once(',').map(|(_, tail)| tail).unwrap_or(b64.as_str());
        let compact: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
        base64::engine::general_purpose::STANDARD
            .decode(compact.as_bytes())
            .map_err(|e| format!("base64 decode failed: {e}"))?
    } else {
        return err("provide source_path or base64 with image bytes");
    };
    if data.len() > MAX_IMAGE_BYTES {
        return err(format!("image exceeds {} MB API upload cap", MAX_IMAGE_BYTES / (1024 * 1024)));
    }
    let filename = string_arg(args, "filename");
    let fit = string_arg(args, "fit").unwrap_or_else(|| "cover".into());
    let x = f64_arg(args, "x").unwrap_or(0.0);
    let y = f64_arg(args, "y").unwrap_or(0.0);
    let w_req = f64_arg(args, "w");
    let h_req = f64_arg(args, "h");
    let group = string_arg(args, "group").unwrap_or_default();
    let tags = string_vec_arg(args, "tags");
    let locked = bool_arg(args, "locked").unwrap_or(false);

    let (meta, asset_ev, outcome, item_id) = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let added = s.add_asset(data, filename.as_deref(), None)?;
        let meta = added.meta.clone();
        let asset_ev = if added.changed {
            let bank = state.tabs.lock().map_err(|_| "tab store poisoned".to_string())?;
            let ev = ServerEvent::Asset {
                rev: added.rev,
                origin: "mcp".into(),
                client: client.to_string(),
                asset: meta.clone(),
                file: file_string(&s),
                dirty: s.dirty,
                undo: s.undo.len(),
                redo: s.redo.len(),
                workspace: workspace_json(&s, &bank),
            };
            Some(ev)
        } else {
            None
        };
        let aspect = meta.width.max(1) as f64 / meta.height.max(1) as f64;
        let mut w = w_req.unwrap_or_else(|| 420.0_f64.min(meta.width.max(1) as f64));
        let mut h = h_req.unwrap_or_else(|| w / aspect);
        if h_req.is_some() && w_req.is_none() {
            w = h * aspect;
        }
        if w_req.is_some() && h_req.is_none() {
            h = w / aspect;
        }
        if h > 700.0 && h_req.is_none() {
            h = 700.0;
            w = h * aspect;
        }
        let item = Item {
            id: new_id("it"),
            kind: "image".into(),
            x,
            y,
            w,
            h,
            color: "steel".into(),
            asset: meta.id.clone(),
            fit,
            group,
            tags,
            locked,
            ..Default::default()
        };
        let item_id = item.id.clone();
        let outcome = s.apply_batch("mcp", client, "mcp add image", vec![Op::Upsert { items: vec![item] }])?;
        let asset_ev = asset_ev.map(|mut ev| {
            if let ServerEvent::Asset { undo, redo, .. } = &mut ev {
                *undo = s.undo.len();
                *redo = s.redo.len();
            }
            ev
        });
        (meta, asset_ev, outcome, item_id)
    };
    if let Some(ev) = asset_ev {
        state.broadcast(ev);
    }
    emit_ops(state, client, "mcp add image", outcome.clone());
    Ok((json!({
        "asset": meta, "item_id": item_id, "id": item_id, "rev": outcome.rev,
        "applied": outcome.applied, "undo_depth": state.store.lock().map(|s| s.undo.len()).unwrap_or(0)
    }), String::new()))
}

fn default_guess_title(url: &str) -> String {
    let after = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let host = after.split('/').next().unwrap_or(after);
    if host.is_empty() { url.to_string() } else { host.to_ascii_lowercase() }
}

fn tool_add_link(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let url = required_str(args, "url")?.trim().to_string();
    if !has_prefix_keyword(&url) {
        return err("url must start with http://, https:// or mailto:");
    }
    let title = string_arg(args, "title").filter(|s| !s.trim().is_empty()).unwrap_or_else(|| default_guess_title(&url));
    let item_id = new_id("it");
    let item = Item {
        id: item_id.clone(),
        kind: "link".into(),
        x: f64_arg(args, "x").unwrap_or(0.0),
        y: f64_arg(args, "y").unwrap_or(0.0),
        w: f64_arg(args, "w").unwrap_or(300.0),
        h: f64_arg(args, "h").unwrap_or(100.0),
        text: title,
        color: string_arg(args, "color").unwrap_or_else(|| "violet".into()),
        url,
        group: string_arg(args, "group").unwrap_or_default(),
        tags: string_vec_arg(args, "tags"),
        ..Default::default()
    };
    let outcome = apply_mcp(state, client, "mcp add link", vec![Op::Upsert { items: vec![item] }])?;
    Ok((json!({"id": item_id, "item_id": item_id, "rev": outcome.rev}), String::new()))
}

fn tool_connect_items(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let from = required_str(args, "from")?.trim().to_string();
    let to = required_str(args, "to")?.trim().to_string();
    if from == to {
        return err("from and to must be different items");
    }
    let id = new_id("arr");
    let item = Item {
        id: id.clone(),
        kind: "arrow".into(),
        x: 0.0,
        y: 0.0,
        w: 0.0,
        h: 0.0,
        color: string_arg(args, "color").unwrap_or_else(|| "lime".into()),
        from,
        to,
        from_side: string_arg(args, "from_side").unwrap_or_default(),
        to_side: string_arg(args, "to_side").unwrap_or_default(),
        route: string_arg(args, "route").unwrap_or_else(|| "auto".into()),
        dashed: bool_arg(args, "dashed").unwrap_or(false),
        ..Default::default()
    };
    let outcome = apply_mcp(state, client, "mcp connect", vec![Op::Upsert { items: vec![item] }])?;
    Ok((json!({"id": id, "item_id": id, "rev": outcome.rev}), String::new()))
}

fn tool_update_item(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let id = required_str(args, "id")?.to_string();
    let patch = args.get("patch").cloned().unwrap_or_else(|| json!({}));
    let outcome = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let Some(existing) = s.board.item(&id).cloned() else {
            return err(format!("item '{id}' not found"));
        };
        let mut item = existing;
        apply_item_patch(&mut item, &patch)?;
        item.id = id.clone();
        s.apply_batch("mcp", client, "mcp update item", vec![Op::Upsert { items: vec![item.clone()] }])?
    };
    emit_ops(state, client, "mcp update item", outcome.clone());
    Ok((json!({"id": id, "rev": outcome.rev, "updated": patch}), String::new()))
}

fn tool_delete_items(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let ids = string_vec_arg(args, "ids");
    if ids.is_empty() {
        return err("ids must contain at least one item id");
    }
    let outcome = apply_mcp(state, client, "mcp delete items", vec![Op::Delete { ids: ids.clone() }])?;
    Ok((json!({"deleted": ids.len(), "ids": ids, "rev": outcome.rev}), String::new()))
}

#[derive(Clone)]
struct Unit {
    ids: Vec<String>,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
}
impl Unit {
    fn w(&self) -> f64 { self.x1 - self.x0 }
    fn h(&self) -> f64 { self.y1 - self.y0 }
}

fn units_for(board: &BoardState, ids: &[String]) -> Result<Vec<Unit>, String> {
    let mut units: Vec<Unit> = Vec::new();
    let mut seen_unit_members: HashSet<String> = HashSet::new();
    for id in ids {
        if seen_unit_members.contains(id) { continue; }
        let Some(it) = board.item(id) else {
            return Err(format!("item '{id}' not found"));
        };
        if it.is_arrow() { continue; }
        let members: Vec<&Item> = if it.group.is_empty() {
            vec![it]
        } else {
            board.items.iter().filter(|x| !x.is_arrow() && x.group == it.group && !x.id.is_empty()).collect()
        };
        if members.is_empty() { continue; }
        let mut unit_ids = Vec::new();
        let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
        for m in members {
            if seen_unit_members.contains(&m.id) { continue; }
            seen_unit_members.insert(m.id.clone());
            unit_ids.push(m.id.clone());
            x0 = x0.min(m.x);
            y0 = y0.min(m.y);
            x1 = x1.max(m.x + m.w);
            y1 = y1.max(m.y + m.h);
        }
        if !unit_ids.is_empty() {
            units.push(Unit { ids: unit_ids, x0, y0, x1, y1 });
        }
    }
    Ok(units)
}

fn move_unit(items: &mut [Item], unit: &Unit, dx: f64, dy: f64) {
    let set: HashSet<&str> = unit.ids.iter().map(|s| s.as_str()).collect();
    for it in items {
        if set.contains(it.id.as_str()) {
            it.x += dx;
            it.y += dy;
        }
    }
}

fn tool_arrange(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let ids = string_vec_arg(args, "ids");
    if ids.is_empty() { return err("ids must contain at least one item id"); }
    let action = required_str(args, "action")?;
    let gap = f64_arg(args, "gap").unwrap_or(if action == "grid" { 24.0 } else { 0.0 });
    if !gap.is_finite() || gap < 0.0 || gap > 2000.0 { return err("gap must be 0-2000"); }
    let anchor_x = f64_arg(args, "x");
    let anchor_y = f64_arg(args, "y");
    let cols = args.get("cols").and_then(|v| v.as_u64()).map(|v| v as usize);

    let outcome = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let board_snapshot = s.board.clone();
        let mut units = units_for(&board_snapshot, &ids)?;
        if units.len() < 2 { return err("need at least two moveable units (arrows do not count)"); }
        let mut after = board_snapshot.items.clone();
        let update = |items: &mut [Item], target: &[String]| -> Vec<Item> {
            let set: HashSet<&str> = target.iter().map(|s| s.as_str()).collect();
            items.iter().filter(|i| set.contains(i.id.as_str())).cloned().collect()
        };
        let mut changed_sets: Vec<String> = Vec::new();
        match action {
            "align_left" | "align_center_x" | "align_right" | "align_top" | "align_middle_y" | "align_bottom" => {
                let (x0, x1, y0, y1) = bounds_of_units(&units);
                for u in &units {
                    let (dx, dy) = match action {
                        "align_left" => (x0 - u.x0, 0.0),
                        "align_center_x" => ((x0 + x1) * 0.5 - (u.x0 + u.x1) * 0.5, 0.0),
                        "align_right" => (x1 - u.x1, 0.0),
                        "align_top" => (0.0, y0 - u.y0),
                        "align_middle_y" => (0.0, (y0 + y1) * 0.5 - (u.y0 + u.y1) * 0.5),
                        "align_bottom" => (0.0, y1 - u.y1),
                        _ => (0.0, 0.0),
                    };
                    move_unit(&mut after, u, dx, dy);
                    changed_sets.extend(u.ids.clone());
                }
            }
            "distribute_x" | "distribute_y" => {
                if units.len() < 3 { return err("distribute needs at least three moveable units"); }
                if action == "distribute_x" {
                    units.sort_by(|a, b| a.x0.partial_cmp(&b.x0).unwrap_or(std::cmp::Ordering::Equal));
                    let span = units.last().unwrap().x1 - units.first().unwrap().x0;
                    let total_w: f64 = units.iter().map(|u| u.w()).sum();
                    let g = if units.len() > 1 { (span - total_w) / (units.len() - 1) as f64 } else { 0.0 };
                    let mut cursor = units.first().unwrap().x0;
                    for u in &units {
                        let dx = cursor - u.x0;
                        move_unit(&mut after, u, dx, 0.0);
                        changed_sets.extend(u.ids.clone());
                        cursor += u.w() + g;
                    }
                } else {
                    units.sort_by(|a, b| a.y0.partial_cmp(&b.y0).unwrap_or(std::cmp::Ordering::Equal));
                    let span = units.last().unwrap().y1 - units.first().unwrap().y0;
                    let total_h: f64 = units.iter().map(|u| u.h()).sum();
                    let g = if units.len() > 1 { (span - total_h) / (units.len() - 1) as f64 } else { 0.0 };
                    let mut cursor = units.first().unwrap().y0;
                    for u in &units {
                        let dy = cursor - u.y0;
                        move_unit(&mut after, u, 0.0, dy);
                        changed_sets.extend(u.ids.clone());
                        cursor += u.h() + g;
                    }
                }
            }
            "grid" => {
                let n = units.len();
                let c = cols.filter(|c| *c >= 1 && *c <= 12).unwrap_or_else(|| (n as f64).sqrt().ceil() as usize);
                let max_w = units.iter().map(|u| u.w()).fold(0.0_f64, f64::max);
                let max_h = units.iter().map(|u| u.h()).fold(0.0_f64, f64::max);
                let ax = anchor_x.unwrap_or_else(|| units.iter().map(|u| u.x0).fold(f64::MAX, f64::min));
                let ay = anchor_y.unwrap_or_else(|| units.iter().map(|u| u.y0).fold(f64::MAX, f64::min));
                for (idx, u) in units.iter().enumerate() {
                    let tx = ax + (idx % c) as f64 * (max_w + gap);
                    let ty = ay + (idx / c) as f64 * (max_h + gap);
                    move_unit(&mut after, u, tx - u.x0, ty - u.y0);
                    changed_sets.extend(u.ids.clone());
                }
            }
            other => return err(format!("unknown arrange action '{other}'")),
        }
        let changed = update(&mut after, &changed_sets);
        let outcome = s.apply_batch("mcp", client, &format!("mcp arrange {action}"), vec![Op::Upsert { items: changed }])?;
        (outcome, changed_sets)
    };
    emit_ops(state, client, &format!("mcp arrange {action}"), outcome.0.clone());
    Ok((json!({"action": action, "moved": outcome.1.len(), "rev": outcome.0.rev}), String::new()))
}

fn bounds_of_units(units: &[Unit]) -> (f64, f64, f64, f64) {
    let mut x0 = f64::MAX;
    let mut y0 = f64::MAX;
    let mut x1 = f64::MIN;
    let mut y1 = f64::MIN;
    for u in units {
        x0 = x0.min(u.x0); y0 = y0.min(u.y0); x1 = x1.max(u.x1); y1 = y1.max(u.y1);
    }
    (x0, y0, x1, y1)
}

fn tool_make_collage(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let ids = string_vec_arg(args, "ids");
    if ids.len() < 2 { return err("board_make_collage needs at least two image item ids"); }
    let layout = string_arg(args, "layout").unwrap_or_else(|| "grid".into());
    if !matches!(layout.as_str(), "grid" | "editorial" | "justified") {
        return err("layout must be grid, editorial or justified");
    }
    let gap = f64_arg(args, "gap").unwrap_or(8.0);
    let width = f64_arg(args, "width").unwrap_or(1000.0);
    if !gap.is_finite() || !(0.0..=64.0).contains(&gap) { return err("gap must be 0-64"); }
    if !width.is_finite() || !(200.0..=2400.0).contains(&width) { return err("width must be 200-2400"); }
    let replace = bool_arg(args, "replace").unwrap_or(true);
    let label = "mcp make collage";

    let (outcome, new_ids, group, count) = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let mut images: Vec<Item> = Vec::with_capacity(ids.len());
        for id in &ids {
            let Some(it) = s.board.item(id) else { return err(format!("item '{id}' not found")); };
            if it.kind != "image" { return err(format!("item '{id}' is {}; collage accepts image items only", it.kind)); }
            if !s.assets.contains_key(&it.asset) { return err(format!("image item '{id}' has a missing asset")); }
            images.push(it.clone());
        }
        let mut uniq_ids = Vec::new();
        let mut seen = HashSet::new();
        for id in &ids { if seen.insert(id.clone()) { uniq_ids.push(id.clone()); } }
        let x0 = f64_arg(args, "x").unwrap_or_else(|| images.iter().map(|i| i.x).fold(f64::MAX, f64::min));
        let y0 = f64_arg(args, "y").unwrap_or_else(|| images.iter().map(|i| i.y).fold(f64::MAX, f64::min));
        let aspects: Vec<f64> = images.iter().map(|it| {
            let a = &s.assets[&it.asset].meta;
            (a.width.max(1) as f64) / (a.height.max(1) as f64)
        }).collect();
        let placements = layout_collage(&aspects, &layout, gap, width, x0, y0);
        let group = new_id("grp");
        let mut new_items = Vec::with_capacity(images.len());
        let mut new_ids = Vec::new();
        for (img, (x, y, w, h)) in images.iter().zip(placements.iter()) {
            let id = new_id("it");
            let mut p_img = img.clone();
            p_img.id = id.clone();
            p_img.x = *x; p_img.y = *y; p_img.w = *w; p_img.h = *h;
            if layout == "justified" { p_img.fit = "contain".into(); } else { p_img.fit = "cover".into(); }
            p_img.group = group.clone();
            p_img.locked = false;
            new_items.push(p_img);
            new_ids.push(id);
        }
        let mut ops = vec![Op::Upsert { items: new_items }];
        if replace { ops.push(Op::Delete { ids: uniq_ids }); }
        let outcome = s.apply_batch("mcp", client, label, ops)?;
        (outcome, new_ids, group, images.len())
    };
    emit_ops(state, client, label, outcome.clone());
    Ok((json!({"group": group, "ids": new_ids, "item_ids": new_ids, "count": count, "layout": layout, "rev": outcome.rev}), String::new()))
}

/// Shared placement algorithm for grid / editorial / justified collages. Returns absolute rects.
fn layout_collage(aspects: &[f64], layout: &str, gap: f64, width: f64, x0: f64, y0: f64) -> Vec<(f64, f64, f64, f64)> {
    let n = aspects.len();
    if n == 0 { return vec![]; }
    let nf = n as f64;
    let mut out = Vec::with_capacity(n);
    if layout == "justified" {
        let cols: usize = if n <= 2 { n } else if n <= 4 { 2 } else if n <= 9 { 3 } else { (nf.sqrt().ceil() as usize).max(1) };
        let mut y = y0;
        let mut idx = 0usize;
        while idx < n {
            let k = cols.min(n - idx);
            let avail_w = width * (k as f64) / (cols as f64);
            let sum_a: f64 = aspects[idx..idx + k].iter().sum();
            let row_h = ((avail_w - gap * (k as f64 - 1.0)) / sum_a).max(40.0);
            let mut x = x0;
            for a in &aspects[idx..idx + k] {
                let w = a * row_h;
                out.push((x, y, w, row_h));
                x += w + gap;
            }
            y += row_h + gap;
            idx += k;
        }
        return out;
    }
    if layout == "editorial" && (3..=4).contains(&n) {
        let usable = width - gap;
        let left_w = usable * 0.62;
        let right_w = usable - left_w;
        let left_h = (left_w / aspects[0].clamp(0.65, 1.75)).max(220.0);
        out.push((x0, y0, left_w, left_h));
        let m = n - 1;
        let cell_h = (left_h - gap * (m as f64 - 1.0)) / m as f64;
        let rx = x0 + left_w + gap;
        for j in 0..m {
            out.push((rx, y0 + j as f64 * (cell_h + gap), right_w, cell_h));
        }
        return out;
    }
    // grid (also fallback for editorial with 2 or >4 images)
    let cols: usize = if n <= 3 { n } else if n <= 6 { 3 } else { (nf.sqrt().ceil() as usize).max(1) };
    let rows = (n + cols - 1) / cols;
    let cell_w = (width - gap * (cols as f64 - 1.0)) / cols as f64;
    let avg_a = (aspects.iter().sum::<f64>() / nf).clamp(0.65, 1.75);
    let cell_h = cell_w / avg_a;
    for i in 0..n {
        let r = i / cols;
        let c = i % cols;
        let items_in_row = cols.min(n - r * cols);
        let row_w = items_in_row as f64 * cell_w + gap * (items_in_row as f64 - 1.0);
        let start_x = x0 + (width - row_w) * 0.5;
        out.push((start_x + c as f64 * (cell_w + gap), y0 + r as f64 * (cell_h + gap), cell_w, cell_h));
    }
    let _ = rows;
    out
}

fn tool_auto_flow(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let ids_in = string_vec_arg(args, "ids");
    let hgap = f64_arg(args, "hgap").unwrap_or(72.0);
    let vgap = f64_arg(args, "vgap").unwrap_or(28.0);
    if !hgap.is_finite() || !vgap.is_finite() || hgap < 0.0 || vgap < 0.0 || hgap > 4000.0 || vgap > 4000.0 {
        return err("hgap/vgap must be 0-4000");
    }
    let (outcome, placements, line_count, connector_count) = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let board_snapshot = s.board.clone();
        let node_ids: HashSet<String> = if ids_in.is_empty() {
            board_snapshot.items.iter().filter(|i| i.is_connected()).flat_map(|i| vec![i.from.clone(), i.to.clone()]).collect()
        } else {
            let mut set = HashSet::new();
            for id in &ids_in {
                let Some(it) = board_snapshot.item(id) else { return err(format!("item '{id}' not found")); };
                if !it.is_arrow() {
                    if it.group.is_empty() { set.insert(it.id.clone()); }
                    else {
                        for g in board_snapshot.items.iter().filter(|x| !x.is_arrow() && x.group == it.group) {
                            set.insert(g.id.clone());
                        }
                    }
                }
            }
            set
        };
        let mut nodes: Vec<Item> = board_snapshot.items.iter().filter(|i| node_ids.contains(&i.id)).cloned().collect();
        if nodes.is_empty() { return err("no non-arrow nodes selected for auto flow"); }
        let edges: Vec<(String, String)> = board_snapshot.items.iter()
            .filter(|a| a.is_arrow() && a.is_connected() && node_ids.contains(&a.from) && node_ids.contains(&a.to))
            .map(|a| (a.from.clone(), a.to.clone())).collect();
        if edges.is_empty() { return err("no connectors between the selected nodes; use board_connect_items first or board_arrange_items for grids"); }
        let index: HashMap<String, usize> = nodes.iter().enumerate().map(|(i, it)| (it.id.clone(), i)).collect();
        let mut depth = vec![0usize; nodes.len()];
        let mut incoming = vec![false; nodes.len()];
        for (_, to) in &edges { if let Some(&j) = index.get(to) { incoming[j] = true; } }
        let max_iter = nodes.len() + 1;
        for _ in 0..max_iter {
            let mut changed = false;
            for (from, to) in &edges {
                let (Some(&i), Some(&j)) = (index.get(from), index.get(to)) else { continue; };
                if depth[j] < depth[i] + 1 {
                    depth[j] = depth[i] + 1;
                    changed = true;
                }
            }
            if !changed { break; }
        }
        let max_depth = *depth.iter().max().unwrap_or(&0);
        let ax = f64_arg(args, "x").unwrap_or_else(|| nodes.iter().map(|i| i.x).fold(f64::MAX, f64::min));
        let ay = f64_arg(args, "y").unwrap_or_else(|| nodes.iter().map(|i| i.y).fold(f64::MAX, f64::min));
        let mut cursor_x = ax;
        let mut placements = Vec::new();
        for layer in 0..=max_depth {
            let layer_ids: Vec<String> = nodes.iter().enumerate().filter(|(i, _)| depth[*i] == layer).map(|(_, it)| it.id.clone()).collect();
            if layer_ids.is_empty() { continue; }
            let col_w = nodes.iter().filter(|i| layer_ids.contains(&i.id)).map(|i| i.w).fold(0.0_f64, f64::max);
            let mut row_y = ay;
            for id in &layer_ids {
                let Some(it) = nodes.iter_mut().find(|n| n.id == *id) else { continue; };
                it.x = cursor_x;
                it.y = row_y;
                placements.push(json!({"id": id, "x": it.x, "y": it.y, "layer": layer}));
                row_y += it.h + vgap;
            }
            cursor_x += col_w + hgap;
        }
        // Re-route connectors among these nodes to auto-elbow; sides clear so the renderer picks neat sides.
        let mut arrows: Vec<Item> = board_snapshot.items.iter()
            .filter(|a| a.is_arrow() && a.is_connected() && node_ids.contains(&a.from) && node_ids.contains(&a.to))
            .cloned().collect();
        for a in &mut arrows { a.route = "auto".into(); a.from_side.clear(); a.to_side.clear(); }
        let mut ops = vec![Op::Upsert { items: nodes.clone() }];
        if !arrows.is_empty() { ops.push(Op::Upsert { items: arrows }); }
        let outcome = s.apply_batch("mcp", client, "mcp auto flow", ops)?;
        (outcome, placements, nodes.len(), edges.len())
    };
    emit_ops(state, client, "mcp auto flow", outcome.clone());
    Ok((json!({"placed": placements.len(), "connectors": connector_count, "lines": line_count, "rev": outcome.rev, "placements": placements}), String::new()))
}

fn tool_workflow_list(state: &AppState) -> Result<(Value, String), String> {
    let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
    let wf = &s.board.workflow;
    let mut by_col = Map::new();
    for c in &wf.columns {
        let count = wf.issues.iter().filter(|i| i.status == c.id).count();
        by_col.insert(c.id.clone(), json!(count));
    }
    let open = wf.issues.iter().filter(|i| i.status != "done").count();
    let done = wf.issues.iter().filter(|i| i.status == "done").count();
    Ok((json!({
        "rev": s.board.rev, "workflow": wf, "counts_by_column": Value::Object(by_col),
        "open": open, "done": done, "total": wf.issues.len(), "next_number": wf.next_number
    }), String::new()))
}

fn canonical_issue(outcome: &OpsOutcome, key_hint: &str) -> Option<Issue> {
    outcome.applied.iter().rev().find_map(|op| {
        if let Op::IssueUpsert { issue } = op {
            if key_hint.is_empty() || issue.key == key_hint { Some(issue.clone()) } else { None }
        } else { None }
    })
}

fn tool_wf_create(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let title = required_str(args, "title")?.to_string();
    let raw_status = string_arg(args, "status");
    let (outcome, issue) = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let status = match raw_status.as_deref().filter(|x| !x.trim().is_empty()) {
            Some(r) => Some(resolve_column(&s.board.workflow, r)?),
            None => None,
        };
        let op = Op::IssueCreate {
            title,
            description: string_arg(args, "description").unwrap_or_default(),
            status,
            priority: string_arg(args, "priority"),
            kind: string_arg(args, "kind"),
            assignee: string_arg(args, "assignee").unwrap_or_default(),
            labels: string_vec_arg(args, "labels"),
            points: f64_arg(args, "points").unwrap_or(0.0),
            item_ids: string_vec_arg(args, "item_ids"),
            order: f64_arg(args, "order"),
        };
        let outcome = s.apply_batch("mcp", client, "mcp create issue", vec![op])?;
        let key = outcome.created_issue_keys.first().cloned().unwrap_or_default();
        let issue = canonical_issue(&outcome, &key).ok_or_else(|| "backend did not return created issue".to_string())?;
        (outcome, issue)
    };
    emit_ops(state, client, "mcp create issue", outcome.clone());
    Ok((json!({"key": issue.key, "issue": issue, "rev": outcome.rev}), String::new()))
}

fn tool_wf_update(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let key = required_str(args, "key")?.to_string();
    let patch = args.get("patch").cloned().unwrap_or_else(|| json!({}));
    let patch_obj = patch.as_object().ok_or_else(|| "patch must be a JSON object".to_string())?;
    let allowed = ["title", "description", "status", "priority", "kind", "assignee", "labels", "points", "item_ids", "order"];
    for k in patch_obj.keys() {
        if !allowed.contains(&k.as_str()) {
            return err(format!("unknown/read-only issue field '{k}'; allowed: {}", allowed.join(", ")));
        }
    }
    let (outcome, issue) = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let Some(existing) = s.board.workflow.issues.iter().find(|i| i.key == key).cloned() else {
            return err(format!("issue '{key}' not found"));
        };
        let mut base = serde_json::to_value(&existing).map_err(|e| e.to_string())?;
        let map = base.as_object_mut().unwrap();
        for (k, v) in patch_obj {
            if k == "status" {
                if let Some(st) = v.as_str() {
                    map.insert("status".into(), json!(resolve_column(&s.board.workflow, st)?));
                    continue;
                }
            }
            map.insert(k.clone(), v.clone());
        }
        let updated: Issue = serde_json::from_value(base).map_err(|e| format!("invalid issue patch: {e}"))?;
        let outcome = s.apply_batch("mcp", client, "mcp update issue", vec![Op::IssueUpsert { issue: updated }])?;
        let issue = canonical_issue(&outcome, &key).ok_or_else(|| "backend did not return updated issue".to_string())?;
        (outcome, issue)
    };
    emit_ops(state, client, "mcp update issue", outcome.clone());
    Ok((json!({"key": key, "issue": issue, "rev": outcome.rev}), String::new()))
}

fn tool_wf_move(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let key = required_str(args, "key")?.to_string();
    let raw_status = required_str(args, "status")?;
    let order = f64_arg(args, "order");
    let outcome = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let status = resolve_column(&s.board.workflow, raw_status)?;
        s.apply_batch("mcp", client, "mcp move issue", vec![Op::IssueMove { key: key.clone(), status, order }])?
    };
    emit_ops(state, client, "mcp move issue", outcome.clone());
    let issue = {
        let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        s.board.workflow.issues.iter().find(|i| i.key == key).cloned()
    };
    Ok((json!({"key": key, "issue": issue, "rev": outcome.rev}), String::new()))
}

fn tool_wf_delete(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let key = required_str(args, "key")?.to_string();
    let outcome = apply_mcp(state, client, "mcp delete issue", vec![Op::IssueDelete { key: key.clone() }])?;
    Ok((json!({"deleted": key, "rev": outcome.rev}), String::new()))
}

fn tool_wf_add_col(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let name = required_str(args, "name")?.trim().to_string();
    let column = Column {
        id: string_arg(args, "id").unwrap_or_else(|| new_id("col")),
        name: clean_single_line(&name, 48),
        color: string_arg(args, "color").unwrap_or_else(|| "cyan".into()),
        wip_limit: args.get("wip_limit").and_then(|v| v.as_u64()).unwrap_or(0).min(999) as u32,
    };
    let id = column.id.clone();
    let outcome = apply_mcp(state, client, "mcp add column", vec![Op::ColumnAdd { column }])?;
    let created = {
        let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        s.board.workflow.columns.iter().find(|c| c.id == id).cloned()
    };
    Ok((json!({"column": created, "id": id, "rev": outcome.rev}), String::new()))
}

fn tool_wf_update_col(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let id = required_str(args, "id")?.to_string();
    let column = {
        let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let Some(existing) = s.board.workflow.columns.iter().find(|c| c.id == id).cloned() else {
            return err(format!("workflow column '{id}' not found"));
        };
        Column {
            id: id.clone(),
            name: string_arg(args, "name").map(|n| clean_single_line(&n, 48)).unwrap_or(existing.name),
            color: string_arg(args, "color").unwrap_or(existing.color),
            wip_limit: args
                .get("wip_limit")
                .and_then(|v| v.as_u64())
                .map(|v| v.min(999) as u32)
                .unwrap_or(existing.wip_limit),
        }
    };
    let outcome = apply_mcp(state, client, "mcp update column", vec![Op::ColumnUpdate { column }])?;
    let updated = {
        let s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        s.board.workflow.columns.iter().find(|c| c.id == id).cloned()
    };
    Ok((json!({"column": updated, "rev": outcome.rev}), String::new()))
}

fn tool_wf_delete_col(state: &AppState, client: &str, args: &Value) -> Result<(Value, String), String> {
    let id = required_str(args, "id")?.to_string();
    let raw_move = string_arg(args, "move_to");
    let outcome = {
        let mut s = state.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let move_to = match raw_move.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(m) => Some(resolve_column(&s.board.workflow, m)?),
            None => None,
        };
        s.apply_batch("mcp", client, "mcp delete column", vec![Op::ColumnDelete { id: id.clone(), move_to }])?
    };
    emit_ops(state, client, "mcp delete column", outcome.clone());
    let dest = outcome.applied.iter().rev().find_map(|op| {
        if let Op::ColumnDelete { move_to, .. } = op { move_to.clone() } else { None }
    });
    Ok((json!({"deleted": id, "moved_to": dest, "rev": outcome.rev}), String::new()))
}
