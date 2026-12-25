// Canvas renderer: infinite cyberpunk grid, all item kinds, selection chrome, minimap.
import { S, hooks, itemById, assetMeta, ensureAssetImage } from './state.js';
import {
  COLORS, hex, rgb, itemBounds, unionBounds, arrowPoints, arrowBounds, isArrow, isFreeArrow,
  wrapParagraphs, truncateText, shortId,
} from './geo.js';
import { selectionFrame, selectedBaseItems, nonArrow, singleSelectedImage } from './geo.js';

export function worldFromScreen(sx, sy) {
  return { x: sx / S.cam.zoom + S.cam.x, y: sy / S.cam.zoom + S.cam.y };
}
export function screenFromWorld(wx, wy) {
  return { x: (wx - S.cam.x) * S.cam.zoom, y: (wy - S.cam.y) * S.cam.zoom };
}
export function visibleWorldRect(pad = 0) {
  const z = S.cam.zoom;
  return { x: S.cam.x - pad, y: S.cam.y - pad, x1: S.cam.x + S.viewport.w / z + pad, y1: S.cam.y + S.viewport.h / z + pad };
}

export function handlePoints(f) {
  return [
    { name: 'nw', x: f.x, y: f.y, cursor: 'nwse-resize' },
    { name: 'n', x: f.x + f.w / 2, y: f.y, cursor: 'ns-resize' },
    { name: 'ne', x: f.x1, y: f.y, cursor: 'nesw-resize' },
    { name: 'e', x: f.x1, y: f.y + f.h / 2, cursor: 'ew-resize' },
    { name: 'se', x: f.x1, y: f.y1, cursor: 'nwse-resize' },
    { name: 's', x: f.x + f.w / 2, y: f.y1, cursor: 'ns-resize' },
    { name: 'sw', x: f.x, y: f.y1, cursor: 'nesw-resize' },
    { name: 'w', x: f.x, y: f.y + f.h / 2, cursor: 'ew-resize' },
  ];
}

// --- Image transform / effect geometry -----------------------------------
export function normalizeAngle(deg) { return (((Number(deg) || 0) % 360) + 360) % 360; }

function fxNum(v, fallback) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }

/** Native crop window of an image item, clamped to the asset bounds. */
export function cropWindow(it, iw, ih) {
  let sx = 0, sy = 0, sw = iw, sh = ih;
  if (it.crop) {
    const nums = String(it.crop).split(',').map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite)) {
      sx = Math.max(0, Math.min(iw - 1, nums[0]));
      sy = Math.max(0, Math.min(ih - 1, nums[1]));
      sw = Math.max(1, Math.min(iw - sx, nums[2]));
      sh = Math.max(1, Math.min(ih - sy, nums[3]));
    }
  }
  return { sx, sy, sw, sh };
}

/**
 * Draw geometry for an image item: crop window, rotation, rendered bounding box
 * and the contain/cover scale (world units per native pixel). The renderer
 * fits the rotated bounding box into the item frame so rotated pictures never
 * spill over the frame.
 */
export function imageGeometry(it) {
  const meta = it ? assetMeta(it.asset) : null;
  if (!it || !meta || !(meta.width > 0) || !(meta.height > 0)) return null;
  const b = itemBounds(it);
  const win = cropWindow(it, meta.width, meta.height);
  const deg = normalizeAngle(it.rotate);
  const th = (deg * Math.PI) / 180;
  const cs = Math.abs(Math.cos(th)), sn = Math.abs(Math.sin(th));
  const rw = win.sw * cs + win.sh * sn;
  const rh = win.sw * sn + win.sh * cs;
  const cover = (it.fit || 'contain') === 'cover';
  const sc = cover ? Math.max(b.w / rw, b.h / rh) : Math.min(b.w / rw, b.h / rh);
  const dw = win.sw * sc, dh = win.sh * sc;
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  return { b, iw: meta.width, ih: meta.height, ...win, deg, th, cs, sn, rw, rh, cover, sc, dw, dh, cx, cy };
}

function orientedRectPoints(g) {
  const ux = Math.cos(g.th), uy = Math.sin(g.th);
  const vx = -Math.sin(g.th), vy = Math.cos(g.th);
  const hw = g.dw / 2, hh = g.dh / 2;
  const pt = (lx, ly) => ({ x: g.cx + ux * lx + vx * ly, y: g.cy + uy * lx + vy * ly });
  return {
    nw: pt(-hw, -hh), n: pt(0, -hh), ne: pt(hw, -hh), e: pt(hw, 0),
    se: pt(hw, hh), s: pt(0, hh), sw: pt(-hw, hh), w: pt(-hw, 0),
  };
}

/** Eight trim handles on the visible picture rect (PowerPoint-style crop). */
export function cropHandlePoints(it) {
  const g = imageGeometry(it);
  if (!g) return [];
  if (g.deg < 1e-6) {
    // contain: content rect inside the frame; cover: clipped picture fills the frame
    const v = g.cover
      ? { x: g.b.x, y: g.b.y, w: g.b.w, h: g.b.h, x1: g.b.x1, y1: g.b.y1 }
      : { x: g.cx - g.dw / 2, y: g.cy - g.dh / 2, w: g.dw, h: g.dh, x1: g.cx + g.dw / 2, y1: g.cy + g.dh / 2 };
    return handlePoints(v).map((hp) => ({ ...hp, kind: 'crop' }));
  }
  const P = orientedRectPoints(g);
  const cursors = { nw: 'nwse-resize', n: 'ns-resize', ne: 'nesw-resize', e: 'ew-resize', se: 'nwse-resize', s: 'ns-resize', sw: 'nesw-resize', w: 'ew-resize' };
  return Object.entries(P).map(([name, p]) => ({ name, x: p.x, y: p.y, cursor: cursors[name] || 'pointer', kind: 'crop' }));
}

/** Rotate-mode handles: four corner grips + a PowerPoint-style stalk knob. */
export function rotateHandlePoints(it) {
  const b = itemBounds(it);
  const cx = b.x + b.w / 2;
  const off = 30 / (S.cam.zoom || 1);
  return [
    { name: 'rnw', x: b.x, y: b.y, cursor: 'grab', r: 9.5, kind: 'rotate' },
    { name: 'rne', x: b.x1, y: b.y, cursor: 'grab', r: 9.5, kind: 'rotate' },
    { name: 'rse', x: b.x1, y: b.y1, cursor: 'grab', r: 9.5, kind: 'rotate' },
    { name: 'rsw', x: b.x, y: b.y1, cursor: 'grab', r: 9.5, kind: 'rotate' },
    { name: 'rotate', x: cx, y: b.y - off, cursor: 'grab', r: 12, kind: 'rotate' },
  ];
}

/** CSS filter string for brightness / contrast / saturation / hue. */
export function imageFilter(it) {
  const parts = [];
  const bri = fxNum(it.brightness, 100), con = fxNum(it.contrast, 100);
  const sat = fxNum(it.saturation, 100), hue = fxNum(it.hue, 0);
  if (Math.abs(bri - 100) > 1e-6) parts.push(`brightness(${(Math.max(0, bri) / 100).toFixed(3)})`);
  if (Math.abs(con - 100) > 1e-6) parts.push(`contrast(${(Math.max(0, con) / 100).toFixed(3)})`);
  if (Math.abs(sat - 100) > 1e-6) parts.push(`saturate(${(Math.max(0, sat) / 100).toFixed(3)})`);
  if (Math.abs(hue) > 1e-6) parts.push(`hue-rotate(${hue.toFixed(2)}deg)`);
  return parts.join(' ');
}

function drawVignette(ctx, b, it) {
  const strength = Math.max(0, Math.min(100, fxNum(it.vignette, 0)));
  if (!(strength > 0)) return;
  const radiusFrac = Math.max(0.05, Math.min(1, fxNum(it.vignette_radius, 50) / 100));
  const outer = 1.5;
  const inner = Math.max(0.02, Math.min(outer - 0.05, radiusFrac * outer));
  ctx.save();
  ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
  ctx.scale(b.w / 2, b.h / 2);
  const g = ctx.createRadialGradient(0, 0, inner, 0, 0, outer);
  g.addColorStop(0, 'rgba(2,5,11,0)');
  g.addColorStop(1, `rgba(2,5,11,${(strength / 100 * 0.85).toFixed(3)})`);
  ctx.fillStyle = g;
  ctx.fillRect(-1.2, -1.2, 2.4, 2.4);
  ctx.restore();
}

let canvasEl = null, ctx2d = null, miniEl = null, miniCtx = null, minimapDpr = 1;

export function initRender(canvas, minimap) {
  canvasEl = canvas; miniEl = minimap;
  ctx2d = canvas.getContext('2d', { alpha: false, desynchronized: true });
  miniCtx = minimap.getContext('2d');
  resizeCanvas();
}

export function resizeCanvas() {
  if (!canvasEl) return;
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  S.viewport.dpr = dpr;
  const parent = canvasEl.parentElement;
  const w = Math.max(32, parent.clientWidth), h = Math.max(32, parent.clientHeight);
  S.viewport.w = w; S.viewport.h = h;
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (canvasEl.width !== pw || canvasEl.height !== ph) { canvasEl.width = pw; canvasEl.height = ph; }
  minimapDpr = Math.min(2, window.devicePixelRatio || 1);
  if (miniEl) {
    const mw = 182, mh = 108;
    if (miniEl.width !== Math.round(mw * minimapDpr)) miniEl.width = Math.round(mw * minimapDpr);
    if (miniEl.height !== Math.round(mh * minimapDpr)) miniEl.height = Math.round(mh * minimapDpr);
  }
  hooks.status();
  S.renderPending = true;
}

function cutPath(ctx, x, y, w, h, c = 10) {
  const cc = Math.min(c, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + cc, y);
  ctx.lineTo(x + w - cc, y);
  ctx.lineTo(x + w, y + cc);
  ctx.lineTo(x + w, y + h - cc);
  ctx.lineTo(x + w - cc, y + h);
  ctx.lineTo(x + cc, y + h);
  ctx.lineTo(x, y + h - cc);
  ctx.lineTo(x, y + cc);
  ctx.closePath();
}
function roundPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
function diamondPath(ctx, x, y, w, h, inset = 0) {
  const cx = x + w / 2, cy = y + h / 2;
  ctx.beginPath();
  ctx.moveTo(cx, y + inset);
  ctx.lineTo(x + w - inset, cy);
  ctx.lineTo(cx, y + h - inset);
  ctx.lineTo(x + inset, cy);
  ctx.closePath();
}
function shapePath(ctx, shape, x, y, w, h) {
  const c = Math.min(11, w * 0.08, h * 0.08);
  if (shape === 'rect') { ctx.beginPath(); ctx.rect(x, y, w, h); }
  else if (shape === 'pill') roundPath(ctx, x, y, w, h, h / 2);
  else if (shape === 'diamond') diamondPath(ctx, x, y, w, h, 1);
  else if (shape === 'box') roundPath(ctx, x, y, w, h, 4);
  else cutPath(ctx, x, y, w, h, c);
}

function drawTinyLabel(ctx, text, x, y, color, alpha = 0.75) {
  ctx.save();
  ctx.font = '600 8px "Cascadia Mono", Consolas, monospace';
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawTextBlock(ctx, text, x, y, maxW, font, lineH, fill, maxLines = Infinity) {
  ctx.font = font;
  ctx.fillStyle = fill;
  let lines = wrapParagraphs(ctx, text, maxW);
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = truncateText(ctx, `${lines[maxLines - 1]} …`, maxW);
  }
  for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], x, y + i * lineH);
  return lines.length * lineH;
}

// --- Individual item draws ------------------------------------------------
function drawBackground(ctx, w, h) {
  const z = S.cam.zoom, cam = S.cam;
  ctx.fillStyle = '#04070e';
  ctx.fillRect(0, 0, w, h);

  // atmosphere glows: cyan on the left horizon, magenta high right
  let g = ctx.createRadialGradient(w * 0.14, h * 0.12, 0, w * 0.14, h * 0.12, w * 0.62);
  g.addColorStop(0, 'rgba(36,231,255,0.075)'); g.addColorStop(0.55, 'rgba(36,231,255,0.018)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  g = ctx.createRadialGradient(w * 0.92, h * 0.9, 0, w * 0.92, h * 0.9, w * 0.55);
  g.addColorStop(0, 'rgba(255,61,154,0.06)'); g.addColorStop(0.6, 'rgba(180,140,255,0.015)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);

  const settings = S.board?.view?.settings || { background: 'dots', grid: 32, snap: true };
  const mode = settings.background || 'dots';
  const grid = Math.max(4, Number(settings.grid) || 32);
  const spacing = grid * z;
  if (mode === 'plain' || spacing < 6) return;
  const x0 = cam.x, y0 = cam.y;
  const x1 = cam.x + w / z, y1 = cam.y + h / z;
  const ix0 = Math.floor(x0 / grid) - 1, ix1 = Math.ceil(x1 / grid) + 1;
  const iy0 = Math.floor(y0 / grid) - 1, iy1 = Math.ceil(y1 / grid) + 1;

  if (mode === 'grid' || mode === 'circuit') {
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(120,205,235,0.085)';
    ctx.beginPath();
    for (let ix = ix0; ix <= ix1; ix++) {
      const sx = Math.round((ix * grid - cam.x) * z) + 0.5;
      ctx.moveTo(sx, 0); ctx.lineTo(sx, h);
    }
    for (let iy = iy0; iy <= iy1; iy++) {
      const sy = Math.round((iy * grid - cam.y) * z) + 0.5;
      ctx.moveTo(0, sy); ctx.lineTo(w, sy);
    }
    ctx.stroke();
    ctx.restore();
  }
  if (mode === 'dots') {
    ctx.save();
    const r = Math.max(0.7, Math.min(1.5, 1.15 * Math.min(1.4, z)));
    ctx.fillStyle = 'rgba(120,205,235,0.20)';
    ctx.beginPath();
    for (let ix = ix0; ix <= ix1; ix++) for (let iy = iy0; iy <= iy1; iy++) {
      const sx = (ix * grid - cam.x) * z, sy = (iy * grid - cam.y) * z;
      if (sx < -2 || sx > w + 2 || sy < -2 || sy > h + 2) continue;
      ctx.moveTo(sx + r, sy); ctx.arc(sx, sy, r, 0, Math.PI * 2);
    }
    ctx.fill();
    // sparse accent pixels (mint/magenta) for the cyberpunk texture
    ctx.fillStyle = 'rgba(36,231,255,0.24)';
    const step = 4;
    for (let ix = Math.floor(ix0 / step) * step; ix <= ix1; ix += step) for (let iy = Math.floor(iy0 / step) * step; iy <= iy1; iy += step) {
      const sx = (ix * grid - cam.x) * z, sy = (iy * grid - cam.y) * z;
      ctx.fillRect(sx - r * 2, sy - r * 2, r * 4, r * 4);
    }
    ctx.restore();
  }
  if (mode === 'circuit') {
    ctx.save();
    const cell = grid * z;
    // occasional data-bus accent nodes at intersections: deterministic hash
    for (let ix = ix0; ix <= ix1; ix++) {
      if (ix % 3 !== 0) continue;
      for (let iy = iy0; iy <= iy1; iy++) {
        if (iy % 3 !== 0) continue;
        const hash = ((ix + 17) * 73856093 ^ (iy + 31) * 19349663) >>> 0;
        const sx = (ix * grid - cam.x) * z, sy = (iy * grid - cam.y) * z;
        const magenta = hash % 7 === 0, bright = hash % 5 === 0;
        ctx.fillStyle = magenta ? 'rgba(255,61,154,0.42)' : 'rgba(36,231,255,0.32)';
        const s = bright ? 2.4 : 1.5;
        ctx.beginPath();
        ctx.moveTo(sx, sy - s); ctx.lineTo(sx + s, sy); ctx.lineTo(sx, sy + s); ctx.lineTo(sx - s, sy); ctx.closePath();
        ctx.fill();
        if (bright && grid * z > 24) {
          ctx.strokeStyle = magenta ? 'rgba(255,61,154,0.24)' : 'rgba(36,231,255,0.2)';
          ctx.beginPath();
          ctx.moveTo(sx - cell * 3, sy); ctx.lineTo(sx - s, sy);
          ctx.moveTo(sx + s, sy); ctx.lineTo(sx + cell * 3, sy);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }
}

function drawTextItem(ctx, it, skipText) {
  const b = itemBounds(it), col = hex(it.color);
  if (it.style === 'title') {
    ctx.save();
    // vertical accent notch
    ctx.fillStyle = col;
    ctx.fillRect(b.x, b.y + 3, 3, Math.max(8, b.h - 12));
    const indent = 15;
    const font = `700 ${Math.max(24, Math.min(32, 32 * (b.w / 560)))}px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif`;
    if (!skipText) {
      ctx.save();
      ctx.textBaseline = 'alphabetic';
      ctx.shadowColor = rgb(it.color, 0.33);
      ctx.shadowBlur = 12;
      const lines = drawTextBlock(ctx, it.text || 'SECTION TITLE', b.x + indent, b.y + b.h / 2 + 10, b.w - indent - 4, font, 35, '#e4f9ff', 3);
      ctx.restore();
      ctx.fillStyle = rgb(it.color, 0.65);
      ctx.fillRect(b.x + indent, b.y + b.h - 2, Math.max(40, Math.min(b.w - indent, 190)), 2);
    }
    ctx.restore();
    return;
  }
  if (it.style === 'mono') {
    if (!skipText) {
      ctx.save();
      ctx.font = '600 11.5px "Cascadia Mono", Consolas, monospace';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.92;
      ctx.letterSpacing = '0.6px';
      // draw wrapped mono lines with tracking
      const lines = wrapParagraphs(ctx, (it.text || '').toUpperCase(), b.w);
      for (let i = 0; i < lines.length && i < 5; i++) ctx.fillText(lines[i], b.x, b.y + 13 + i * 17);
      ctx.restore();
    }
    return;
  }
  if (!skipText) {
    ctx.save();
    ctx.font = '400 13.5px "Segoe UI", "Inter", sans-serif';
    ctx.textBaseline = 'alphabetic';
    const lines = wrapParagraphs(ctx, it.text || '', b.w);
    const maxLines = Math.max(1, Math.floor(b.h / 18.5));
    ctx.fillStyle = '#c6dbeb';
    for (let i = 0; i < lines.length && i < maxLines; i++) ctx.fillText(lines[i], b.x, b.y + 14 + i * 18.5);
    ctx.restore();
  }
}

function drawSticky(ctx, it, skipText) {
  const b = itemBounds(it), col = hex(it.color);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#0a1222';
  cutPath(ctx, b.x, b.y, b.w, b.h, Math.min(12, b.w * 0.06, b.h * 0.06));
  ctx.fill();
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  // tint wash
  const grad = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
  grad.addColorStop(0, rgb(it.color, 0.16)); grad.addColorStop(0.35, rgb(it.color, 0.055)); grad.addColorStop(1, 'rgba(4,8,16,0)');
  ctx.fillStyle = grad; cutPath(ctx, b.x, b.y, b.w, b.h, Math.min(12, b.w * 0.06, b.h * 0.06)); ctx.fill();
  // header strip
  ctx.fillStyle = 'rgba(5,9,17,0.55)';
  ctx.fillRect(b.x + 2, b.y + 1, b.w - 4, 19);
  ctx.strokeStyle = rgb(it.color, 0.7); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(b.x + 10, b.y + 20.5); ctx.lineTo(b.x + b.w - 10, b.y + 20.5); ctx.stroke();
  // border
  ctx.strokeStyle = rgb(it.color, 0.68); ctx.lineWidth = 1.35;
  cutPath(ctx, b.x, b.y, b.w, b.h, Math.min(12, b.w * 0.06, b.h * 0.06)); ctx.stroke();
  // corner notch color + label
  ctx.fillStyle = col; ctx.fillRect(b.x + 9, b.y + 6, 3, 6);
  drawTinyLabel(ctx, 'NOTE', b.x + b.w - 11 - ctx.measureText('NOTE').width, b.y + 13.5, rgb(it.color, 0.78), 0.92);
  // bottom accent ticks
  ctx.strokeStyle = rgb(it.color, 0.45); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(b.x + b.w - 32, b.y + b.h - 9.5); ctx.lineTo(b.x + b.w - 10, b.y + b.h - 9.5); ctx.moveTo(b.x + b.w - 22, b.y + b.h - 13.5); ctx.lineTo(b.x + b.w - 10, b.y + b.h - 13.5); ctx.stroke();
  if (!skipText) {
    ctx.save();
    cutPath(ctx, b.x + 1, b.y + 21, b.w - 2, b.h - 22, 10); ctx.clip();
    ctx.font = '400 13.2px "Segoe UI", "Inter", sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#e8f4fc';
    const pad = 12;
    const avail = Math.max(20, b.w - pad * 2);
    const lines = wrapParagraphs(ctx, it.text || '', avail);
    const lineH = 18.4;
    const maxLines = Math.max(1, Math.floor((b.h - 34) / lineH));
    for (let i = 0; i < lines.length && i < maxLines; i++) ctx.fillText(lines[i], b.x + pad, b.y + 38 + i * lineH);
    ctx.restore();
  }
  ctx.restore();
}

function fitShapeText(ctx, text, ix, iy, iw, ih, opts = {}) {
  if (!text) return;
  const minSize = opts.minSize || 8.5;
  const maxSize = opts.maxSize || 14.5;
  let size = maxSize, lines = [], lineH = 0;
  for (; size >= minSize; size -= 0.75) {
    ctx.font = `700 ${size}px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif`;
    lines = wrapParagraphs(ctx, text, iw);
    lineH = size * 1.22;
    if (lines.length * lineH <= ih) break;
  }
  ctx.save();
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = opts.fill || '#f0faff';
  ctx.letterSpacing = '0.45px';
  const total = lines.length * lineH;
  const top = iy + (ih - total) / 2 + size * 0.84;
  for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], ix + iw / 2, top + i * lineH);
  ctx.restore();
}

function drawShape(ctx, it, skipText) {
  const b = itemBounds(it), col = hex(it.color);
  const sh = it.shape || 'rounded';
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.48)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 6;
  shapePath(ctx, sh, b.x, b.y, b.w, b.h);
  ctx.fillStyle = '#091426'; ctx.fill();
  ctx.shadowColor = rgb(it.color, 0.35); ctx.shadowBlur = 14; ctx.shadowOffsetY = 0;
  const wash = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
  wash.addColorStop(0, rgb(it.color, 0.18)); wash.addColorStop(0.5, rgb(it.color, 0.07)); wash.addColorStop(1, rgb(it.color, 0.02));
  shapePath(ctx, sh, b.x, b.y, b.w, b.h);
  ctx.fillStyle = wash; ctx.fill();
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
  ctx.strokeStyle = rgb(it.color, 0.92); ctx.lineWidth = sh === 'diamond' ? 1.7 : 1.45;
  shapePath(ctx, sh, b.x, b.y, b.w, b.h); ctx.stroke();
  // double-line inner box for 'box'
  if (sh === 'box') {
    ctx.strokeStyle = rgb(it.color, 0.28); ctx.lineWidth = 1;
    cutPath(ctx, b.x + 5, b.y + 5, b.w - 10, b.h - 10, 7); ctx.stroke();
  }
  // corner brackets
  ctx.strokeStyle = rgb(it.color, 0.8); ctx.lineWidth = 1;
  const k = 7;
  ctx.beginPath();
  ctx.moveTo(b.x + 9, b.y + 0.5); ctx.lineTo(b.x + 2, b.y + 0.5); ctx.lineTo(b.x + 2, b.y + 9);
  ctx.moveTo(b.x + b.w - 9, b.y + 0.5); ctx.lineTo(b.x + b.w - 2, b.y + 0.5); ctx.lineTo(b.x + b.w - 2, b.y + 9);
  ctx.stroke();
  // tiny top-left LED
  ctx.fillStyle = col; ctx.fillRect(b.x + 8, b.y + 6, 4, 2);
  if (!skipText) {
    let ix = b.x + 14, iy = b.y + 8, iw = b.w - 28, ih = b.h - 16;
    if (sh === 'diamond') { ix = b.x + b.w * 0.2; iw = b.w * 0.6; iy = b.y + b.h * 0.22; ih = b.h * 0.56; }
    if (sh === 'pill') { ix = b.x + 18; iw = b.w - 36; }
    fitShapeText(ctx, it.text || '', ix, iy, iw, ih, { maxSize: 14.5, fill: '#effaff' });
  }
  ctx.restore();
}

function drawImagePlaceholder(ctx, b, it, now) {
  ctx.save();
  ctx.strokeStyle = rgb(it.color === 'steel' ? 'steel' : it.color, 0.35);
  ctx.lineWidth = 1;
  const dash = ((now / 70) % 14);
  ctx.setLineDash([8, 6]); ctx.lineDashOffset = -dash;
  cutPath(ctx, b.x + 9, b.y + 9, b.w - 18, b.h - 18, 8); ctx.stroke();
  ctx.setLineDash([]);
  const rec = ensureAssetImage(it.asset);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  ctx.strokeStyle = rgb('cyan', 0.8); ctx.lineWidth = 2.2;
  ctx.beginPath(); ctx.arc(cx, cy - 5, 13, (now / 280) % (Math.PI * 1.7), (now / 280) % (Math.PI * 1.7) + Math.PI * 1.35); ctx.stroke();
  ctx.font = '600 9px "Cascadia Mono", Consolas, monospace'; ctx.textAlign = 'center';
  ctx.fillStyle = rec && rec.status === 'error' ? '#ff8f99' : 'rgba(126,232,250,0.82)';
  const msg = rec && rec.status === 'error' ? 'ASSET BLOB MISSING' : 'LOADING ASSET  ' + shortId(it.asset).toUpperCase();
  if (b.w > 90) ctx.fillText(msg, cx, cy + 24);
  ctx.restore();
}

function drawImage(ctx, it, now) {
  const b = itemBounds(it), col = it.color && it.color !== 'steel' ? it.color : 'steel';
  const rec = ensureAssetImage(it.asset);
  // Polaroid is drawn *before* the image so its white card sits behind it.
  // The card extends `pad` on top/sides and `bottomPad` below the image.
  const polaroid = (it.frame || 'classic') === 'polaroid';
  const pad = polaroid ? Math.max(4, Math.min(12, b.w * 0.04, b.h * 0.04)) : 0;
  const bottomPad = polaroid ? pad * 2.4 : 0;
  if (polaroid) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 6;
    ctx.fillStyle = '#f4f1ea';
    cutPath(ctx, b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad + bottomPad, 4);
    ctx.fill();
    ctx.restore();
  }
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 20; ctx.shadowOffsetY = 9;
  cutPath(ctx, b.x, b.y, b.w, b.h, Math.min(13, b.w * 0.065, b.h * 0.065));
  ctx.fillStyle = '#070d18'; ctx.fill();
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  if (rec && rec.status === 'ready' && rec.img.naturalWidth > 0) {
    const g = imageGeometry(it);
    ctx.save();
    cutPath(ctx, b.x + 1, b.y + 1, b.w - 2, b.h - 2, Math.min(12, b.w * 0.06, b.h * 0.06));
    ctx.clip();
    if (g) {
      // Crop window + rotation + colour filter. The rotated bounding box fits
      // the frame (contain/cover), so the picture never spills outside it.
      const filter = imageFilter(it);
      ctx.save();
      if (filter) ctx.filter = filter;
      ctx.translate(g.cx, g.cy);
      ctx.rotate(g.th);
      ctx.drawImage(rec.img, g.sx, g.sy, g.sw, g.sh, -g.dw / 2, -g.dh / 2, g.dw, g.dh);
      ctx.filter = 'none';
      ctx.restore();
    } else {
      const iw = rec.img.naturalWidth, ih = rec.img.naturalHeight;
      ctx.drawImage(rec.img, 0, 0, iw, ih, b.x, b.y, b.w, b.h);
    }
    // subtle dark bottom gradient for chrome legibility
    const gd = ctx.createLinearGradient(0, b.y + b.h - 30, 0, b.y + b.h);
    gd.addColorStop(0, 'rgba(0,0,0,0)'); gd.addColorStop(1, 'rgba(2,5,11,0.45)');
    ctx.fillStyle = gd; ctx.fillRect(b.x, b.y + b.h - 30, b.w, 30);
    drawVignette(ctx, b, it);
    ctx.restore();
  } else {
    drawImagePlaceholder(ctx, b, it, now);
  }
  // accent border + corner brackets (classic frame is the default)
  const frame = it.frame || 'classic';
  if (frame === 'classic') {
    ctx.strokeStyle = rgb(col, 0.72); ctx.lineWidth = 1.45;
    cutPath(ctx, b.x, b.y, b.w, b.h, Math.min(13, b.w * 0.065, b.h * 0.065)); ctx.stroke();
    ctx.strokeStyle = rgb(col, 0.95); ctx.lineWidth = 1.3;
    const k = 8;
    ctx.beginPath();
    ctx.moveTo(b.x - 3, b.y + k); ctx.lineTo(b.x - 3, b.y - 1); ctx.lineTo(b.x + k - 1, b.y - 1);
    ctx.moveTo(b.x + b.w - k + 1, b.y - 1); ctx.lineTo(b.x + b.w + 3, b.y - 1); ctx.lineTo(b.x + b.w + 3, b.y + k);
    ctx.moveTo(b.x - 3, b.y + b.h - k); ctx.lineTo(b.x - 3, b.y + b.h + 1); ctx.lineTo(b.x + k - 1, b.y + b.h + 1);
    ctx.moveTo(b.x + b.w - k + 1, b.y + b.h + 1); ctx.lineTo(b.x + b.w + 3, b.y + b.h + 1); ctx.lineTo(b.x + b.w + 3, b.y + b.h - k);
    ctx.stroke();
  } else if (frame === 'polaroid') {
    // White card is drawn before the image (above). Only the caption lives
    // in the bottom bar, inside the card.
    if (it.caption) {
      ctx.save();
      ctx.font = '12px "Cascadia Mono", Consolas, monospace';
      ctx.fillStyle = 'rgba(12,16,24,0.85)';
      ctx.textAlign = 'center';
      ctx.fillText(it.caption.slice(0, 64), b.x + b.w / 2, b.y + b.h + pad + bottomPad * 0.55);
      ctx.restore();
    }
  } else if (frame === 'tape') {
    // accent tape bars top + bottom; caption drawn under the frame
    ctx.save();
    ctx.fillStyle = rgb(col, 0.85);
    ctx.fillRect(b.x, b.y - 2, b.w, 4);
    ctx.fillRect(b.x, b.y + b.h - 2, b.w, 4);
    ctx.restore();
    if (it.caption) {
      ctx.save();
      ctx.font = '12px "Cascadia Mono", Consolas, monospace';
      ctx.fillStyle = rgb(col, 0.95);
      ctx.textAlign = 'center';
      ctx.fillText(it.caption.slice(0, 64), b.x + b.w / 2, b.y + b.h + 22);
      ctx.restore();
    }
  } else if (frame === 'corner') {
    // accent corner ticks only
    ctx.strokeStyle = rgb(col, 0.95); ctx.lineWidth = 2;
    const k = Math.max(8, Math.min(28, b.w * 0.12, b.h * 0.12));
    ctx.beginPath();
    ctx.moveTo(b.x, b.y + k); ctx.lineTo(b.x, b.y); ctx.lineTo(b.x + k, b.y);
    ctx.moveTo(b.x + b.w - k, b.y); ctx.lineTo(b.x + b.w, b.y); ctx.lineTo(b.x + b.w, b.y + k);
    ctx.moveTo(b.x + b.w, b.y + b.h - k); ctx.lineTo(b.x + b.w, b.y + b.h); ctx.lineTo(b.x + b.w - k, b.y + b.h);
    ctx.moveTo(b.x + k, b.y + b.h); ctx.lineTo(b.x, b.y + b.h); ctx.lineTo(b.x, b.y + b.h - k);
    ctx.stroke();
  }
  // 'none' draws no frame chrome
  // badge (top-left inside frame) — toggled by Board settings, default on for legacy archives
  const meta = assetMeta(it.asset);
  if (S.board?.view?.settings?.show_image_labels !== false && b.w > 130 && b.h > 72) {
    ctx.save();
    const label = `IMG://${meta ? `${meta.width}×${meta.height}` : 'LOCAL'}`;
    ctx.font = '600 8px "Cascadia Mono", Consolas, monospace';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(4,8,15,0.72)';
    ctx.fillRect(b.x + 8, b.y + 8, tw + 12, 17);
    ctx.strokeStyle = rgb(col, 0.45); ctx.strokeRect(b.x + 8.5, b.y + 8.5, tw + 11, 16);
    ctx.fillStyle = rgb(col, 0.92);
    ctx.fillText(label, b.x + 14, b.y + 20);
    ctx.restore();
  }
  ctx.restore();
}

function drawLink(ctx, it, skipText) {
  const b = itemBounds(it);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 7;
  cutPath(ctx, b.x, b.y, b.w, b.h, Math.min(12, b.w * 0.07, b.h * 0.09)); ctx.fillStyle = '#0b1020'; ctx.fill();
  ctx.shadowColor = rgb('violet', 0.3); ctx.shadowBlur = 14; ctx.shadowOffsetY = 0;
  const g = ctx.createLinearGradient(b.x, b.y, b.x + b.w, b.y + b.h);
  g.addColorStop(0, rgb('violet', 0.2)); g.addColorStop(0.55, rgb(it.color, 0.08)); g.addColorStop(1, 'rgba(8,13,24,0.2)');
  cutPath(ctx, b.x, b.y, b.w, b.h, Math.min(12, b.w * 0.07, b.h * 0.09)); ctx.fillStyle = g; ctx.fill();
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
  ctx.strokeStyle = rgb('violet', 0.82); ctx.lineWidth = 1.45;
  cutPath(ctx, b.x, b.y, b.w, b.h, Math.min(12, b.w * 0.07, b.h * 0.09)); ctx.stroke();
  // top accent strip + LINK tag
  ctx.fillStyle = rgb('violet', 0.75); ctx.fillRect(b.x + 10, b.y + 0.5, 46, 2);
  ctx.save();
  ctx.font = '600 8px "Cascadia Mono", Consolas, monospace'; ctx.fillStyle = rgb('violet', 0.72);
  ctx.fillText('LINK // REF', b.x + 12, b.y + 15);
  // external-open hotspot glyph in the top-right
  ctx.strokeStyle = rgb('violet', 0.85); ctx.lineWidth = 1.25;
  const hx = b.x + b.w - 22, hy = b.y + 9;
  ctx.strokeRect(hx, hy, 12, 12);
  ctx.beginPath(); ctx.moveTo(hx + 5, hy + 7); ctx.lineTo(hx + 9, hy + 3); ctx.moveTo(hx + 9, hy + 6); ctx.lineTo(hx + 9, hy + 3); ctx.lineTo(hx + 6, hy + 3); ctx.stroke();
  ctx.restore();
  // title (2 lines max)
  if (!skipText) {
    ctx.save();
    ctx.font = '700 13.6px "Segoe UI", "Inter", sans-serif'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#f0ebff';
    const lines = wrapParagraphs(ctx, it.text || 'UNTITLED LINK', b.w - 26);
    const maxLines = Math.max(1, Math.min(2, Math.floor((b.h - 63) / 18) + 1));
    for (let i = 0; i < lines.length && i < maxLines; i++) ctx.fillText(lines[i], b.x + 13, b.y + 38 + i * 18);
    ctx.restore();
  }
  // footer URL strip
  ctx.strokeStyle = rgb('violet', 0.25); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(b.x + 9, b.y + b.h - 28.5); ctx.lineTo(b.x + b.w - 9, b.y + b.h - 28.5); ctx.stroke();
  ctx.save();
  ctx.font = '500 9.5px "Cascadia Mono", Consolas, monospace';
  ctx.fillStyle = it.url ? 'rgba(174,150,255,0.86)' : 'rgba(112,140,162,0.7)';
  const shown = truncateText(ctx, it.url || 'NO URL SET', b.w - 24);
  ctx.fillText(shown, b.x + 13, b.y + b.h - 11);
  ctx.restore();
  ctx.restore();
}

export function arrowLabelPosition(pts) {
  let total = 0; const segs = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    segs.push(len); total += len;
  }
  let half = total * 0.5;
  for (let i = 0; i < segs.length; i++) {
    if (half <= segs[i]) {
      const t = segs[i] > 0 ? half / segs[i] : 0;
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t };
    }
    half -= segs[i];
  }
  return pts[pts.length - 1];
}

function drawArrow(ctx, it, pts, active) {
  if (!pts || pts.length < 2) return;
  const col = hex(it.color);
  ctx.save();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const drawStroke = () => {
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  };
  if (active) { ctx.shadowColor = rgb(it.color, 0.65); ctx.shadowBlur = 15; }
  ctx.strokeStyle = rgb(it.color, active ? 0.98 : 0.82);
  ctx.lineWidth = active ? 2.9 : 2.2;
  if (it.dashed) ctx.setLineDash([10, 7]);
  drawStroke();
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;
  // start port
  ctx.fillStyle = '#060b15'; ctx.strokeStyle = col; ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.arc(pts[0].x, pts[0].y, 3.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  // arrowhead from last segment direction
  const e = pts[pts.length - 1]; let p = pts[pts.length - 2];
  for (let i = pts.length - 2; i >= 0; i--) {
    if (Math.hypot(pts[i].x - e.x, pts[i].y - e.y) > 1) { p = pts[i]; break; }
  }
  const ang = Math.atan2(e.y - p.y, e.x - p.x);
  const len = 12.5, wing = 6.2;
  ctx.beginPath();
  ctx.moveTo(e.x, e.y);
  ctx.lineTo(e.x - len * Math.cos(ang) - wing * Math.sin(ang), e.y - len * Math.sin(ang) + wing * Math.cos(ang));
  ctx.lineTo(e.x - len * Math.cos(ang) + wing * Math.sin(ang), e.y - len * Math.sin(ang) - wing * Math.cos(ang));
  ctx.closePath();
  ctx.fillStyle = active ? '#f3feff' : col;
  ctx.shadowColor = rgb(it.color, active ? 0.8 : 0.3); ctx.shadowBlur = active ? 12 : 4;
  ctx.fill();
  ctx.shadowBlur = 0;
  // optional label strip at midpoint
  if (it.text && it.text.trim()) {
    ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
    const txt = truncateText(ctx, it.text.trim().toUpperCase(), 180);
    const tw = ctx.measureText(txt).width + 16;
    const m = arrowLabelPosition(pts);
    const bx = m.x - tw / 2, by = m.y - 11;
    ctx.fillStyle = 'rgba(5,9,17,0.94)';
    cutPath(ctx, bx, by, tw, 22, 6); ctx.fill();
    ctx.strokeStyle = rgb(it.color, 0.55); ctx.lineWidth = 1.1; cutPath(ctx, bx, by, tw, 22, 6); ctx.stroke();
    ctx.fillStyle = rgb(it.color, 0.95); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(txt, m.x, m.y + 0.5);
  }
  ctx.restore();
}

// --- Selection / overlay chrome -------------------------------------------
function drawCropChrome(ctx, it) {
  const pts = cropHandlePoints(it);
  if (!pts.length) return;
  const by = {};
  for (const hp of pts) by[hp.name] = screenFromWorld(hp.x, hp.y);
  ctx.save();
  ctx.strokeStyle = 'rgba(201,255,74,0.9)'; ctx.lineWidth = 1.1; ctx.setLineDash([6, 5]);
  ctx.beginPath(); ctx.moveTo(by.nw.x, by.nw.y);
  ctx.lineTo(by.ne.x, by.ne.y); ctx.lineTo(by.se.x, by.se.y); ctx.lineTo(by.sw.x, by.sw.y);
  ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
  for (const hp of pts) {
    const sp = by[hp.name];
    const active = S.hoverHandle === hp.name;
    ctx.fillStyle = active ? '#c9ff4a' : '#071323';
    ctx.strokeStyle = active ? '#f3ffd0' : 'rgba(201,255,74,0.95)';
    ctx.lineWidth = 1.3;
    const s = active ? 8.5 : 7.5;
    ctx.fillRect(Math.round(sp.x - s / 2), Math.round(sp.y - s / 2), s, s);
    ctx.strokeRect(Math.round(sp.x - s / 2) + 0.5, Math.round(sp.y - s / 2) + 0.5, s - 1, s - 1);
  }
  ctx.restore();
}

function drawRotateChrome(ctx, it) {
  const pts = rotateHandlePoints(it);
  const b = itemBounds(it);
  const stalk = pts.find((q) => q.name === 'rotate');
  const top = screenFromWorld(b.x + b.w / 2, b.y);
  const spStalk = screenFromWorld(stalk.x, stalk.y);
  ctx.save();
  ctx.strokeStyle = 'rgba(201,255,74,0.85)'; ctx.lineWidth = 1.1;
  ctx.beginPath(); ctx.moveTo(top.x, top.y); ctx.lineTo(spStalk.x, spStalk.y); ctx.stroke();
  for (const hp of pts) {
    if (hp.name === 'rotate') continue;
    const sp = screenFromWorld(hp.x, hp.y);
    const active = S.hoverHandle === hp.name;
    ctx.fillStyle = active ? '#c9ff4a' : '#071323';
    ctx.strokeStyle = active ? '#f3ffd0' : 'rgba(201,255,74,0.95)';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(sp.x, sp.y, active ? 5.5 : 4.5, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }
  const active = S.hoverHandle === 'rotate';
  ctx.fillStyle = active ? '#c9ff4a' : '#071323';
  ctx.strokeStyle = active ? '#f3ffd0' : 'rgba(201,255,74,0.95)';
  ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.arc(spStalk.x, spStalk.y, active ? 7 : 5.5, 0, Math.PI * 2);
  ctx.fill(); ctx.stroke();
  ctx.restore();
}

function drawSelectionOverlay(ctx, now) {
  const w = S.viewport.w, h = S.viewport.h;
  ctx.save();
  // snap guides
  for (const g of S.snapGuides || []) {
    ctx.save();
    ctx.strokeStyle = g.axis === 'y' ? 'rgba(255,61,154,0.9)' : 'rgba(36,231,255,0.9)';
    ctx.lineWidth = 1;
    ctx.shadowColor = ctx.strokeStyle; ctx.shadowBlur = 8;
    ctx.beginPath();
    if (g.axis === 'x') {
      const sx = Math.round((g.v - S.cam.x) * S.cam.zoom) + 0.5;
      ctx.moveTo(sx, 0); ctx.lineTo(sx, h);
    } else {
      const sy = Math.round((g.v - S.cam.y) * S.cam.zoom) + 0.5;
      ctx.moveTo(0, sy); ctx.lineTo(w, sy);
    }
    ctx.stroke();
    ctx.restore();
  }
  // external link hotspot on hovered link
  if (S.hoverLink && S.hover && S.mode === 'canvas') {
    const it = itemById(S.hover);
    if (it && it.kind === 'link') {
      const b = itemBounds(it);
      const p = screenFromWorld(b.x1 - 24, b.y + 6);
      ctx.strokeStyle = 'rgba(180,140,255,0.95)'; ctx.lineWidth = 1.2;
      ctx.strokeRect(p.x, p.y, 20 * S.cam.zoom, 20 * S.cam.zoom);
      ctx.fillStyle = 'rgba(180,140,255,0.2)'; ctx.fillRect(p.x, p.y, 20 * S.cam.zoom, 20 * S.cam.zoom);
    }
  }
  // marquee world rect -> screen
  if (S.marquee) {
    const m = S.marquee;
    const a = screenFromWorld(Math.min(m.x0, m.x1), Math.min(m.y0, m.y1));
    const bw = Math.abs(m.x1 - m.x0) * S.cam.zoom, bh = Math.abs(m.y1 - m.y0) * S.cam.zoom;
    ctx.fillStyle = 'rgba(36,231,255,0.08)'; ctx.fillRect(a.x, a.y, bw, bh);
    ctx.strokeStyle = 'rgba(36,231,255,0.85)'; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
    ctx.strokeRect(a.x + 0.5, a.y + 0.5, bw, bh); ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(36,231,255,1)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(a.x, a.y + 9); ctx.lineTo(a.x, a.y); ctx.lineTo(a.x + 9, a.y);
    ctx.stroke();
  }
  if (S.mode === 'canvas' && !S.editing && S.board) {
    const frame = selectionFrame(S.board.items, S.selection);
    const baseSel = selectedBaseItems(S.board.items, S.selection);
    // subtle per-item outlines when multi or group
    if (baseSel.length > 1 || S.selection.size > 1) {
      ctx.strokeStyle = 'rgba(36,231,255,0.55)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      for (const it of baseSel) {
        if (S.selection.has(it.id)) {
          const b = itemBounds(it);
          const p = screenFromWorld(b.x, b.y);
          ctx.strokeRect(Math.round(p.x) + 0.5, Math.round(p.y) + 0.5, Math.round(b.w * S.cam.zoom), Math.round(b.h * S.cam.zoom));
        }
      }
      ctx.setLineDash([]);
    }
    if (frame) {
      const p = screenFromWorld(frame.x, frame.y);
      const bw = frame.w * S.cam.zoom, bh = frame.h * S.cam.zoom;
      const pad = 3;
      ctx.strokeStyle = 'rgba(255,61,154,0.9)'; ctx.lineWidth = 1.1;
      ctx.shadowColor = 'rgba(255,61,154,0.65)'; ctx.shadowBlur = 8;
      ctx.strokeRect(Math.round(p.x - pad) + 0.5, Math.round(p.y - pad) + 0.5, Math.round(bw + pad * 2), Math.round(bh + pad * 2));
      ctx.shadowBlur = 0;
      const imgTarget = S.imgMode ? singleSelectedImage(S.board.items, S.selection) : null;
      const gestureOk = !S.gesture || ['resize', 'cropImage', 'rotateImage'].includes(S.gesture.type);
      if (gestureOk) {
        if (imgTarget && S.imgMode === 'crop') drawCropChrome(ctx, imgTarget);
        else if (imgTarget && S.imgMode === 'rotate') drawRotateChrome(ctx, imgTarget);
        else {
          for (const hp of handlePoints(frame)) {
            const sp = screenFromWorld(hp.x, hp.y);
            const active = S.hoverHandle === hp.name;
            ctx.fillStyle = active ? '#ff3d9a' : '#071323';
            ctx.strokeStyle = active ? '#ffe0f0' : 'rgba(255,61,154,0.95)';
            ctx.lineWidth = 1.2;
            const s = active ? 7.5 : 6.5;
            ctx.fillRect(Math.round(sp.x - s / 2), Math.round(sp.y - s / 2), s, s);
            ctx.strokeRect(Math.round(sp.x - s / 2) + 0.5, Math.round(sp.y - s / 2) + 0.5, s - 1, s - 1);
          }
        }
        // readout while resizing / cropping / rotating
        if (S.gesture && ['resize', 'cropImage', 'rotateImage'].includes(S.gesture.type)) {
          let txt = `${Math.round(frame.w)} × ${Math.round(frame.h)}`;
          let fill = '#9df2ff';
          let up = 14;
          if (S.gesture.type === 'cropImage') {
            const g = imgTarget ? imageGeometry(imgTarget) : null;
            if (g) txt = `CROP ${Math.round(g.sw)} × ${Math.round(g.sh)} px`;
            fill = '#d9ff9e';
          } else if (S.gesture.type === 'rotateImage') {
            txt = `ROT ${Math.round(Number(imgTarget?.rotate) || 0)}°`;
            fill = '#d9ff9e'; up = 46;
          }
          const lx = p.x + bw / 2, ly = p.y - up;
          ctx.font = '600 9px "Cascadia Mono", Consolas, monospace'; ctx.textAlign = 'center';
          const tw = ctx.measureText(txt).width + 14;
          ctx.fillStyle = 'rgba(5,9,17,0.92)'; ctx.fillRect(lx - tw / 2, ly - 10, tw, 16);
          ctx.fillStyle = fill; ctx.fillText(txt, lx, ly + 2);
        }
      }
    }
    // arrows selected: ports + glow endpoints
    for (const it of S.board.items) {
      if (!isArrow(it) || !S.selection.has(it.id)) continue;
      const pts = arrowPoints(it, itemById);
      if (!pts) continue;
      if (isFreeArrow(it)) {
        for (const [i, pt] of [pts[0], pts[pts.length - 1]].entries()) {
          const sp = screenFromWorld(pt.x, pt.y);
          ctx.fillStyle = '#06101e'; ctx.strokeStyle = 'rgba(201,255,74,0.95)'; ctx.lineWidth = 1.3;
          ctx.fillRect(sp.x - 4, sp.y - 4, 8, 8); ctx.strokeRect(sp.x - 4, sp.y - 4, 8, 8);
        }
      } else {
        for (const pt of [pts[0], pts[pts.length - 1]]) {
          const sp = screenFromWorld(pt.x, pt.y);
          ctx.strokeStyle = 'rgba(255,61,154,0.85)'; ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(sp.x, sp.y, 3.2, 0, Math.PI * 2); ctx.stroke();
        }
      }
    }
  }
  // free-arrow drawing preview
  if (S.previewArrow) {
    const pa = screenFromWorld(S.previewArrow.x, S.previewArrow.y);
    const pb = screenFromWorld(S.previewArrow.x2, S.previewArrow.y2);
    ctx.save();
    ctx.strokeStyle = 'rgba(201,255,74,0.88)'; ctx.lineWidth = 1.7; ctx.setLineDash([8, 6]);
    ctx.shadowColor = 'rgba(201,255,74,0.45)'; ctx.shadowBlur = 10;
    ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#c9ff4a'; ctx.beginPath(); ctx.arc(pb.x, pb.y, 4, 0, 7); ctx.fill();
    ctx.restore();
  }
  // connect pending rubber-band
  if (S.connectPending && S.mode === 'canvas') {
    const src = itemById(S.connectPending);
    const ptr = S.pointerWorld;
    if (src) {
      const b = itemBounds(src);
      const centre = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      const sp = screenFromWorld(centre.x, centre.y), tp = screenFromWorld(ptr.x, ptr.y);
      ctx.save();
      ctx.strokeStyle = 'rgba(255,61,154,0.88)'; ctx.lineWidth = 1.7; ctx.setLineDash([7, 5]); ctx.lineDashOffset = -(now / 45) % 12;
      ctx.shadowColor = 'rgba(255,61,154,0.5)'; ctx.shadowBlur = 9;
      ctx.beginPath(); ctx.moveTo(sp.x, sp.y); ctx.lineTo(tp.x, tp.y); ctx.stroke();
      ctx.setLineDash([]); ctx.restore();
      ctx.fillStyle = '#ff3d9a'; ctx.beginPath(); ctx.arc(tp.x, tp.y, 4, 0, 7); ctx.fill();
      // highlight hover target
      const cand = S.hover && itemById(S.hover);
      if (cand && cand.id !== S.connectPending) {
        const cb = itemBounds(cand); const cp = screenFromWorld(cb.x, cb.y);
        ctx.strokeStyle = '#ff3d9a'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]);
        ctx.strokeRect(cp.x - 3, cp.y - 3, cb.w * S.cam.zoom + 6, cb.h * S.cam.zoom + 6); ctx.setLineDash([]);
      }
    }
  }
  // hover outline (only when not selected and not dragging)
  if (S.hover && !S.gesture && !S.connectPending && S.mode === 'canvas' && !S.selection.has(S.hover)) {
    const it = itemById(S.hover);
    if (it && !isArrow(it)) {
      const b = itemBounds(it), p = screenFromWorld(b.x, b.y);
      const col = it.locked ? 'rgba(255,208,106,0.85)' : 'rgba(36,231,255,0.62)';
      ctx.strokeStyle = col; ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(Math.round(p.x) - 2 + 0.5, Math.round(p.y) - 2 + 0.5, Math.round(b.w * S.cam.zoom) + 4, Math.round(b.h * S.cam.zoom) + 4);
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
}

function drawMinimap() {
  if (!miniEl || !miniCtx || !S.board) return;
  const mw = 182, mh = 108;
  const c = miniCtx;
  c.setTransform(minimapDpr, 0, 0, minimapDpr, 0, 0);
  c.clearRect(0, 0, mw, mh);
  c.fillStyle = '#050912'; c.fillRect(0, 0, mw, mh);
  const bases = nonArrow(S.board.items);
  const camView = { x: S.cam.x, y: S.cam.y, x1: S.cam.x + S.viewport.w / S.cam.zoom, y1: S.cam.y + S.viewport.h / S.cam.zoom };
  let bounds = unionBounds(bases);
  if (bounds) {
    const b2 = { x: camView.x, y: camView.y, x1: camView.x1, y1: camView.y1 };
    bounds = unionBounds([
      { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h },
      { x: b2.x, y: b2.y, w: b2.x1 - b2.x, h: b2.y1 - b2.y },
    ]);
  } else {
    bounds = { x: camView.x, y: camView.y, w: camView.x1 - camView.x, h: camView.y1 - camView.y };
  }
  const pad = 8;
  const bw = Math.max(1, bounds.w), bh = Math.max(1, bounds.h);
  const sc = Math.min((mw - pad * 2) / bw, (mh - pad * 2) / bh);
  const ox = pad + (mw - pad * 2 - bounds.w * sc) / 2, oy = pad + (mh - pad * 2 - bounds.h * sc) / 2;
  S.miniTransform = { sc, ox, oy, bx0: bounds.x, by0: bounds.y, mw, mh };
  const mx = (wx) => ox + (wx - bounds.x) * sc, my = (wy) => oy + (wy - bounds.y) * sc;
  // arrow strokes first
  for (const it of S.board.items) {
    if (!isArrow(it)) continue;
    const pts = arrowPoints(it, itemById); if (!pts) continue;
    c.strokeStyle = rgb(it.color, 0.45); c.lineWidth = 0.7;
    c.beginPath(); c.moveTo(mx(pts[0].x), my(pts[0].y));
    for (let i = 1; i < pts.length; i++) c.lineTo(mx(pts[i].x), my(pts[i].y)); c.stroke();
  }
  for (const it of bases) {
    const b = itemBounds(it);
    const rx = mx(b.x), ry = my(b.y), rw = Math.max(1.2, b.w * sc), rh = Math.max(1.2, b.h * sc);
    const col = hex(it.color);
    c.fillStyle = it.kind === 'image' ? 'rgba(93,140,170,0.55)' : rgb(it.color, it.kind === 'sticky' ? 0.32 : 0.22);
    c.fillRect(rx, ry, rw, rh);
    c.strokeStyle = rgb(it.color, 0.85); c.lineWidth = it.kind === 'text' ? 0.5 : 0.7;
    c.strokeRect(rx + 0.3, ry + 0.3, Math.max(0.5, rw - 0.6), Math.max(0.5, rh - 0.6));
    if (S.selection.has(it.id)) { c.fillStyle = 'rgba(255,61,154,0.38)'; c.fillRect(rx, ry, rw, rh); }
  }
  // viewport
  const vx = mx(camView.x), vy = my(camView.y), vw = (camView.x1 - camView.x) * sc, vh = (camView.y1 - camView.y) * sc;
  c.strokeStyle = 'rgba(36,231,255,0.95)'; c.lineWidth = 1.2;
  c.strokeRect(vx + 0.5, vy + 0.5, vw, vh);
}

export function renderBoard(now = performance.now()) {
  if (!ctx2d || !canvasEl || !S.board) return;
  const t0 = performance.now();
  const w = S.viewport.w, h = S.viewport.h, dpr = S.viewport.dpr;
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2d.clearRect(0, 0, w, h);
  drawBackground(ctx2d, w, h);

  // world transform
  ctx2d.save();
  ctx2d.translate(-S.cam.x * S.cam.zoom, -S.cam.y * S.cam.zoom);
  ctx2d.scale(S.cam.zoom, S.cam.zoom);
  const vis = visibleWorldRect(120 / S.cam.zoom);
  const items = S.board.items;
  const editing = S.editing ? S.editing.id : null;

  // compute arrow paths once (used in cull + overlay)
  const arrows = [];
  for (const it of items) {
    if (isArrow(it)) {
      const pts = arrowPoints(it, itemById);
      if (pts) {
        const ab = arrowBounds(it, itemById);
        if (ab.x1 + 30 >= vis.x && ab.x <= vis.x1 + 30 && ab.y1 + 30 >= vis.y && ab.y <= vis.y1 + 30) arrows.push({ it, pts });
      }
    }
  }
  for (const it of items) {
    if (isArrow(it)) continue;
    const b = itemBounds(it);
    const pad = 44 / S.cam.zoom;
    if (b.x1 + pad < vis.x || b.x - pad > vis.x1 || b.y1 + pad < vis.y || b.y - pad > vis.y1) continue;
    // when a locked item is hovered, draw a gold halo hint handled in overlay; here normal draws
    switch (it.kind) {
      case 'text': drawTextItem(ctx2d, it, editing === it.id); break;
      case 'sticky': drawSticky(ctx2d, it, editing === it.id); break;
      case 'shape': drawShape(ctx2d, it, editing === it.id); break;
      case 'image': drawImage(ctx2d, it, now); break;
      case 'link': drawLink(ctx2d, it, editing === it.id); break;
      default: break;
    }
  }
  // arrows on top of nodes
  for (const { it, pts } of arrows) {
    const active = S.selection.has(it.id) || S.hover === it.id;
    drawArrow(ctx2d, it, pts, active);
  }
  ctx2d.restore();

  drawSelectionOverlay(ctx2d, now);
  drawMinimap();

  S.perfMs = performance.now() - t0;
  S.fps = S.fps ? S.fps * 0.9 + 0.1 * (1000 / Math.max(1, now - (S._lastNow || now))) : 60;
  S._lastNow = now;
  // animate loading placeholders while any image is pending
  if (S.board.items.some((it) => it.kind === 'image' && ensureAssetImage(it.asset)?.status === 'loading')) {
    S.renderPending = true;
  }
}

// minimal hooks from state need renderer callbacks; app assigns S.renderPending driven RAF
