# `.cboard` archive format (schema 1)

A board is one ordinary ZIP file. Every image byte sequence lives inside it once, so a board with 400 screenshots is still one portable file to copy, archive or inspect with any ZIP tool. No database, sidecars, cloud IDs or opaque blobs.

## Container layout

```text
welcome.cboard                 (ZIP, deflate/stored as noted)
├── manifest.json              DEFLATE; UTF-8 pretty-printed JSON; sha256 validated on load
└── blobs/<asset-id>.<ext>     STORED (no recompression) original image bytes
```

- `asset-id` is the lowercase SHA-256 hex of the image's original bytes (64 chars). The same screenshot dedupes automatically because the id is content-addressed.
- Blob entry name uses the detected extension (`png`, `jpg`, `webp`, `gif`, `bmp`); its bytes are exactly the uploaded image, never transcoded.
- Writes are atomic: a sibling temp file is fully written, `sync_all`'d, then renamed over the target. A crash cannot leave a half-written board.
- Reading validates every entry, item, issue, asset metadata, the manifest `app` marker, schema range, all limits, asset-id hex syntax, duplicate ids, extension safety and blob SHA-256 checksums before accepting bytes.

## `manifest.json` top level

```json
{
  "app": "CyberAppleBoard",
  "schema": 1,
  "id": "brd_94f23115490d472292a116e882d2c1eb",
  "title": "CYBERAPPLE // BOARD",
  "created_ms": 1798011600000,
  "updated_ms": 1798011600000,
  "rev": 1,
  "view": {
    "camera": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
    "settings": {
      "snap": true,
      "grid": 32.0,
      "background": "dots",
      "show_minimap": true
    }
  },
  "items": [],
  "workflow": {},
  "assets": []
}
```

- `app` must be `CyberAppleBoard`; archives from other tools are rejected.
- `schema` is `1`; readers reject `0` or unknown newer versions.
- `id` uses `brd_<32-hex>`; item ids `it_<32-hex>`; connectors are `arr_<32-hex>` (some free arrows use `ar_<32-hex>`); UI collages group tiles as `gp_<32-hex>`, MCP collages as `grp_<32-hex>`; backend-added columns default `col_<32-hex>`. Seed ids use readable suffixes such as `it_welcome_title`, and default lanes use `todo`/`doing`/`review`/`done`. All ids accept letters/digits/`_`/`-`/`.`/`:` up to 80 chars.
- `rev` increments on each accepted content batch, asset add, undo/redo; `updated_ms` refreshes on modification. `created_ms`/`updated_ms` are Unix epoch milliseconds.
- `view` stores the app camera and board settings. Camera-only ops change view without entering undo history.
- `items` is a flat ordered list; z-order for hit testing is this order (later = on top). `workflow` holds lanes and issues. `assets` is metadata for each embedded blob.

### `items[]` — 23 fields, all serialized (uniform shape avoids schema drift)

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Stable item id. |
| `kind` | enum | `text` · `sticky` · `shape` · `image` · `link` · `arrow` |
| `x`,`y` | number | World coordinates of the top-left (arrow: start / anchor point). |
| `w`,`h` | number | World size; non-arrows ≥ 8; images/text/sticky/shape/link sized freely. Arrows ignore w/h on canvas. |
| `text` | string | Body/label/title; ≤ 1 000 000 chars. |
| `color` | enum | `cyan` `pink` `lime` `gold` `violet` `red` `steel` |
| `style` | enum | `body` · `title` · `mono` for text items (sticky uses body). |
| `shape` | enum | `rounded` · `rect` · `pill` · `diamond` · `box` · `sticker` |
| `asset` | string | SHA-256 asset id for `image`; must exist in `assets[]` and blobs. |
| `fit` | enum | `cover` · `contain` for images. |
| `url` | string | Optional link target for `link`; only `http://`, `https://`, `mailto:`; ≤ 2048 chars. |
| `group` | string | Group id; selection drags/moves members as one unit. |
| `from`,`to` | string | Connected arrow endpoints; either both empty (free arrow) or both existing item ids. |
| `from_side`,`to_side` | enum | Empty (auto) or `top` `right` `bottom` `left`. |
| `route` | enum | `auto` · `elbow` · `straight`. |
| `dashed` | bool | Dashed arrow stroke. |
| `tags` | string[] | ≤ 24 tags, each ≤ 48 chars. |
| `x2`,`y2` | number or null | End point for free arrows; required when connected endpoints are absent. |
| `locked` | bool | Prevents drag/resize/collage movement. |

Node examples: text title uses `kind:"text", style:"title"`; shape `kind:"shape", shape:"rounded"`; sticky `kind:"sticky", shape:"sticker"`; image `kind:"image", asset:"<sha>", fit:"cover"`. Connected arrows derive their live geometry from endpoints, so stale x/y do not matter; deleting an endpoint cascades its connectors.

### `workflow` + `issues[]` + `columns[]`

```json
"workflow": {
  "next_number": 101,
  "columns": [
    { "id": "todo", "name": "TO DO", "color": "cyan", "wip_limit": 0 }
  ],
  "issues": [
    {
      "key": "CAB-101",
      "title": "Connect Hermes to the local MCP endpoint",
      "description": "…",
      "status": "todo",
      "priority": "high",
      "kind": "task",
      "assignee": "local",
      "labels": ["automation"],
      "points": 3.0,
      "item_ids": ["it_welcome_link"],
      "order": 0.0,
      "created_ms": 1798011600000,
      "updated_ms": 1798011600000
    }
  ]
}
```

- `status` references a column id (seed ids: `todo`, `doing`, `review`, `done`; renamed lanes keep ids). `order` ascending inside a lane; creation appends with `next_order`.
- `key` is `CAB-<N>` uniquely generated from `next_number` and the max key. Labels are trimmed, length ≤ 40, deduped, ≤ 30 entries. `points` finite 0–1000. Issue priorities `critical|high|medium|low|none`; kinds `task|story|bug|epic`.
- `columns`: 1–20; `wip_limit` is advisory (0 = unlimited) and breaches flag in UI. Deleting a lane moves its issues to `move_to` or the first surviving lane atomically; deleting the last lane is rejected.
- `item_ids` reference board items for context; dangling ids are stripped when an item is deleted.

### `assets[]` metadata + blobs

```json
{
  "id": "889a46fd9a963371d7097e2ca9f609df796bc7795c7b99f8237d5fb77475949a",
  "ext": "png",
  "mime": "image/png",
  "width": 80,
  "height": 60,
  "bytes": 155,
  "name": "sample_a.png",
  "added_ms": 1798012131206
}
```

- Only PNG/JPEG/WEBP/GIF/BMP bytes are accepted; signature sniffing decides extension and MIME, `imagesize` decides dimensions (each side 1–80 000). Names are stripped to a basename, control/quote/angle-bracket scrubbed, ≤ 96 chars; traversal filenames are data only and never used as zip paths.
- Blob zip path is constructed exclusively from the validated 64-char hex id + detected extension (`blobs/<id>.<ext>`); zip-slip is structurally impossible.
- Dedup: re-uploading identical bytes keeps one `assets[]` entry and one blob; uploading existing bytes returns unchanged.

## Limits / guardrails

| Limit | Value |
|---|---|
| Items / issues | 20 000 each |
| Assets | 8 000 |
| Single image blob | 64 MiB (also blob read cap 160 MiB) |
| Manifest | 64 MiB |
| Request body | 68 MiB |
| Text per item | 1 000 000 chars |
| Undo history | 200 batches (oldest dropped); redo branch cleared by new edits |
| URL | 2048 chars; http(s)/mailto only |
| Item min size | 8×8 world units for non-arrows; coords |≤ 1e7|, w/h ≤ 1e6 |

All operation batches validate on a cloned board and roll back wholly on the first error; revision does not move for rejected operations.

## Inspecting without the app

```python
import zipfile, json, hashlib
with zipfile.ZipFile("welcome.cboard") as z:
    manifest = json.loads(z.read("manifest.json"))
    print(manifest["title"], len(manifest["items"]), manifest["workflow"]["next_number"])
    for asset in manifest["assets"]:
        blob = z.read(f"blobs/{asset['id']}.{asset['ext']}")
        assert hashlib.sha256(blob).hexdigest() == asset["id"]
        assert len(blob) == asset["bytes"]
```

Use `/api/blob/<asset-id>` from a running board for the same bytes with MIME/content lookup. `GET /api/state` returns the manifest plus volatile server fields (file, dirty, undo/redo, saved stats).

## Compatibility rules for producers

1. Bump nothing but `rev`/`updated_ms`/`created_ms`; never use `rev` as a content hash.
2. Keep ids unique per collection; arrows reference existing endpoints or become free arrows with `x2`/`y2`.
3. Always recompute asset ids from bytes; never trust client names for paths.
4. Unknown fields inside manifest items are dropped by the strict Rust structs on reload; keep producer and consumer schema `1`.
5. Opening a `.cboard` with `schema > 1` errors with a clear prompt rather than silently losing data.
