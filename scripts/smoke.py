#!/usr/bin/env python3
"""Headless contract smoke for a CyberApple Board binary.

Default: extracts dist/CyberAppleBoard-<v>-portable-win64.zip into %TEMP% and tests it.
  python scripts/smoke.py
  python scripts/smoke.py --exe <path to CyberAppleBoard.exe>
Verifies UI shell, HTTP API + atomic rollback, SSE initial reset, asset dedupe,
archive bytes, reopen, and the MCP tool surface against a throwaway workspace.
"""
from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXPECTED_TOOLS = {
    "board_get_state", "board_summary", "board_create", "board_open", "board_save",
    "board_undo", "board_redo", "board_apply_ops", "board_add_items", "board_add_image",
    "board_add_link", "board_connect_items", "board_update_item", "board_delete_items",
    "board_make_collage", "board_arrange_items", "board_auto_flow", "workflow_list",
    "workflow_create_issue", "workflow_update_issue", "workflow_move_issue",
    "workflow_delete_issue", "workflow_add_column", "workflow_update_column",
    "workflow_delete_column", "board_list_tabs", "board_switch_tab", "board_close_tab",
}


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def png_rgb(w: int, h: int, rgb: tuple[int, int, int]) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    row = b"\x00" + bytes(rgb) * w
    raw = b"".join([row] * h)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


class Client:
    def __init__(self, port: int, mcp: bool = False):
        self.port = port
        self.mcp = mcp

    def request(self, method: str, path: str, body=None, headers=None, raw: bool = False):
        h = {"Accept": "application/json, text/event-stream"} if self.mcp else {}
        if headers:
            h.update(headers)
        data = None
        if body is not None:
            if raw:
                data = body
            else:
                data = json.dumps(body).encode("utf-8")
                h.setdefault("Content-Type", "application/json")
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        payload = r.read()
        c.close()
        return r.status, dict(r.getheaders()), payload

    def get_json(self, path: str):
        st, _, b = self.request("GET", path)
        assert st == 200, f"GET {path} -> {st}: {b[:200]!r}"
        return json.loads(b.decode("utf-8"))

    def post_json(self, path: str, body, expect: int = 200):
        st, _, b = self.request("POST", path, body)
        assert st == expect, f"POST {path} -> {st} (want {expect}): {b[:300]!r}"
        try:
            return json.loads(b.decode("utf-8")) if b else None
        except Exception:
            return b.decode("utf-8", errors="replace")

    def rpc(self, method: str, params=None, rid=1):
        st, _, b = self.request(
            "POST", "/mcp", {"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}
        )
        assert st == 200, f"MCP {method} -> {st}: {b[:200]!r}"
        obj = json.loads(b.decode("utf-8"))
        assert "error" not in obj, f"MCP protocol error for {method}: {obj.get('error')}"
        return obj["result"]

    def tool(self, name: str, args=None, allow_error: bool = False):
        res = self.rpc("tools/call", {"name": name, "arguments": args or {}})
        text = res["content"][0]["text"]
        if res.get("isError"):
            assert allow_error, f"tool {name} failed: {text}"
            return text
        assert not allow_error, f"tool {name} unexpectedly succeeded with error expected: {text[:200]}"
        try:
            return json.loads(text)
        except Exception:
            return text


def sse_probe(port: int) -> str:
    s = socket.create_connection(("127.0.0.1", port), timeout=4)
    s.sendall(b"GET /api/events HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept: text/event-stream\r\nConnection: close\r\n\r\n")
    buf = b""
    deadline = time.time() + 4
    s.settimeout(1.0)
    try:
        while time.time() < deadline and b"reset" not in buf:
            try:
                part = s.recv(4096)
            except socket.timeout:
                continue
            if not part:
                break
            buf += part
    finally:
        s.close()
    assert b"200 OK" in buf and b"reset" in buf, f"SSE initial reset missing: {buf[:300]!r}"
    return buf.decode("utf-8", errors="replace")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--exe", help="existing CyberAppleBoard.exe (skip portable zip extraction)")
    args = ap.parse_args()

    with tempfile.TemporaryDirectory(prefix="cboard-smoke-") as td:
        tdp = Path(td)
        if args.exe:
            exe = Path(args.exe).resolve()
            assert exe.exists(), f"missing exe {exe}"
            origin = str(exe)
        else:
            zips = sorted((ROOT / "dist").glob("CyberAppleBoard-*-portable-win64.zip"))
            assert zips, "no portable zip in dist — run scripts/package.py first"
            zp = zips[-1]
            with zipfile.ZipFile(zp) as z:
                for n in z.namelist():
                    assert not n.startswith("/") and ".." not in n
                z.extractall(tdp / "portable")
            exes = list((tdp / "portable").glob("CyberAppleBoard-*/CyberAppleBoard.exe"))
            assert len(exes) == 1, f"portable exe not found: {exes}"
            exe = exes[0]
            origin = f"{zp.name} :: {exe.relative_to(tdp / 'portable')}"

        data_dir = tdp / "workspace"
        port = free_port()
        proc = subprocess.Popen(
            [str(exe), "--server", "--port", str(port), "--data-dir", str(data_dir), "--reset-welcome"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        try:
            deadline = time.time() + 15
            info = None
            while time.time() < deadline:
                if proc.poll() is not None:
                    raise AssertionError(f"server exited early: {proc.stderr.read().decode(errors='replace')}")
                try:
                    c = Client(port)
                    info = c.get_json("/api/info")
                    break
                except Exception:
                    time.sleep(0.12)
            assert info, "server did not become ready"
            assert info["app"] == "CyberAppleBoard" and info["version"] == "0.1.1"
            assert info["port"] == port and info["mcp_url"] == f"http://127.0.0.1:{port}/mcp"
            assert info["data_dir"].replace("\\", "/").rstrip("/").endswith("workspace")

            c = Client(port)
            mc = Client(port, mcp=True)

            # --- UI shell + static favicon ---
            st, _, html = c.request("GET", "/")
            page = html.decode("utf-8", errors="replace")
            assert st == 200 and "boardCanvas" in page and "wfBoard" in page and "CyberApple" in page
            st, hd, ico = c.request("GET", "/favicon.ico")
            assert st == 200 and len(ico) > 500 and "image" in hd.get("content-type", "")

            # --- Initial state ---
            state = c.get_json("/api/state")
            assert state["type"] == "state" and state["rev"] == 1 and state["dirty"] is True
            assert state["workspace"]["active_id"] == "tab_1"
            assert len(state["workspace"]["tabs"]) == 1
            assert state["workspace"]["tabs"][0]["id"] == "tab_1" and state["workspace"]["tabs"][0]["active"] is True
            board = state["state"]
            assert board["app"] == "CyberAppleBoard" and board["schema"] == 1
            assert board["title"] == "CYBERAPPLE // BOARD"
            assert len(board["items"]) == 11, len(board["items"])
            assert len(board["workflow"]["issues"]) == 2
            assert board["assets"] == []
            assert state["file"].endswith("/workspace/welcome.cboard")
            assert not (data_dir / "welcome.cboard").exists()

            # --- First save-now writes the seeded welcome archive atomically ---
            sw = c.post_json("/api/file/save-now", {})
            assert sw["rev"] == 1 and sw["saved_bytes"] > 0 and sw["dirty"] is False
            assert Path(sw["path"]).exists()
            assert (data_dir / "welcome.cboard").exists()

            # --- SSE initial snapshot ---
            sse = sse_probe(port)
            assert '"type":"reset"' in sse or '"type": "reset"' in sse

            # --- Atomic ops + rollback (upsert items are complete Item records) ---
            src_a = next(i for i in board["items"] if i["id"] == "it_welcome_note_a")
            src_b = next(i for i in board["items"] if i["id"] == "it_welcome_note_b")
            src_link = next(i for i in board["items"] if i["id"] == "it_welcome_link")
            edited_a = dict(src_a, text="SMOKE EDITED", color="lime")
            bad_b = dict(src_b, text="SHOULD NOT LAND")
            bad_link = dict(src_link, url="javascript:alert(1)")
            r = c.post_json("/api/op", {
                "client": "smoke",
                "label": "smoke edit",
                "ops": [{"op": "upsert", "items": [edited_a]}],
            })
            assert r["rev"] == 2 and r["undo"] == 1 and r["dirty"] is True and r["history"] is True
            st, _, bad = c.request("POST", "/api/op", {
                "label": "bad batch",
                "ops": [
                    {"op": "upsert", "items": [bad_b]},
                    {"op": "upsert", "items": [bad_link]},
                ],
            })
            assert st == 400 and b"url must start" in bad, f"rollback response status={st} body={bad!r}"
            mid = c.get_json("/api/state")
            assert mid["rev"] == 2
            ia = next(i for i in mid["state"]["items"] if i["id"] == "it_welcome_note_a")
            ib = next(i for i in mid["state"]["items"] if i["id"] == "it_welcome_note_b")
            assert ia["text"] == "SMOKE EDITED" and ia["color"] == "lime" and ib["text"] != "SHOULD NOT LAND"

            # --- API undo / redo ---
            u = c.post_json("/api/undo", {})
            assert u["type"] == "reset" and u["undo"] == 0 and u["redo"] == 1
            assert any(i["id"] == "it_welcome_note_a" and i["text"] != "SMOKE EDITED" for i in u["state"]["items"])
            rd = c.post_json("/api/redo", {})
            assert rd["type"] == "reset" and rd["redo"] == 0 and rd["undo"] == 1
            assert any(i["id"] == "it_welcome_note_a" and i["text"] == "SMOKE EDITED" for i in rd["state"]["items"])

            # --- Asset ingestion + SHA dedupe ---
            png = png_rgb(72, 48, (231, 76, 60))
            want_id = hashlib.sha256(png).hexdigest()
            st, _, raw = c.request("POST", "/api/asset", png, headers={"x-filename": urllib.parse.quote("smoke shot.png"), "x-client": "smoke"}, raw=True)
            assert st == 200, raw[:200]
            asset = json.loads(raw)
            assert asset["changed"] is True and asset["meta"]["id"] == want_id
            assert asset["meta"]["width"] == 72 and asset["meta"]["height"] == 48
            assert asset["meta"]["bytes"] == len(png) and asset["meta"]["mime"] == "image/png"
            assert asset["meta"]["name"] == "smoke shot.png"
            rev_asset = asset["rev"]
            st, _, raw = c.request("POST", "/api/asset", png, headers={"x-filename": "dup.png"}, raw=True)
            dup = json.loads(raw)
            assert dup["changed"] is False and dup["rev"] == rev_asset and dup["meta"]["id"] == want_id, f"dup={dup} asset={asset}"
            dup_state = c.get_json("/api/state")
            assert len(dup_state["state"]["assets"]) == 1
            assert dup_state["state"]["assets"][0]["name"] == "smoke shot.png"
            assert dup_state["rev"] == rev_asset
            st, _, blob = c.request("GET", f"/api/blob/{want_id}")
            assert st == 200 and blob == png
            st, _, _ = c.request("GET", "/api/blob/not-a-real-id")
            assert st == 404

            img = c.post_json("/api/op", {
                "label": "smoke image item",
                "ops": [{"op": "upsert", "items": [{
                    "id": "it_smoke_image", "kind": "image", "asset": want_id, "x": 800, "y": 300,
                    "w": 144, "h": 96, "fit": "cover", "color": "steel", "group": "",
                }]}],
            })
            assert img["rev"] == rev_asset + 1

            # --- Save archive + inspect bytes ---
            board_path = tdp / "smoke.cboard"
            saved = c.post_json("/api/file/save", {"path": str(board_path)})
            assert saved["saved"] is True and saved["cancelled"] is False
            assert saved["info"]["rev"] == img["rev"] and saved["info"]["dirty"] is False
            assert board_path.exists() and board_path.stat().st_size == saved["info"]["saved_bytes"]
            with zipfile.ZipFile(board_path) as z:
                names = z.namelist()
                assert "manifest.json" in names and f"blobs/{want_id}.png" in names
                assert all(not n.startswith("/") and ".." not in n for n in names)
                man = json.loads(z.read("manifest.json"))
                assert man["app"] == "CyberAppleBoard" and man["schema"] == 1
                assert len(man["items"]) == 12 and len(man["assets"]) == 1 and len(man["workflow"]["issues"]) == 2
                got = z.read(f"blobs/{want_id}.png")
                assert hashlib.sha256(got).hexdigest() == want_id and len(got) == len(png)
                meta = man["assets"][0]
                assert meta["width"] == 72 and meta["height"] == 48 and meta["id"] == want_id
                assert any(i["id"] == "it_welcome_note_a" and i["text"] == "SMOKE EDITED" for i in man["items"])

            # --- Reopen saved archive ---
            opened = c.post_json("/api/file/open", {"path": str(board_path)})
            assert opened["opened"] is True and opened["cancelled"] is False
            after_open = c.get_json("/api/state")
            assert after_open["dirty"] is False and len(after_open["state"]["items"]) == 12
            assert after_open["state"]["assets"][0]["id"] == want_id

            # --- MCP protocol surface ---
            init = mc.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "smoke", "version": "1"}})
            assert init["protocolVersion"] == "2025-06-18"
            assert "tools" in init["capabilities"] and "resources" in init["capabilities"]
            tl = mc.rpc("tools/list")
            names = {t["name"] for t in tl["tools"]}
            assert names == EXPECTED_TOOLS, f"tool drift: missing={EXPECTED_TOOLS - names} extra={names - EXPECTED_TOOLS}"
            assert len(tl["tools"]) == 28 and all("inputSchema" in t for t in tl["tools"])

            summary = mc.tool("board_summary")
            assert summary["items"] == 12 and summary["assets"] == 1 and summary["issues"] == 2
            assert summary["dirty"] is False and summary["server_version"] == "0.1.1"

            created = mc.tool("board_add_items", {"label": "smoke mcp items", "items": [
                {"kind": "sticky", "x": 1200, "y": 640, "w": 280, "h": 170, "color": "pink", "text": "MCP SMOKE NOTE"},
                {"kind": "text", "style": "title", "x": 1200, "y": 560, "w": 440, "h": 56, "color": "cyan", "text": "MCP SMOKE TITLE"},
            ]})
            st_json = mc.tool("board_get_state")
            st_board = st_json.get("state", st_json)
            texts = [i["text"] for i in st_board["items"]]
            assert "MCP SMOKE NOTE" in texts and "MCP SMOKE TITLE" in texts
            assert len(st_board["items"]) == 14

            issue = mc.tool("workflow_create_issue", {
                "title": "MCP smoke issue", "status": "doing", "priority": "high", "kind": "bug",
                "labels": ["smoke", "smoke", "mcp"], "points": 3, "assignee": "smoke",
            })
            issue_key = issue.get("key") if isinstance(issue, dict) else None
            assert issue_key or "CAB-103" in str(issue), f"issue create unexpected: {issue}"
            wl = mc.tool("workflow_list")
            wl_issues = wl["workflow"]["issues"]
            made = next((i for i in wl_issues if i.get("key") == "CAB-103"), None)
            assert made and made["status"] == "doing" and made["labels"] == ["smoke", "mcp"], made
            assert issue_key == "CAB-103"
            assert wl["counts_by_column"].get("doing") == 1 and wl["total"] == 3
            moved = mc.tool("workflow_move_issue", {"key": "CAB-103", "status": "done"})
            assert moved["issue"]["status"] == "done"
            upd = mc.tool("workflow_update_issue", {"key": "CAB-103", "patch": {"points": 8, "priority": "low"}})
            assert upd["issue"]["points"] == 8
            wl2 = mc.tool("workflow_list")
            chk = next(i for i in wl2["workflow"]["issues"] if i["key"] == "CAB-103")
            assert chk["status"] == "done" and chk["points"] == 8 and chk["priority"] == "low"
            dele = mc.tool("workflow_delete_issue", {"key": "CAB-103"})
            assert dele["deleted"] == "CAB-103"
            assert len(mc.tool("workflow_list")["workflow"]["issues"]) == 2

            # MCP error path: bad link URL is rejected without mutating.
            before = len(mc.tool("board_get_state").get("state", {})["items"])
            err_text = mc.tool("board_add_link", {"url": "javascript:alert(1)", "title": "bad"}, allow_error=True)
            assert "http" in err_text.lower()
            assert len(mc.tool("board_get_state").get("state", {})["items"]) == before
            unknown_err = mc.tool("no_such_tool", {}, allow_error=True)
            assert "unknown tool" in unknown_err and "tools/list" in unknown_err

            # Undo through MCP, then save the final board.
            undone = mc.tool("board_undo")
            resaved = mc.tool("board_save", {})
            fin = c.get_json("/api/state")
            assert fin["dirty"] is False and fin["state"]["rev"] >= 3
            assert len([i for i in fin["state"]["items"] if i["text"] == "MCP SMOKE NOTE"]) == 1
            with zipfile.ZipFile(board_path) as z:
                final_man = json.loads(z.read("manifest.json"))
                assert len(final_man["items"]) == 14
                assert len(final_man["workflow"]["issues"]) == 3  # undo restored deleted CAB-103
                assert len(final_man["assets"]) == 1

            # Resources
            rl = mc.rpc("resources/list")
            uris = {r["uri"] for r in rl["resources"]}
            assert uris == {"cyberapple://state", "cyberapple://format", "cyberapple://tool-reference"}, uris
            fmt = mc.rpc("resources/read", {"uri": "cyberapple://format"})
            assert "CyberAppleBoard" in fmt["contents"][0]["text"] and "manifest.json" in fmt["contents"][0]["text"]
            tref = mc.rpc("resources/read", {"uri": "cyberapple://tool-reference"})
            assert "board_switch_tab" in tref["contents"][0]["text"] and "28 live tools" in tref["contents"][0]["text"]

            # Human docs
            st, _, docs = c.request("GET", "/mcp")
            assert st == 200 and b"board_make_collage" in docs

            # --- Multi-board tabs: new tab preserves the saved board; switch restores each workspace ---
            mk = c.post_json("/api/file/new", {"title": "SMOKE TAB TWO"})
            assert mk["created"] is True and mk["path"] is None
            tabs = c.get_json("/api/tabs")["workspace"]
            assert tabs["active_id"] == "tab_2" and [t["id"] for t in tabs["tabs"]] == ["tab_1", "tab_2"]
            assert tabs["tabs"][1]["title"] == "SMOKE TAB TWO" and tabs["tabs"][1]["dirty"] is False
            tab2 = mc.tool("board_save", {"path": str(tdp / "tab-two.cboard")})
            assert tab2["saved_bytes"] > 0 and tab2["dirty"] is False

            listed = mc.tool("board_list_tabs")
            assert [t["id"] for t in listed["tabs"]] == ["tab_1", "tab_2"] and listed["active_id"] == "tab_2"
            # The original tab survived in memory with its 14 items intact.
            sw1 = mc.tool("board_switch_tab", {"id": "tab_1"})
            assert sw1["active_id"] == "tab_1" and sw1["rev"] == fin["state"]["rev"]
            s1 = c.get_json("/api/state")
            assert s1["state"]["title"] == "CYBERAPPLE // BOARD" and len(s1["state"]["items"]) == 14
            sw2 = mc.tool("board_switch_tab", {"id": "tab_2"})
            assert sw2["active_id"] == "tab_2"
            s2 = c.get_json("/api/state")
            assert s2["state"]["title"] == "SMOKE TAB TWO" and len(s2["state"]["items"]) == 0
            # Re-opening the already-open archive switches to tab_1 instead of duplicating it.
            again = c.post_json("/api/file/open", {"path": str(board_path)})
            assert again["opened"] is True and again["rev"] == fin["state"]["rev"]
            assert len(c.get_json("/api/tabs")["workspace"]["tabs"]) == 2
            assert c.get_json("/api/state")["state"]["title"] == "CYBERAPPLE // BOARD"
            # Closing a clean background tab releases it from the strip without disturbing active tab_1.
            cl = c.post_json("/api/tabs/close", {"id": "tab_2"})
            assert cl["closed"] is True and cl["active_id"] == "tab_1" and cl["rev"] == fin["state"]["rev"]
            assert [t["id"] for t in c.get_json("/api/tabs")["workspace"]["tabs"]] == ["tab_1"]

            print(
                "SMOKE OK",
                f"origin={origin}",
                f"exe_bytes={exe.stat().st_size}",
                f"initial_items=11 initial_issues=2",
                f"assets=1 image={len(png)}B",
                f"tools=28 tabs=2 final_issues=3 columns=4",
                f"archive={board_path.stat().st_size}B",
                f"final_rev={fin['state']['rev']}",
                flush=True,
            )
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)


if __name__ == "__main__":
    import traceback
    try:
        main()
    except AssertionError as e:
        traceback.print_exc()
        print(f"SMOKE FAIL: {e}", file=sys.stderr)
        raise SystemExit(1)
