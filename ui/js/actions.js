// Operation builders + high-level board editing commands shared by keyboard, selection bar and inspector.
import { fetchState, sendOps, uploadAsset } from './api.js';
import { S, itemById, assetMeta, ensureAssetImage, applyOpsResponse, applyAssetResponse, applyStateSnapshot, hooks, renderNow, markInspector } from './state.js';
import { writeBoardClipboard } from './ui.js';
import {
  newId, clamp, round2, itemBounds, unionBounds, selectedBaseItems, isArrow, isFreeArrow, isConnected,
  arrowPoints, parseList,
} from './geo.js';

const DEFAULTS = {
  id: '', kind: 'text', x: 0, y: 0, w: 180, h: 48, text: '', color: 'cyan', style: 'body',
  shape: 'rounded', asset: '', fit: 'contain', crop: '', frame: '', caption: '',
  rotate: 0, brightness: 100, contrast: 100, saturation: 100, hue: 0, vignette: 0, vignette_radius: 50,
  url: '', group: '', from: '', to: '',
  from_side: '', to_side: '', route: 'auto', dashed: false, tags: [], x2: null, y2: null, locked: false,
};

export function fullItem(it) {
  return {
    ...DEFAULTS,
    tags: Array.isArray(it.tags) ? it.tags.slice() : [],
    ...it,
  };
}
export function cloneItem(it, patch = {}) { return fullItem({ ...it, ...patch }); }

let opChain = Promise.resolve();
let resyncing = null;

export async function resyncState() {
  if (resyncing) return resyncing;
  resyncing = (async () => {
    try {
      const data = await fetchState();
      applyStateSnapshot(data);
      hooks.status();
    } catch (err) {
      console.error('resync failed', err);
    } finally { resyncing = null; }
  })();
  return resyncing;
}

function toastError(title, err) {
  if (hooks.toast) hooks.toast('err', title, err?.message || String(err));
}

/** Serialized op-batch sender: optimistic local apply is not used; server APPLIED ops echo back immediately. */
export function runOps(ops, label = 'edit') {
  const job = () => sendOps(ops, label).then((resp) => {
    applyOpsResponse(resp);
    hooks.status();
    return resp;
  }).catch((err) => {
    toastError('OP REJECTED', err);
    resyncState();
    return null;
  });
  opChain = opChain.then(job, job);
  return opChain;
}

/** Upsert whole canonical item objects; patches are merged into clones first. */
export function upsertPatches(patches, label = 'edit') {
  const items = [];
  for (const p of patches) {
    const cur = itemById(p.id);
    if (!cur) continue;
    items.push(cloneItem(cur, p.patch));
  }
  if (!items.length) return Promise.resolve(null);
  return runOps([{ op: 'upsert', items }], label);
}

export function setBoardTitle(title) {
  const t = String(title ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 100);
  if (!S.board || !t || t === S.board.title) return Promise.resolve(null);
  S.board.title = t;
  hooks.title();
  return runOps([{ op: 'set_meta', title: t }], 'rename');
}

export function setSettings(patch) {
  if (!S.board) return Promise.resolve(null);
  const settings = { ...S.board.view.settings, ...patch };
  if (patch.grid != null) settings.grid = clamp(Number(patch.grid) || 32, 4, 512);
  S.board.view.settings = settings;
  return runOps([{ op: 'set_meta', settings }], 'settings').then((r) => { hooks.render(); return r; });
}

let camPersistTimer = 0;
export function persistCameraSoon() {
  clearTimeout(camPersistTimer);
  camPersistTimer = setTimeout(() => {
    if (!S.board) return;
    const camera = { x: round2(S.cam.x), y: round2(S.cam.y), zoom: round2(S.cam.zoom) };
    S.board.view.camera = camera;
    runOps([{ op: 'set_meta', camera }], 'view');
  }, 260);
}

// --- Item creation --------------------------------------------------------
export async function createBasicItem(kind, wx, wy, opts = {}) {
  if (!S.board) return null;
  const settings = S.board.view.settings || {};
  let x = wx, y = wy, w, h, text = '', color = 'cyan', style = 'body', shape = 'rounded', url = '';
  switch (kind) {
    case 'text': w = 248; h = 48; text = opts.text ?? ''; color = 'cyan'; style = 'body'; break;
    case 'sticky': w = 256; h = 158; text = opts.text ?? ''; color = opts.color || 'gold'; shape = 'sticker'; break;
    case 'title': w = 540; h = 62; text = opts.text ?? 'NEW SECTION'; color = opts.color || 'cyan'; style = 'title'; break;
    case 'shape': w = 202; h = 92; text = opts.text ?? 'NODE'; color = opts.color || 'cyan'; shape = opts.shape || 'rounded'; break;
    case 'link': w = 318; h = 106; text = opts.text ?? 'NEW LINK'; color = opts.color || 'violet'; url = opts.url || ''; break;
    default: return null;
  }
  if (opts.center !== false) { x -= w / 2; y -= h / 2; }
  if (settings.snap) {
    const g = Math.max(4, Number(settings.grid) || 32);
    x = Math.round(x / g) * g; y = Math.round(y / g) * g;
  }
  const id = newId('it');
  const itemKind = kind === 'title' ? 'text' : kind;
  const item = fullItem({ id, kind: itemKind, x, y, w, h, text, color, style, shape, url });
  const label = { text: 'add text', sticky: 'add sticky', title: 'add title', shape: 'add shape', link: 'add link' }[kind] || 'add item';
  const resp = await runOps([{ op: 'upsert', items: [item] }], label);
  if (!resp) return null;
  return item;
}

export async function createArrowFree(start, end) {
  if (!S.board) return null;
  const id = newId('ar');
  const item = fullItem({
    id, kind: 'arrow', x: start.x, y: start.y, w: 0, h: 0, text: '', color: 'lime',
    style: 'body', route: 'auto', x2: end.x, y2: end.y, dashed: false, from: '', to: '', from_side: '', to_side: '',
  });
  const resp = await runOps([{ op: 'upsert', items: [item] }], 'draw arrow');
  if (!resp) return null;
  return item;
}

export async function connectItems(fromId, toId, opts = {}) {
  if (!S.board) return null;
  const a = itemById(fromId), b = itemById(toId);
  if (!a || !b || a.kind === 'arrow' || b.kind === 'arrow' || fromId === toId) return null;
  const id = newId('ar');
  const item = fullItem({
    id, kind: 'arrow', x: 0, y: 0, w: 0, h: 0, text: '', color: opts.color || 'cyan',
    style: 'body', route: opts.route || 'auto', dashed: !!opts.dashed,
    from: fromId, to: toId, from_side: opts.from_side || '', to_side: opts.to_side || '',
  });
  const resp = await runOps([{ op: 'upsert', items: [item] }], 'connect');
  if (!resp) return null;
  return item;
}

// --- Image ingestion ------------------------------------------------------
export async function uploadFilesToBoard(files, wx, wy) {
  if (!S.board || !files || !files.length) return [];
  const list = Array.from(files).filter((f) => /^image\/(png|jpeg|webp|gif|bmp)$/i.test(f.type || '') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || ''));
  if (!list.length) { toastError('IMAGE REJECTED', 'only PNG / JPG / WEBP / GIF / BMP files are accepted'); return []; }
  const metas = [];
  for (const f of list) {
    try {
      const buf = await f.arrayBuffer();
      const resp = await uploadAsset(new Uint8Array(buf), f.name || 'pasted-image.png');
      applyAssetResponse(resp);
      metas.push(resp.meta);
    } catch (err) {
      toastError('IMAGE REJECTED', `${f.name || 'file'}: ${err.message}`);
    }
  }
  if (!metas.length) return [];
  const settings = S.board.view.settings || {};
  const made = [];
  let drift = 0;
  for (const meta of metas) {
    const mw = Math.max(1, Number(meta.width) || 1), mh = Math.max(1, Number(meta.height) || 1);
    const scale = Math.min(440 / mw, 310 / mh, 2.2);
    let w = Math.max(56, mw * scale), h = Math.max(56, mh * scale);
    let x = wx - w / 2 + drift, y = wy - h / 2 + drift;
    if (settings.snap) {
      const g = Math.max(4, Number(settings.grid) || 32);
      x = Math.round(x / g) * g; y = Math.round(y / g) * g;
    }
    drift += 34;
    const it = fullItem({
      id: newId('it'), kind: 'image', x, y, w: round2(w), h: round2(h), text: '', color: 'steel',
      asset: meta.id, fit: 'contain', style: 'body', shape: 'rounded',
    });
    made.push(it);
  }
  const resp = await runOps([{ op: 'upsert', items: made }], `embed ${made.length === 1 ? 'image' : `${made.length} images`}`);
  if (!resp) return [];
  hooks.toast?.('ok', 'IMAGES EMBEDDED', `${made.length} image${made.length > 1 ? 's' : ''} // ${metas.reduce((a, m) => a + (m.bytes || 0), 0) > 0 ? 'SHA-256 deduped' : ''} · ${new Date().toLocaleTimeString([], { hour12: false })}`);
  return made;
}

export function requestImagePicker(worldPoint) {
  S.pendingImagePoint = worldPoint || { ...S.pointerWorld };
  S.pendingReplaceId = null;
  const input = document.getElementById('imageFileInput');
  if (input) { input.value = ''; input.click(); }
}

export async function handleImageInputFiles(files) {
  const p = S.pendingImagePoint || { ...S.pointerWorld };
  const made = await uploadFilesToBoard(files, p.x, p.y);
  if (made.length) { S.selection = new Set(made.map((m) => m.id)); hooks.selectionBar(); hooks.inspector(); renderNow(); }
  S.pendingImagePoint = null;
}

// --- Selection manipulation ----------------------------------------------
export function selectionUnits() {
  if (!S.board) return [];
  const base = selectedBaseItems(S.board.items, S.selection);
  const units = [];
  const byGroup = new Map();
  for (const it of base) {
    if (it.group) {
      let u = byGroup.get(it.group);
      if (!u) { u = { id: it.group, items: [] }; byGroup.set(it.group, u); units.push(u); }
      u.items.push(it);
    } else units.push({ id: it.id, items: [it] });
  }
  for (const u of units) u.bounds = unionBounds(u.items);
  return units;
}

function shiftUnit(u, dx, dy) {
  for (const it of u.items) { it.x = round2(it.x + dx); it.y = round2(it.y + dy); }
}

export async function duplicateSelection() {
  if (!S.board || !S.selection.size) return;
  const base = selectedBaseItems(S.board.items, S.selection);
  const selectedArrows = S.board.items.filter((i) => isArrow(i) && S.selection.has(i.id));
  if (!base.length && !selectedArrows.length) return;
  const oldToNew = new Map();
  const newGroupFor = new Map();
  const out = [];
  for (const it of base) {
    const nid = newId('it');
    oldToNew.set(it.id, nid);
    let group = it.group || '';
    if (group) {
      if (!newGroupFor.has(group)) newGroupFor.set(group, newId('gp'));
      group = newGroupFor.get(group);
    }
    out.push(cloneItem(it, { id: nid, x: round2(it.x + 24), y: round2(it.y + 24), group }));
  }
  for (const ar of selectedArrows) {
    if (isFreeArrow(ar)) {
      out.push(cloneItem(ar, {
        id: newId('ar'), x: round2((ar.x || 0) + 24), y: round2((ar.y || 0) + 24),
        x2: Number.isFinite(ar.x2) ? ar.x2 + 24 : ar.x2, y2: Number.isFinite(ar.y2) ? ar.y2 + 24 : ar.y2,
      }));
    } else if (oldToNew.has(ar.from) && oldToNew.has(ar.to)) {
      out.push(cloneItem(ar, { id: newId('ar'), from: oldToNew.get(ar.from), to: oldToNew.get(ar.to), group: '' }));
    }
  }
  if (!out.length) return;
  const resp = await runOps([{ op: 'upsert', items: out }], 'duplicate');
  if (resp) {
    S.selection = new Set(out.map((i) => i.id));
    hooks.selectionBar(); markInspector(); renderNow();
  }
}

export async function deleteSelection() {
  if (!S.board || !S.selection.size) return;
  const list = S.board.items.filter((i) => S.selection.has(i.id));
  const unlocked = list.filter((i) => !i.locked);
  if (!unlocked.length) { hooks.toast?.('err', 'LOCKED', 'selected items are locked — unlock first'); return; }
  if (unlocked.length < list.length) hooks.toast?.('warn', 'LOCKED SKIPPED', `${list.length - unlocked.length} locked item(s) were kept`);
  const ids = unlocked.map((i) => i.id);
  const resp = await runOps([{ op: 'delete', ids }], ids.length === 1 ? 'delete' : `delete ${ids.length}`);
  if (resp) { S.selection.clear(); hooks.selectionBar(); markInspector(); renderNow(); }
}

export async function toggleLockSelection() {
  const sel = selectedBaseItems(S.board.items, S.selection);
  if (!sel.length) return;
  const target = !sel.every((i) => i.locked);
  await upsertPatches(sel.map((i) => ({ id: i.id, patch: { locked: target } })), target ? 'lock' : 'unlock');
}

export async function groupSelection() {
  const base = selectedBaseItems(S.board.items, S.selection);
  if (base.length < 2) return;
  const gid = newId('gp');
  const resp = await runOps([{ op: 'upsert', items: base.map((i) => cloneItem(i, { group: gid })) }], 'group');
  if (resp) { S.selection = new Set(base.map((i) => i.id)); hooks.selectionBar(); markInspector(); renderNow(); }
}

export async function ungroupSelection() {
  const base = selectedBaseItems(S.board.items, S.selection).filter((i) => i.group);
  if (!base.length) return;
  const resp = await runOps([{ op: 'upsert', items: base.map((i) => cloneItem(i, { group: '' })) }], 'ungroup');
  if (resp) { hooks.selectionBar(); markInspector(); renderNow(); }
}

export async function toggleGroupSelection() {
  const base = selectedBaseItems(S.board.items, S.selection);
  if (base.some((i) => i.group)) await ungroupSelection(); else await groupSelection();
}

export async function alignSelection(action) {
  const units = selectionUnits();
  if (units.length < 2) return;
  const total = unionBounds(S.board.items.filter((it) => units.some((u) => u.items.includes(it))));
  if (!total) return;
  if ((action === 'distributeX' || action === 'distributeY') && units.length < 3) {
    hooks.toast?.('warn', 'DISTRIBUTE', 'select at least three units'); return;
  }
  const before = new Map(S.board.items.map((i) => [i.id, { x: i.x, y: i.y }]));
  if (action === 'left') { const t = Math.min(...units.map((u) => u.bounds.x)); units.forEach((u) => shiftUnit(u, t - u.bounds.x, 0)); }
  else if (action === 'right') { const t = Math.max(...units.map((u) => u.bounds.x1)); units.forEach((u) => shiftUnit(u, t - u.bounds.x1, 0)); }
  else if (action === 'centerX') { units.forEach((u) => shiftUnit(u, total.cx - u.bounds.cx, 0)); }
  else if (action === 'top') { const t = Math.min(...units.map((u) => u.bounds.y)); units.forEach((u) => shiftUnit(u, 0, t - u.bounds.y)); }
  else if (action === 'bottom') { const t = Math.max(...units.map((u) => u.bounds.y1)); units.forEach((u) => shiftUnit(u, 0, t - u.bounds.y1)); }
  else if (action === 'middleY') { units.forEach((u) => shiftUnit(u, 0, total.cy - u.bounds.cy)); }
  else if (action === 'distributeX') {
    const sorted = units.slice().sort((a, b) => a.bounds.x - b.bounds.x);
    const sumW = sorted.reduce((a, u) => a + u.bounds.w, 0);
    const gap = (total.w - sumW) / (sorted.length - 1);
    let cur = total.x;
    for (const u of sorted) { shiftUnit(u, cur - u.bounds.x, 0); cur += u.bounds.w + gap; }
  } else if (action === 'distributeY') {
    const sorted = units.slice().sort((a, b) => a.bounds.y - b.bounds.y);
    const sumH = sorted.reduce((a, u) => a + u.bounds.h, 0);
    const gap = (total.h - sumH) / (sorted.length - 1);
    let cur = total.y;
    for (const u of sorted) { shiftUnit(u, 0, cur - u.bounds.y); cur += u.bounds.h + gap; }
  } else if (action === 'grid') {
    const cols = Math.ceil(Math.sqrt(units.length));
    const gap = 28;
    const maxW = Math.max(...units.map((u) => u.bounds.w));
    const maxH = Math.max(...units.map((u) => u.bounds.h));
    const sorted = units.slice().sort((a, b) => (a.bounds.y - b.bounds.y) || (a.bounds.x - b.bounds.x));
    sorted.forEach((u, i) => {
      const r = Math.floor(i / cols), c = i % cols;
      shiftUnit(u, (total.x + c * (maxW + gap)) - u.bounds.x, (total.y + r * (maxH + gap)) - u.bounds.y);
    });
  }
  const changed = [];
  for (const u of units) for (const it of u.items) {
    const was = before.get(it.id);
    if (was && (was.x !== it.x || was.y !== it.y)) changed.push(cloneItem(it));
  }
  if (!changed.length) return;
  await runOps([{ op: 'upsert', items: changed }], `align ${action}`);
}

/** Auto-flow: order selected nodes left-to-right and wire them with elbow connectors. */
export async function autoFlowSelection() {
  const units = selectionUnits();
  if (units.length < 2) { hooks.toast?.('warn', 'AUTOFLOW', 'select at least two nodes'); return; }
  const ordered = units.slice().sort((a, b) => (a.bounds.x - b.bounds.x) || (a.bounds.y - b.bounds.y));
  const gap = 76;
  const baseY = Math.min(...ordered.map((u) => u.bounds.cy));
  let cur = Math.min(...ordered.map((u) => u.bounds.x));
  const changed = [];
  for (const u of ordered) {
    const dx = cur - u.bounds.x, dy = baseY - u.bounds.cy;
    for (const it of u.items) changed.push(cloneItem(it, { x: round2(it.x + dx), y: round2(it.y + dy) }));
    cur += u.bounds.w + gap;
  }
  const ids = ordered.map((u) => u.items[0].id);
  const existingPairs = new Set();
  for (const ar of S.board.items) {
    if (!isConnected(ar)) continue;
    const ai = ids.indexOf(ar.from), bi = ids.indexOf(ar.to);
    if (ai >= 0 && bi >= 0) existingPairs.add(`${Math.min(ai, bi)}-${Math.max(ai, bi)}`);
  }
  const newArrows = [];
  for (let i = 0; i + 1 < ids.length; i++) {
    if (existingPairs.has(`${i}-${i + 1}`)) continue;
    newArrows.push(fullItem({
      id: newId('ar'), kind: 'arrow', x: 0, y: 0, w: 0, h: 0, text: '', color: 'cyan', style: 'body',
      route: 'elbow', dashed: false, from: ids[i], to: ids[i + 1], from_side: 'right', to_side: 'left',
    }));
  }
  const all = changed.concat(newArrows);
  if (!all.length) return;
  const resp = await runOps([{ op: 'upsert', items: all }], 'autoflow');
  if (resp) {
    S.selection = new Set(ordered.flatMap((u) => u.items.map((i) => i.id)).concat(newArrows.map((a) => a.id)));
    hooks.selectionBar(); markInspector(); renderNow();
    hooks.toast?.('ok', 'FLOW WIRED', `${ordered.length} nodes · ${newArrows.length} new elbow connector${newArrows.length === 1 ? '' : 's'}`);
  }
}

/**
 * Aspect-preserving collage layout: fit each tile's frame to its native pixel
 * ratio (images use asset metadata; other kinds use their current ratio) so
 * `contain` draws fill the frame instead of being letterboxed or cover-cropped.
 * Row-major shelf packing with a shared target cell size and 10-unit gaps keeps
 * the layout tidy, and the tiles stay grouped so they move as one unit.
 *
 * Returns { placements: [{id, x, y, w, h}], cols, rows } or null when the
 * selection has no tile-able items. Pure and testable.
 */
export function layoutCollage(items, origin, metaFor = assetMeta) {
  if (!items?.length || !origin) return null;
  const tiles = [];
  for (const it of items) {
    if (it.kind === 'text' || it.kind === 'arrow') continue;
    let ratio = null;
    if (it.kind === 'image') {
      const meta = metaFor(it.asset);
      if (meta && meta.width > 0 && meta.height > 0) {
        // A crop window defines the tile's drawn ratio; use it so the frame
        // matches the cropped picture, not the full asset. Rotation changes
        // the effective aspect (the rotated bounding box the renderer fits).
        const nums = String(it.crop || '').split(',').map(Number);
        let sw = meta.width, sh = meta.height;
        if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) { sw = nums[2]; sh = nums[3]; }
        const deg = (((Number(it.rotate) || 0) % 360) + 360) % 360;
        const th = (deg * Math.PI) / 180;
        const cs = Math.abs(Math.cos(th)), sn = Math.abs(Math.sin(th));
        const rw = sw * cs + sh * sn, rh = sw * sn + sh * cs;
        if (rw > 0 && rh > 0) ratio = rw / rh;
      }
    }
    if (!ratio) {
      const b = itemBounds(it);
      if (b.w > 0 && b.h > 0) ratio = b.w / b.h;
    }
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    tiles.push({ it, ratio });
  }
  if (!tiles.length) return null;
  // Target cell: ~2:3-ish grid cell, landscape by default; tall ratios shrink
  // width so each tile's frame fits its own ratio inside the same cell height.
  const TARGET_W = 356, TARGET_H = 268, GAP = 10;
  const cols = Math.max(1, Math.ceil(Math.sqrt(tiles.length)));
  const cellW = Math.max(1, Math.min(TARGET_W, Math.floor(TARGET_W)));
  const cellH = TARGET_H;
  const placements = [];
  tiles.forEach(({ it, ratio }, i) => {
    const row = Math.floor(i / cols);
    const col = i % cols;
    let w = cellW, h = cellW / ratio;
    if (h > cellH) { h = cellH; w = cellH * ratio; }
    const x = round2(origin.x + col * (cellW + GAP));
    const y = round2(origin.y + row * (cellH + GAP) + (cellH - h) / 2);
    placements.push({ id: it.id, x, y, w: round2(w), h: round2(h) });
  });
  return { placements, cols, rows: Math.ceil(placements.length / cols) };
}

/** Auto collage: aspect-preserving shelf layout; images use `contain` so no pixels are cropped. */
export async function autoCollageSelection() {
  if (!S.board) return;
  const units = selectionUnits().filter((u) => u.items.every((i) => !i.locked));
  const src = units.length ? units.flatMap((u) => u.items) : [];
  const items = (src.length >= 2 ? src : selectedBaseItems(S.board.items, S.selection).filter((i) => !i.locked));
  if (items.length < 2) { hooks.toast?.('warn', 'COLLAGE', 'select at least two unlocked items'); return; }
  const sorted = items.slice().sort((a, b) => (itemBounds(a).y - itemBounds(b).y) || (itemBounds(a).x - itemBounds(b).x));
  const origin = unionBounds(sorted);
  const layout = layoutCollage(sorted, origin);
  if (!layout || layout.placements.length < 2) { hooks.toast?.('warn', 'COLLAGE', 'selection contains no tiles'); return; }
  const gid = newId('gp');
  const byId = new Map(sorted.map((it) => [it.id, it]));
  const changed = [];
  for (const p of layout.placements) {
    const it = byId.get(p.id);
    if (!it) continue;
    const patch = { x: p.x, y: p.y, w: p.w, h: p.h, group: gid };
    if (it.kind === 'image') patch.fit = 'contain';
    changed.push(cloneItem(it, patch));
  }
  if (!changed.length) { hooks.toast?.('warn', 'COLLAGE', 'selection contains no tiles'); return; }
  const resp = await runOps([{ op: 'upsert', items: changed }], 'auto collage');
  if (resp) {
    S.selection = new Set(changed.map((i) => i.id));
    hooks.selectionBar(); markInspector(); renderNow();
    hooks.toast?.('ok', 'COLLAGE COMPOSED', `${changed.length} tiles · ${layout.cols}×${layout.rows} · aspect-preserved`);
  }
}

/** Nudge selected units (and free arrows) by dx/dy in world units. */
export function nudgeSelection(dx, dy, label = 'nudge') {
  if (!S.board || !S.selection.size) return;
  const changed = [];
  const base = selectedBaseItems(S.board.items, S.selection);
  for (const it of base) {
    if (it.locked) continue;
    it.x = round2(it.x + dx); it.y = round2(it.y + dy);
    changed.push(cloneItem(it));
  }
  for (const it of S.board.items) {
    if (!S.selection.has(it.id) || !isArrow(it)) continue;
    if (isFreeArrow(it)) {
      it.x = round2(it.x + dx); it.y = round2(it.y + dy);
      it.x2 = round2((it.x2 ?? it.x) + dx); it.y2 = round2((it.y2 ?? it.y) + dy);
      changed.push(cloneItem(it));
    }
  }
  if (!changed.length) return;
  runOps([{ op: 'upsert', items: changed }], label);
}

export function copySelection() {
  if (!S.board || !S.selection.size) return;
  const base = selectedBaseItems(S.board.items, S.selection);
  const arrows = S.board.items.filter((i) => isArrow(i) && S.selection.has(i.id));
  const payload = base.concat(arrows).map((i) => cloneItem(i));
  if (!payload.length) return;
  writeBoardClipboard(payload);
  hooks.toast?.('ok', 'COPIED', `${payload.length} item${payload.length === 1 ? '' : 's'} to OS clipboard`);
}

/**
 * Before pasting, re-register every image asset the clipboard references that
 * isn't in the *current* board's manifest. Assets are content-addressed, so
 * re-uploading the bytes restores the id without duplicating the blob.
 * Without this, pasting an image into a different tab/board (or after the
 * source item was deleted) failed with "unknown asset".
 */
async function ensureClipboardAssets(srcItems) {
  if (!S.board || !srcItems) return;
  const need = [...new Set(srcItems.filter((i) => i.kind === 'image' && i.asset).map((i) => i.asset))];
  if (!need.length) return;
  const missing = need.filter((id) => !S.board.assets.some((a) => a.id === id));
  if (!missing.length) return;
  for (const id of missing) {
    try {
      const res = await fetch(`/api/blob/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(`blob ${id.slice(0, 8)}… unavailable`);
      const buf = await res.arrayBuffer();
      const meta = assetMeta(id);
      const resp = await uploadAsset(new Uint8Array(buf), meta?.name || 'pasted-image.png');
      applyAssetResponse(resp);
    } catch (err) {
      toastError('PASTE', `image ${id.slice(0, 8)}… could not be restored: ${err.message}`);
    }
  }
}

export async function pasteBoardClipboard(point, srcItems) {
  const src = srcItems;
  if (!src || !src.length) return;
  await ensureClipboardAssets(src);
  const bounds = unionBounds(src.filter((i) => !isArrow(i))) || { x: 0, y: 0, cx: 0, cy: 0 };
  const anchor = point || { ...S.pointerWorld };
  const dx = Math.round(anchor.x - bounds.x), dy = Math.round(anchor.y - bounds.y);
  const oldToNew = new Map();
  const newGroup = new Map();
  const out = [];
  for (const it of src) {
    if (isArrow(it)) continue;
    const nid = newId('it');
    oldToNew.set(it.id, nid);
    let group = it.group || '';
    if (group) { if (!newGroup.has(group)) newGroup.set(group, newId('gp')); group = newGroup.get(group); }
    out.push(cloneItem(it, { id: nid, x: round2(it.x + dx), y: round2(it.y + dy), group }));
  }
  for (const it of src) {
    if (!isArrow(it)) continue;
    if (isFreeArrow(it)) out.push(cloneItem(it, { id: newId('ar'), x: round2(it.x + dx), y: round2(it.y + dy), x2: round2((it.x2 ?? it.x) + dx), y2: round2((it.y2 ?? it.y) + dy) }));
    else if (oldToNew.has(it.from) && oldToNew.has(it.to)) out.push(cloneItem(it, { id: newId('ar'), from: oldToNew.get(it.from), to: oldToNew.get(it.to), group: '' }));
  }
  if (!out.length) return;
  const resp = await runOps([{ op: 'upsert', items: out }], 'paste');
  if (resp) { S.selection = new Set(out.map((i) => i.id)); hooks.selectionBar(); markInspector(); renderNow(); }
}

export function selectAllItems() {
  if (!S.board) return;
  S.selection = new Set(S.board.items.filter((i) => !isArrow(i) && !i.locked).map((i) => i.id));
  hooks.selectionBar(); markInspector(); renderNow();
}

/** Commit inline-edited text back through an upsert of the whole canonical item. */
export async function commitItemText(id, text, label = 'edit text') {
  const it = itemById(id);
  if (!it) return;
  const clean = String(text ?? '').replace(/\r\n?/g, '\n');
  if (clean === (it.text || '')) return;
  const patch = { text: clean };
  // A URL typed inline into a brand-new Link card should be immediately clickable.
  // Only infer when no URL was set yet, so editing a link's caption never overwrites its target.
  if (it.kind === 'link' && !it.url && clean.length <= 2048 && /^(https?:\/\/|mailto:)/i.test(clean.trim())) {
    patch.url = clean.trim();
  }
  await runOps([{ op: 'upsert', items: [cloneItem(it, patch)] }], label);
}

// --- Clipboard / paste helpers -------------------------------------------
export function pickFilesForPastePoint() {
  const p = { ...S.pointerWorld };
  requestImagePicker(p);
}
