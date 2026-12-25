// CyberApple Board UI boot + orchestration: SSE bridge, commands, modes, inline editing, drag/drop.
import { S, hooks, applyStateSnapshot, applyServerEvent, applyAssetResponse, issueByKey } from './state.js';
import {
  itemBounds, unionBounds, selectedBaseItems, isArrow, formatBytes, escapeHtml, round2,
} from './geo.js';
import {
  fetchState, fetchInfo, apiSave, apiSaveAs, apiNew, apiUndo, apiRedo, apiOpenDialog, uploadAsset,
  fetchTabs, apiSelectTab, apiCloseTab,
} from './api.js';
import { initRender, resizeCanvas, renderBoard, worldFromScreen, screenFromWorld } from './render.js';
import {
  setBoardTitle, commitItemText, resyncState, upsertPatches, handleImageInputFiles, uploadFilesToBoard,
  createBasicItem, persistCameraSoon, pasteBoardClipboard,
} from './actions.js';
import {
  attachCanvasInteractions, attachGlobalKeys, zoomByFactor, zoomReset, fitAll, toolHint, setCanvasTool,
} from './interactions.js';
import { initInspector, renderInspector } from './inspector.js';
import { renderWorkflow, attachWorkflowInteractions } from './workflow.js';
import { attachSelectionBar, renderSelectionBar } from './selectionbar.js';
import {
  openHelpModal, openMcpModal, openNewIssueModal, openEditIssueModal, openColumnModal, openCropImageModal,
} from './modals.js';
import { toast, confirmModal } from './ui.js';
import { fillIcons } from './icons.js';

const $ = (id) => document.getElementById(id);
const canvas = $('boardCanvas');
const minimap = $('minimap');
const viewport = $('viewport');
const miniWrap = $('minimapWrap');
const inlineEditor = $('inlineEditor');
const titleInput = $('boardTitleInput');
const appEl = $('app');

let renderRaf = 0;
let wfRaf = 0;
let saveBusy = false;
let saveErr = false;
let booted = false;
let events = null;
let inlineCommitPromise = null;

// ---------------------------------------------------------------------------
// Render scheduling
// ---------------------------------------------------------------------------
function scheduleRender() {
  S.renderPending = true;
  if (renderRaf) return;
  renderRaf = requestAnimationFrame((now) => {
    renderRaf = 0;
    S.renderPending = false;
    if (S.mode === 'canvas' && S.board) renderBoard(now);
    syncInlineEditor();
    syncMinimapVisibility();
    if (S.renderPending) scheduleRender();
  });
}

function scheduleWorkflow() {
  if (wfRaf) return;
  wfRaf = requestAnimationFrame(() => {
    wfRaf = 0;
    if (S.board) renderWorkflow();
  });
}

function syncMinimapVisibility() {
  const show = S.board ? S.board.view?.settings?.show_minimap !== false : true;
  if (miniWrap) miniWrap.style.display = show ? '' : 'none';
}

// ---------------------------------------------------------------------------
// Status bar / title / mode hint / palette
// ---------------------------------------------------------------------------
function basename(p) { const m = String(p || '').replace(/\\/g, '/').split('/'); return m[m.length - 1] || String(p || ''); }

function updatePill() {
  const pill = $('mcpPill'); const stEl = $('mcpState');
  if (pill) pill.classList.toggle('offline', !S.online);
  if (stEl) stEl.textContent = S.online ? 'SYNC' : 'OFF';
}

function refreshHint() {
  S.statusHint = S.online ? toolHint() : 'ENGINE OFFLINE · RECONNECTING';
  S.statusKind = S.online ? 'idle' : 'warn';
  const hintEl = $('modeHint');
  if (hintEl && S.board) {
    if (S.mode === 'workflow') {
      hintEl.innerHTML = '';
    } else if (S.editing) {
      hintEl.innerHTML = `EDITING // <b>TEXT</b> <i>·</i> CTRL+ENTER COMMIT <i>·</i> ESC CANCEL`;
    } else {
      const set = S.board.view?.settings || {};
      hintEl.innerHTML = `CANVAS // <b>${escapeHtml(S.tool.toUpperCase())}</b> <i>·</i> ${set.snap ? 'MAGNET ON' : 'MAGNET OFF'} <i>·</i> GRID ${Number(set.grid) || 32} <i>·</i> ${Math.round(S.cam.zoom * 100)}%`;
    }
  }
  hooks.status();
}

function refreshPalette() {
  document.querySelectorAll('#palette .palBtn').forEach((b) => b.classList.toggle('active', b.dataset.tool === S.tool));
}

function refreshTitle() {
  if (!S.board || !titleInput) return;
  if (document.activeElement === titleInput && S.titleDirty) return;
  titleInput.value = S.board.title || 'Untitled Board';
  titleInput.title = S.board.title || '';
}

function tabLabel(tab) {
  const file = tab.file ? basename(tab.file).replace(/\.cboard$/i, '') : '';
  return file || tab.title || 'Untitled Board';
}

function refreshTabs() {
  const list = $('tabList');
  if (!list) return;
  const tabs = Array.isArray(S.tabs) ? S.tabs : [];
  list.innerHTML = tabs.map((t) => {
    const id = escapeHtml(t.id);
    const label = tabLabel(t);
    const active = t.id === S.activeTabId;
    const tip = escapeHtml(t.dirty ? `${t.file || label} — UNSAVED CHANGES` : (t.file || label));
    return `<div class="boardTab${active ? ' active' : ''}${t.dirty ? ' dirty' : ''}" data-tab-id="${id}" title="${tip}">`
      + `<button class="tabPick" type="button" role="tab" aria-selected="${active ? 'true' : 'false'}" data-tab-select="${id}" title="${tip}">`
      + `<span class="tabGlyph" aria-hidden="true"></span><span class="tabName">${escapeHtml(label)}</span>`
      + `<span class="tabDirty" title="Unsaved changes"></span></button>`
      + `<button class="tabClose" type="button" data-tab-close="${id}" title="Close tab" aria-label="Close ${escapeHtml(label)}">×</button></div>`;
  }).join('');
  const act = list.querySelector('.boardTab.active');
  if (act) {
    if (act.offsetLeft < list.scrollLeft) list.scrollLeft = act.offsetLeft;
    else if (act.offsetLeft + act.offsetWidth > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = act.offsetLeft + act.offsetWidth - list.clientWidth;
    }
  }
}

async function pullTabs() {
  try {
    const res = await fetchTabs();
    const ws = res?.workspace;
    if (ws) {
      S.tabs = Array.isArray(ws.tabs) ? ws.tabs : [];
      S.activeTabId = ws.active_id || null;
      refreshTabs();
    }
  } catch { /* SSE or next resync repairs transient tab-strip failures */ }
}

function applyMode() {
  appEl.dataset.mode = S.mode;
  document.querySelectorAll('.modeTab').forEach((t) => {
    const on = t.dataset.mode === S.mode;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  refreshHint();
  renderSelectionBar();
  if (S.mode === 'workflow') scheduleWorkflow();
  else scheduleRender();
  if (!titleInput) return;
}

function updateStatus() {
  const hint = $('statusHint'); const dot = $('statusDot'); const file = $('statusFile');
  const counts = $('statusCounts'); const rev = $('statusRev'); const lat = $('statusLat'); const save = $('statusSave');
  const saveDot = $('saveDot'); const zoomRead = $('zoomRead') || document.querySelector('.zoomRead');
  if (hint) hint.textContent = S.online ? S.statusHint : 'ENGINE OFFLINE // reconnect';
  if (dot) {
    dot.className = 'statusDot';
    if (S.statusKind === 'err' || saveErr) dot.classList.add('err');
    else if (!S.online || S.statusKind === 'warn' || S.statusKind === 'busy' || saveBusy) dot.classList.add('warn');
  }
  if (file) {
    file.textContent = S.file ? basename(S.file) : (S.dirty ? 'UNSAVED BOARD' : 'MEMORY BOARD');
    file.title = S.file || 'No archive path yet — save (Ctrl+S) to write a .cboard file';
  }
  if (counts) {
    const items = S.board ? S.board.items.filter((i) => !isArrow(i)).length : 0;
    const issues = S.board ? S.board.workflow.issues.length : 0;
    counts.textContent = `${items} ITEMS // ${issues} ISSUES`;
  }
  if (rev) rev.textContent = `REV ${S.rev || 0}`;
  if (lat) lat.textContent = S.latencyMs ? `${S.latencyMs.toFixed(1)} ms` : '-- ms';
  if (save) {
    save.textContent = saveBusy ? 'SAVING…' : (saveErr ? 'SAVE ERR' : (S.dirty ? 'UNSAVED' : `SAVED ${formatBytes(S.savedBytes)}`));
    save.style.color = saveErr ? 'var(--red)' : (saveBusy ? 'var(--gold)' : (S.dirty ? 'var(--gold)' : 'var(--lime)'));
  }
  if (saveDot) {
    saveDot.className = 'saveDot';
    if (saveErr) saveDot.classList.add('err'); else if (S.dirty || saveBusy) saveDot.classList.add('dirty');
    saveDot.title = saveErr ? 'last save failed' : (S.dirty ? 'unsaved changes' : 'all changes saved');
  }
  if (zoomRead) zoomRead.textContent = `${Math.round(S.cam.zoom * 100)}%`;
  const mmZoom = $('mmZoom'); if (mmZoom) mmZoom.textContent = `${Math.round(S.cam.zoom * 100)}%`;
  updatePill();
  refreshPalette();
  const hintEl = $('modeHint');
  if (hintEl && S.board && S.mode === 'canvas' && !S.editing) {
    const set = S.board.view?.settings || {};
    hintEl.innerHTML = `CANVAS // <b>${escapeHtml(S.tool.toUpperCase())}</b> <i>·</i> ${set.snap ? 'MAGNET ON' : 'MAGNET OFF'} <i>·</i> GRID ${Number(set.grid) || 32} <i>·</i> ${Math.round(S.cam.zoom * 100)}%`;
  }
}

// ---------------------------------------------------------------------------
// Inline editor overlay
// ---------------------------------------------------------------------------
function syncInlineEditor() {
  const ta = inlineEditor;
  if (!ta) return;
  const ed = S.editing;
  if (!ed || S.mode !== 'canvas') {
    if (!ta.classList.contains('hidden')) ta.classList.add('hidden');
    return;
  }
  const it = ed.id ? (S.board?.items.find((i) => i.id === ed.id) || null) : null;
  if (!it) { ta.classList.add('hidden'); return; }
  ta.classList.remove('hidden');
  const b = itemBounds(it);
  const p = screenFromWorld(b.x, b.y);
  const z = S.cam.zoom;
  let fontFamily = '"Segoe UI", "Inter", sans-serif';
  let fontSize = 13.5 * z, fontWeight = 400, lineHeight = 18.5 * z, letterSpacing = '0px', textTransform = 'none', textAlign = 'left';
  let color = '#c6dbeb', left = p.x, top = p.y, width = Math.max(140, b.w * z), height = Math.max(38, b.h * z);
  let padding = '2px 0 0 0', background = 'rgba(5,9,17,.84)', fontWeightOverride = null;
  let fontClass = 'font-body';
  if (it.kind === 'sticky') {
    fontClass = 'font-sticky';
    left = p.x + 12 * z; top = p.y + 23 * z; width = Math.max(120, (b.w - 24) * z); height = Math.max(38, (b.h - 38) * z);
    fontSize = 13.2 * z; lineHeight = 18.4 * z; color = '#e8f4fc'; padding = '3px 0 0 0';
  } else if (it.kind === 'shape') {
    fontClass = 'font-shape';
    fontFamily = '"Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif'; fontSize = Math.max(9, Math.min(14.5, 12.5)) * z; fontWeight = 700;
    lineHeight = 1.22 * fontSize; textAlign = 'center'; color = '#effaff'; padding = '0'; fontWeightOverride = null;
    left = p.x + 14 * z; top = p.y + 8 * z; width = Math.max(120, (b.w - 28) * z); height = Math.max(32, (b.h - 16) * z);
  } else if (it.kind === 'link') {
    fontClass = 'font-body';
    left = p.x + 13 * z; top = p.y + 22 * z; width = Math.max(120, (b.w - 26) * z); height = Math.max(38, (b.h - 48) * z);
    fontSize = 13.6 * z; fontWeight = 700; lineHeight = 18 * z; color = '#f0ebff'; padding = '0';
  } else if (it.style === 'title') {
    fontClass = 'font-title';
    fontFamily = '"Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif';
    fontSize = Math.max(24, Math.min(32, 32 * (b.w / 560))) * z; fontWeight = 700; lineHeight = 1.06 * fontSize; color = '#e4f9ff';
    left = p.x + 15 * z; top = p.y + 2 * z; width = Math.max(160, (b.w - 19) * z); height = Math.max(44, (b.h - 4) * z); padding = '0';
  } else if (it.style === 'mono') {
    fontClass = 'font-mono';
    fontFamily = '"Cascadia Mono", Consolas, monospace'; fontSize = 11.5 * z; fontWeight = 600; lineHeight = 17 * z;
    letterSpacing = `${0.6 * z}px`; textTransform = 'uppercase'; color = `#${colorNameToHex(it.color)}`;
    left = p.x; top = p.y + 2 * z; width = Math.max(140, b.w * z); height = Math.max(38, b.h * z); padding = '0';
  } else {
    fontClass = 'font-body';
    top = p.y + 2 * z;
  }
  ta.className = `inlineEditor ${fontClass}`;
  ta.style.left = `${left}px`; ta.style.top = `${top}px`;
  ta.style.width = `${Math.max(120, width)}px`; ta.style.height = `${Math.max(34, height)}px`;
  ta.style.fontFamily = fontFamily; ta.style.fontSize = `${fontSize}px`; ta.style.fontWeight = `${fontWeight}`;
  ta.style.lineHeight = `${lineHeight}px`; ta.style.letterSpacing = letterSpacing; ta.style.textTransform = textTransform; ta.style.textAlign = textAlign;
  ta.style.color = color; ta.style.padding = padding; ta.style.background = background;
  ta.style.borderRadius = '2px';
  ta.style.zIndex = '40';
}

function colorNameToHex(name) {
  const map = { cyan: '24e7ff', pink: 'ff3d9a', lime: 'c9ff4a', gold: 'ffd06a', violet: 'b48cff', red: 'ff5667', steel: '93aec6' };
  return map[name] || '24e7ff';
}

function openInlineEditor(editing) {
  const ta = inlineEditor;
  if (!ta || !editing) return;
  const it = S.board?.items.find((i) => i.id === editing.id);
  ta.value = editing.draft || '';
  ta.placeholder = it?.kind === 'sticky' ? 'type note content…' : (it?.kind === 'link' ? 'link title…' : (it?.kind === 'shape' ? 'node label…' : (it?.kind === 'text' && it.style === 'title' ? 'section title…' : 'type text…')));
  syncInlineEditor();
  refreshHint();
  // textarea may contain long newlines: scroll cursor into view
  setTimeout(() => {
    const cur = S.editing;
    if (cur && cur.id === editing.id) {
      try { ta.focus({ preventScroll: true }); ta.select(); ta.scrollTop = 0; } catch { /* ignore */ }
    }
  }, 25);
}

function cancelInlineEditor() {
  if (!S.editing) return;
  S.editing = null;
  if (inlineEditor) inlineEditor.classList.add('hidden');
  refreshHint(); renderSelectionBar(); renderInspector(); scheduleRender();
  try { canvas.focus({ preventScroll: true }); } catch { /* ignore */ }
}

async function commitInlineEditor() {
  const ed = S.editing;
  if (!ed) return;
  S.editing = null;
  if (inlineEditor) inlineEditor.classList.add('hidden');
  refreshHint(); renderSelectionBar(); renderInspector(); scheduleRender();
  const job = commitItemText(ed.id, ed.draft || '').catch((err) => { toast('err', 'EDIT REJECTED', err?.message || String(err)); resyncState(); });
  inlineCommitPromise = job.finally(() => { if (inlineCommitPromise === job) inlineCommitPromise = null; });
  return inlineCommitPromise;
}

// ---------------------------------------------------------------------------
// Commands (toolbar / shortcuts / modals all route through here)
// ---------------------------------------------------------------------------
async function doSave(saveAs = false) {
  if (!S.board || saveBusy) return;
  if (S.editing) await commitInlineEditor();
  if (inlineCommitPromise) { try { await inlineCommitPromise; } catch { /* ignore */ } }
  saveBusy = true; saveErr = false; refreshHint(); hooks.status();
  try {
    const res = saveAs ? await apiSaveAs() : await apiSave();
    if (!res || res.cancelled || res.saved === false) {
      saveBusy = false; refreshHint(); hooks.status();
      return;
    }
    const info = res.info || null;
    if (info) {
      S.file = info.path || S.file;
      S.rev = Math.max(S.rev, Number(info.rev) || 0);
      if (Number.isFinite(info.saved_at_ms)) S.savedAt = info.saved_at_ms;
      if (Number.isFinite(info.saved_bytes)) S.savedBytes = info.saved_bytes;
      if (typeof info.dirty === 'boolean') S.dirty = info.dirty;
      saveErr = false;
      await pullTabs();
      toast('ok', saveAs ? 'SAVED AS .CBOARD' : 'ARCHIVE SAVED', `${formatBytes(S.savedBytes)} // ${basename(S.file)}`);
    }
  } catch (err) {
    saveErr = true;
    toast('err', 'SAVE FAILED', err?.message || String(err));
  } finally {
    saveBusy = false; refreshHint(); hooks.status(); refreshTitle();
  }
}

function clearTransientUi() {
  S.selection.clear();
  S.selectedIssue = null;
  S.connectPending = null;
  S.hover = null; S.hoverHandle = null; S.hoverLink = false;
  S.marquee = null; S.previewArrow = null; S.snapGuides = [];
  S.editing = null; S.titleDirty = false;
  S.wfQuery = ''; const wfSearch = $('wfSearch'); if (wfSearch) wfSearch.value = '';
  if (inlineEditor) inlineEditor.classList.add('hidden');
  uiResetQueue();
}
function uiResetQueue() {
  renderSelectionBar(); renderInspector(); hooks.workflow(); refreshTitle(); refreshHint();
}

async function afterBoardSwap(message, sub) {
  clearTransientUi();
  await resyncState();
  clearTransientUi();
  refreshTitle(); scheduleRender(); scheduleWorkflow();
  toast('ok', message, sub);
}

async function newBoard() {
  try {
    const res = await apiNew({ title: 'Untitled Board' });
    await afterBoardSwap('NEW TAB', res?.path ? basename(res.path) : 'blank workspace // memory');
  } catch (err) {
    toast('err', 'NEW TAB FAILED', err?.message || String(err));
    resyncState();
  }
}

async function openBoard() {
  if (S.editing) await commitInlineEditor();
  if (inlineCommitPromise) { try { await inlineCommitPromise; } catch { /* ignore */ } }
  try {
    const res = await apiOpenDialog();
    if (!res || res.cancelled || res.opened === false) return;
    await afterBoardSwap('BOARD OPENED', `${basename(res.path || S.file || '')} // REV ${res.rev || ''}`);
  } catch (err) {
    toast('err', 'OPEN FAILED', err?.message || String(err));
    resyncState();
  }
}

async function selectBoardTab(id) {
  if (!id || id === S.activeTabId) return;
  if (S.editing) await commitInlineEditor();
  if (inlineCommitPromise) { try { await inlineCommitPromise; } catch { /* ignore */ } }
  try {
    const res = await apiSelectTab(id);
    await afterBoardSwap('TAB ACTIVATED', `${basename(res?.path || '') || 'memory board'} // REV ${res?.rev || ''}`);
  } catch (err) {
    toast('err', 'TAB SWITCH FAILED', err?.message || String(err));
    resyncState();
  }
}

async function closeBoardTab(id) {
  if (!id) return;
  const wasActive = id === S.activeTabId;
  if (wasActive) {
    if (S.editing) await commitInlineEditor();
    if (inlineCommitPromise) { try { await inlineCommitPromise; } catch { /* ignore */ } }
    await pullTabs();
  }
  const tab = (S.tabs || []).find((t) => t.id === id);
  if (!tab) { await pullTabs(); return; }
  let force = false;
  if (tab.dirty) {
    const ok = await confirmModal({
      title: 'UNSAVED TAB', subtitle: tabLabel(tab), iconName: 'close', danger: true,
      body: `<div class="confirmBody">The <b>${escapeHtml(tabLabel(tab))}</b> tab still has unsaved changes.<br><span class="dangerText">Closing it discards those changes.</span></div>`,
      confirmLabel: 'DISCARD & CLOSE',
    });
    if (!ok) return;
    force = true;
  }
  try {
    const res = await apiCloseTab(id, force);
    if (wasActive) {
      await afterBoardSwap('TAB CLOSED', res?.path ? basename(res.path) : 'blank workspace // memory');
    } else {
      await pullTabs();
      toast('ok', 'TAB CLOSED', tabLabel(tab));
    }
  } catch (err) {
    toast('err', 'CLOSE FAILED', err?.message || String(err));
    await resyncState();
  }
}

async function doUndo() {
  if (S.editing) await commitInlineEditor();
  try {
    S.statusKind = 'busy'; S.statusHint = 'UNDO // rewinding…'; hooks.status();
    const ev = await apiUndo();
    if (ev && ev.type) applyServerEvent(ev); else await resyncState();
    S.statusKind = 'idle'; refreshHint();
    syncInlineEditor();
  } catch (err) {
    S.statusKind = 'warn'; S.statusHint = 'UNDO // nothing to rewind'; hooks.status();
    if (!/nothing/i.test(String(err?.message || ''))) toast('warn', 'UNDO UNAVAILABLE', err?.message || String(err));
  }
}

async function doRedo() {
  if (S.editing) await commitInlineEditor();
  try {
    S.statusKind = 'busy'; S.statusHint = 'REDO // fast-forward…'; hooks.status();
    const ev = await apiRedo();
    if (ev && ev.type) applyServerEvent(ev); else await resyncState();
    S.statusKind = 'idle'; refreshHint();
    syncInlineEditor();
  } catch (err) {
    S.statusKind = 'warn'; S.statusHint = 'REDO // nothing forward'; hooks.status();
    if (!/nothing/i.test(String(err?.message || ''))) toast('warn', 'REDO UNAVAILABLE', err?.message || String(err));
  }
}

function setMode(mode) {
  if (mode !== 'canvas' && mode !== 'workflow') return;
  if (S.mode === mode) { applyMode(); return; }
  if (S.editing) commitInlineEditor();
  S.mode = mode;
  if (mode === 'workflow') {
    S.connectPending = null; S.previewArrow = null; S.hover = null; S.hoverHandle = null; S.hoverLink = false;
    if (inlineEditor) inlineEditor.classList.add('hidden');
  }
  applyMode();
  renderInspector();
}

function centerOnSelection() {
  const base = selectedBaseItems(S.board.items, S.selection);
  const all = base.length ? base : S.board.items.filter((i) => S.selection.has(i.id));
  if (!all.length) return;
  const b = unionBounds(all);
  if (!b) return;
  S.cam.x = b.cx - S.viewport.w / (2 * S.cam.zoom);
  S.cam.y = b.cy - S.viewport.h / (2 * S.cam.zoom);
  S.cam.x = round2(S.cam.x); S.cam.y = round2(S.cam.y);
  scheduleRender();
  persistCameraSoon();
}

async function replaceImageWithFile(itemId, file) {
  if (!file) { toast('err', 'REPLACE FAILED', 'no file supplied'); return; }
  const ok = /^image\/(png|jpeg|webp|gif|bmp)$/i.test(file.type || '') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || '');
  if (!ok) { toast('err', 'REPLACE FAILED', 'choose PNG / JPG / WEBP / GIF / BMP'); return; }
  try {
    toast('info', 'READING IMAGE', file.name || 'clipboard image');
    const buf = await file.arrayBuffer();
    const resp = await uploadAsset(new Uint8Array(buf), file.name || 'replacement.png');
    applyAssetResponse(resp);
    await upsertPatches([{ id: itemId, patch: { asset: resp.meta.id } }], 'replace image');
    toast('ok', 'IMAGE REPLACED', `${resp.meta.width}×${resp.meta.height} · ${formatBytes(resp.meta.bytes)}`);
    scheduleRender();
  } catch (err) { toast('err', 'REPLACE FAILED', err?.message || String(err)); }
}

const commands = {
  async save() { await doSave(false); },
  async saveAs() { await doSave(true); },
  async open() { await openBoard(); },
  async new() { await newBoard(); },
  async selectTab(ctx = {}) { await selectBoardTab(ctx.id); },
  async closeTab(ctx = {}) { await closeBoardTab(ctx.id); },
  async cycleTab(ctx = {}) {
    const tabs = Array.isArray(S.tabs) ? S.tabs : [];
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.id === S.activeTabId);
    const step = ctx.dir === -1 ? -1 : 1;
    const next = tabs[(i < 0 ? (step < 0 ? tabs.length - 1 : 0) : (i + step + tabs.length) % tabs.length)];
    if (next) await selectBoardTab(next.id);
  },
  async undo() { await doUndo(); },
  async redo() { await doRedo(); },
  modeCanvas() { setMode('canvas'); },
  modeWorkflow() { setMode('workflow'); },
  mcp() { openMcpModal(); },
  help() { openHelpModal(); },
  newIssue(ctx = {}) {
    setMode('workflow');
    openNewIssueModal({
      status: ctx.status || (S.selectedIssue ? issueByKey(S.selectedIssue)?.status : undefined),
      autoTitle: !!ctx.autoTitle,
    });
  },
  editIssue(ctx = {}) { openEditIssueModal({ key: ctx.key || S.selectedIssue }); },
  editColumn(ctx = {}) { openColumnModal({ id: ctx.id }); },
  addColumn(ctx = {}) { openColumnModal(ctx); },
  selectItems(ids = []) {
    setMode('canvas');
    S.selection = new Set(ids.filter((id) => S.board?.items.some((i) => i.id === id)));
    renderSelectionBar(); renderInspector(); scheduleRender();
    centerOnSelection();
    try { canvas.focus({ preventScroll: true }); } catch { /* ignore */ }
  },
};

async function command(name, ctx) {
  const fn = commands[name];
  if (!fn) return;
  return fn(ctx);
}

function onGlobalClick(ev) {
  const closeEl = ev.target.closest?.('[data-tab-close]');
  if (closeEl) { command('closeTab', { id: closeEl.dataset.tabClose }); return; }
  const pickEl = ev.target.closest?.('[data-tab-select]');
  if (pickEl) { command('selectTab', { id: pickEl.dataset.tabSelect }); return; }
  const actEl = ev.target.closest?.('[data-act]');
  if (actEl) {
    const act = actEl.dataset.act;
    const map = {
      new: 'new', open: 'open', save: 'save', saveAs: 'saveAs', undo: 'undo', redo: 'redo',
      mcp: 'mcp', help: 'help', addColumn: 'addColumn', newIssue: 'newIssue',
    };
    if (map[act]) { command(map[act]); return; }
    if (act === 'zoomOut') { zoomByFactor(1 / 1.16); refreshHint(); return; }
    if (act === 'zoomIn') { zoomByFactor(1.16); refreshHint(); return; }
    if (act === 'zoomReset') { zoomReset(); refreshHint(); return; }
    if (act === 'fitAll') { fitAll(); refreshHint(); return; }
    if (act === 'toggleInspector') {
      appEl.classList.toggle('insp-off');
      S.inspectorOpen = !appEl.classList.contains('insp-off');
      setTimeout(() => { resizeCanvas(); scheduleRender(); }, 180);
      return;
    }
    return;
  }
  const modeEl = ev.target.closest?.('button[data-mode]');
  if (modeEl) { setMode(modeEl.dataset.mode); return; }
  const toolEl = ev.target.closest?.('#palette [data-tool]');
  if (toolEl) { setCanvasTool(toolEl.dataset.tool); return; }
}

// ---------------------------------------------------------------------------
// SSE bridge + boot
// ---------------------------------------------------------------------------
function updateConnection() {
  updatePill();
  if (!S.online) S.statusKind = 'warn';
  hooks.status();
}

function connectEvents() {
  if (events) { try { events.close(); } catch { /* ignore */ } }
  events = new EventSource('/api/events');
  events.onopen = () => {
    const wasOffline = !S.online;
    S.online = true;
    if (wasOffline) { S.statusHint = 'LINK RESTORED'; S.statusKind = 'ok'; resyncState(); }
    updateConnection();
  };
  events.onmessage = (ev) => {
    if (!ev.data || ev.data === 'ka') return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (!msg || !msg.type) return;
    S.online = true;
    applyServerEvent(msg);
    updateConnection();
  };
  events.onerror = () => {
    S.online = false;
    S.statusKind = 'warn';
    updateConnection();
  };
}

async function boot() {
  try {
    const [info, data] = await Promise.all([fetchInfo().catch(() => null), fetchState()]);
    if (info) S.apiInfo = info;
    S.latencyMs = data._latencyMs || S.latencyMs || 0;
    S.online = true;
    applyStateSnapshot(data);
    if (!booted) {
      booted = true;
      refreshTitle(); applyMode(); refreshHint();
      connectEvents();
      try { canvas.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
    scheduleRender(); scheduleWorkflow();
  } catch (err) {
    S.online = false;
    S.statusHint = 'ENGINE OFFLINE // reconnect'; S.statusKind = 'warn';
    updateConnection();
    if (!booted) setTimeout(boot, 1000);
  }
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------
function wireStaticUi() {
  fillIcons(document);
  document.addEventListener('click', onGlobalClick);
  window.addEventListener('resize', () => { resizeCanvas(); scheduleRender(); scheduleWorkflow(); });
  if (typeof ResizeObserver !== 'undefined' && viewport) {
    const ro = new ResizeObserver(() => { resizeCanvas(); scheduleRender(); });
    ro.observe(viewport);
  }
  // Hide inline editor if inspector visibility toggled? no; just keep data.
  if (titleInput) {
    titleInput.addEventListener('input', () => { S.titleDirty = true; });
    titleInput.addEventListener('change', async () => {
      const v = titleInput.value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 100);
      if (!v) { toast('warn', 'TITLE REQUIRED', 'board title cannot be empty'); titleInput.value = S.board?.title || ''; S.titleDirty = false; return; }
      S.titleDirty = false;
      await setBoardTitle(v);
      await resyncState().catch(() => {});
      await pullTabs();
      refreshTitle();
      scheduleRender();
    });
    titleInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); titleInput.blur(); }
      else if (ev.key === 'Escape') {
        ev.preventDefault(); S.titleDirty = false; titleInput.value = S.board?.title || ''; titleInput.blur();
      }
    });
  }

  // Inline editor events (bound once)
  if (inlineEditor) {
    inlineEditor.addEventListener('input', () => {
      if (!S.editing) return;
      S.editing.draft = inlineEditor.value;
    });
    inlineEditor.addEventListener('keydown', (ev) => {
      if (!S.editing) return;
      const it = S.editing.id ? S.board?.items.find((i) => i.id === S.editing.id) : null;
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelInlineEditor(); return; }
      if (ev.key === 'Tab' || (ev.key === 'Enter' && ev.ctrlKey)) { ev.preventDefault(); ev.stopPropagation(); commitInlineEditor(); return; }
      if (ev.key === 'Enter' && it && (it.kind === 'shape' || it.kind === 'link' || (it.kind === 'text' && it.style === 'title'))) {
        ev.preventDefault(); ev.stopPropagation(); commitInlineEditor(); return;
      }
      ev.stopPropagation();
    });
    inlineEditor.addEventListener('blur', () => {
      setTimeout(() => {
        const ta = inlineEditor;
        if (S.editing && ta && document.activeElement !== ta) commitInlineEditor();
      }, 0);
    });
  }

  // File chooser for image tool / replace
  const imageInput = $('imageFileInput');
  if (imageInput) {
    imageInput.addEventListener('change', async () => {
      const files = Array.from(imageInput.files || []);
      imageInput.value = '';
      if (!files.length) { return; }
      if (S.pendingReplaceId) {
        const id = S.pendingReplaceId; S.pendingReplaceId = null;
        await replaceImageWithFile(id, files[0]);
      } else {
        await handleImageInputFiles(files);
      }
    });
  }

  // Minimap click to recenter camera
  if (minimap) {
    minimap.addEventListener('pointerdown', (ev) => {
      if (S.mode !== 'canvas' || !S.miniTransform) return;
      const r = minimap.getBoundingClientRect();
      const mt = S.miniTransform;
      const mx = (ev.clientX - r.left) * (mt.mw / Math.max(1, r.width));
      const my = (ev.clientY - r.top) * (mt.mh / Math.max(1, r.height));
      const wx = mt.bx0 + (mx - mt.ox) / mt.sc;
      const wy = mt.by0 + (my - mt.oy) / mt.sc;
      S.cam.x = wx - S.viewport.w / (2 * S.cam.zoom);
      S.cam.y = wy - S.viewport.h / (2 * S.cam.zoom);
      refreshHint(); scheduleRender(); persistCameraSoon();
    });
  }

  // Paste: the native `paste` event carries the OS clipboard in
  // `ev.clipboardData` — no async read, no permission prompt, no separate
  // board clipboard. Images, text, and CyberApple Board payloads all come
  // from the one OS clipboard.
  window.addEventListener('paste', async (ev) => {
    if (S.modalOpen || S.mode !== 'canvas' || !S.board) return;
    const t = document.activeElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const cd = ev.clipboardData;
    if (!cd) return;
    const items = Array.from(cd.items || []);
    const imgItems = items.filter((it) => it.kind === 'file' && /^image\//i.test(it.type || ''));
    if (imgItems.length) {
      ev.preventDefault();
      const files = imgItems.map((it) => it.getAsFile()).filter(Boolean);
      const p = S.pointerWorld || { x: 0, y: 0 };
      const made = await uploadFilesToBoard(files, p.x, p.y);
      if (made.length) {
        S.selection = new Set(made.map((m) => m.id)); renderSelectionBar(); renderInspector(); scheduleRender();
      }
      return;
    }
    const txt = (cd.getData('text/plain') || '').slice(0, 100000);
    if (txt && txt.trim()) {
      // CyberApple Board payload from a Ctrl+C copy — paste it as items.
      if (txt.startsWith('{"app":"CyberAppleBoard"')) {
        try {
          const payload = JSON.parse(txt);
          if (payload && payload.app === 'CyberAppleBoard' && Array.isArray(payload.items) && payload.items.length) {
            ev.preventDefault();
            await pasteBoardClipboard(null, payload.items);
            return;
          }
        } catch { /* not a board payload — fall through to plain text */ }
      }
      ev.preventDefault();
      const p = S.pointerWorld || { x: 0, y: 0 };
      const item = await createBasicItem('text', p.x, p.y, { text: txt });
      if (item) {
        S.selection = new Set([item.id]); renderSelectionBar(); renderInspector(); scheduleRender();
        toast('ok', 'TEXT PASTED', `${txt.length} characters placed from clipboard`);
      }
      return;
    }
  });

  // File drag & drop onto canvas -> embed images
  let dragDepth = 0;
  const hasFiles = (ev) => {
    const dt = ev.dataTransfer;
    if (!dt) return false;
    if (dt.types) { try { return Array.from(dt.types).includes('Files'); } catch { /* ignore */ } }
    return false;
  };
  const showHint = (on) => {
    const h = $('dropHint'); if (!h) return;
    h.style.display = on && S.mode === 'canvas' && !S.modalOpen ? 'flex' : 'none';
  };
  if (viewport) {
    viewport.addEventListener('dragenter', (ev) => {
      if (S.mode !== 'canvas' || !hasFiles(ev)) return;
      ev.preventDefault(); dragDepth++; showHint(true);
    });
    viewport.addEventListener('dragover', (ev) => {
      if (S.mode !== 'canvas' || !hasFiles(ev)) return;
      ev.preventDefault(); if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy'; showHint(true);
    });
    viewport.addEventListener('dragleave', (ev) => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) showHint(false);
    });
    viewport.addEventListener('drop', async (ev) => {
      if (S.mode !== 'canvas') return;
      const files = Array.from(ev.dataTransfer?.files || []);
      if (!files.length) return;
      ev.preventDefault(); ev.stopPropagation(); dragDepth = 0; showHint(false);
      const images = files.filter((f) => /^image\/(png|jpeg|webp|gif|bmp)$/i.test(f.type || '') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || ''));
      if (!images.length) { toast('warn', 'FILES IGNORED', 'only PNG / JPG / WEBP / GIF / BMP can be embedded'); return; }
      const r = canvas.getBoundingClientRect();
      const sp = { x: ev.clientX - r.left, y: ev.clientY - r.top };
      const wp = worldFromScreen(sp.x, sp.y);
      const made = await uploadFilesToBoard(images, wp.x, wp.y);
      if (made.length) {
        S.selection = new Set(made.map((m) => m.id)); renderSelectionBar(); renderInspector(); scheduleRender();
      }
    });
  }
  window.addEventListener('dragover', (ev) => {
    if (hasFiles(ev) && !S.modalOpen) ev.preventDefault();
  });
  window.addEventListener('drop', (ev) => {
    if (S.modalOpen) return;
    if (ev.defaultPrevented) { setTimeout(() => { dragDepth = 0; showHint(false); }, 0); return; }
    if (ev.dataTransfer && hasFiles(ev)) { ev.preventDefault(); dragDepth = 0; showHint(false); toast('warn', 'DROP ON CANVAS', 'drag images into the board area to embed them'); }
  });
  window.addEventListener('dragend', () => { dragDepth = 0; showHint(false); });
}

// hooks wired once at init
function wireHooks() {
  hooks.render = () => scheduleRender();
  hooks.inspector = () => { if (S.board) renderInspector(); };
  hooks.workflow = () => { if (S.board) scheduleWorkflow(); };
  hooks.status = updateStatus;
  hooks.mode = applyMode;
  hooks.title = refreshTitle;
  hooks.tabs = refreshTabs;
  hooks.toast = toast;
  hooks.command = command;
  hooks.openInlineEdit = openInlineEditor;
  hooks.commitInlineEdit = commitInlineEditor;
  hooks.pickReplacement = (id) => {
    S.pendingReplaceId = id;
    const input = $('imageFileInput');
    if (input) { input.value = ''; input.click(); }
  };
  hooks.cropImage = (id) => { openCropImageModal(id); };
  hooks.focusIssue = (key) => {
    setTimeout(() => {
      const el = document.querySelector(`.wfCard[data-key="${String(key).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`);
      if (el) { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    }, 90);
  };
  hooks.focusSelection = centerOnSelection;
  hooks.setMode = setMode;
  renderInspector(); // ensure initial content
}

function init() {
  if (!canvas) return;
  initRender(canvas, minimap);
  wireHooks();
  initInspector(); // overwrites hooks.inspector with live renderer
  attachSelectionBar();
  attachWorkflowInteractions();
  attachCanvasInteractions(canvas);
  attachGlobalKeys();
  wireStaticUi();
  window.__cboardResync = () => resyncState();
  // initial tick + boot
  applyMode();
  scheduleRender();
  boot();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
