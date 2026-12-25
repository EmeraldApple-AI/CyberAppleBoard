// Right-hand inspector: context-sensitive editing for items, multi-selection, board settings and issues.
import { S, hooks, itemById, issueByKey, columnById, assetMeta, renderNow } from './state.js';
import {
  itemBounds, unionBounds, selectedBaseItems, selectionFrame, isArrow, isFreeArrow, isConnected, hex, PALETTE,
  SIDES, PRIORITIES, ISSUE_KINDS, parseList, formatBytes, formatAge, shortId, escapeHtml, round2, numOr,
} from './geo.js';
import {
  upsertPatches, deleteSelection, duplicateSelection, toggleLockSelection, groupSelection, ungroupSelection,
  alignSelection, autoCollageSelection, autoFlowSelection, setSettings, resyncState, runOps, cloneItem,
} from './actions.js';
import { updateIssue, updateIssueStatus, deleteIssue, issueCounts } from './workflow.js';
import { openLinkItem, toggleImageMode } from './interactions.js';
import { copyText, toast } from './ui.js';

let bound = false;

function head(label, badge) {
  return `<div class="inspHead"><span class="slash">//</span><span class="label">${escapeHtml(label)}</span><span class="inspCount">${escapeHtml(badge || '')}</span></div>`;
}
function labelRow(text, right = '') {
  return `<div class="blockLabel"><span>${text}</span>${right ? `<span class="hl">${right}</span>` : ''}</div>`;
}
function fieldWrap(label, control) {
  return `<div class="field"><span class="lbl">${escapeHtml(label)}</span>${control}</div>`;
}
function fxSlider(field, label, value, min, max, step, unit = '') {
  const v = round2(numOr(value, min));
  return `<div class="fxRow"><div class="fxHead"><span>${label}</span><b data-fx-read="${field}">${v}${unit}</b></div>
    <input class="fxRange" type="range" data-fx="${field}" data-fx-unit="${unit}" aria-label="${label}" min="${min}" max="${max}" step="${step}" value="${v}"></div>`;
}
function numInput(pv, value, { step = 1, min = null, max = null, label = '' } = {}) {
  const attrs = [`type="number"`, `data-pv="${pv}"`, `data-field="${pv}"`, `value="${Number.isFinite(Number(value)) ? round2(value) : 0}"`, `step="${step}"`];
  if (min !== null) attrs.push(`min="${min}"`); if (max !== null) attrs.push(`max="${max}"`);
  attrs.push(`title="${escapeHtml(label)}"`, `aria-label="${escapeHtml(label)}"`);
  return `<input class="uiIn" ${attrs.join(' ')}>`;
}
function textInput(pv, value, placeholder = '', { max = null, label = '' } = {}) {
  const attrs = [`type="text"`, `data-pv="${pv}"`, `data-field="${pv}"`, `value="${escapeHtml(value ?? '')}"`, `placeholder="${escapeHtml(placeholder)}"`, `spellcheck="false"`, `autocomplete="off"`];
  if (max != null) attrs.push(`maxlength="${max}"`);
  attrs.push(`title="${escapeHtml(label)}"`, `aria-label="${escapeHtml(label)}"`);
  return `<input class="uiIn" ${attrs.join(' ')}>`;
}
function textArea(pv, value, placeholder = '', { label = '' } = {}) {
  return `<textarea class="uiIn" data-pv="${pv}" data-field="${pv}" placeholder="${escapeHtml(placeholder)}" spellcheck="false" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${escapeHtml(value ?? '')}</textarea>`;
}
function segItem(field, cur, options) {
  return `<div class="segBtns">${options.map((o) => `<button class="segBtn${o.value === cur ? ' active' : ''}${o.pink ? ' pink' : ''}" data-target="item" data-item-set="${field}" data-value="${o.value}" title="${escapeHtml(o.title || o.label)}">${escapeHtml(o.label)}</button>`).join('')}</div>`;
}
function colorsRow(cur) {
  return `<div class="palRow">${PALETTE.map((c) => `<button class="sw${c === cur ? ' active' : ''}" data-color="${c}" data-target="item" data-item-set="color" data-value="${c}" title="${c.toUpperCase()} — ${c === cur ? 'current' : 'apply'}" aria-label="color ${c}"></button>`).join('')}</div>`;
}
function kindOf(it) {
  if (it.kind === 'text') return it.style === 'title' ? 'TITLE' : (it.style === 'mono' ? 'MONO TEXT' : 'BODY TEXT');
  if (it.kind === 'arrow') return isConnected(it) ? 'CONNECTOR' : 'FREE ARROW';
  return String(it.kind || '').toUpperCase();
}
function kindChipClass(it) {
  if (it.kind === 'sticky') return 'gold'; if (it.kind === 'shape') return 'cyan'; if (it.kind === 'image') return 'steel';
  if (it.kind === 'link') return 'violet'; if (it.kind === 'arrow') return 'lime'; return 'cyan';
}
function dt(ms) { if (!ms) return '—'; try { return new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }); } catch { return '—'; } }

function boardPanel() {
  const b = S.board; const settings = b.view.settings || {};
  const base = b.items.filter((i) => !isArrow(i));
  const imgs = base.filter((i) => i.kind === 'image').length;
  const issues = b.workflow.issues; const done = issues.filter((i) => i.status === 'done').length;
  const bytes = b.assets.reduce((a, m) => a + (m.bytes || 0), 0);
  const cols = b.workflow.columns;
  const gridOpts = [8, 16, 24, 32, 48, 64, 96, 128];
  return `
    ${head('BOARD // CONTEXT', `${base.length} ITEMS`)}
    <div class="inspBody">
      <div class="inspBlock">
        ${labelRow('TELEMETRY')}
        <div class="statGrid">
          <div class="statBox"><span class="k">ITEMS</span><span class="v">${base.length}</span><span class="s">${imgs} images · ${base.length - imgs} notes/nodes</span></div>
          <div class="statBox"><span class="k">ARCHIVE ASSETS</span><span class="v pink">${b.assets.length}</span><span class="s">${formatBytes(bytes)} in ${b.assets.length ? 'blobs' : 'empty'}</span></div>
          <div class="statBox"><span class="k">ISSUES DONE</span><span class="v lime">${done}<span style="font-size:9px;color:#708ca2"> / ${issues.length}</span></span><span class="s">${cols.length} workflow column${cols.length === 1 ? '' : 's'}</span></div>
          <div class="statBox"><span class="k">REVISION</span><span class="v">${S.rev}</span><span class="s">${S.dirty ? 'UNSAVED // dirty' : 'clean // on disk'}</span></div>
        </div>
      </div>
      <div class="inspBlock">
        ${labelRow('CANVAS FIELD', '<span>MAGNET + GRID</span>')}
        <div class="stack6">
          <label class="checkRow"><span>MAGNET SNAP</span><input type="checkbox" data-board-check="snap" ${settings.snap ? 'checked' : ''}><span class="${settings.snap ? '' : 'muted'}"></span></label>
          <label class="checkRow"><span>MINIMAP</span><input type="checkbox" data-board-check="show_minimap" ${settings.show_minimap ? 'checked' : ''}></label>
          <label class="checkRow"><span>IMAGE RESOLUTION BADGES</span><input type="checkbox" data-board-check="show_image_labels" ${settings.show_image_labels !== false ? 'checked' : ''}></label>
          <div class="field"><span class="lbl">BACKGROUND PATTERN</span>
            <div class="segBtns">${['dots', 'grid', 'circuit', 'plain'].map((v) => `<button class="segBtn${v === settings.background ? ' active' : ''}" data-target="board" data-board-bg="${v}">${v.toUpperCase()}</button>`).join('')}</div>
          </div>
          <div class="row2">
            <div class="field"><span class="lbl">GRID SIZE</span>
              <select class="uiIn" data-board-grid aria-label="grid size">${gridOpts.map((g) => `<option value="${g}" ${Number(settings.grid) === g ? 'selected' : ''}>${g} u</option>`).join('')}${!gridOpts.includes(Number(settings.grid)) ? `<option value="${settings.grid}" selected>${settings.grid} u</option>` : ''}</select>
            </div>
            <div class="field"><span class="lbl">ZOOM</span><span class="statBox" style="padding:4px 7px"><span class="v" style="font-size:13px">${Math.round(S.cam.zoom * 100)}%</span></span></div>
          </div>
        </div>
      </div>
      <div class="inspBlock">
        ${labelRow('AUTOMATION BRIDGE', `<span class="${S.online ? '' : 'pink'}">${S.online ? 'MCP LIVE' : 'OFFLINE'}</span>`)}
        <div class="stack8">
          <div class="mcpEndpointBox"><code>${escapeHtml(S.apiInfo?.mcp_url || 'http://127.0.0.1:47821/mcp')}</code><button class="btn small" data-action="copyMcp" title="Copy MCP URL">COPY</button></div>
          <button class="btn accent" data-action="openMcp" style="width:100%">MCP / INTEGRATION PANEL</button>
          <p class="mutedNote">Hermes Agent and other harnesses call this local Streamable HTTP endpoint; edits stream back live over SSE.</p>
        </div>
      </div>
      <div class="inspBlock">
        ${labelRow('SHORTCUTS', '<span>CAMERA + SELECT</span>')}
        <div class="shortcutTable">
          <div class="shortcutRow"><span>New sticky / text / title</span><span><kbd>S</kbd> <kbd>T</kbd> <kbd>R</kbd></span></div>
          <div class="shortcutRow"><span>Shape / link / image</span><span><kbd>O</kbd> <kbd>L</kbd> <kbd>I</kbd></span></div>
          <div class="shortcutRow"><span>Connect nodes / free arrow</span><span><kbd>C</kbd> <kbd>A</kbd></span></div>
          <div class="shortcutRow"><span>Pan / select / fit all</span><span><kbd>H</kbd> <kbd>V</kbd> <kbd>F</kbd></span></div>
          <div class="shortcutRow"><span>Group · duplicate · collage</span><span><kbd>Ctrl</kbd>+<kbd>G</kbd> <kbd>D</kbd> <kbd>E</kbd></span></div>
          <div class="shortcutRow"><span>Undo / redo / save</span><span><kbd>Ctrl</kbd>+<kbd>Z</kbd> <kbd>Y</kbd> <kbd>S</kbd></span></div>
        </div>
      </div>
    </div>`;
}

function itemTextBlock(it) {
  const kindLabel = it.kind === 'link' ? 'LINK TITLE' : (it.kind === 'shape' ? 'NODE LABEL' : (it.kind === 'sticky' ? 'NOTE CONTENT' : 'TEXT CONTENT'));
  const rows = it.kind === 'text' && it.style === 'title' ? 2 : 4;
  return `<div class="inspBlock">${labelRow(kindLabel, `<span>${it.text.length} CH</span>`)}
    <div class="stack8">${textArea('text', it.text, 'type here…', { label: kindLabel })}
    ${it.kind === 'link' ? fieldWrap('URL // HTTP(S) OR MAILTO', textInput('url', it.url, 'https://…', { max: 2048, label: 'link url' })) + `<button class="btn" data-action="openLink" ${it.url ? '' : 'disabled'}>OPEN IN BROWSER</button>` : ''}
    </div>
  </div>`;
}

function itemPanel(it, baseSel) {
  const b = itemBounds(it);
  const isAr = isArrow(it);
  const free = isFreeArrow(it);
  const connected = isConnected(it);
  const selectedBase = baseSel.length;
  const rows = [];
  rows.push(`<div class="inspBlock"><div class="itemBadgeRow"><span class="kindChip ${kindChipClass(it)}">${escapeHtml(kindOf(it))}</span><span class="itemId">${escapeHtml(it.id)}</span><button class="lockBtn${it.locked ? ' locked' : ''}" data-action="toggleLock" title="${it.locked ? 'Unlock' : 'Lock'}"><span data-ic="${it.locked ? 'lock' : 'unlock'}"></span></button></div>
    <div class="actionGrid"><button class="btn" data-action="duplicate">DUPLICATE</button><button class="btn danger" data-action="deleteSel">DELETE</button></div></div>`);

  rows.push(itemTextBlock(it));

  // colour palette (applies to every kind)
  rows.push(`<div class="inspBlock">${labelRow('SIGNAL COLOUR', `<span>${String(it.color).toUpperCase()} // ${hex(it.color)}</span>`)}${colorsRow(it.color)}${it.kind === 'image' ? `<p class="formNote" style="margin-top:6px">Frame accent only — image pixels stay original.</p>` : ''}</div>`);

  if (it.kind === 'text') {
    rows.push(`<div class="inspBlock">${labelRow('TYPE SCALE', `<span>${it.style.toUpperCase()}</span>`)}${segItem('style', it.style, [{ value: 'body', label: 'BODY' }, { value: 'title', label: 'TITLE' }, { value: 'mono', label: 'MONO' }])}</div>`);
  }
  if (it.kind === 'shape') {
    rows.push(`<div class="inspBlock">${labelRow('NODE CONTOUR', `<span>${it.shape.toUpperCase()}</span>`)}${segItem('shape', it.shape, [{ value: 'rounded', label: 'ROUNDED' }, { value: 'rect', label: 'RECT' }, { value: 'pill', label: 'PILL' }, { value: 'diamond', label: 'DIAMOND' }, { value: 'box', label: 'BOX' }])}</div>`);
  }
  if (it.kind === 'link') {
    rows.push(`<div class="inspBlock">${labelRow('REFERENCE TARGET', '<span>OPEN-URL HOTSPOT ON CARD</span>')}
      <p class="mutedNote">Click the glyph in the card's top-right corner or use the button above. URLs are never fetched automatically; only opened on explicit click.</p></div>`);
  }
  if (it.kind === 'image') {
    const meta = assetMeta(it.asset);
    rows.push(`<div class="inspBlock">${labelRow('EMBEDDED ASSET', `<span>${meta ? `${meta.width}×${meta.height}` : 'PENDING'}</span>`)}
      <div class="assetFacts">
        <div class="assetFact"><span>file</span><b title="${escapeHtml(meta?.name || '')}">${escapeHtml(meta?.name || '—')}</b></div>
        <div class="assetFact"><span>bytes</span><b>${meta ? formatBytes(meta.bytes) : '—'}</b></div>
        <div class="assetFact"><span>format</span><b>${escapeHtml((meta?.mime || '—').replace('image/', ''))}</b></div>
        <div class="assetFact"><span>sha</span><b title="${escapeHtml(it.asset)}">${shortId(it.asset).toUpperCase()}</b></div>
      </div>
      <div class="stack6" style="margin-top:9px">
        ${labelRow('FIT MODE')}
        ${segItem('fit', it.fit, [{ value: 'contain', label: 'CONTAIN' }, { value: 'cover', label: 'COVER' }])}
        ${labelRow('FRAME DESIGN')}
        ${segItem('frame', it.frame || 'classic', [
          { value: 'classic', label: 'CLASSIC' }, { value: 'none', label: 'NONE' },
          { value: 'polaroid', label: 'POLAROID' }, { value: 'tape', label: 'TAPE' },
          { value: 'corner', label: 'CORNER' },
        ])}
        ${labelRow('IMAGE CAPTION')}
        ${textInput('caption', it.caption, 'Caption (polaroid / tape frames)', { max: 256, label: 'image caption' })}
        ${labelRow('EDGE HANDLE MODES', '<span>SHIFT+C / SHIFT+R</span>')}
        <div class="actionGrid">
          <button class="btn${S.imgMode === 'crop' ? ' active' : ''}" data-action="cropHandles">${S.imgMode === 'crop' ? '✓ ' : ''}CROP HANDLES</button>
          <button class="btn${S.imgMode === 'rotate' ? ' active' : ''}" data-action="rotateHandles">${S.imgMode === 'rotate' ? '✓ ' : ''}ROTATE HANDLES</button>
          <button class="btn" data-action="resetCrop" ${it.crop ? '' : 'disabled'}>RESET CROP</button>
        </div>
        <p class="formNote" style="margin-top:6px">${it.crop ? `CROPPED WINDOW: ${escapeHtml(it.crop)} px · press Shift+C and drag the lime handles in place.` : 'FULL IMAGE — press Shift+C, then drag the lime edge handles on the picture to crop in place (no popup).'}</p>
        <div class="fxBlock">
          ${fxSlider('rotate', 'ROTATE', it.rotate, 0, 360, 5, '°')}
          ${fxSlider('brightness', 'BRIGHTNESS', it.brightness, 0, 200, 5, '%')}
          ${fxSlider('contrast', 'CONTRAST', it.contrast, 0, 200, 5, '%')}
          ${fxSlider('saturation', 'SATURATION', it.saturation, 0, 200, 5, '%')}
          ${fxSlider('hue', 'HUE SHIFT', it.hue, -180, 180, 5, '°')}
          ${fxSlider('vignette', 'VIGNETTE STRENGTH', it.vignette, 0, 100, 1, '%')}
          ${fxSlider('vignette_radius', 'VIGNETTE RADIUS', it.vignette_radius, 0, 100, 5, '%')}
        </div>
        <div class="actionGrid">
          <button class="btn" data-action="resetEffects" title="Brightness/contrast/saturation/hue back to default, vignette off">RESET EFFECTS</button>
          <button class="btn" data-action="resetRotation" ${Number(it.rotate) ? '' : 'disabled'}>0° ROTATION</button>
        </div>
        <p class="formNote" style="margin-top:6px">${it.rotate ? `ROTATED ${round2(it.rotate)}° — Shift+R turns corners into rotate grips; Shift snaps 15°.` : 'Shift+R turns the corners + top knob into rotation grips; hold Shift to snap 15°.'}</p>
        <div class="actionGrid"><button class="btn" data-action="replaceImage">REPLACE ASSET</button><button class="btn" data-action="copyAsset" title="Copy full SHA-256 asset id">COPY SHA</button></div>
      </div>
    </div>`);
  }
  if (isAr) {
    rows.push(`<div class="inspBlock">${labelRow('ROUTE GEOMETRY', `<span>${it.route.toUpperCase()}${it.dashed ? ' · DASHED' : ''}</span>`)}${segItem('route', it.route, [{ value: 'auto', label: 'AUTO' }, { value: 'elbow', label: 'ELBOW' }, { value: 'straight', label: 'STRAIGHT' }])}
      <label class="checkRow" style="margin-top:6px"><span>DASHED STROKE</span><input type="checkbox" data-item-check="dashed" ${it.dashed ? 'checked' : ''}></label>
    </div>`);
    if (connected) {
      const a = itemById(it.from), t = itemById(it.to);
      rows.push(`<div class="inspBlock">${labelRow('ENDPOINTS', '<span>FOREVER ATTACHED</span>')}
        <div class="issueRefList">
          <div class="issueRef"><span class="ik">FROM</span><span class="it">${escapeHtml(a ? kindOf(a) + ' · ' + shortId(a.id) : 'missing')}</span><button class="btn small" data-action="selectItem" data-id="${escapeHtml(it.from)}">VIEW</button></div>
          <div class="issueRef"><span class="ik">TO</span><span class="it">${escapeHtml(t ? kindOf(t) + ' · ' + shortId(t.id) : 'missing')}</span><button class="btn small" data-action="selectItem" data-id="${escapeHtml(it.to)}">VIEW</button></div>
        </div>
        <div class="stack6" style="margin-top:8px">
          ${labelRow('EXIT PORT // SOURCE SIDE')}
          ${segItem('from_side', it.from_side || '', [{ value: '', label: 'AUTO' }, ...SIDES.map((s) => ({ value: s, label: s.toUpperCase() }))])}
          ${labelRow('ENTRY PORT // TARGET SIDE')}
          ${segItem('to_side', it.to_side || '', [{ value: '', label: 'AUTO' }, ...SIDES.map((s) => ({ value: s, label: s.toUpperCase() }))])}
        </div>
        <p class="formNote" style="margin-top:6px">Connected connectors reroute live when either endpoint moves.</p>
      </div>`);
    }
  }

  if (!isAr) {
    const geo = `<div class="stack8"><div class="row2">${fieldWrap('X', numInput('x', it.x, { label: 'x' }))}${fieldWrap('Y', numInput('y', it.y, { label: 'y' }))}</div>
      <div class="row2">${fieldWrap('WIDTH', numInput('w', it.w, { min: 8, label: 'width' }))}${fieldWrap('HEIGHT', numInput('h', it.h, { min: 8, label: 'height' }))}</div></div>`;
    rows.push(`<div class="inspBlock">${labelRow('FRAME // WORLD UNITS', `<span>${round2(b.x)} , ${round2(b.y)}</span>`)}${geo}
      ${it.group ? `<div class="checkRow" style="margin-top:7px"><span>GROUPED ELEMENT</span><span style="color:var(--cyan-soft);font-size:8px">${escapeHtml(it.group.slice(-10))}</span></div>` : ''}
    </div>`);
  } else if (free) {
    rows.push(`<div class="inspBlock">${labelRow('FREE VECTOR', '<span>DRAG TIP HANDLES ON BOX</span>')}
      <div class="stack8"><div class="row2">${fieldWrap('START X', numInput('x', it.x, { label: 'start x' }))}${fieldWrap('START Y', numInput('y', it.y, { label: 'start y' }))}</div>
      <div class="row2">${fieldWrap('END X', numInput('x2', it.x2 ?? 0, { label: 'end x' }))}${fieldWrap('END Y', numInput('y2', it.y2 ?? 0, { label: 'end y' }))}</div></div>
    </div>`);
  }

  if (!isAr) {
    rows.push(`<div class="inspBlock">${labelRow('TAGS', `<span>${(it.tags || []).length} ASSIGNED</span>`)}
      ${(it.tags || []).length ? `<div class="palRow" style="margin-bottom:6px">${it.tags.map((t) => `<span class="tagChip">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
      ${textInput('tags', (it.tags || []).join(', '), 'tag, tag, tag — comma separated', { label: 'tags' })}
    </div>`);
  }
  // metadata footer
  rows.push(`<div class="inspBlock">${labelRow('PROVENANCE', '<span>READ-ONLY</span>')}
    <div class="assetFacts">
      <div class="assetFact"><span>id</span><b title="${escapeHtml(it.id)}">${escapeHtml(it.id.length > 22 ? '…' + it.id.slice(-20) : it.id)}</b></div>
      <div class="assetFact"><span>group</span><b>${escapeHtml(it.group || 'none')}</b></div>
    </div>
    <div class="actionRow" style="margin-top:8px">${selectedBase > 1 ? `<button class="btn" data-action="groupSel">GROUP</button><button class="btn" data-action="ungroupSel">UNGROUP</button>` : ''}${it.group ? `<button class="btn" data-action="ungroupSel">UNGROUP</button>` : ''}</div>
  </div>`);

  return `${head('ITEM // INSPECTOR', `${selectedBase > 1 ? selectedBase + ' SEL' : kindOf(it)}`)}
    <div class="inspBody">${rows.join('')}</div>`;
}

function multiPanel(selItems, baseSel) {
  const kinds = {};
  for (const it of baseSel) kinds[kindOf(it)] = (kinds[kindOf(it)] || 0) + 1;
  const bounds = baseSel.length ? unionBounds(baseSel) : null;
  const hasGroup = baseSel.some((i) => i.group);
  const arrows = selItems.filter(isArrow).length;
  return `${head('SELECTION // MATRIX', `${selItems.length} SELECTED`)}
  <div class="inspBody">
    <div class="inspBlock">${labelRow('SELECTION SET', `<span>${baseSel.length} BASE${arrows ? ` + ${arrows} LINK` : ''}</span>`)}
      <div class="stack6">
        <div class="statGrid">${Object.entries(kinds).slice(0, 4).map(([k, n]) => `<div class="statBox"><span class="k">${escapeHtml(k)}</span><span class="v">${n}</span></div>`).join('')}</div>
        ${bounds ? `<div class="assetFact"><span>union bounds</span><b>${bounds.w.toFixed(0)} × ${bounds.h.toFixed(0)}</b></div><div class="assetFact"><span>origin</span><b>${bounds.x.toFixed(0)} , ${bounds.y.toFixed(0)}</b></div>` : ''}
      </div>
      <div class="actionGrid" style="margin-top:9px"><button class="btn" data-action="duplicate">DUPLICATE</button><button class="btn accent" data-action="collage">AUTO COLLAGE</button></div>
      <div class="actionGrid" style="margin-top:6px"><button class="btn lime" data-action="autoflow">AUTO FLOW</button><button class="btn" data-action="toggleLock">${baseSel.every((i) => i.locked) ? 'UNLOCK' : 'LOCK'}</button></div>
      <div class="actionGrid" style="margin-top:6px">${baseSel.some((i) => !i.group) ? `<button class="btn" data-action="groupSel">GROUP</button>` : ''}${hasGroup ? `<button class="btn" data-action="ungroupSel">UNGROUP</button>` : ''}</div>
      <button class="btn danger" data-action="deleteSel" style="width:100%;margin-top:6px">DELETE SELECTION</button>
    </div>
    <div class="inspBlock">
      ${labelRow('MAGNET ALIGNMENT', '<span>8-POINT</span>')}
      <div class="actionGrid" style="grid-template-columns:repeat(4,1fr);gap:4px">
        ${[['left', 'alignLeft', 'LEFT'], ['centerX', 'alignCenterX', 'CENTER X'], ['right', 'alignRight', 'RIGHT'], ['top', 'alignTop', 'TOP'], ['middleY', 'alignMiddleY', 'MIDDLE Y'], ['bottom', 'alignBottom', 'BOTTOM'], ['distributeX', 'distributeX', 'DISTRIBUTE X'], ['distributeY', 'distributeY', 'DISTRIBUTE Y']].map(([a, ic, lab]) => `<button class="btn small" data-action="align" data-value="${a}" title="${lab}"><span data-ic="${ic}" data-size="12"></span></button>`).join('')}
      </div>
      <button class="btn" data-action="align" data-value="grid" style="width:100%;margin-top:6px">GRID PACK // 2D</button>
      <p class="formNote" style="margin-top:7px">Magnet arrows snap edges/centers to neighbours and the grid. Group items into one resizable tile.</p>
    </div>
    <div class="inspBlock">${labelRow('CONSTRAINT NOTES', '<span>DRAG / SHIFT</span>')}
      <div class="shortcutTable">
        <div class="shortcutRow"><span>Group / ungroup selection</span><span><kbd>Ctrl</kbd>+<kbd>G</kbd> / <kbd>⇧</kbd>+<kbd>G</kbd></span></div>
        <div class="shortcutRow"><span>Collage auto-grid</span><span><kbd>Ctrl</kbd>+<kbd>E</kbd></span></div>
        <div class="shortcutRow"><span>Duplicate selection</span><span><kbd>Ctrl</kbd>+<kbd>D</kbd></span></div>
      </div>
    </div>
  </div>`;
}

function issuePanel(iss) {
  const cols = S.board.workflow.columns;
  const b = S.board;
  const linked = (iss.item_ids || []).map((id) => ({ id, it: itemById(id) }));
  const stat = S.board.workflow.columns.map((c) => ({ c, n: S.board.workflow.issues.filter((i) => i.status === c.id).length }));
  return `${head('ISSUE // WORKFLOW', iss.key)}
  <div class="inspBody">
    <div class="inspBlock"><div class="itemBadgeRow"><span class="kindChip ${iss.kind === 'bug' ? 'pink' : (iss.kind === 'epic' ? 'gold' : (iss.kind === 'story' ? 'violet' : 'cyan'))}">${escapeHtml(iss.kind.toUpperCase())}</span><span class="itemId">${escapeHtml(iss.key)}</span><button class="lockBtn" data-action="copyIssueKey" title="Copy issue key"><span data-ic="copy"></span></button></div>
      <div class="actionGrid"><button class="btn" data-action="newIssue">NEW ISSUE</button><button class="btn danger" data-action="deleteIssue">DELETE ISSUE</button></div>
    </div>
    <div class="inspBlock">${labelRow('TITLE', '<span>REQUIRED</span>')}${textInput('issue:title', iss.title, 'Short actionable title', { max: 256, label: 'issue title' })}</div>
    <div class="inspBlock">${labelRow('DESCRIPTION', `<span>${iss.description.length} CH</span>`)}${textArea('issue:description', iss.description, 'Context, acceptance criteria, links…', { label: 'issue description' })}</div>
    <div class="inspBlock">${labelRow('WORKFLOW LANE', `<span>${escapeHtml(columnById(iss.status)?.name || iss.status)}</span>`)}
      <div class="field"><span class="lbl">STATUS COLUMN</span>
        <select class="uiIn" data-pv="issue:status" data-field="issue:status" aria-label="issue status">${cols.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === iss.status ? 'selected' : ''}>${escapeHtml(c.name)} · ${stat.find((x) => x.c.id === c.id)?.n || 0}</option>`).join('')}</select>
      </div>
      <div style="height:8px"></div>
      ${labelRow('PRIORITY')}
      <div class="segBtns">${PRIORITIES.map((p) => `<button class="segBtn${p === iss.priority ? ' active pink' : ''}" data-target="issue" data-issue-set="priority" data-value="${p}" title="${p}">${p.toUpperCase()}</button>`).join('')}</div>
    </div>
    <div class="inspBlock">${labelRow('TYPE', `<span>${iss.kind.toUpperCase()}</span>`)}
      <div class="segBtns">${ISSUE_KINDS.map((k) => `<button class="segBtn${k === iss.kind ? ' active' : ''}" data-target="issue" data-issue-set="kind" data-value="${k}">${k.toUpperCase()}</button>`).join('')}</div>
    </div>
    <div class="inspBlock">
      <div class="row2">${fieldWrap('ASSIGNEE', textInput('issue:assignee', iss.assignee, 'owner handle', { max: 64, label: 'assignee' }))}${fieldWrap('POINTS', numInput('issue:points', iss.points, { min: 0, max: 1000, step: 0.5, label: 'story points' }))}</div>
    </div>
    <div class="inspBlock">${labelRow('LABELS', `<span>${(iss.labels || []).length} TAGS</span>`)}
      ${(iss.labels || []).length ? `<div class="palRow" style="margin-bottom:6px">${iss.labels.map((t) => `<span class="tagChip">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
      ${textInput('issue:labels', (iss.labels || []).join(', '), 'ux, sprint-3, backend', { label: 'issue labels' })}
    </div>
    <div class="inspBlock">${labelRow('BOARD REFERENCES', `<span>${linked.length} LINKED</span>`)}
      ${linked.length ? `<div class="issueRefList">${linked.map(({ id, it }) => `<div class="issueRef"><span class="ik">${it ? kindOf(it) : 'GONE'}</span><span class="it">${escapeHtml(it ? (it.text || it.id).slice(0, 34) : shortId(id))}</span><button class="btn small" data-action="focusLinkedItem" data-id="${escapeHtml(id)}" title="Jump to canvas item">VIEW</button><button class="btn small danger" data-action="unlinkIssueItem" data-id="${escapeHtml(id)}" title="Remove reference">×</button></div>`).join('')}</div>` : `<div class="emptyState">no board items linked yet — select items on canvas and use LINK SELECTION below</div>`}
      <button class="btn" data-action="linkSelectionToIssue" data-issue-key="${escapeHtml(iss.key)}" style="width:100%;margin-top:7px">LINK SELECTED CANVAS ITEMS</button>
    </div>
    <div class="inspBlock">${labelRow('PROVENANCE', '<span>READ-ONLY</span>')}
      <div class="assetFacts">
        <div class="assetFact"><span>created</span><b>${dt(iss.created_ms)}</b></div>
        <div class="assetFact"><span>updated</span><b>${dt(iss.updated_ms)}</b></div>
        <div class="assetFact"><span>order</span><b>${Number(iss.order).toFixed(2)}</b></div>
        <div class="assetFact"><span>key</span><b>${escapeHtml(iss.key)}</b></div>
      </div>
    </div>
  </div>`;
}

function workflowPanel() {
  const wf = S.board.workflow;
  const counts = issueCounts();
  const total = wf.issues.length;
  const done = counts.done || 0;
  const over = wf.columns.filter((c) => c.wip_limit > 0 && (counts[c.id] || 0) > c.wip_limit);
  const rows = wf.columns.map((c) => {
    const n = counts[c.id] || 0;
    const wip = c.wip_limit > 0 ? `${n}/${c.wip_limit}` : `${n}`;
    return `<div class="wfColRow"><span class="dot" style="--c:${hex(c.color)}"></span><span class="nm">${escapeHtml(c.name)}</span><span class="ct" style="${c.wip_limit > 0 && n > c.wip_limit ? 'color:var(--gold)' : ''}">${wip}</span></div>`;
  }).join('');
  const prio = PRIORITIES.map((p) => ({ p, n: wf.issues.filter((i) => i.priority === p && i.status !== 'done').length }));
  return `${head('WORKFLOW // CONTEXT', `${total} ISSUES`)}
  <div class="inspBody">
    <div class="inspBlock">${labelRow('SPRINT TELEMETRY')}
      <div class="statGrid">
        <div class="statBox"><span class="k">TOTAL ISSUES</span><span class="v">${total}</span><span class="s">${wf.columns.length} columns</span></div>
        <div class="statBox"><span class="k">COMPLETED</span><span class="v lime">${done}</span><span class="s">${total ? Math.round((done / total) * 100) : 0}% throughput</span></div>
        <div class="statBox"><span class="k">OPEN WORK</span><span class="v gold">${total - done}</span><span class="s">${over.length} WIP breach${over.length === 1 ? '' : 'es'}</span></div>
        <div class="statBox"><span class="k">POINTS DONE</span><span class="v pink">${wf.issues.filter((i) => i.status === 'done').reduce((a, i) => a + (Number(i.points) || 0), 0)}</span><span class="s">of ${wf.issues.reduce((a, i) => a + (Number(i.points) || 0), 0)} pl.</span></div>
      </div>
      <div class="actionGrid" style="margin-top:8px"><button class="btn" data-action="addColumn">ADD COLUMN</button><button class="btn accent" data-action="newIssue">NEW ISSUE</button></div>
    </div>
    <div class="inspBlock">${labelRow('PIPELINE COLUMNS', '<span>WIP / COUNTS</span>')}
      <div class="wfColList">${rows || '<div class="emptyState">no columns</div>'}</div>
      <p class="formNote" style="margin-top:8px">Top-right gear on any column edits name, colour and WIP limit. Cards drag between lanes; order persists in the archive.</p>
    </div>
    <div class="inspBlock">${labelRow('OPEN BY PRIORITY', '<span>NOT DONE</span>')}
      <div class="statGrid">${prio.map(({ p, n }) => `<div class="statBox"><span class="k" style="color:${p === 'critical' ? 'var(--red)' : (p === 'high' ? 'var(--pink)' : (p === 'medium' ? 'var(--gold)' : 'var(--cyan)'))}">${p.toUpperCase()}</span><span class="v" style="color:${p === 'critical' ? 'var(--red)' : (p === 'high' ? 'var(--pink)' : (p === 'medium' ? 'var(--gold)' : 'var(--muted)'))}">${n}</span></div>`).join('')}</div>
    </div>
    <div class="inspBlock">${labelRow('CARD INSPECTOR', '<span>SELECT A CARD</span>')}
      <p class="mutedNote">Choose an issue card to edit its title, description, lane, priority, assignee, points, labels and linked board items here.</p>
    </div>
  </div>`;
}

function buildHTML() {
  if (!S.board) return '<div class="inspBody"><div class="emptyState">connecting to engine…</div></div>';
  if (S.mode === 'workflow') {
    const iss = S.selectedIssue ? issueByKey(S.selectedIssue) : null;
    return iss ? issuePanel(iss) : workflowPanel();
  }
  const selItems = S.board.items.filter((i) => S.selection.has(i.id));
  if (!selItems.length) return boardPanel();
  if (selItems.length === 1) return itemPanel(selItems[0], selectedBaseItems(S.board.items, S.selection));
  return multiPanel(selItems, selectedBaseItems(S.board.items, S.selection));
}

function captureFocus(root) {
  const active = document.activeElement;
  if (!active || !root.contains(active)) return null;
  const pv = active.dataset?.pv;
  if (!pv) return null;
  let selStart = null, selEnd = null;
  try { selStart = active.selectionStart; selEnd = active.selectionEnd; } catch { /* checkbox */ }
  return { pv, selStart, selEnd };
}

export function renderInspector() {
  const root = document.getElementById('inspector');
  if (!root) return;
  const bodyPrev = root.querySelector('.inspBody');
  const scroll = bodyPrev ? bodyPrev.scrollTop : 0;
  const focus = captureFocus(root);
  const html = buildHTML();
  if (root._lastHtml === html) return;
  root._lastHtml = html;
  root.innerHTML = html;
  const body = root.querySelector('.inspBody');
  if (body) body.scrollTop = scroll;
  if (focus) {
    const el = root.querySelector(`[data-pv="${focus.pv.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`);
    if (el) {
      try {
        el.focus({ preventScroll: true });
        if (focus.selStart != null && typeof el.setSelectionRange === 'function') el.setSelectionRange(focus.selStart, focus.selEnd);
      } catch { /* ignore */ }
    }
  }
}

function parseFieldValue(el) {
  if (el.type === 'checkbox') return el.checked;
  const raw = el.value;
  if (el.type === 'number') return Number(raw);
  return raw;
}

async function commitItemField(field, rawEl, value) {
  if (!S.board || !S.board.items.some((i) => S.selection.has(i.id))) return;
  const sel = selectedBaseItems(S.board.items, S.selection);
  const it = S.selection.size === 1 ? itemById([...S.selection][0]) : sel[0];
  const target = it || itemById([...S.selection][0]);
  if (!target) return;
  const patch = {};
  let label = 'edit item';
  const numeric = ['x', 'y', 'w', 'h', 'x2', 'y2'];
  const fxRanges = {
    rotate: [0, 360], brightness: [0, 200], contrast: [0, 200], saturation: [0, 200],
    hue: [-180, 180], vignette: [0, 100], vignette_radius: [0, 100],
  };
  if (fxRanges[field]) {
    const v = Number(value);
    if (!Number.isFinite(v)) { toast('err', 'INVALID NUMBER', `${field} must be numeric`); resyncState(); return; }
    const [lo, hi] = fxRanges[field];
    patch[field] = round2(Math.max(lo, Math.min(hi, v)));
    label = `image ${field}`;
  } else if (numeric.includes(field)) {
    const v = Number(value);
    if (!Number.isFinite(v)) { toast('err', 'INVALID NUMBER', `${field} must be numeric`); resyncState(); return; }
    if (field === 'w' || field === 'h') patch[field] = Math.max(8, Math.abs(v));
    else patch[field] = v;
    label = `edit ${field}`;
  } else if (field === 'text') {
    patch.text = String(value ?? '').slice(0, 100000);
    label = target.kind === 'link' ? 'edit link title' : (target.kind === 'shape' ? 'edit node label' : (target.style === 'title' ? 'edit title' : 'edit text'));
  } else if (field === 'url') {
    const url = String(value ?? '').trim();
    if (url && !/^(https?:\/\/|mailto:)/i.test(url)) { toast('err', 'URL REJECTED', 'link URLs must start with http://, https:// or mailto:'); renderInspector(); return; }
    patch.url = url.slice(0, 2048);
    label = 'edit url';
  } else if (field === 'tags') {
    patch.tags = parseList(value);
    label = 'edit tags';
  } else if (field === 'color' || field === 'style' || field === 'shape' || field === 'fit' || field === 'route' || field === 'from_side' || field === 'to_side' || field === 'frame') {
    patch[field] = String(value || '').toLowerCase();
    label = `edit ${field}`;
  } else if (field === 'caption') {
    patch.caption = String(value ?? '').slice(0, 256);
    label = 'edit caption';
  } else if (field === 'locked' || field === 'dashed') {
    patch[field] = !!value;
    label = `edit ${field}`;
  }
  if (patch.x !== undefined || patch.y !== undefined) label = 'move';
  if (patch.w !== undefined || patch.h !== undefined) label = 'resize';
  await upsertPatches([{ id: target.id, patch }], label);
}

function onInspectorInput(ev) {
  const el = ev.target;
  if (!el || !el.dataset?.fx || !S.board) return;
  const it = S.selection.size === 1 ? itemById([...S.selection][0]) : null;
  if (!it || it.kind !== 'image') return;
  const v = Number(el.value);
  if (!Number.isFinite(v)) return;
  it[el.dataset.fx] = round2(v);
  const read = document.querySelector(`#inspector [data-fx-read="${el.dataset.fx}"]`);
  if (read) read.textContent = `${round2(v)}${el.dataset.fxUnit || ''}`;
  renderNow();
}

function onInspectorChange(ev) {
  const el = ev.target;
  if (!el || !el.dataset) return;
  if (el.dataset.fx) { commitItemField(el.dataset.fx, el, Number(el.value)).then(() => renderInspector()); return; }
  if (el.hasAttribute('data-board-grid')) {
    setSettings({ grid: Number(el.value) }).then(() => { renderInspector(); });
    return;
  }
  const field = el.dataset.field || '';
  if (el.dataset.boardCheck) {
    setSettings({ [el.dataset.boardCheck]: el.checked }).then(() => { renderInspector(); });
    return;
  }
  if (el.dataset.issueField) {
    const iss = S.selectedIssue ? issueByKey(S.selectedIssue) : null;
    if (!iss) return;
    const f = el.dataset.issueField.replace('issue:', '');
    const v = parseFieldValue(el);
    if (f === 'status') { updateIssueStatus(iss.key, String(v)).then(() => renderInspector()); return; }
    if (f === 'labels') { updateIssue(iss.key, { labels: parseList(v) }).then(() => renderInspector()); return; }
    if (f === 'points') {
      const n = Number(v);
      if (!Number.isFinite(n)) { toast('err', 'INVALID POINTS', 'points must be numeric'); renderInspector(); return; }
      updateIssue(iss.key, { points: Math.max(0, Math.min(1000, n)) }).then(() => renderInspector()); return;
    }
    if (f === 'title') {
      const t = String(v).trim();
      if (!t) { toast('warn', 'TITLE REQUIRED', 'issue title cannot be empty'); renderInspector(); return; }
      updateIssue(iss.key, { title: t.slice(0, 256) }).then(() => renderInspector()); return;
    }
    updateIssue(iss.key, { [f]: String(v ?? '') }).then(() => renderInspector());
    return;
  }
  if (!field) return;
  if (el.dataset.itemCheck) {
    commitItemField(el.dataset.itemCheck, el, el.checked).then(() => renderInspector());
    return;
  }
  if (field === 'issue:title' || field === 'issue:description' || field === 'issue:assignee' || field === 'issue:labels' || field === 'issue:points' || field === 'issue:status') {
    const iss = S.selectedIssue ? issueByKey(S.selectedIssue) : null;
    if (!iss) return;
    const f = field.slice('issue:'.length);
    const v = parseFieldValue(el);
    if (f === 'status') { updateIssueStatus(iss.key, String(v)).then(() => renderInspector()); return; }
    if (f === 'labels') { updateIssue(iss.key, { labels: parseList(v) }).then(() => renderInspector()); return; }
    if (f === 'points') { const n = Number(v); if (!Number.isFinite(n)) { renderInspector(); return; } updateIssue(iss.key, { points: Math.max(0, Math.min(1000, n)) }).then(() => renderInspector()); return; }
    if (f === 'title') { const t = String(v).trim(); if (!t) { toast('warn', 'TITLE REQUIRED', 'issue title cannot be empty'); renderInspector(); return; } updateIssue(iss.key, { title: t.slice(0, 256) }).then(() => renderInspector()); return; }
    updateIssue(iss.key, { [f]: String(v ?? '') }).then(() => renderInspector());
    return;
  }
  commitItemField(field, el, parseFieldValue(el)).then(() => renderInspector());
}

function onInspectorClick(ev) {
  const el = ev.target.closest('button');
  if (!el || !el.closest('#inspector')) return;
  const action = el.dataset.action;
  if (action) { runAction(action, el); return; }
  const target = el.dataset.target;
  const val = el.dataset.value;
  if (target === 'item' && el.dataset.itemSet) {
    const f = el.dataset.itemSet;
    let typed = val;
    if (f === 'x' || f === 'y' || f === 'w' || f === 'h') typed = Number(val);
    commitItemField(f, el, typed).then(() => renderInspector());
    return;
  }
  if (target === 'issue' && el.dataset.issueSet) {
    const iss = S.selectedIssue ? issueByKey(S.selectedIssue) : null;
    if (!iss) return;
    const f = el.dataset.issueSet;
    if (f === 'priority' || f === 'kind') { updateIssue(iss.key, { [f]: val }).then(() => renderInspector()); }
    return;
  }
  if (target === 'board' && el.dataset.boardBg) {
    setSettings({ background: el.dataset.boardBg }).then(() => renderInspector());
    return;
  }
}

function runAction(action, el) {
  switch (action) {
    case 'duplicate': duplicateSelection(); break;
    case 'deleteSel': deleteSelection(); break;
    case 'toggleLock': toggleLockSelection(); break;
    case 'groupSel': groupSelection(); break;
    case 'ungroupSel': ungroupSelection(); break;
    case 'collage': autoCollageSelection(); break;
    case 'autoflow': autoFlowSelection(); break;
    case 'align': alignSelection(el.dataset.value); break;
    case 'openLink': if (S.selection.size === 1) openLinkItem([...S.selection][0]); break;
    case 'copyMcp': copyText(S.apiInfo?.mcp_url || 'http://127.0.0.1:47821/mcp', 'MCP URL COPIED'); break;
    case 'openMcp': hooks.command?.('mcp'); break;
    case 'copyAsset': {
      const it = S.selection.size === 1 ? itemById([...S.selection][0]) : null;
      if (it?.asset) copyText(it.asset, 'SHA-256 ASSET ID COPIED');
      break;
    }
    case 'replaceImage': {
      const id = S.selection.size === 1 ? [...S.selection][0] : null;
      if (id) hooks.pickReplacement?.(id);
      break;
    }
    case 'cropImage': {
      const id = S.selection.size === 1 ? [...S.selection][0] : null;
      if (id) hooks.cropImage?.(id);
      break;
    }
    case 'cropHandles': toggleImageMode('crop'); break;
    case 'rotateHandles': toggleImageMode('rotate'); break;
    case 'resetRotation': {
      const id = S.selection.size === 1 ? [...S.selection][0] : null;
      const it = id ? itemById(id) : null;
      if (it?.kind === 'image' && Number(it.rotate)) {
        runOps([{ op: 'upsert', items: [cloneItem(it, { rotate: 0 })] }], 'reset rotation').then(() => renderInspector());
      }
      break;
    }
    case 'resetEffects': {
      const id = S.selection.size === 1 ? [...S.selection][0] : null;
      const it = id ? itemById(id) : null;
      if (it?.kind === 'image') {
        runOps([{ op: 'upsert', items: [cloneItem(it, { brightness: 100, contrast: 100, saturation: 100, hue: 0, vignette: 0, vignette_radius: 50 })] }], 'reset image effects').then(() => renderInspector());
      }
      break;
    }
    case 'resetCrop': {
      const id = S.selection.size === 1 ? [...S.selection][0] : null;
      const it = id ? itemById(id) : null;
      if (it?.kind === 'image' && it.crop) {
        runOps([{ op: 'upsert', items: [cloneItem(it, { crop: '' })] }], 'reset crop').then(() => renderInspector());
      }
      break;
    }
    case 'selectItem': {
      const id = el.dataset.id;
      if (id && S.board.items.some((i) => i.id === id)) {
        S.selection = new Set([id]); hooks.selectionBar(); renderInspector(); renderNow();
        hooks.focusSelection?.();
      }
      break;
    }
    case 'copyIssueKey': copyText(S.selectedIssue || '', 'ISSUE KEY COPIED'); break;
    case 'deleteIssue': {
      const key = S.selectedIssue;
      if (key) deleteIssue(key).then(() => { S.selectedIssue = null; hooks.workflow(); hooks.inspector(); });
      break;
    }
    case 'newIssue': hooks.command?.('newIssue'); break;
    case 'addColumn': hooks.command?.('addColumn'); break;
    case 'focusLinkedItem': {
      const id = el.dataset.id;
      hooks.command?.('selectItems', [id]);
      break;
    }
    case 'unlinkIssueItem': {
      const key = S.selectedIssue; const iss = key ? issueByKey(key) : null;
      if (!iss) break;
      const ids = (iss.item_ids || []).filter((x) => x !== el.dataset.id);
      updateIssue(iss.key, { item_ids: ids }).then(() => renderInspector());
      break;
    }
    case 'linkSelectionToIssue': {
      const key = el.dataset.issueKey; const iss = key ? issueByKey(key) : null;
      if (!iss) break;
      const sel = selectedBaseItems(S.board.items, S.selection).map((i) => i.id);
      if (!sel.length) { toast('warn', 'NO CANVAS SELECTION', 'switch to Canvas, select items, then link them'); break; }
      const merged = Array.from(new Set([...(iss.item_ids || []), ...sel])).slice(0, 200);
      updateIssue(iss.key, { item_ids: merged }).then(() => { renderInspector(); toast('ok', 'ITEMS LINKED', `${sel.length} board reference${sel.length === 1 ? '' : 's'} attached to ${iss.key}`); });
      break;
    }
    default: break;
  }
}

export function initInspector() {
  if (bound) return;
  bound = true;
  const root = document.getElementById('inspector');
  if (!root) return;
  root.addEventListener('input', onInspectorInput);
  root.addEventListener('change', onInspectorChange);
  root.addEventListener('click', onInspectorClick);
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.target?.tagName === 'INPUT' && ev.target.type !== 'checkbox') { ev.preventDefault(); ev.target.blur(); }
  });
  hooks.inspector = renderInspector;
  renderInspector();
}
