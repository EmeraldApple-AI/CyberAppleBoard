// Pointer / wheel / keyboard interaction state machine for the canvas.
import { S, hooks, issueByKey, itemById, renderNow, markInspector } from './state.js';
import {
  itemBounds, unionBounds, selectedBaseItems, selectionFrame, singleSelectedImage,
  arrowPoints, arrowBounds, isArrow, isFreeArrow, isConnected, anchorPoint, resolvedSides,
  nonArrow, clamp, round2, distToPath, newId, SIDES,
} from './geo.js';
import { worldFromScreen, screenFromWorld, visibleWorldRect, handlePoints, cropHandlePoints, rotateHandlePoints, imageGeometry, normalizeAngle } from './render.js';
import {
  runOps, cloneItem, upsertPatches, createBasicItem, createArrowFree, connectItems, requestImagePicker,
  duplicateSelection, deleteSelection, alignSelection, autoFlowSelection, autoCollageSelection,
  nudgeSelection, copySelection, pasteBoardClipboard, selectionUnits, selectAllItems, groupSelection, ungroupSelection,
  toggleGroupSelection, toggleLockSelection, persistCameraSoon, resyncState,
} from './actions.js';
import { apiOpenUrl } from './api.js';

function nowScreen(canvas, ev) {
  const r = canvas.getBoundingClientRect();
  return { x: ev.clientX - r.left, y: ev.clientY - r.top };
}
function screenPointToWorld(p) { return worldFromScreen(p.x, p.y); }

export function linkHotspotWorld(it) {
  const b = itemBounds(it);
  return { x: b.x1 - 30, y: b.y + 2, w: 27, h: 27 };
}
function inLinkHotspot(it, wx, wy) {
  const h = linkHotspotWorld(it);
  return wx >= h.x && wx <= h.x + h.w && wy >= h.y && wy <= h.y + h.h;
}

export function hitBaseItem(wx, wy) {
  if (!S.board) return null;
  const items = S.board.items;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (isArrow(it)) continue;
    const b = itemBounds(it);
    if (wx >= b.x && wx <= b.x1 && wy >= b.y && wy <= b.y1) return it;
  }
  return null;
}
export function hitArrow(wx, wy) {
  if (!S.board) return null;
  const tol = 8 / S.cam.zoom;
  for (let i = S.board.items.length - 1; i >= 0; i--) {
    const it = S.board.items[i];
    if (!isArrow(it)) continue;
    const pts = arrowPoints(it, itemById);
    if (!pts) continue;
    if (distToPath(pts, wx, wy) <= tol) return it;
  }
  return null;
}
function imageModeTarget() {
  if (!S.imgMode || !S.board) return null;
  return singleSelectedImage(S.board.items, S.selection);
}
function hitHandleAt(sx, sy) {
  if (!S.board) return null;
  const target = imageModeTarget();
  if (target) {
    const list = S.imgMode === 'crop' ? cropHandlePoints(target) : rotateHandlePoints(target);
    let best = null, bestD = 0;
    for (const hp of list) {
      const sp = screenFromWorld(hp.x, hp.y);
      const d = Math.hypot(sp.x - sx, sp.y - sy);
      const lim = Math.max(9.5, Number(hp.r) || 9.5);
      if (d <= lim && (!best || d < bestD)) { best = hp; bestD = d; }
    }
    return best ? { name: best.name, cursor: best.cursor || 'pointer', kind: best.kind } : null;
  }
  const frame = selectionFrame(S.board.items, S.selection);
  if (!frame) return null;
  let best = null, bestD = 9.5;
  for (const hp of handlePoints(frame)) {
    const sp = screenFromWorld(hp.x, hp.y);
    const d = Math.hypot(sp.x - sx, sp.y - sy);
    if (d <= bestD) { bestD = d; best = hp; }
  }
  return best;
}
function hitArrowHandleAt(sx, sy) {
  if (!S.board) return null;
  let best = null, bestD = 9;
  for (const it of S.board.items) {
    if (!isArrow(it) || !S.selection.has(it.id) || !isFreeArrow(it)) continue;
    const pts = arrowPoints(it, itemById);
    if (!pts) continue;
    for (const end of ['start', 'end']) {
      const pt = end === 'start' ? pts[0] : pts[pts.length - 1];
      const sp = screenFromWorld(pt.x, pt.y);
      const d = Math.hypot(sp.x - sx, sp.y - sy);
      if (d <= bestD) { bestD = d; best = { arrowId: it.id, end }; }
    }
  }
  return best;
}
function hoverHintText() {
  const t = S.tool;
  const map = {
    select: 'SELECT :: drag marquee / click item / double-click edit',
    pan: 'PAN :: drag to travel the grid',
    sticky: 'STICKY :: click to drop a note',
    text: 'TEXT :: click to place a text block',
    title: 'TITLE :: click to place a section heading',
    shape: 'NODE :: click to drop a flow node',
    link: 'LINK :: click to drop a reference card',
    image: 'IMAGE :: click to embed a screenshot',
    connect: S.connectPending ? 'CONNECT :: select target node' : 'CONNECT :: click source node',
    arrow: 'ARROW :: drag a free connector',
  };
  return map[t] || 'READY';
}
export function toolHint() {
  if (!S.board) return 'CONNECTING';
  if (S.editing) return 'EDITING TEXT // Ctrl+Enter commit · Esc cancel';
  const target = imageModeTarget();
  if (target && S.imgMode === 'crop') return 'CROP HANDLES :: drag edges/corners to trim · Shift+C toggles · Esc exits';
  if (target && S.imgMode === 'rotate') return 'ROTATE HANDLES :: drag corners or top knob · Shift snaps 15° · Shift+R toggles · Esc exits';
  const grid = S.board.view.settings.grid;
  const mag = S.board.view.settings.snap ? 'MAGNET ON' : 'MAGNET OFF';
  return `${hoverHintText()} — ${mag} / GRID ${grid}`;
}
function refreshHint() {
  S.statusHint = toolHint();
  S.statusKind = 'idle';
  hooks.status();
}
function setTool(tool) {
  if (!S.board) return;
  S.tool = tool;
  S.imgMode = null;
  S.connectPending = null;
  S.previewArrow = null;
  S.hover = null; S.hoverHandle = null; S.hoverLink = false;
  hooks.palette();
  refreshHint();
  markInspector();
  renderNow();
}
export function setCanvasTool(tool) { setTool(tool); }

function clearImageMode() {
  if (!S.imgMode) return;
  S.imgMode = null;
  S.hoverHandle = null;
  refreshHint(); markInspector(); renderNow();
}

export function toggleImageMode(mode) {
  if (!S.board) return;
  const target = singleSelectedImage(S.board.items, S.selection);
  if (!target) {
    if (S.imgMode) clearImageMode();
    hooks.toast?.('warn', 'SELECT ONE IMAGE', 'image handles need exactly one selected image');
    return;
  }
  if (S.tool !== 'select') setTool('select');
  S.imgMode = S.imgMode === mode ? null : mode;
  S.hoverHandle = null;
  refreshHint(); markInspector(); renderNow();
  if (S.imgMode === 'crop') hooks.toast?.('ok', 'CROP HANDLES', 'Drag the lime handles to trim · Shift+C or Esc exits');
  else if (S.imgMode === 'rotate') hooks.toast?.('ok', 'ROTATE HANDLES', 'Drag any corner or the top knob · Shift snaps 15°');
  else hooks.toast?.('ok', 'IMAGE HANDLES', 'Normal resize handles');
}

function snapGrid(v, g) { return Math.round(v / g) * g; }
function targetBounds() {
  if (!S.board) return [];
  const moving = new Set(selectedBaseItems(S.board.items, S.selection).map((i) => i.id));
  return S.board.items.filter((i) => !isArrow(i) && !moving.has(i.id)).map(itemBounds);
}
function snapValueToTargets(value, axis, targets, threshold) {
  let best = null;
  for (const t of targets) {
    const lines = axis === 'x' ? [t.x, t.x + t.w / 2, t.x1] : [t.y, t.y + t.h / 2, t.y1];
    for (const line of lines) {
      const d = line - value;
      if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.diff))) best = { diff: d, line };
    }
  }
  return best;
}
function magnetMove(movable, starts, dx, dy, targets, threshold) {
  let bestX = null, bestY = null;
  for (const m of movable) {
    const s = starts.get(m.id);
    const xs = [s.x + dx, s.x + s.w / 2 + dx, s.x + s.w + dx];
    const ys = [s.y + dy, s.y + s.h / 2 + dy, s.y + s.h + dy];
    for (const v of xs) { const r = snapValueToTargets(v, 'x', targets, threshold); if (r && (!bestX || Math.abs(r.diff) < Math.abs(bestX.diff))) bestX = r; }
    for (const v of ys) { const r = snapValueToTargets(v, 'y', targets, threshold); if (r && (!bestY || Math.abs(r.diff) < Math.abs(bestY.diff))) bestY = r; }
  }
  return { dxAdjust: bestX ? bestX.diff : 0, dyAdjust: bestY ? bestY.diff : 0, guideX: bestX ? bestX.line : null, guideY: bestY ? bestY.line : null };
}

function cursorForHover(hit, handle, arrowHandle, linkSpot) {
  if (!hit && !handle) return S.spaceDown ? 'grabbing' : (S.tool === 'pan' ? 'grab' : (S.tool === 'arrow' ? 'crosshair' : (S.tool === 'connect' ? 'crosshair' : 'default')));
  if (handle) return handle.cursor || 'default';
  if (arrowHandle) return 'move';
  if (linkSpot) return 'pointer';
  if (hit) return hit.locked ? 'not-allowed' : 'grab';
  return 'default';
}

export function attachCanvasInteractions(canvas) {
  canvas.tabIndex = 0;
  let lastHover = null;

  function updateHover(sx, sy) {
    S.pointerWorld = screenPointToWorld({ x: sx, y: sy });
    const wx = S.pointerWorld.x, wy = S.pointerWorld.y;
    let hit = null, handle = null, arrowHandle = null, linkSpot = false;
    if (S.tool === 'select') {
      handle = hitHandleAt(sx, sy);
      if (!handle) arrowHandle = hitArrowHandleAt(sx, sy);
      hit = hitBaseItem(wx, wy);
      if (hit && hit.kind === 'link' && inLinkHotspot(hit, wx, wy)) linkSpot = true;
      if (!hit) { const ar = hitArrow(wx, wy); if (ar) hit = ar; }
    } else if (S.tool === 'connect' || S.tool === 'pan') {
      hit = hitBaseItem(wx, wy);
    } else if (S.tool === 'arrow') {
      hit = null;
    }
    if (hit && isArrow(hit)) { /* handles for arrows live in overlay, hover isn't draggable */ }
    S.hover = hit ? hit.id : null;
    S.hoverHandle = handle ? handle.name : null;
    S.hoverLink = linkSpot;
    if (S.mode === 'canvas') canvas.style.cursor = cursorForHover(S.hover ? hit : null, handle, arrowHandle, linkSpot);
    if (S.connectPending || S.tool === 'pan' || S.gesture) renderNow();
    else if (lastHover !== S.hover || (lastHover === null) !== (S.hover === null)) renderNow();
    lastHover = S.hover;
  }

  canvas.addEventListener('pointermove', (ev) => {
    if (S.mode !== 'canvas') return;
    const sp = nowScreen(canvas, ev);
    S.pointerWorld = { x: sp.x / S.cam.zoom + S.cam.x, y: sp.y / S.cam.zoom + S.cam.y };
    if (S.gesture) { gestureMove(ev, sp); S.renderPending = true; return; }
    updateHover(sp.x, sp.y);
  });

  canvas.addEventListener('pointerleave', () => {
    if (S.gesture) return;
    S.hover = null; S.hoverHandle = null; S.hoverLink = false; lastHover = null;
    S.renderPending = true;
  });

  canvas.addEventListener('pointerdown', (ev) => {
    if (S.mode !== 'canvas' || !S.board) return;
    if (S.modalOpen) return;
    if (ev.button !== 0 && ev.button !== 1) return;
    if (S.editing && hooks.commitInlineEdit) hooks.commitInlineEdit();
    canvas.focus({ preventScroll: true });
    const sp = nowScreen(canvas, ev);
    S.pointerWorld = screenPointToWorld(sp);
    const wx = S.pointerWorld.x, wy = S.pointerWorld.y;
    lastHover = null;
    if (ev.button === 1 || S.spaceDown || S.tool === 'pan') {
      ev.preventDefault();
      startPan(ev, sp);
      canvas.setPointerCapture?.(ev.pointerId);
      return;
    }
    const tool = S.tool;
    if (tool === 'sticky' || tool === 'text' || tool === 'title' || tool === 'shape' || tool === 'link') {
      ev.preventDefault();
      const kind = tool;
      setTool('select');
      createBasicItem(kind, wx, wy).then((item) => {
        if (item) {
          S.selection = new Set([item.id]);
          hooks.selectionBar(); markInspector(); renderNow();
          startInlineEdit(item.id, kind === 'title' ? 'SECTION TITLE' : (kind === 'sticky' ? '' : (kind === 'shape' ? 'NODE' : 'NEW LINK')));
          refreshHint();
        }
      });
      return;
    }
    if (tool === 'image') { ev.preventDefault(); setTool('select'); requestImagePicker({ x: wx, y: wy }); return; }
    if (tool === 'arrow') {
      ev.preventDefault();
      S.gesture = { type: 'drawArrow', start: { x: wx, y: wy }, end: { x: wx, y: wy }, id: null };
      S.previewArrow = { x: wx, y: wy, x2: wx, y2: wy };
      canvas.setPointerCapture?.(ev.pointerId);
      renderNow();
      return;
    }
    if (tool === 'connect') {
      ev.preventDefault();
      const hit = hitBaseItem(wx, wy);
      if (!hit) { S.connectPending = null; S.hover = null; refreshHint(); renderNow(); return; }
      if (!S.connectPending) {
        S.connectPending = hit.id; S.hover = hit.id;
        refreshHint(); renderNow();
        return;
      }
      if (S.connectPending === hit.id) { S.connectPending = null; refreshHint(); renderNow(); return; }
      const fromId = S.connectPending;
      S.connectPending = null;
      setTool('select');
      connectItems(fromId, hit.id, { route: 'auto', dashed: false }).then((arrow) => {
        if (arrow) { S.selection = new Set([arrow.id]); hooks.selectionBar(); markInspector(); renderNow(); }
      });
      return;
    }
    // SELECT tool (default)
    ev.preventDefault();
    S.snapGuides = [];
    const handle = hitHandleAt(sp.x, sp.y);
    if (handle) {
      const imgIt = imageModeTarget();
      if (imgIt && S.imgMode === 'crop') startCrop(imgIt, handle, sp, ev);
      else if (imgIt && S.imgMode === 'rotate') startRotate(imgIt, handle, sp, ev);
      else startResize(handle, sp, ev);
      canvas.setPointerCapture?.(ev.pointerId);
      return;
    }
    const ah = hitArrowHandleAt(sp.x, sp.y);
    if (ah) { startArrowResize(ah, ev); canvas.setPointerCapture?.(ev.pointerId); return; }
    const hit = hitBaseItem(wx, wy);
    if (hit) {
      if (S.imgMode && imageModeTarget()?.id !== hit.id) clearImageMode();
      if (hit.kind === 'link' && inLinkHotspot(hit, wx, wy)) { openLinkItem(hit.id); return; }
      const unitIds = hit.group ? S.board.items.filter((i) => !isArrow(i) && i.group === hit.group).map((i) => i.id) : [hit.id];
      if (ev.shiftKey) {
        const allIn = unitIds.every((id) => S.selection.has(id));
        for (const id of unitIds) { if (allIn) S.selection.delete(id); else S.selection.add(id); }
        hooks.selectionBar(); markInspector(); renderNow();
        return;
      }
      if (!unitIds.every((id) => S.selection.has(id))) {
        S.selection = new Set(unitIds);
      }
      if (ev.altKey) { // Alt+drag duplicates instead of moving
        canvas.setPointerCapture?.(ev.pointerId);
      }
      hooks.selectionBar(); markInspector();
      startMove(sp, ev);
      canvas.setPointerCapture?.(ev.pointerId);
      renderNow();
      return;
    }
    const ar = hitArrow(wx, wy);
    if (ar) {
      if (ev.shiftKey) { if (S.selection.has(ar.id)) S.selection.delete(ar.id); else S.selection.add(ar.id); }
      else S.selection = new Set([ar.id]);
      hooks.selectionBar(); markInspector(); renderNow();
      return;
    }
    // empty space -> marquee (keep selection with Shift)
    if (S.imgMode) clearImageMode();
    const initial = ev.shiftKey ? new Set(S.selection) : new Set();
    if (!ev.shiftKey) S.selection = new Set();
    S.marquee = { x0: wx, y0: wy, x1: wx, y1: wy, initial, drag: false };
    S.gesture = { type: 'marquee' };
    hooks.selectionBar(); markInspector(); renderNow();
    canvas.setPointerCapture?.(ev.pointerId);
  });

  function startPan(ev, sp) {
    S.gesture = { type: 'pan', startCam: { ...S.cam }, startSx: sp.x, startSy: sp.y };
    canvas.style.cursor = 'grabbing';
  }
  function startMove(sp, ev) {
    const base = selectedBaseItems(S.board.items, S.selection).filter((i) => !i.locked);
    const starts = new Map(base.map((i) => [i.id, { x: i.x, y: i.y, w: i.w, h: i.h }]));
    S.gesture = { type: 'move', start: screenPointToWorld(sp), startSx: sp.x, startSy: sp.y, movable: base, starts, targets: targetBounds(), moved: false, dx: 0, dy: 0, altDup: !!ev.altKey };
    S.hover = null;
  }
  function startResize(handleName, sp, ev) {
    const base = selectedBaseItems(S.board.items, S.selection);
    const frame0 = unionBounds(base);
    if (!frame0) return;
    const snaps = new Map(base.map((i) => [i.id, { x: i.x, y: i.y, w: i.w, h: i.h }]));
    const moving = new Set(base.map((i) => i.id));
    const targets = S.board.items.filter((i) => !isArrow(i) && !moving.has(i.id)).map(itemBounds);
    S.gesture = { type: 'resize', handle: handleName.name, frame0, snaps, movable: base, targets, start: screenPointToWorld(sp), moved: false };
    S.hoverHandle = handleName.name;
  }
  function startArrowResize(ah, ev) {
    const ar = itemById(ah.arrowId);
    if (!ar) return;
    S.gesture = { type: 'resizeArrow', arrowId: ar.id, end: ah.end, orig: cloneItem(ar), moved: false };
    canvas.setPointerCapture?.(ev.pointerId);
  }
  function startCrop(it, handle, sp, ev) {
    const g = imageGeometry(it);
    if (!g) return;
    S.gesture = {
      type: 'cropImage', itemId: it.id, handle: handle.name, geom: g,
      orig: cloneItem(it), start: screenPointToWorld(sp), moved: false,
    };
    S.hoverHandle = handle.name;
  }
  function startRotate(it, handle, sp, ev) {
    const p = screenPointToWorld(sp);
    const b = itemBounds(it);
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    S.gesture = {
      type: 'rotateImage', itemId: it.id, handle: handle.name,
      rot0: normalizeAngle(it.rotate), angle0: Math.atan2(p.y - cy, p.x - cx),
      center: { x: cx, y: cy }, orig: cloneItem(it), moved: false,
    };
    S.hoverHandle = handle.name;
  }

  function gestureMove(ev, sp) {
    const g = S.gesture; if (!g) return;
    const wx = sp.x / S.cam.zoom + S.cam.x, wy = sp.y / S.cam.zoom + S.cam.y;
    if (g.type === 'pan') {
      S.cam.x = g.startCam.x - (sp.x - g.startSx) / S.cam.zoom;
      S.cam.y = g.startCam.y - (sp.y - g.startSy) / S.cam.zoom;
      S.snapGuides = [];
      hooks.status(); renderNow();
    } else if (g.type === 'move') {
      const dx0 = wx - g.start.x, dy0 = wy - g.start.y;
      if (Math.hypot(sp.x - g.startSx, sp.y - g.startSy) > 2.5) g.moved = true;
      const settings = S.board.view.settings;
      const threshold = 7 / S.cam.zoom;
      let dx = dx0, dy = dy0;
      const snapped = magnetMove(g.movable, g.starts, dx, dy, g.targets, threshold);
      dx += snapped.dxAdjust; dy += snapped.dyAdjust;
      const g2 = Math.max(4, Number(settings.grid) || 32);
      if (settings.snap && !ev.altKey) {
        const fm = g.movable[0];
        if (fm && !snapped.guideX) { const s = g.starts.get(fm.id); dx += snapGrid(s.x + dx, g2) - (s.x + dx); }
        if (fm && !snapped.guideY) { const s = g.starts.get(fm.id); dy += snapGrid(s.y + dy, g2) - (s.y + dy); }
      }
      if (ev.shiftKey) {
        if (Math.abs(dx0) > Math.abs(dy0)) { dy = 0; g.starts && g.movable.forEach((m) => { m.y = round2(g.starts.get(m.id).y); }); S.snapGuides = snapped.guideX ? [{ axis: 'x', v: snapped.guideX }] : []; }
        else { dx = 0; g.movable.forEach((m) => { m.x = round2(g.starts.get(m.id).x); }); S.snapGuides = snapped.guideY ? [{ axis: 'y', v: snapped.guideY }] : []; }
      } else {
        S.snapGuides = [];
        if (snapped.guideX !== null) S.snapGuides.push({ axis: 'x', v: snapped.guideX });
        if (snapped.guideY !== null) S.snapGuides.push({ axis: 'y', v: snapped.guideY });
      }
      g.dx = dx; g.dy = dy;
      for (const m of g.movable) {
        const s = g.starts.get(m.id);
        m.x = round2(s.x + dx); m.y = round2(s.y + dy);
      }
      renderNow();
    } else if (g.type === 'resize') {
      const f0 = g.frame0;
      const dx = wx - g.start.x, dy = wy - g.start.y;
      const hname = g.handle;
      let l = f0.x, t = f0.y, r = f0.x1, b = f0.y1;
      const minW = 16, minH = 16;
      if (hname.includes('w')) l = Math.min(f0.x + dx, r - minW);
      if (hname.includes('e')) r = Math.max(f0.x1 + dx, l + minW);
      if (hname.includes('n')) t = Math.min(f0.y + dy, b - minH);
      if (hname.includes('s')) b = Math.max(f0.y1 + dy, t + minH);
      // constrain left/right relative to fixed opposite edge
      if (hname.includes('w')) l = Math.min(l, r - minW);
      if (hname.includes('n')) t = Math.min(t, b - minH);
      const f = { x: l, y: t, x1: r, y1: b, w: r - l, h: b - t };
      // Aspect-lock a single image/corner (Shift) OR a single collage tile:
      // a tile's frame must keep its native ratio so the drawn image never
      // stretches past its own pixels. Plain corner drags on a single image
      // also lock when Shift is held, or when the image is a collage tile.
      const settings = S.board.view.settings;
      const onlyOne = g.movable.length === 1 ? g.movable[0] : null;
      const isCorner = hname.length === 2;
      const lockAspect = isCorner && onlyOne && onlyOne.kind === 'image' &&
        (ev.shiftKey || onlyOne.group) &&
        onlyOne.w > 0 && onlyOne.h > 0;
      if (lockAspect) {
        const s = Math.max(f.w / f0.w, f.h / f0.h);
        f.w = f0.w * s; f.h = f0.h * s;
        if (hname.includes('w')) f.x = f0.x1 - f.w; else f.x = f0.x;
        if (hname.includes('n')) f.y = f0.y1 - f.h; else f.y = f0.y;
        f.x1 = f.x + f.w; f.y1 = f.y + f.h;
      }
      // magnetism on edges that the active handle moves
      const threshold = 7 / S.cam.zoom;
      const guides = [];
      const applySnapAxis = (edgeValue, axis, targets, horiz) => {
        const r = snapValueToTargets(edgeValue, axis, g.targets, threshold);
        if (!r) return null;
        guides.push({ axis, v: r.line });
        return edgeValue + r.diff;
      };
      if (hname.includes('w')) { const v = applySnapAxis(f.x, 'x', g.targets); if (v !== null && v <= f.x1 - minW) f.x = v; }
      if (hname.includes('e')) { const v = applySnapAxis(f.x1, 'x', g.targets); if (v !== null && v >= f.x + minW) f.x1 = v; }
      if (hname.includes('n')) { const v = applySnapAxis(f.y, 'y', g.targets); if (v !== null && v <= f.y1 - minH) f.y = v; }
      if (hname.includes('s')) { const v = applySnapAxis(f.y1, 'y', g.targets); if (v !== null && v >= f.y + minH) f.y1 = v; }
      const g2 = Math.max(4, Number(settings.grid) || 32);
      if (settings.snap && !ev.altKey) {
        const hasV = guides.some((q) => q.axis === 'x'), hasH = guides.some((q) => q.axis === 'y');
        if (!hasV) { if (hname.includes('w')) f.x = snapGrid(f.x, g2); if (hname.includes('e')) f.x1 = Math.max(snapGrid(f.x1, g2), f.x + minW); }
        if (!hasH) { if (hname.includes('n')) f.y = snapGrid(f.y, g2); if (hname.includes('s')) f.y1 = Math.max(snapGrid(f.y1, g2), f.y + minH); }
      }
      f.w = f.x1 - f.x; f.h = f.y1 - f.y;
      const hasW = hname.includes('w'), hasE = hname.includes('e'), hasN = hname.includes('n'), hasS = hname.includes('s');
      const sx = (hasW || hasE) ? f.w / f0.w : 1;
      const sy = (hasN || hasS) ? f.h / f0.h : 1;
      for (const m of g.movable) {
        const s = g.snaps.get(m.id);
        let nx = f.x + (s.x - f0.x) * sx; let nw = s.w * sx;
        if (!(hasW || hasE)) { nx = s.x; nw = s.w; }
        let ny = f.y + (s.y - f0.y) * sy; let nh = s.h * sy;
        if (!(hasN || hasS)) { ny = s.y; nh = s.h; }
        if (nw < 8) { nw = 8; nx = Math.min(nx, f.x1 - 8); }
        if (nh < 8) { nh = 8; ny = Math.min(ny, f.y1 - 8); }
        m.x = round2(nx); m.y = round2(ny); m.w = round2(nw); m.h = round2(nh);
      }
      g.moved = true;
      S.snapGuides = guides;
      renderNow();
    } else if (g.type === 'cropImage') {
      const it = itemById(g.itemId);
      if (!it) return;
      const g0 = g.geom;
      const dx = wx - g.start.x, dy = wy - g.start.y;
      const hname = g.handle;
      if (g0.deg < 1e-6) {
        // Axis-aligned: trim the visible picture rect inside the asset bounds.
        // The tile box hugs the trimmed rect so PowerPoint-style edges are the
        // picture edges. Native window maths mirrors the renderer exactly.
        const { b, sc, sx, sy, iw, ih, cx, cy, dw, dh, cover } = g0;
        const contentX = cx - dw / 2, contentY = cy - dh / 2;
        const vx0 = cover ? b.x : contentX, vy0 = cover ? b.y : contentY;
        const vw0 = cover ? b.w : dw, vh0 = cover ? b.h : dh;
        const fullX = contentX - sx * sc, fullY = contentY - sy * sc;
        const fullX1 = fullX + iw * sc, fullY1 = fullY + ih * sc;
        const minW = Math.max(8, sc), minH = Math.max(8, sc);
        let l = vx0, t = vy0, r = vx0 + vw0, bt = vy0 + vh0;
        if (hname.includes('w')) l = Math.max(fullX, Math.min(vx0 + dx, r - minW));
        if (hname.includes('e')) r = Math.min(fullX1, Math.max(r + dx, l + minW));
        if (hname.includes('n')) t = Math.max(fullY, Math.min(vy0 + dy, bt - minH));
        if (hname.includes('s')) bt = Math.min(fullY1, Math.max(bt + dy, t + minH));
        const nsx = sx + (l - contentX) / sc;
        const nsy = sy + (t - contentY) / sc;
        const nsw = (r - l) / sc;
        const nsh = (bt - t) / sc;
        it.x = round2(l); it.y = round2(t); it.w = round2(r - l); it.h = round2(bt - t);
        it.crop = `${round2(nsx)},${round2(nsy)},${round2(nsw)},${round2(nsh)}`;
      } else {
        // Rotated: trim along the picture's local axes; the frame stays fixed
        // and the new crop window refits inside it.
        const co = Math.cos(g0.th), si = Math.sin(g0.th);
        const dxl = dx * co + dy * si;
        const dyl = -dx * si + dy * co;
        const kx = dxl / g0.sc, ky = dyl / g0.sc;
        let x0 = g0.sx, y0 = g0.sy, w0 = g0.sw, h0 = g0.sh;
        if (hname.includes('w')) {
          const nx = Math.max(0, Math.min(x0 + w0 - 1, x0 + kx));
          w0 += x0 - nx; x0 = nx;
        }
        if (hname.includes('e')) w0 = Math.max(1, Math.min(g0.iw - x0, w0 + kx));
        if (hname.includes('n')) {
          const ny = Math.max(0, Math.min(y0 + h0 - 1, y0 + ky));
          h0 += y0 - ny; y0 = ny;
        }
        if (hname.includes('s')) h0 = Math.max(1, Math.min(g0.ih - y0, h0 + ky));
        it.crop = `${round2(x0)},${round2(y0)},${round2(w0)},${round2(h0)}`;
      }
      g.moved = true;
      renderNow();
    } else if (g.type === 'rotateImage') {
      const it = itemById(g.itemId);
      if (!it) return;
      const ang = Math.atan2(wy - g.center.y, wx - g.center.x);
      let deg = normalizeAngle(g.rot0 + (ang - g.angle0) * 180 / Math.PI);
      if (ev.shiftKey) deg = normalizeAngle(Math.round(deg / 15) * 15);
      it.rotate = round2(deg);
      g.moved = true;
      renderNow();
    } else if (g.type === 'resizeArrow') {
      const ar = itemById(g.arrowId); if (!ar) return;
      const settings = S.board.view.settings;
      const g2 = Math.max(4, Number(settings.grid) || 32);
      let px = wx, py = wy;
      if (settings.snap) { px = snapGrid(px, g2); py = snapGrid(py, g2); }
      if (g.end === 'start') { ar.x = round2(px); ar.y = round2(py); }
      else { ar.x2 = round2(px); ar.y2 = round2(py); }
      g.moved = true;
      renderNow();
    } else if (g.type === 'marquee') {
      const m = S.marquee;
      if (Math.hypot(sp.x - (g.startSx || sp.x), 0) > 0) { /* noop */ }
      if (Math.hypot((wx - m.x0) * S.cam.zoom, (wy - m.y0) * S.cam.zoom) > 3) m.drag = true;
      m.x1 = wx; m.y1 = wy;
      if (m.drag) {
        const rx0 = Math.min(m.x0, m.x1), rx1 = Math.max(m.x0, m.x1);
        const ry0 = Math.min(m.y0, m.y1), ry1 = Math.max(m.y0, m.y1);
        const sel = new Set(m.initial);
        const addIdSet = new Set();
        for (const it of S.board.items) {
          if (isArrow(it)) continue;
          const b = itemBounds(it);
          if (b.x1 < rx0 || b.x > rx1 || b.y1 < ry0 || b.y > ry1) continue;
          if (it.group) S.board.items.forEach((x) => { if (!isArrow(x) && x.group === it.group) addIdSet.add(x.id); });
          else addIdSet.add(it.id);
        }
        for (const id of addIdSet) sel.add(id);
        S.selection = sel;
      }
      renderNow();
    } else if (g.type === 'drawArrow') {
      const settings = S.board.view.settings;
      const g2 = Math.max(4, Number(settings.grid) || 32);
      let ex = wx, ey = wy;
      if (settings.snap && !ev.altKey) { ex = snapGrid(ex, g2); ey = snapGrid(ey, g2); }
      g.end = { x: ex, y: ey };
      S.previewArrow = { x: g.start.x, y: g.start.y, x2: ex, y2: ey };
      renderNow();
    }
  }

  window.__gestureMoveHandled = true;

  canvas.addEventListener('pointerup', (ev) => {
    const g = S.gesture; if (!g) return;
    releaseMaybe(canvas, ev);
    const sp = nowScreen(canvas, ev);
    const wx = sp.x / S.cam.zoom + S.cam.x, wy = sp.y / S.cam.zoom + S.cam.y;
    S.gesture = null;
    S.snapGuides = [];
    if (g.type === 'pan') {
      S.cam.x = round2(S.cam.x); S.cam.y = round2(S.cam.y);
      persistCameraSoon(); refreshHint(); hooks.status(); renderNow();
    } else if (g.type === 'move') {
      if (g.moved) {
        if (g.altDup) {
          // Alt-drag duplicate: duplicate the original selection at the original point, then keep moved copies
          const originals = g.movable.map((m) => { const s = g.starts.get(m.id); return cloneItem(m, { x: s.x, y: s.y }); });
          // put originals back locally, create shifted copies with new ids, then upsert both sets
          const newItems = []; const oldToNew = new Map();
          for (const m of g.movable) {
            oldToNew.set(m.id, newId('it'));
            newItems.push(cloneItem(m, { id: oldToNew.get(m.id), group: m.group ? newId('gp') : '' }));
          }
          for (const id of oldToNew.keys()) { /* noop */ }
          for (const o of originals) { const cur = itemById(o.id); if (cur) { cur.x = o.x; cur.y = o.y; } }
          const toSend = originals.concat(newItems.filter((i) => !isArrow(i)));
          runOps([{ op: 'upsert', items: toSend }], 'duplicate drag').then((resp) => {
            if (resp) { S.selection = new Set(newItems.map((i) => i.id)); hooks.selectionBar(); markInspector(); }
            renderNow();
          });
        } else {
          const items = g.movable.map((m) => cloneItem(m));
          runOps([{ op: 'upsert', items }], g.movable.length > 1 ? `move ${g.movable.length}` : 'move').then(() => {
            markInspector(); hooks.status();
          });
        }
      } else {
        // click without drag: revert nothing, selection already set
        refreshHint();
      }
      markInspector(); renderNow();
    } else if (g.type === 'resize') {
      const items = g.movable.map((m) => cloneItem(m));
      runOps([{ op: 'upsert', items }], 'resize').then(() => markInspector());
      renderNow();
    } else if (g.type === 'cropImage') {
      const cur = itemById(g.itemId);
      if (cur && g.moved) {
        runOps([{ op: 'upsert', items: [cloneItem(cur)] }], 'crop image').then(() => { markInspector(); refreshHint(); hooks.status?.(); });
      } else if (cur && g.orig) {
        cur.x = g.orig.x; cur.y = g.orig.y; cur.w = g.orig.w; cur.h = g.orig.h; cur.crop = g.orig.crop;
      }
      markInspector(); refreshHint(); renderNow();
    } else if (g.type === 'rotateImage') {
      const cur = itemById(g.itemId);
      if (cur && g.moved) {
        runOps([{ op: 'upsert', items: [cloneItem(cur)] }], 'rotate image').then(() => { markInspector(); refreshHint(); hooks.status?.(); });
      } else if (cur && g.orig) {
        cur.rotate = g.orig.rotate;
      }
      markInspector(); refreshHint(); renderNow();
    } else if (g.type === 'resizeArrow') {
      const ar = itemById(g.arrowId);
      if (ar) runOps([{ op: 'upsert', items: [cloneItem(ar)] }], 'arrow reshape').then(() => markInspector());
      renderNow();
    } else if (g.type === 'marquee') {
      S.marquee = null;
      hooks.selectionBar(); markInspector(); refreshHint(); renderNow();
    } else if (g.type === 'drawArrow') {
      const d = g.end;
      S.previewArrow = null;
      if (Math.hypot(d.x - g.start.x, d.y - g.start.y) * S.cam.zoom >= 12) {
        createArrowFree(g.start, d).then((item) => {
          if (item) { S.selection = new Set([item.id]); hooks.selectionBar(); markInspector(); }
          refreshHint(); renderNow();
        });
      } else refreshHint();
      renderNow();
    }
  });

  canvas.addEventListener('pointercancel', (ev) => {
    const g = S.gesture; if (!g) return;
    // A cancelled gesture must leave the board exactly as it was before the press.
    if (g.type === 'cropImage' || g.type === 'rotateImage') {
      const cur = itemById(g.itemId);
      if (cur && g.orig) { cur.x = g.orig.x; cur.y = g.orig.y; cur.w = g.orig.w; cur.h = g.orig.h; cur.crop = g.orig.crop; cur.rotate = g.orig.rotate; }
    } else if (g.type === 'move' && g.starts) {
      for (const m of g.movable || []) { const s = g.starts.get(m.id); if (s) { m.x = s.x; m.y = s.y; } }
    } else if (g.type === 'resize' && g.snaps) {
      for (const m of g.movable || []) { const s = g.snaps.get(m.id); if (s) { m.x = s.x; m.y = s.y; m.w = s.w; m.h = s.h; } }
    } else if (g.type === 'resizeArrow' && g.orig) {
      const cur = itemById(g.arrowId);
      if (cur) { cur.x = g.orig.x; cur.y = g.orig.y; cur.x2 = g.orig.x2; cur.y2 = g.orig.y2; }
    } else if (g.type === 'pan' && g.startCam) {
      S.cam.x = g.startCam.x; S.cam.y = g.startCam.y;
    }
    S.gesture = null; S.marquee = null; S.previewArrow = null; S.snapGuides = [];
    refreshHint(); renderNow();
  });

  canvas.addEventListener('dblclick', (ev) => {
    if (S.mode !== 'canvas' || S.modalOpen) return;
    const sp = nowScreen(canvas, ev);
    const wx = sp.x / S.cam.zoom + S.cam.x, wy = sp.y / S.cam.zoom + S.cam.y;
    const hit = hitBaseItem(wx, wy);
    if (!hit) return;
    if (hit.kind === 'image') { /* no inline text */ return; }
    if (hit.kind === 'link' && inLinkHotspot(hit, wx, wy)) return;
    startInlineEdit(hit.id);
  });

  canvas.addEventListener('wheel', (ev) => {
    if (S.mode !== 'canvas' || S.modalOpen) return;
    ev.preventDefault();
    const r = canvas.getBoundingClientRect();
    const sx = ev.clientX - r.left, sy = ev.clientY - r.top;
    if (ev.ctrlKey || ev.metaKey) {
      const fac = Math.exp(-ev.deltaY * 0.0014);
      zoomAt(sx, sy, S.cam.zoom * fac);
    } else {
      const unit = ev.deltaMode === 1 ? 0.6 : 1;
      S.cam.x += (ev.deltaX * unit) / S.cam.zoom;
      S.cam.y += (ev.deltaY * unit) / S.cam.zoom;
      persistCameraSoon();
      hooks.status(); renderNow();
    }
  }, { passive: false });
}

function releaseMaybe(canvas, ev) {
  try { if (canvas.hasPointerCapture?.(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
}

export function zoomAt(sx, sy, nextZoom) {
  const z0 = S.cam.zoom;
  const wx = sx / z0 + S.cam.x, wy = sy / z0 + S.cam.y;
  const z = clamp(nextZoom, 0.08, 3.2);
  S.cam.zoom = z;
  S.cam.x = wx - sx / z;
  S.cam.y = wy - sy / z;
  persistCameraSoon();
  hooks.status(); renderNow();
}
export function zoomByFactor(f) { zoomAt(S.viewport.w / 2, S.viewport.h / 2, S.cam.zoom * f); }
export function zoomReset() {
  const cx = S.viewport.w / 2, cy = S.viewport.h / 2;
  zoomAt(cx, cy, 1);
}
export function fitAll() {
  if (!S.board) return;
  const bases = S.board.items.filter((i) => !isArrow(i));
  const all = [];
  for (const it of S.board.items) {
    if (isArrow(it)) { all.push({ x: arrowBounds(it, itemById).x, y: arrowBounds(it, itemById).y, w: arrowBounds(it, itemById).w, h: arrowBounds(it, itemById).h }); }
    else all.push({ x: it.x, y: it.y, w: it.w, h: it.h });
  }
  if (!all.length) {
    S.cam = { x: 0, y: 0, zoom: 1 }; persistCameraSoon(); hooks.status(); renderNow(); return;
  }
  const b = unionBounds(all);
  const pad = 1.22;
  const zx = (S.viewport.w / Math.max(1, b.w) / pad), zy = (S.viewport.h / Math.max(1, b.h) / pad);
  const z = clamp(Math.min(zx, zy), 0.1, 1.5);
  S.cam.zoom = z;
  S.cam.x = b.cx - S.viewport.w / (2 * z);
  S.cam.y = b.cy - S.viewport.h / (2 * z);
  S.snapGuides = [];
  persistCameraSoon(); hooks.status(); renderNow();
}

export function startInlineEdit(id) {
  const it = itemById(id);
  if (!it) return;
  if (!['text', 'sticky', 'shape', 'link'].includes(it.kind)) return;
  S.editing = { id, field: 'text', draft: it.text || '', initial: it.text || '' };
  S.selection = new Set([id]);
  hooks.selectionBar(); markInspector();
  hooks.openInlineEdit?.(S.editing);
  refreshHint(); renderNow();
}
export async function openLinkItem(id) {
  const it = itemById(id);
  if (!it) return;
  const url = (it.url || '').trim();
  if (!url) { hooks.toast?.('warn', 'NO URL', 'Set a URL in the inspector first'); return; }
  try {
    await apiOpenUrl(url);
    hooks.toast?.('ok', 'LINK OPENED', url.length > 70 ? url.slice(0, 67) + '…' : url);
  } catch (err) { hooks.toast?.('err', 'LINK FAILED', err.message); }
}

// ------------------------------------------------------------------------
// Keyboard control (canvas-global, ignores editable fields except global combos)
// ------------------------------------------------------------------------
export function attachGlobalKeys() {
  window.addEventListener('keydown', (ev) => {
    if (S.modalOpen) return;
    const t = ev.target;
    const editingField = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    const ctrl = ev.ctrlKey || ev.metaKey;
    const key = ev.key;
    if (editingField) {
      // textarea delegates Escape / Ctrl+Enter to its own listeners; only global file/history combos pass through.
      if (ctrl && key.toLowerCase() === 's') { ev.preventDefault(); hooks.command?.(ev.shiftKey ? 'saveAs' : 'save'); return; }
      if (ctrl && key.toLowerCase() === 'w') { ev.preventDefault(); if (S.activeTabId) hooks.command?.('closeTab', { id: S.activeTabId }); return; }
      return;
    }
    if (ev.altKey) return;
    if (ctrl) {
      const lk = key.toLowerCase();
      if (key === 'Tab') { ev.preventDefault(); hooks.command?.('cycleTab', { dir: ev.shiftKey ? -1 : 1 }); return; }
      if (key === 'PageDown') { ev.preventDefault(); hooks.command?.('cycleTab', { dir: 1 }); return; }
      if (key === 'PageUp') { ev.preventDefault(); hooks.command?.('cycleTab', { dir: -1 }); return; }
      if (lk === 's') { ev.preventDefault(); hooks.command?.(ev.shiftKey ? 'saveAs' : 'save'); return; }
      if (lk === 'o') { ev.preventDefault(); hooks.command?.('open'); return; }
      if (lk === 'n') { ev.preventDefault(); hooks.command?.('new'); return; }
      if (lk === 't') { ev.preventDefault(); hooks.command?.('new'); return; }
      if (lk === 'w') { ev.preventDefault(); if (S.activeTabId) hooks.command?.('closeTab', { id: S.activeTabId }); return; }
      if (lk === 'z') { ev.preventDefault(); hooks.command?.(ev.shiftKey ? 'redo' : 'undo'); return; }
      if (lk === 'y') { ev.preventDefault(); hooks.command?.('redo'); return; }
      if (lk === 'd') { ev.preventDefault(); duplicateSelection(); return; }
      if (lk === 'a') { ev.preventDefault(); selectAllItems(); return; }
      if (lk === 'g') { ev.preventDefault(); if (ev.shiftKey) ungroupSelection(); else groupSelection(); return; }
      if (lk === 'e') { ev.preventDefault(); autoCollageSelection(); return; }
      if (lk === '1') { ev.preventDefault(); hooks.command?.('modeCanvas'); return; }
      if (lk === '2') { ev.preventDefault(); hooks.command?.('modeWorkflow'); return; }
      if (lk === 'c') { copySelection(); return; }
      if (lk === 'v') {
        // Let the native `paste` event run — it carries the OS clipboard
        // (images/text) and handles everything. No keydown-side decision,
        // no async read, no permission prompt.
        return;
      }
      return;
    }
    if (key === 'F1') { ev.preventDefault(); hooks.command?.('help'); return; }
    if (S.mode !== 'canvas') return;
    if (key === ' ') { ev.preventDefault(); S.spaceDown = true; canvasCursorGrab(true); return; }
    if (key === 'Escape') {
      if (S.editing) return; // editor handles
      if (S.imgMode) { clearImageMode(); hooks.toast?.('ok', 'IMAGE HANDLES', 'Normal resize handles'); return; }
      if (S.connectPending) { S.connectPending = null; refreshHint(); renderNow(); return; }
      if (S.tool !== 'select') { setTool('select'); return; }
      if (S.selection.size) { S.selection.clear(); hooks.selectionBar(); markInspector(); renderNow(); }
      return;
    }
    if (key === 'Delete' || key === 'Backspace') { ev.preventDefault(); deleteSelection(); return; }
    if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
      if (!S.selection.size) return;
      ev.preventDefault();
      const step = ev.shiftKey ? 16 : 1;
      const dx = key === 'ArrowLeft' ? -step : (key === 'ArrowRight' ? step : 0);
      const dy = key === 'ArrowUp' ? -step : (key === 'ArrowDown' ? step : 0);
      nudgeSelection(dx, dy, 'nudge');
      refreshHint(); renderNow();
      return;
    }
    const kl = key.toLowerCase();
    if (ev.shiftKey && kl === 'c') { ev.preventDefault(); toggleImageMode('crop'); return; }
    if (ev.shiftKey && kl === 'r') { ev.preventDefault(); toggleImageMode('rotate'); return; }
    if (kl === 'v') setTool('select');
    else if (kl === 'h') setTool('pan');
    else if (kl === 's') setTool('sticky');
    else if (kl === 't') setTool('text');
    else if (kl === 'r') setTool('title');
    else if (kl === 'o') setTool('shape');
    else if (kl === 'l') setTool('link');
    else if (kl === 'i') setTool('image');
    else if (kl === 'c') setTool('connect');
    else if (kl === 'a') setTool('arrow');
    else if (kl === 'f') { ev.preventDefault(); fitAll(); }
    else if (key === '+' || key === '=') { ev.preventDefault(); zoomByFactor(1.16); }
    else if (key === '-' || key === '_') { ev.preventDefault(); zoomByFactor(1 / 1.16); }
    else if (key === '0') { ev.preventDefault(); zoomReset(); }
  });
  window.addEventListener('keyup', (ev) => {
    if (ev.key === ' ') { S.spaceDown = false; canvasCursorGrab(false); }
  });
  window.addEventListener('blur', () => { S.spaceDown = false; canvasCursorGrab(false); });
}
function canvasCursorGrab(on) {
  const c = document.getElementById('boardCanvas');
  if (!c) return;
  if (on) c.style.cursor = 'grabbing';
  else if (!S.gesture) c.style.cursor = S.tool === 'pan' ? 'grab' : S.tool === 'arrow' || S.tool === 'connect' ? 'crosshair' : 'default';
}

export function canvasKeySuppressed() {
  const t = document.activeElement;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}
