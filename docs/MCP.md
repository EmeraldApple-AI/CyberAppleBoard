# CyberApple Board — MCP automation reference

CyberApple Board runs a **stateless MCP Streamable HTTP** endpoint on loopback while any board is open:

```text
GET  /mcp   human-readable tool & format reference (text/markdown)
POST /mcp   JSON-RPC 2.0 requests; responses are application/json
```

Default endpoint: `http://127.0.0.1:47821/mcp` (falls back to the actually bound port, visible in the top-bar MCP pill and `GET /api/info`).

## Hermes Agent setup

The active Hermes profile on this PC already contains the server entry. To add it on another profile:

```yaml
mcp_servers:
  cyberapple:
    url: "http://127.0.0.1:47821/mcp"
    timeout: 60
```

1. Start CyberApple Board (open a board so the endpoint is live).
2. Restart Hermes once; its MCP client performs `initialize` + `tools/list`.
3. Tools register as `mcp_cyberapple_<tool>` (for example `mcp_cyberapple_board_get_state`).

The server requires **no authentication** — it binds `127.0.0.1` only. Never expose this port on a LAN or tunnel it; anyone who can reach localhost can edit the board. No real credentials belong in this file or in MCP arguments.

Protocol negotiation is stateless: no `Mcp-Session-Id` is required or issued. The server accepts the requested protocol version and returns `2025-06-18` when none/unknown is given. Every `GET /mcp` and each POST is self-contained, so curl, Hermes, scripts and browser `fetch` all work.

## Calling it directly

```bash
# Human-readable docs
curl -s http://127.0.0.1:47821/mcp

# Tools discovery
curl -s -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -X POST http://127.0.0.1:47821/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# Example: create a pink sticky note + title in one atomic batch
curl -s -X POST http://127.0.0.1:47821/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"board_add_items","arguments":{
        "label":"hermes: add launch notes",
        "items":[
          {"kind":"sticky","x":900,"y":220,"w":300,"h":170,"color":"pink","text":"Release checklist"},
          {"kind":"text","style":"title","x":900,"y":120,"w":520,"h":56,"color":"cyan","text":"LAUNCH DAY"}
        ]}}}'
```

A successful `tools/call` wraps tool output as text in `result.content[0].text`; JSON-formatted tools also work with plain HTTP clients. Tool validation failures return `result.isError: true` with an explanatory message (for example `unknown tool 'x'; call tools/list ...`), leaving the board untouched. `initialize` answers with capabilities `tools` and `resources`; `notifications/initialized` is accepted and ignored (stateless server).

## Resources

| URI | MIME | Meaning |
|---|---|---|
| `cyberapple://state` | `application/json` | Live manifest snapshot: items, workflow, asset metadata, view settings, rev. Re-read after edits. |
| `cyberapple://format` | `text/markdown` | Full machine-readable `.cboard` format and model spec. |
| `cyberapple://tool-reference` | `text/markdown` | The generated tool reference (also returned by `GET /mcp`). |

`resources/list` advertises `state`, `format` and `tool-reference`; `resources/read` serves all three.

## Tool catalogue (28 live tools)

| Tool | Required arguments | What it does |
|---|---|---|
| `board_get_state` | — | Full snapshot JSON + revision, file, dirty, undo/redo depth, saved stats, mcp_url, active `tab_id` and `workspace` tab strip. Optional `include_workflow` / `include_assets` booleans trim large replies. |
| `board_summary` | — | Fast counts: items by kind, assets/images/bytes, issues total/done, undo/redo, dirty, file, rev, active tab and workspace tabs. |
| `board_list_tabs` | — | Open board tabs in order with active id, titles, paths, dirty flags, revisions and saved stats. Inactive tabs stay in memory with their own undo history. |
| `board_create` | — | Create and activate a new blank board tab; the current tab is preserved in memory, not discarded. Optional `title`, `path`. With `path` it saves the new archive immediately and rejects a path open in another tab; limit 16 open tabs. `force` is accepted for compatibility and ignored. |
| `board_open` | `path` | Validate a `.cboard` archive and open it in a new tab, or switch to its existing tab when already open. The current tab is preserved, so unsaved work is never discarded. |
| `board_switch_tab` | `id` | Make an open tab active. Subsequent ops, assets, workflow, undo and saves act on it; every tab keeps its own undo/redo history. |
| `board_close_tab` | `id` | Close a tab; refuses a tab with unsaved edits unless `force:true`. Untouched blank tabs close normally. Closing the active tab activates its left neighbor (or a fresh blank tab after closing the last one). |
| `board_save` | — | Atomic save to current path or optional `path` (Save As); returns saved bytes/time and revision. Rejects a path open in another tab. |
| `board_undo` / `board_redo` | — | Walk content history (cap 200); camera-only changes never enter history. |
| `board_apply_ops` | `ops` | Raw op batch escape hatch: `upsert`, `delete`, `set_meta`, `set_workflow`, `issue_create`, `issue_upsert`, `issue_delete`, `issue_move`, `column_add`, `column_update`, `column_delete`. |
| `board_add_items` | `items` | Atomic item creation for text/title/sticky/shape/link/image/arrow using existing fields; optional `label`. |
| `board_add_image` | — | Import a local image via `source_path` (or `base64`, raw or data-URI); optional `filename`, `x`, `y`, `w`, `h`, `fit`, `group`, `tags`, `locked`; validates format/dimensions, stores original bytes, dedupes by SHA-256, creates the image item. |
| `board_add_link` | `url` | Create a link card; optional `title`, `x`, `y`, `w`, `h`, `color`. Only `http://`, `https://`, `mailto:`. |
| `board_connect_items` | `from`, `to` | Live anchored connector arrow between items; optional `route`, `color`, `dashed`, `from_side`, `to_side`. |
| `board_update_item` | `id`, `patch` | Atomically patch any of 23 item fields: kind, x, y, w, h, text, color, style, shape, asset, fit, url, group, from, to, from_side, to_side, route, dashed, tags, x2, y2, locked. |
| `board_delete_items` | `ids` | Delete items; connectors referencing them and dangling issue item links cascade cleanly. |
| `board_make_collage` | `ids` | Replace selected images with one grouped collage. Layouts `grid` (default), `editorial`, `justified`; options `gap`, `width`, `x`, `y`, `replace` (default true). |
| `board_arrange_items` | `ids`, `action` | Magnet-align/distribute/arrange; actions `align_left`, `align_center_x`, `align_right`, `align_top`, `align_middle_y`, `align_bottom`, `distribute_x`, `distribute_y`, `grid`. Groups move as units. |
| `board_auto_flow` | — | Auto-layout connector graph into left-to-right layered flowchart; optional `ids`, `hgap`, `vgap`, `x`, `y`. |
| `workflow_list` | — | Columns, limits, per-column counts and issues sorted by order. |
| `workflow_create_issue` | `title` | Create issue: optional `description`, `status` (id or case-insensitive lane name), `priority`, `kind`, `assignee`, `labels`, `points`, `item_ids`. Backend assigns next `CAB-N`. |
| `workflow_update_issue` | `key`, `patch` | Patch fields: title, description, status (id/name), priority, kind, assignee, labels, points, item_ids, order. |
| `workflow_move_issue` | `key`, `status` | Move issue to lane (id or name), append to end or use optional `order`. |
| `workflow_delete_issue` | `key` | Delete issue; board items are untouched. |
| `workflow_add_column` | `name` | New lane; optional `color` (cyan/pink/lime/gold/violet/red/steel), `wip_limit`, `id`. |
| `workflow_update_column` | `id` | Rename/recolour/edit a column; optional `name`, `color`, `wip_limit`. |
| `workflow_delete_column` | — | Delete a lane (one lane must remain); optional `id` + `move_to` (default first remaining lane) for its issues. |

Enumerations: colors `cyan,pink,lime,gold,violet,red,steel`; text styles `body,title,mono`; shapes `rounded,rect,pill,diamond` (sticky uses `sticker`); fits `cover,contain`; routes `auto,elbow,straight`; connector sides `top,right,bottom,left`; priorities `critical,high,medium,low,none`; issue kinds `task,story,bug,epic`.

## MCP workflow recipes

**Read → edit → verify**

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"board_get_state","arguments":{"include_assets":false}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"board_update_item","arguments":{"id":"it_welcome_note_a","patch":{"text":"PASTE SCREENSHOTS HERE","color":"lime"}}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"board_summary","arguments":{}}}
```

**Screenshots → collage**

1. `board_add_image` with `source_path` or `base64` for each screenshot → capture each returned `item_id`.
2. `board_make_collage` with `ids`: `[item ids]`, `layout: "grid"`, optional `gap`/`width` → grouped tiles at one anchor.
3. `board_save` then read `board_get_state` or open the archive with Python `zipfile` to verify.

**Flowchart**

`board_add_items` creates nodes, then `board_connect_items` wires them (`from`/`to` item ids; route `auto` or `elbow`), then `board_auto_flow` with those node ids: connectors stay live when endpoints move.

**Tabs**

`board_list_tabs` → edit the active tab → `board_switch_tab` to another tab and `board_get_state` to verify it kept its own items/history → `board_close_tab` when done (save or pass `force:true` only when deliberately discarding unsaved work).

**Workflow**

`workflow_create_issue` (optionally `status:"doing"`, `priority:"high"`, `item_ids:[...]`) → `workflow_move_issue` when finished → `workflow_update_issue` to add labels/points → `board_save`.

## Limits and safety

- MCP never fetches remote URLs itself. `board_add_image` reads local files or base64 only; link cards store validated URL strings for the browser action.
- Same guardrails as the app: items/issues ≤ 20 000, assets ≤ 8 000, image ≤ 64 MiB, text ≤ 1 000 000 chars, request body ≤ 68 MiB, URL ≤ 2048 chars; bad batches roll back atomically before SSE broadcast.
- Identical asset bytes dedupe (`changed:false`, revision/stored metadata untouched) and create no history entry.
- `rev` is monotonic across content edits; `history` ops add undo entries, `set_meta` camera-only does not.
- Concurrent MCP callers use a process-wide store lock: batches serialize; a UI optimistic render never truncates data.
- Up to 16 boards stay open at once. Each inactive tab keeps its full board, assets and undo history in memory; the active tab is bound to its file path. Same-path saves are refused while that path is open in another tab, and tab switches/saves serialize on one lock so autosave cannot spill into another board's file. Closing a dirty tab requires `force:true` or prior `board_save`. Closing the active tab activates its left neighbor; closing the last tab creates a fresh untitled blank.

## Port / connection troubleshooting

| Symptom | Fix |
|---|---|
| Hermes tools absent | Start CyberApple Board first, verify `curl -s http://127.0.0.1:47821/mcp`, then restart Hermes. |
| Port busy | Another CyberApple Board already owns the port, or pass `--port 47822`; update Hermes URL and restart. `--port 0` auto-picks when launching headless. |
| Endpoint unreachable | The board window was closed or headless server stopped; the endpoint lives only while the process runs. |
| Stale tool state | Call `board_get_state` again; the server is stateless and does not cache. |
| Save is picky about paths | Relative `.cboard` paths resolve against the process working directory; use an absolute path under the workspace (`%USERPROFILE%\Documents\CyberAppleBoard`) for deterministic automation. Extension is appended when omitted. |

See also [HTTP_API.md](HTTP_API.md), [ARCHIVE_FORMAT.md](ARCHIVE_FORMAT.md).
