// Client-side authoritative mirror of the Rust BoardState + SSE/HTTP op reconciliation.
import { blobUrl } from './api.js';
import { COLORS, newId } from './geo.js';

export const S = {
  board: null,
  rev: 0,
  file: null,
  dirty: false,
  undoN: 0,
  redoN: 0,
  savedAt: 0,
  savedBytes: 0,
  apiInfo: null,
  tabs: [],
  activeTabId: null,
  online: true,
  lastSyncMs: 0,
  latencyMs: 0,
  // UI state (not part of the archive)
  mode: 'canvas',
  tool: 'select',
  selection: new Set(),        // selected canvas item ids
  selectedIssue: null,         // selected workflow issue key
  editing: null,               // { id, draft, field, initial }
  imgMode: null,               // 'crop' | 'rotate' — image edge handles act as crop/rotate while set
  hover: null, hoverHandle: null, hoverLink: false,
  gesture: null,               // pointer drag state machine
  spaceDown: false,
  cam: { x: 0, y: 0, zoom: 1 },
  viewport: { w: 800, h: 600, dpr: 1 },
  assets: new Map(),           // asset id -> {img, status, error}
  assetUrls: new Set(),
  connectPending: null,        // source item id while drawing connector
  pendingImagePoint: null,     // world point for image tool / paste
  wfQuery: '',
  wfDrag: null,
  wfDrop: null,
  snapGuides: [],
  perfMs: 0,
  fps: 0,
  statusHint: 'READY',
  statusKind: 'idle',
  titleDirty: false,
  marquee: null,
  pointerWorld: { x: 0, y: 0 },
  inspectorOpen: true,
  modalOpen: false,
  panelDirty: true,
};

export const hooks = {
  render() {},
  inspector() {},
  workflow() {},
  status() {},
  mode() {},
  selectionBar() {},
  palette() {},
  title() {},
  tabs() {},
};

export function renderNow() { hooks.render(); }
export function markInspector() { S.panelDirty = true; hooks.inspector(); }
export function bumpAll() {
  hooks.render(); hooks.inspector(); hooks.workflow(); hooks.selectionBar(); hooks.status(); hooks.title(); hooks.palette(); hooks.tabs();
}

export function itemById(id) { return S.board?.items.find((i) => i.id === id) || null; }
export function issueByKey(key) { return S.board?.workflow.issues.find((i) => i.key === key) || null; }
export function columnById(id) { return S.board?.workflow.columns.find((c) => c.id === id) || null; }
export function assetMeta(id) { return S.board?.assets.find((a) => a.id === id) || null; }
export function selectedItems() {
  if (!S.board) return [];
  return S.board.items.filter((i) => S.selection.has(i.id));
}

/** Lazily create an HTMLImageElement; resolved images are content-addressed so the cache survives board swaps. */
export function ensureAssetImage(id) {
  if (!id) return null;
  const existing = S.assets.get(id);
  if (existing) return existing;
  const img = new Image();
  const rec = { img, status: 'loading', error: null };
  S.assets.set(id, rec);
  img.decoding = 'async';
  img.onload = () => { rec.status = 'ready'; hooks.render(); hooks.inspector(); };
  img.onerror = () => { rec.status = 'error'; rec.error = 'blob unavailable'; hooks.render(); };
  img.src = blobUrl(id);
  return rec;
}

function applyAssetMeta(meta) {
  if (!S.board || !meta || !meta.id) return;
  const idx = S.board.assets.findIndex((a) => a.id === meta.id);
  if (idx >= 0) S.board.assets[idx] = meta; else S.board.assets.push(meta);
  ensureAssetImage(meta.id);
}

export function applyOpsLocal(ops) {
  if (!S.board || !Array.isArray(ops)) return;
  for (const op of ops) applyOneLocal(op);
  S.snapGuides = [];
  hooks.render();
  hooks.selectionBar();
  hooks.title();
  hooks.status();
  S.panelDirty = true;
  hooks.inspector();
  hooks.workflow();
  hooks.tabs?.();
}

function adoptWorkspace(ev, force = false) {
  const ws = ev?.workspace;
  if (!ws) return true;
  const incoming = ws.active_id || null;
  if (!force && S.activeTabId && incoming !== S.activeTabId) return false;
  S.tabs = Array.isArray(ws.tabs) ? ws.tabs : [];
  S.activeTabId = incoming;
  return true;
}

function applyOneLocal(op) {
  if (!op || !op.op) return;
  switch (op.op) {
    case 'upsert': {
      for (const it of op.items || []) {
        const idx = S.board.items.findIndex((x) => x.id === it.id);
        if (idx >= 0) S.board.items[idx] = it; else S.board.items.push(it);
      }
      break;
    }
    case 'delete': {
      const drop = new Set(op.ids || []);
      S.board.items = S.board.items.filter((i) => !drop.has(i.id));
      S.board.items = S.board.items.filter((i) => {
        if (i.kind !== 'arrow' || !i.from) return true;
        return !drop.has(i.from) && !drop.has(i.to);
      });
      const alive = new Set(S.board.items.map((i) => i.id));
      for (const issue of S.board.workflow.issues) issue.item_ids = issue.item_ids.filter((id) => alive.has(id));
      for (const id of drop) S.selection.delete(id);
      if (S.connectPending && drop.has(S.connectPending)) S.connectPending = null;
      break;
    }
    case 'set_meta': {
      if (typeof op.title === 'string') S.board.title = op.title;
      if (op.camera) S.board.view.camera = { ...S.board.view.camera, ...op.camera };
      if (op.settings) S.board.view.settings = { ...S.board.view.settings, ...op.settings };
      break;
    }
    case 'set_workflow': {
      S.board.workflow = op.workflow;
      break;
    }
    case 'issue_create': {
      // The server canonicalizes IssueCreate into issue_upsert; if a raw echo ever arrives it is ignored.
      break;
    }
    case 'issue_upsert': {
      if (!op.issue || !op.issue.key) break;
      const idx = S.board.workflow.issues.findIndex((i) => i.key === op.issue.key);
      if (idx >= 0) S.board.workflow.issues[idx] = op.issue; else S.board.workflow.issues.push(op.issue);
      break;
    }
    case 'issue_delete': {
      S.board.workflow.issues = S.board.workflow.issues.filter((i) => i.key !== op.key);
      if (S.selectedIssue === op.key) S.selectedIssue = null;
      break;
    }
    case 'issue_move': {
      const issue = S.board.workflow.issues.find((i) => i.key === op.key);
      if (issue) {
        issue.status = op.status;
        if (Number.isFinite(op.order)) issue.order = op.order;
        issue.updated_ms = Date.now();
      }
      break;
    }
    case 'column_add': {
      if (!op.column) break;
      const col = { ...op.column };
      if (!col.id) col.id = newId('col');
      if (!S.board.workflow.columns.some((c) => c.id === col.id)) S.board.workflow.columns.push(col);
      break;
    }
    case 'column_update': {
      const idx = S.board.workflow.columns.findIndex((c) => c.id === op.column?.id);
      if (idx >= 0) S.board.workflow.columns[idx] = op.column;
      break;
    }
    case 'column_delete': {
      const col = S.board.workflow.columns.find((c) => c.id === op.id);
      if (!col) break;
      S.board.workflow.columns = S.board.workflow.columns.filter((c) => c.id !== op.id);
      const dest = op.move_to || S.board.workflow.columns[0]?.id;
      if (dest) {
        let ord = S.board.workflow.issues.filter((i) => i.status === dest).reduce((m, i) => Math.max(m, i.order || 0), -1) + 1;
        for (const issue of S.board.workflow.issues) {
          if (issue.status === op.id) { issue.status = dest; issue.order = ord++; issue.updated_ms = Date.now(); }
        }
      }
      break;
    }
    default:
      break;
  }
}

function refetchHint() {
  // For rare non-canonical events (or external column ops with server-side orders), resync asynchronously.
  if (typeof window !== 'undefined' && window.__cboardResync) window.__cboardResync();
}

/**
 * Apply the incremental /api/op response locally, then refresh sidebar metadata.
 * SSE echoes the same canonical ops; every applier is idempotent.
 */
export function applyOpsResponse(resp) {
  if (!S.board) return;
  applyOpsLocal(resp.applied || []);
  updateOpMeta(resp);
}
export function updateOpMeta(resp) {
  if (!resp) return;
  if (Number.isFinite(resp.rev)) S.rev = Math.max(S.rev, resp.rev);
  if (Number.isFinite(resp.undo)) S.undoN = resp.undo;
  if (Number.isFinite(resp.redo)) S.redoN = resp.redo;
  if (typeof resp.dirty === 'boolean') S.dirty = resp.dirty;
  if (resp._latencyMs != null) S.latencyMs = resp._latencyMs;
  S.lastSyncMs = Date.now();
  hooks.status();
}

export function applyResetEvent(ev) {
  if (!ev || !ev.state) return;
  adoptWorkspace(ev, true);
  S.board = ev.state;
  S.board.assets = Array.isArray(S.board.assets) ? S.board.assets : [];
  S.rev = ev.rev;
  S.file = ev.file ?? null;
  S.dirty = !!ev.dirty;
  S.undoN = ev.undo || 0;
  S.redoN = ev.redo || 0;
  S.savedAt = ev.saved_at_ms || 0;
  S.savedBytes = ev.saved_bytes || 0;
  S.snapGuides = [];
  S.marquee = null;
  S.connectPending = null;
  S.hover = null;
  S.hoverHandle = null;
  S.hoverLink = false;
  if (S.editing) S.editing = null;
  const cam = S.board.view?.camera;
  if (cam && Number.isFinite(cam.x) && Number.isFinite(cam.y) && Number.isFinite(cam.zoom)) {
    S.cam = { x: cam.x, y: cam.y, zoom: cam.zoom };
  }
  const ids = new Set(S.board.items.map((i) => i.id));
  for (const id of Array.from(S.selection)) if (!ids.has(id)) S.selection.delete(id);
  if (S.selectedIssue && !S.board.workflow.issues.some((i) => i.key === S.selectedIssue)) S.selectedIssue = null;
  for (const a of S.board.assets) ensureAssetImage(a.id);
  S.lastSyncMs = Date.now();
  S.statusHint = 'SYNCED';
  S.statusKind = 'ok';
  bumpAll();
  hooks.inspector();
}

export function applyServerEvent(ev) {
  if (!ev || !ev.type) return;
  S.online = true;
  S.lastSyncMs = Date.now();
  // SSE can replay a queued event older than its initial snapshot; never regress an Ops/Asset/
  // Saved state to a lower board revision. Reset swaps tabs and is authoritative.
  if (ev.type !== 'reset' && Number.isFinite(ev.rev) && ev.rev < S.rev) return;
  if (ev.type !== 'reset' && !adoptWorkspace(ev)) return;
  switch (ev.type) {
    case 'reset':
      applyResetEvent(ev);
      break;
    case 'ops':
      applyOpsLocal(ev.ops || []);
      updateOpMeta(ev);
      hooks.tabs?.();
      if (ev.origin && ev.origin !== 'ui') {
        S.statusHint = `${String(ev.origin).toUpperCase()} // ${ev.label || 'remote edit'}`;
        S.statusKind = 'remote';
      }
      break;
    case 'asset':
      applyAssetMeta(ev.asset);
      S.rev = Math.max(S.rev, ev.rev || 0);
      if (Number.isFinite(ev.undo)) S.undoN = ev.undo;
      if (Number.isFinite(ev.redo)) S.redoN = ev.redo;
      if (typeof ev.dirty === 'boolean') S.dirty = ev.dirty;
      S.lastSyncMs = Date.now();
      hooks.render(); hooks.status(); hooks.inspector(); hooks.tabs?.();
      break;
    case 'saved':
      S.rev = Math.max(S.rev, ev.rev || 0);
      S.dirty = !!ev.dirty;
      S.file = ev.file ?? null;
      if (Number.isFinite(ev.saved_at_ms)) S.savedAt = ev.saved_at_ms;
      if (Number.isFinite(ev.saved_bytes)) S.savedBytes = ev.saved_bytes;
      if (Number.isFinite(ev.undo)) S.undoN = ev.undo;
      if (Number.isFinite(ev.redo)) S.redoN = ev.redo;
      hooks.status();
      S.panelDirty = true;
      hooks.inspector();
      hooks.tabs?.();
      break;
    default:
      break;
  }
}

export function applyAssetResponse(resp) {
  if (!resp) return;
  if (resp.meta) applyAssetMeta(resp.meta);
  S.rev = Math.max(S.rev, resp.rev || 0);
  S.lastSyncMs = Date.now();
  hooks.status(); hooks.inspector();
}

/** Resync the full snapshot after an error or reconnect. */
export function applyStateSnapshot(data) {
  if (!data || !data.state) return;
  applyResetEvent({ type: 'reset', ...data });
  if (data._latencyMs != null) S.latencyMs = data._latencyMs;
  hooks.status();
}

export function freeAssetCount() { return S.board?.assets.length || 0; }
export function totalAssetBytes() { return (S.board?.assets || []).reduce((a, b) => a + (b.bytes || 0), 0); }
export function colorHex(name) { return (COLORS[name] || COLORS.cyan).hex; }
