# CyberApple Board — HTTP + SSE API

Loopback-only interface used by the embedded UI and available to local automation. Base URL: `http://127.0.0.1:<port>` (default `47821`). All JSON bodies are UTF-8. Errors are HTTP 4xx/5xx with a plain-text reason and never mutate the board (operations validate on a clone first).

The MCP endpoint covers the same edits through high-level tools; see [MCP.md](MCP.md). The HTTP API is the raw path used when a harness wants direct batches, assets, files or telemetry.

## Read endpoints

| Method & path | Response |
|---|---|
| `GET /` | Embedded CyberApple Board UI (`text/html`). |
| `GET /favicon.ico` | Embedded icon (`image/x-icon`). |
| `GET /ui/{*path}` | Immutable embedded UI assets (CSS/JS), cache-safe. |
| `GET /api/info` | `{app:"CyberAppleBoard", version:"0.1.3", port, mcp_url, api_url, data_dir, started_ms, last_latency_us}` |
| `GET /api/state` | `{type:"state", rev, state:<manifest>, file, dirty, undo, redo, saved_at_ms, saved_bytes, workspace}`. This is the live manifest plus volatile server fields and the open-tab strip. |
| `GET /api/tabs` | `{workspace}` — ordered tab summaries and active id for the open boards. |
| `GET /api/blob/{asset-id}` | Original image bytes with stored MIME type, `200`, or `404` for invalid/missing id. `asset-id` must be 64 lowercase hex chars. |
| `GET /api/events` | SSE stream (text/event-stream) of `ServerEvent` JSON payloads on `data:` lines. |

`GET /api/state` uses the identical `BoardState` schema stored in `.cboard` (`docs/ARCHIVE_FORMAT.md`). `saved_at_ms` and `saved_bytes` are 0 before the first save.

### SSE events

Each message's JSON `type` is snake_case:

```json
{"type":"ops","rev":38,"origin":"mcp","client":"hermes-ab12","label":"mcp sticky","ops":[...],"history":true,"file":"C:/Users/x/Documents/CyberAppleBoard/welcome.cboard","dirty":true,"undo":11,"redo":0}
{"type":"asset","rev":39,"origin":"ui","client":"ui-abc","asset":{"id":"<sha>","ext":"png","mime":"image/png","width":80,"height":60,"bytes":155,"name":"shot.png","added_ms":17980123},"file":"...","dirty":true,"undo":11,"redo":0}
{"type":"reset","rev":40,"state":{...full manifest...},"file":"...","dirty":false,"undo":12,"redo":0,"saved_at_ms":...,"saved_bytes":...}
{"type":"saved","rev":40,"saved_rev":40,"file":"...","dirty":false,"saved_at_ms":...,"saved_bytes":...,"undo":12,"redo":0}
```

- `ops` echoes the accepted batch for optimistic UI application; the UI also reloads state if it sees an unknown revision.
- `asset` carries new asset metadata so every client can upload the blob lazily via `/api/blob/<id>`.
- `reset` is emitted by undo, redo, tab open/new/switch/close and reset. `saved` fires after an atomic save.
- Every event carries `workspace`: `{active_id, tabs:[{id, title, file, dirty, rev, undo, redo, saved_at_ms, saved_bytes, active}]}` in tab order. Clients use it to render the tab strip; `active_id` must match the local active tab before adopting non-authoritative events so another client's tab switch cannot hijack focus.
- Keepalive comment lines (`: ka`) may appear; clients should ignore comments. A fresh connection receives a `reset` event immediately after subscribing, so it cannot miss an edit broadcast between snapshot creation and stream registration.
- `last_latency_us` reflects server processing time (not network time) and is read from `/api/info`.

## Mutating endpoints

### `POST /api/op` — atomic operation batch

```json
{
  "client": "ui-abc123",
  "label": "drag 1 note",
  "ops": [
    { "op": "upsert", "items": [{
      "id": "it_curl_sticky", "kind": "sticky", "x": 940, "y": 210, "w": 300, "h": 170,
      "text": "UPDATED", "color": "gold", "style": "body", "shape": "sticker"
    }] }
  ]
}
```

Headers: optional `x-origin: mcp|test` (defaults `ui`) and body `client` (defaults `ui-anonymous`). Response:

```json
{"rev": 42, "applied": [ ... ], "created_issue_keys": [], "history": true, "undo": 12, "redo": 0, "dirty": true}
```

The Op enum is tagged by `"op"` snake_case:

| action | Payload | Notes |
|---|---|---|
| `upsert` | `items: [Item, …]` | Upsert full Item records on the clone (validate whole batch before commit); an existing id is **replaced**, not field-merged. |
| `delete` | `ids: [string]` | Cascades connectors, dangling issue links and groups containing deleted items. |
| `set_meta` | optional `title`, `camera`, optional `settings` | Partial board metadata; camera updates change view without undo history. |
| `set_workflow` | `workflow` | Replace lanes/next number wholesale (rare). |
| `issue_create` | top-level `title` plus optional `description,status,priority,kind,assignee,labels,points,item_ids,order` | Server assigns key/next number and order; returns assigned key in `created_issue_keys`. |
| `issue_upsert` | `issue` | Merge/patch existing issue by its `key` (or create one carrying an explicit key). |
| `issue_delete` | `key` | Remove issue only; items survive. |
| `issue_move` | `key`, `status`, optional `order` | Move between lanes / reorder. |
| `column_add` | `column` | New lane; fills missing id/order where applicable. |
| `column_update` | `column` | Patch name/color/wip_limit by id. |
| `column_delete` | `id`, optional `move_to` | Moves issues to target lane or first survivor; cannot delete last lane. |

Batch application is all-or-nothing: any invalid op rejects the whole batch with `400` and no SSE event. Rev increments once per accepted batch that affects content; cameras and pure UI reads do not. `history:true` marks batches recorded for undo (camera-only metadata changes do not).

Image-only item fields accepted by `upsert` (and MCP `board_update_item`): `crop` — `"x,y,w,h"` in native asset pixels (`x,y ≥ 0`, `w,h ≥ 1`; empty = full asset), `rotate` — `0..360` degrees clockwise, `frame` — `none`, `classic`, `polaroid`, `tape` or `corner`, `caption` — ≤ 256 chars, `brightness` / `contrast` / `saturation` — `0..200` percent (100 = identity), `hue` — `-180..180` degrees, `vignette` — `0..100` strength, `vignette_radius` — `0..100` inner radius. Values are range-checked; setting an image transform/effect/frame/caption on a non-image item is rejected and rolled back.

### `POST /api/asset` — upload an image blob

Raw binary image bytes as the body (`Content-Type` ignored; signature sniffed). Optional headers:

- `x-filename` — URL-encoded original name (display convenience; sanitized before storage).
- `x-client` — ≤ 80 chars caller id for SSE echo.
- `x-origin` — `mcp` or `test`, otherwise `ui`.

Response: `{"meta": <AssetMeta>, "changed": true|false, "rev": N}`. Identical existing bytes dedupe, return `changed:false`, and do not create history/SSE noise. The asset is embedded in the board immediately but images are referenced only when an item carries `asset:<id>`.

Example:

```bash
curl -s -X POST http://127.0.0.1:47821/api/asset \
  -H 'x-filename: screenshot.png' --data-binary @screenshot.png
```

### Files: save / open / new

| Path | Body | Behavior |
|---|---|---|
| `POST /api/file/save` | `{"path":"optional"}` | Save the active tab to `path` (Save As) or its current file; if it has never been saved and no path is given, opens the native Save dialog. Response `{"saved":true,"cancelled":false,"info":SaveInfo}` or `{"saved":false,"cancelled":true}`. Rejects a path already open in another tab; holds the save lock across the dialog so a queued autosave cannot write another tab's file. |
| `POST /api/file/save-as` | `{"path":"optional"}` | Save under a new path; with a path saves immediately, otherwise always opens the native Save As dialog (pre-filled with current title). |
| `POST /api/file/save-now` | — | Save only when dirty and bound to a path; returns `SaveInfo`, or `{"saved":false,"dirty":true}` for a dirty unsaved tab, or `{"saved":false,"dirty":false}` when clean. Used by debounce autosave and `Ctrl+S`. |
| `POST /api/file/open` | `{"path":"optional"}` | Validate archive and open it in a new tab; if that path is already open, switch to its existing tab. Previous tabs stay in memory, so unsaved work is never discarded. Missing `path` opens the native picker. Returns `{opened:true,cancelled:false,path,rev}` or `{opened:false,cancelled:true,...}`. |
| `POST /api/file/new` | `{"title":"optional","path":"optional"}` | Create and activate a new blank board tab while preserving the current one. With `path`, save the new archive immediately; reject a path open in another tab. `force` is accepted for compatibility and ignored. Returns `{created:true,path,rev}`. At most 16 tabs can be open. |
| `POST /api/undo`, `POST /api/redo` | — | Step the active tab's independent history; returns the resulting `reset` ServerEvent; `400` if stack empty. |
| `POST /api/open-url` | `{"url":"https://…"}` | Open system browser/mail client; only http/https/mailto ≤ 2048 chars. `{"ok":true}`. |
| `POST /api/dialog/open`, `POST /api/dialog/save-as` | — | Blocking native OS dialog invoked by the UI; avoid from automation. |

### Tabs

Each tab is a complete in-memory workspace: its own manifest, embedded assets and undo/redo stacks. The active tab is bound to `Shared::store`; inactive tabs are stashed by id. Up to 16 tabs can be open. Opening a new tab never discards the current board — Save/autosave applies only to the active tab's own path. Tab switches, opens, closes, saves and dialogs serialize on the save lock.

| Method & path | Body | Behavior |
|---|---|---|
| `GET /api/tabs` | — | Current `workspace` tab list (`{"workspace":{...}}`); also included in every state/event. |
| `POST /api/tabs/select` | `{"id":"tab_2"}` | Activate an open tab; emits `reset` so every UI switches. Returns `{opened:true,cancelled:false,path,rev}`. Unknown ids are `404`. |
| `POST /api/tabs/close` | `{"id":"tab_2","force":false}` | Close a tab. Dirty tabs require `force:true` or `409`. Closing the active tab activates its left neighbor (otherwise its right neighbor); closing the last tab creates a fresh untitled blank. Removes the closed tab from the strip and stash. Returns `{closed:true,active_id,path,rev}`. |

A brand-new untitled tab starts clean and closes without a prompt; the first content or title edit marks it dirty, and closing a dirty tab requires `force:true` or saving it first. Opening a `.cboard` path that is already open switches to that tab instead of creating a duplicate. Deleting a tab or app exit never overwrites a different tab's archive.

`SaveInfo`: `{path, rev, saved_rev, dirty, saved_at_ms, saved_bytes}`; `path` uses forward slashes. `normalize_cboard_path` appends `.cboard` when omitted; relative paths resolve against the process working directory and absolute paths are stored as given (a missing extension is added; an existing directory target is rejected). Parent directories are created during atomic save if absent.

An archive save writes atomically (temp sibling + `sync_all` + rename) and snapshots the active board under the same `save_lock` held by tab switches and OS pickers, so it cannot be redirected into another tab's path. Edits arriving during a save are serialized and mark the board dirty against a newer revision. Autosave debounce is 1100 ms after the last content change and re-checks quiet/dirty/current path only after acquiring the lock. Same-path `save-now` is immediate and reflects `dirty:false, saved_rev:rev`. A queued autosave for a tab that becomes inactive cannot write; switching back preserves unsaved edits in memory.

## Quick client

```bash
BASE=http://127.0.0.1:47821

# read revision + board
curl -s $BASE/api/state | python -m json.tool

# update a sticky note through an atomic op batch
curl -s -X POST $BASE/api/op -H 'Content-Type: application/json' -d '{
  "client":"curl-demo","label":"demo rename",
  "ops":[{"op":"upsert","items":[{
    "id":"it_curl_sticky","kind":"sticky","x":940,"y":210,"w":300,"h":170,
    "text":"UPDATED VIA CURL","color":"pink","style":"body","shape":"sticker"
  }]}]
}'

# save the archive immediately
curl -s -X POST $BASE/api/file/save-now -H 'Content-Type: application/json' -d '{}'

# observe event stream (Ctrl+C to stop)
curl -sN $BASE/api/events
```

## Security posture

- Listener binds `127.0.0.1` only; no CORS relaxation, no auth, no file-serving path outside the embedded UI map. Treat MCP + `/api/*` as a localhost trust boundary.
- Body limits are enforced before deserialization (`MAX_REQUEST_BYTES = 68 MiB`); asset size ≤ 64 MiB; URLs validated by keyword prefix and length.
- No endpoint accepts SQL/shell text, executes templates or downloads remote URLs. `/api/open-url` validates schemes before handing a URL to the system opener.
- `x-origin` is a label for SSE observability, not an authentication claim; local callers are mutually trusted by design.
