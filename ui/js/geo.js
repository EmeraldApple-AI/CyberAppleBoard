// Geometry, routing, text wrapping and small shared helpers for the CyberApple board UI.
export const PALETTE = ['cyan', 'pink', 'lime', 'gold', 'violet', 'red', 'steel'];
export const SIDES = ['top', 'right', 'bottom', 'left'];
export const ROUTES = ['auto', 'elbow', 'straight'];
export const PRIORITIES = ['critical', 'high', 'medium', 'low', 'none'];
export const ISSUE_KINDS = ['task', 'story', 'bug', 'epic'];

export const COLORS = {
  cyan: { hex: '#24e7ff', rgb: '36,231,255' },
  pink: { hex: '#ff3d9a', rgb: '255,61,154' },
  lime: { hex: '#c9ff4a', rgb: '201,255,74' },
  gold: { hex: '#ffd06a', rgb: '255,208,106' },
  violet: { hex: '#b48cff', rgb: '180,140,255' },
  red: { hex: '#ff5667', rgb: '255,86,103' },
  steel: { hex: '#93aec6', rgb: '147,174,198' },
};
export const PRIORITY_COLORS = {
  critical: COLORS.red,
  high: COLORS.pink,
  medium: COLORS.gold,
  low: COLORS.cyan,
  none: COLORS.steel,
};

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
export function round2(v) { return Math.round((Number(v) || 0) * 100) / 100; }
export function numOr(v, fallback = 0) {
  const n = typeof v === 'number' ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}
export function rgb(name, alpha = 1) {
  const c = COLORS[name] || COLORS.cyan;
  return `rgba(${c.rgb},${alpha})`;
}
export function hex(name) { return (COLORS[name] || COLORS.cyan).hex; }
export function newId(prefix = 'it') {
  const rnd = (crypto && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')
    : Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2, 12);
  return `${prefix}_${rnd.slice(0, 24)}`;
}
export function shortId(id) { return (id || '').slice(-8); }
export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(2)} GB`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${v} B`;
}
export function formatAge(ms) {
  const now = Date.now();
  const d = Math.max(0, now - (Number(ms) || 0));
  if (d < 60_000) return 'JUST NOW';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}M AGO`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}H AGO`;
  return `${Math.floor(d / 86_400_000)}D AGO`;
}

export function itemBounds(it) {
  const x = Number(it.x) || 0, y = Number(it.y) || 0;
  const w = Math.max(0, Number(it.w) || 0), h = Math.max(0, Number(it.h) || 0);
  return { x, y, w, h, x1: x + w, y1: y + h };
}
export function isArrow(it) { return !!it && it.kind === 'arrow'; }
export function isConnected(it) { return isArrow(it) && !!it.from && !!it.to; }
export function isFreeArrow(it) { return isArrow(it) && !it.from && !it.to; }
export function nonArrow(items) { return items.filter((it) => !isArrow(it)); }
export function centerOf(b) { return { x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 }; }
export function pointInBounds(b, wx, wy, pad = 0) {
  return wx >= b.x - pad && wx <= b.x + b.w + pad && wy >= b.y - pad && wy <= b.y + b.h + pad;
}
export function boundsIntersect(a, b) {
  return !(a.x1 < b.x || b.x1 < a.x || a.y1 < b.y || b.y1 < a.y);
}
export function unionBounds(items) {
  if (!items.length) return null;
  let x = Infinity, y = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    const b = itemBounds(it);
    if (b.x < x) x = b.x;
    if (b.y < y) y = b.y;
    if (b.x1 > x1) x1 = b.x1;
    if (b.y1 > y1) y1 = b.y1;
  }
  return { x, y, x1, y1, w: x1 - x, h: y1 - y, cx: (x + x1) / 2, cy: (y + y1) / 2 };
}

/** All base items belonging to the same selection unit (group expansion). */
export function selectedBaseItems(items, selectedIds) {
  const sel = selectedIds instanceof Set ? selectedIds : new Set(selectedIds);
  const out = [];
  const seen = new Set();
  for (const it of items) {
    if (isArrow(it)) continue;
    if (!sel.has(it.id)) continue;
    if (it.group) {
      for (const g of items) {
        if (!isArrow(g) && g.group === it.group && !seen.has(g.id)) {
          seen.add(g.id); out.push(g);
        }
      }
    } else if (!seen.has(it.id)) {
      seen.add(it.id); out.push(it);
    }
  }
  return out;
}

/** The one ungrouped image in the canvas selection, or null. Image-mode handles act on it. */
export function singleSelectedImage(items, selection) {
  const base = selectedBaseItems(items, selection);
  if (base.length === 1 && base[0].kind === 'image' && !base[0].group) return base[0];
  return null;
}

/** The resizable frame for a selection: shown when 1 item OR all selected items form one group. */
export function selectionFrame(items, selectedIds) {
  const base = selectedBaseItems(items, selectedIds);
  if (!base.length) return null;
  const groups = new Set(base.map((it) => it.group || ''));
  const singleUngrouped = base.length === 1 && !base[0].group;
  const oneGroup = base.length > 0 && groups.size === 1 && !groups.has('');
  if (!singleUngrouped && !oneGroup) return null;
  return unionBounds(base);
}

// --- Connector routing ---------------------------------------------------
export function sideNormal(side) {
  switch (side) {
    case 'top': return { x: 0, y: -1 };
    case 'right': return { x: 1, y: 0 };
    case 'bottom': return { x: 0, y: 1 };
    default: return { x: -1, y: 0 };
  }
}
export function anchorPoint(it, side) {
  const b = itemBounds(it);
  switch (side) {
    case 'top': return { x: b.x + b.w / 2, y: b.y };
    case 'right': return { x: b.x + b.w, y: b.y + b.h / 2 };
    case 'bottom': return { x: b.x + b.w / 2, y: b.y + b.h };
    case 'left': return { x: b.x, y: b.y + b.h / 2 };
    default: return centerOf(b);
  }
}
export function autoSides(fromIt, toIt) {
  const a = centerOf(itemBounds(fromIt));
  const b = centerOf(itemBounds(toIt));
  const dx = b.x - a.x, dy = b.y - a.y;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return { from: 'right', to: 'left' };
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { from: 'right', to: 'left' } : { from: 'left', to: 'right' };
  }
  return dy >= 0 ? { from: 'bottom', to: 'top' } : { from: 'top', to: 'bottom' };
}
export function resolvedSides(arrow, fromIt, toIt) {
  const auto = autoSides(fromIt, toIt);
  const fs = SIDES.includes(arrow.from_side) ? arrow.from_side : auto.from;
  const ts = SIDES.includes(arrow.to_side) ? arrow.to_side : auto.to;
  return { from: fs, to: ts };
}

function dedupePts(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) out.push(p);
  }
  return out;
}

function elbowRoute(s, ns, e, nt) {
  const stub = 22;
  const s1 = { x: s.x + ns.x * stub, y: s.y + ns.y * stub };
  const e1 = { x: e.x + nt.x * stub, y: e.y + nt.y * stub };
  const pts = [s, s1];
  if (ns.x !== 0 && nt.x !== 0) {
    let xm;
    if (ns.x === nt.x) {
      xm = ns.x > 0 ? Math.max(s1.x, e1.x) + stub + 8 : Math.min(s1.x, e1.x) - stub - 8;
    } else {
      const ahead = (e1.x - s1.x) * ns.x;
      xm = ahead > 1 ? (s1.x + e1.x) / 2 : s1.x + ns.x * (stub + Math.abs(e1.x - s1.x) + 8);
    }
    pts.push({ x: xm, y: s1.y }, { x: xm, y: e1.y });
  } else if (ns.y !== 0 && nt.y !== 0) {
    let ym;
    if (ns.y === nt.y) {
      ym = ns.y > 0 ? Math.max(s1.y, e1.y) + stub + 8 : Math.min(s1.y, e1.y) - stub - 8;
    } else {
      const ahead = (e1.y - s1.y) * ns.y;
      ym = ahead > 1 ? (s1.y + e1.y) / 2 : s1.y + ns.y * (stub + Math.abs(e1.y - s1.y) + 8);
    }
    pts.push({ x: s1.x, y: ym }, { x: e1.x, y: ym });
  } else if (ns.x !== 0) {
    // leave horizontally, enter vertically
    const ahead = (e1.x - s1.x) * ns.x;
    const xm = ahead > 1 ? s1.x + (e1.x - s1.x) * 0.5 : s1.x + ns.x * (stub + Math.abs(e1.x - s1.x) + 8);
    pts.push({ x: xm, y: s1.y }, { x: xm, y: e1.y });
  } else {
    // leave vertically, enter horizontally
    const ahead = (e1.y - s1.y) * ns.y;
    const ym = ahead > 1 ? s1.y + (e1.y - s1.y) * 0.5 : s1.y + ns.y * (stub + Math.abs(e1.y - s1.y) + 8);
    pts.push({ x: s1.x, y: ym }, { x: e1.x, y: ym });
  }
  pts.push(e1, e);
  return dedupePts(pts);
}

/** Path points in world coordinates for an arrow. Returns null for dangling connectors. */
export function arrowPoints(arrow, byId) {
  if (isFreeArrow(arrow)) {
    const x = Number(arrow.x) || 0, y = Number(arrow.y) || 0;
    const x2 = Number.isFinite(arrow.x2) ? arrow.x2 : x + 120;
    const y2 = Number.isFinite(arrow.y2) ? arrow.y2 : y;
    return [{ x, y }, { x: x2, y: y2 }];
  }
  const get = typeof byId === 'function' ? byId : (id) => byId.get(id);
  const a = get(arrow.from), b = get(arrow.to);
  if (!a || !b) return null;
  if (arrow.route === 'straight') {
    const sides = resolvedSides(arrow, a, b);
    return dedupePts([anchorPoint(a, sides.from), anchorPoint(b, sides.to)]);
  }
  const sides = resolvedSides(arrow, a, b);
  const s = anchorPoint(a, sides.from);
  const e = anchorPoint(b, sides.to);
  return elbowRoute(s, sideNormal(sides.from), e, sideNormal(sides.to));
}

export function arrowBounds(arrow, byId) {
  const pts = arrowPoints(arrow, byId);
  if (!pts || pts.length < 2) {
    const x = Number(arrow.x) || 0, y = Number(arrow.y) || 0;
    return { x: x - 10, y: y - 10, w: 20, h: 20, x1: x + 10, y1: y + 10 };
  }
  let x = Infinity, y = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of pts) {
    if (p.x < x) x = p.x; if (p.y < y) y = p.y;
    if (p.x > x2) x2 = p.x; if (p.y > y2) y2 = p.y;
  }
  return { x, y, w: x2 - x, h: y2 - y, x1: x2, y1: y2 };
}

export function distPointSeg(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const l2 = vx * vx + vy * vy;
  if (l2 < 1e-9) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * vx + (py - ay) * vy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}
export function distToPath(pts, px, py) {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const d = distPointSeg(px, py, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y);
    if (d < best) best = d;
  }
  return best;
}

// --- Text wrap -----------------------------------------------------------
/** Greedy word wrap with hard breaks for unbroken tokens (URLs, hashes, filenames). */
export function wrapParagraphs(ctx, text, maxWidth) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = [];
  const maxW = Math.max(16, maxWidth);
  for (const para of raw.split('\n')) {
    if (para.trim() === '') { lines.push(''); continue; }
    const words = para.split(/[ \t]+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxW) { line = test; continue; }
      if (line) { lines.push(line); line = ''; }
      if (ctx.measureText(word).width > maxW) {
        let chunk = '';
        for (const ch of word) {
          if (chunk && ctx.measureText(chunk + ch).width > maxW) {
            lines.push(chunk); chunk = ch;
          } else chunk += ch;
        }
        line = chunk;
      } else line = word;
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [''];
}
export function measureTextBox(ctx, text, maxWidth, font, lineHeightPx) {
  ctx.font = font;
  const lines = wrapParagraphs(ctx, text, maxWidth);
  return { lines, height: lines.length * lineHeightPx };
}
export function truncateText(ctx, text, maxWidth) {
  let s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (ctx.measureText(s).width <= maxWidth) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(s.slice(0, mid) + '…').width <= maxWidth) lo = mid; else hi = mid - 1;
  }
  return s.slice(0, lo).trimEnd() + '…';
}
export function measureWrappedLinesPlain(text, maxWidth, font, lineHeightPx) {
  // Offscreen canvas for layout estimates when renderer canvas isn't available.
  const c = measureWrappedLinesPlain._c || (measureWrappedLinesPlain._c = document.createElement('canvas'));
  const ctx = c.getContext('2d');
  ctx.font = font;
  const lines = wrapParagraphs(ctx, text, maxWidth);
  return { lines, height: lines.length * lineHeightPx };
}

export function cleanText(v) { return String(v ?? '').replace(/\r\n?/g, '\n').slice(0, 100000); }
export function clampTitle(v) { return String(v ?? '').trim().slice(0, 100); }
export function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
export function parseList(raw) {
  return String(raw ?? '').split(/[,;]+|\n/).map((s) => s.trim()).filter(Boolean).slice(0, 32);
}
