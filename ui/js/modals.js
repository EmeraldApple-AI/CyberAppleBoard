// Help, MCP integration, issue forms and workflow-column editors built on the shared modal host.
import { S, hooks, issueByKey, columnById, assetMeta, itemById, ensureAssetImage } from './state.js';
import { PALETTE, ISSUE_KINDS, PRIORITIES, hex, escapeHtml } from './geo.js';
import { openModal, closeModal, confirmModal, toast, copyText } from './ui.js';
import {
  createIssue, updateIssue, addColumn, updateColumn, deleteColumn, issueCounts, issuesInColumn,
} from './workflow.js';
import { runOps, cloneItem } from './actions.js';

const fld = (label, control, note = '') => `<div class="field"><span class="lbl">${escapeHtml(label)}</span>${control}${note ? `<p class="formNote">${note}</p>` : ''}</div>`;

function swatches(color, attr = 'data-col-color') {
  return `<div class="palRow">${PALETTE.map((c) => `<button class="sw${c === color ? ' active' : ''}" type="button" data-color="${c}" ${attr}="${c}" title="${c.toUpperCase()}" aria-label="colour ${c}"></button>`).join('')}</div>`;
}

export function openHelpModal() {
  openModal({
    title: 'CONTROLS // FIELD MANUAL',
    subtitle: 'canvas gestures · shortcuts · archive model',
    iconName: 'help', wide: true,
    body: `
      <div class="helpGrid">
        <section class="helpSec">
          <h4>CANVAS</h4>
          <div class="shortcutTable">
            <div class="shortcutRow"><span>Select</span><span><kbd>V</kbd></span></div>
            <div class="shortcutRow"><span>Pan (or hold Space / middle mouse)</span><span><kbd>H</kbd></span></div>
            <div class="shortcutRow"><span>Sticky note</span><span><kbd>S</kbd></span></div>
            <div class="shortcutRow"><span>Text block</span><span><kbd>T</kbd></span></div>
            <div class="shortcutRow"><span>Section title</span><span><kbd>R</kbd></span></div>
            <div class="shortcutRow"><span>Flow node / shape</span><span><kbd>O</kbd></span></div>
            <div class="shortcutRow"><span>Link card</span><span><kbd>L</kbd></span></div>
            <div class="shortcutRow"><span>Image / screenshot</span><span><kbd>I</kbd></span></div>
            <div class="shortcutRow"><span>Connect two nodes</span><span><kbd>C</kbd></span></div>
            <div class="shortcutRow"><span>Free connector</span><span><kbd>A</kbd></span></div>
            <div class="shortcutRow"><span>Fit all content</span><span><kbd>F</kbd></span></div>
          </div>
        </section>
        <section class="helpSec">
          <h4>MAGNET &amp; TRANSFORM</h4>
          <div class="shortcutTable">
            <div class="shortcutRow"><span>Snap to neighbours / grid while dragging</span><span>auto · <kbd>Alt</kbd> bypass</span></div>
            <div class="shortcutRow"><span>Constrain drag to axis</span><span><kbd>Shift</kbd></span></div>
            <div class="shortcutRow"><span>Duplicate while dragging</span><span><kbd>Alt</kbd> + drag</span></div>
            <div class="shortcutRow"><span>Marquee additive select</span><span><kbd>Shift</kbd> + drag</span></div>
            <div class="shortcutRow"><span>Keep aspect when resizing an image</span><span><kbd>Shift</kbd> + corner</span></div>
            <div class="shortcutRow"><span>Resize selection / group</span><span>8 handles</span></div>
            <div class="shortcutRow"><span>Move connector tip</span><span>drag green box</span></div>
            <div class="shortcutRow"><span>Nudge selection</span><span><kbd>Arrows</kbd> · <kbd>Shift</kbd> = 16</span></div>
          </div>
        </section>
        <section class="helpSec">
          <h4>SELECTION COMMANDS</h4>
          <div class="shortcutTable">
            <div class="shortcutRow"><span>Select all items</span><span><kbd>Ctrl</kbd>+<kbd>A</kbd></span></div>
            <div class="shortcutRow"><span>Duplicate selection</span><span><kbd>Ctrl</kbd>+<kbd>D</kbd></span></div>
            <div class="shortcutRow"><span>Group / ungroup</span><span><kbd>Ctrl</kbd>+<kbd>G</kbd> / <kbd>Shift</kbd></span></div>
            <div class="shortcutRow"><span>Auto collage (images)</span><span><kbd>Ctrl</kbd>+<kbd>E</kbd></span></div>
            <div class="shortcutRow"><span>Copy / paste items</span><span><kbd>Ctrl</kbd>+<kbd>C</kbd> / <kbd>V</kbd></span></div>
            <div class="shortcutRow"><span>Delete</span><span><kbd>Del</kbd> / <kbd>Backspace</kbd></span></div>
            <div class="shortcutRow"><span>Inline edit committed</span><span><kbd>Ctrl</kbd>+<kbd>Enter</kbd></span></div>
          </div>
        </section>
        <section class="helpSec">
          <h4>FILES &amp; VIEW</h4>
          <div class="shortcutTable">
            <div class="shortcutRow"><span>Save</span><span><kbd>Ctrl</kbd>+<kbd>S</kbd></span></div>
            <div class="shortcutRow"><span>Save as</span><span><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd></span></div>
            <div class="shortcutRow"><span>Open archive</span><span><kbd>Ctrl</kbd>+<kbd>O</kbd></span></div>
            <div class="shortcutRow"><span>New board tab</span><span><kbd>Ctrl</kbd>+<kbd>N</kbd> / <kbd>T</kbd></span></div>
            <div class="shortcutRow"><span>Cycle board tabs</span><span><kbd>Ctrl</kbd>+<kbd>Tab</kbd> · <kbd>PgDn</kbd></span></div>
            <div class="shortcutRow"><span>Close active tab</span><span><kbd>Ctrl</kbd>+<kbd>W</kbd> or click <kbd>×</kbd></span></div>
            <div class="shortcutRow"><span>Undo / redo</span><span><kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Y</kbd></span></div>
            <div class="shortcutRow"><span>Canvas / workflow mode</span><span><kbd>Ctrl</kbd>+<kbd>1</kbd> / <kbd>2</kbd></span></div>
            <div class="shortcutRow"><span>Zoom</span><span>wheel · <kbd>+</kbd> <kbd>-</kbd> <kbd>0</kbd></span></div>
            <div class="shortcutRow"><span>Pan canvas</span><span>wheel / trackpad axes</span></div>
          </div>
        </section>
      </div>
      <p class="formNote" style="margin-top:14px">Drag image files from Explorer directly onto the canvas to embed them. Paste (<kbd>Ctrl</kbd>+<kbd>V</kbd>) also accepts clipboard screenshots. Everything — items, workflow, camera and image bytes — is saved in one <b>.cboard</b> ZIP archive.</p>`,
  });
}

const MCP_TOOLS = [
  'board_get_state', 'board_summary', 'board_list_tabs', 'board_create', 'board_open',
  'board_switch_tab', 'board_close_tab', 'board_save', 'board_undo', 'board_redo',
  'board_apply_ops', 'board_add_items', 'board_add_image', 'board_add_link', 'board_connect_items',
  'board_update_item', 'board_delete_items', 'board_make_collage', 'board_arrange_items', 'board_auto_flow',
  'workflow_list', 'workflow_create_issue', 'workflow_update_issue', 'workflow_move_issue',
  'workflow_delete_issue', 'workflow_add_column', 'workflow_update_column', 'workflow_delete_column',
];

export function openMcpModal() {
  const url = S.apiInfo?.mcp_url || `http://127.0.0.1:${S.apiInfo?.port || 47821}/mcp`;
  const port = S.apiInfo?.port || 47821;
  const body = `
    <div class="mcpStatusRow">
      <span class="mcpBadge">LOCALHOST ONLY</span>
      <span class="mcpBadge">JSON-RPC 2.0</span>
      <span class="mcpBadge">${MCP_TOOLS.length} TOOLS LIVE</span>
      <span class="mcpBadge warn">NO AUTH · LOOPBACK</span>
    </div>
    <p class="mcpOverview">CyberApple Board embeds a stateless <b>Streamable HTTP MCP</b> server. Hermes Agent and other harnesses call the tools below to add notes, screenshots, connectors and workflow issues; every edit streams back to the open window instantly.</p>
    <div class="mcpEndpointBox"><code>${escapeHtml(url)}</code><button class="btn small copyBtn" data-copy-endpoint>COPY ENDPOINT</button></div>
    <h4 class="mhTitle" style="font-size:11px;margin:12px 0 6px">HERMES AGENT CONFIG</h4>
    <pre class="codeBlock" id="mcpSnippet"><span class="c"># add under mcp_servers in your Hermes profile config.yaml</span>
mcp_servers:
  cyberapple:
    url: "http://127.0.0.1:${port}/mcp"
    timeout: 60
<span class="c"># restart Hermes; client tool names become mcp_cyberapple_&lt;tool&gt;</span></pre>
    <div style="display:flex;gap:6px;margin:8px 0 14px"><button class="btn small" data-copy-snippet>COPY CONFIG</button><button class="btn small" data-copy-docs>COPY FULL DOCS</button><button class="btn small accent" data-copy-curl>CURL PROBE</button></div>
    <h4 class="mhTitle" style="font-size:11px;margin:12px 0 4px">TOOLS</h4>
    <div class="mcpToolsGrid">${MCP_TOOLS.map((t) => `<div class="mcpTool"><i></i><span>${t}</span></div>`).join('')}</div>
    <h4 class="mhTitle" style="font-size:11px;margin:14px 0 6px">LIVE INTERFACE DOCS</h4>
    <pre class="codeBlock" id="mcpDocsCode"><span class="c">loading /mcp docs…</span></pre>`;
  openModal({
    title: 'MCP // AUTOMATION BRIDGE', subtitle: 'connect Hermes Agent or any JSON-RPC harness', iconName: 'mcp', iconPink: true, wide: true, pink: true,
    body,
    footer: `<span class="mfNote">Board edits are atomic · failed ops leave state untouched</span><button class="btn accent" data-modal-close>CLOSE</button>`,
    onMount: ({ card }) => {
      let docsText = '';
      const endpoint = url;
      const snippet = card.querySelector('#mcpSnippet')?.innerText || '';
      const curl = `curl -s -X POST ${endpoint} -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;
      card.querySelector('[data-copy-endpoint]')?.addEventListener('click', () => copyText(endpoint, 'MCP ENDPOINT COPIED'));
      card.querySelector('[data-copy-snippet]')?.addEventListener('click', () => copyText(snippet, 'HERMES MCP CONFIG COPIED'));
      card.querySelector('[data-copy-curl]')?.addEventListener('click', () => copyText(curl, 'CURL PROBE COPIED'));
      card.querySelector('[data-copy-docs]')?.addEventListener('click', () => { if (docsText) copyText(docsText, 'MCP DOCS COPIED'); else toast('warn', 'NOT READY', 'docs still loading'); });
      fetch('/mcp', { cache: 'no-store' }).then((r) => r.text()).then((txt) => {
        docsText = txt;
        const pre = card.querySelector('#mcpDocsCode');
        if (pre) pre.textContent = txt;
      }).catch((err) => {
        const pre = card.querySelector('#mcpDocsCode');
        if (pre) pre.textContent = `unavailable: ${err.message || err}`;
      });
    },
  });
}

/** New issue modal. ctx: { status?, autoTitle? }. Returns created key or null. */
export function openNewIssueModal(ctx = {}) {
  if (!S.board) return;
  const cols = S.board.workflow.columns;
  const status = cols.some((c) => c.id === ctx.status) ? ctx.status : (cols[0]?.id || 'todo');
  const selIds = Array.from(S.selection).filter((id) => S.board.items.some((i) => i.id === id) && !(S.board.items.find((i) => i.id === id)?.kind === 'arrow'));
  let createdKey = null;
  openModal({
    title: 'NEW ISSUE // WORKFLOW', subtitle: 'create a tracked, linkable work item', iconName: 'plus', iconPink: true, pink: true,
    body: `
      <form id="newIssueForm" class="formGrid" autocomplete="off">
        <div class="formError" id="niError"></div>
        ${fld('TITLE', `<input class="uiIn" id="niTitle" data-autofocus maxlength="256" placeholder="Short actionable title" required value="${escapeHtml(ctx.autoTitle ? 'Untitled ' + (cols.find((c) => c.id === status)?.name || 'issue').toLowerCase() : '')}">`)}
        ${fld('DESCRIPTION', `<textarea class="uiIn" id="niDesc" rows="4" placeholder="Context, acceptance criteria, links…"></textarea>`)}
        <div class="row2">
          ${fld('LANE / STATUS', `<select class="uiIn" id="niStatus">${cols.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === status ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}</select>`)}
          ${fld('KIND', `<select class="uiIn" id="niKind">${ISSUE_KINDS.map((k) => `<option value="${k}" ${k === 'task' ? 'selected' : ''}>${k.toUpperCase()}</option>`).join('')}</select>`)}
        </div>
        <div class="row2">
          ${fld('PRIORITY', `<select class="uiIn" id="niPriority">${PRIORITIES.map((p) => `<option value="${p}" ${p === 'medium' ? 'selected' : ''}>${p.toUpperCase()}</option>`).join('')}</select>`)}
          ${fld('POINTS', `<input class="uiIn" id="niPoints" type="number" min="0" max="1000" step="0.5" value="0">`)}
        </div>
        <div class="row2">
          ${fld('ASSIGNEE', `<input class="uiIn" id="niAssignee" maxlength="64" placeholder="owner handle">`)}
          ${fld('LABELS', `<input class="uiIn" id="niLabels" placeholder="ux, sprint-3, backend">`)}
        </div>
        ${selIds.length ? `<label class="checkRow"><span>LINK ${selIds.length} SELECTED CANVAS ITEM${selIds.length === 1 ? '' : 'S'}</span><input type="checkbox" id="niLink" checked></label>` : ''}
      </form>`,
    footer: `<span class="mfNote">Enter submits · cards can be dragged between lanes</span><button class="btn" data-modal-close>CANCEL</button><button class="btn accent" data-submit-issue>CREATE ISSUE</button>`,
    focus: '[data-autofocus]',
    onMount: ({ card }) => {
      const form = card.querySelector('#newIssueForm');
      const err = card.querySelector('#niError');
      const submit = async () => {
        const title = card.querySelector('#niTitle').value.trim();
        if (!title) { err.textContent = 'title is required'; err.classList.add('show'); card.querySelector('#niTitle').focus(); return; }
        const link = card.querySelector('#niLink');
        const draft = {
          title, description: card.querySelector('#niDesc').value,
          status: card.querySelector('#niStatus').value,
          priority: card.querySelector('#niPriority').value,
          kind: card.querySelector('#niKind').value,
          assignee: card.querySelector('#niAssignee').value.trim(),
          labels: card.querySelector('#niLabels').value,
          points: Number(card.querySelector('#niPoints').value) || 0,
          item_ids: link && link.checked ? selIds : [],
        };
        const btn = card.querySelector('[data-submit-issue]');
        btn.disabled = true; btn.textContent = 'CREATING…';
        const issue = await createIssue(draft);
        btn.disabled = false; btn.textContent = 'CREATE ISSUE';
        if (!issue) { err.textContent = 'engine rejected the issue — check title and lane'; err.classList.add('show'); return; }
        createdKey = issue.key;
        S.selectedIssue = issue.key;
        hooks.workflow(); hooks.inspector();
        closeModal();
        toast('ok', 'ISSUE CREATED', `${issue.key} · ${issue.title.slice(0, 46)}`);
      };
      form.addEventListener('submit', (ev) => { ev.preventDefault(); submit(); });
      card.querySelector('[data-submit-issue]').addEventListener('click', submit);
      card.querySelector('#niTitle').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); submit(); } });
    },
    onClose: () => { if (createdKey) hooks.focusIssue?.(createdKey); },
  });
}

/** Image crop editor: drag a rectangle over the asset; values are native asset pixels. */
export function openCropImageModal(id) {
  const it = itemById(id);
  if (!it || it.kind !== 'image' || !it.asset) return;
  const meta = assetMeta(it.asset);
  if (!meta || !meta.width || !meta.height) { toast('warn', 'CROP', 'asset metadata is still loading'); return; }
  const rec = ensureAssetImage(it.asset);
  const initial = it.crop ? String(it.crop).split(',').map(Number) : null;
  let sel = initial && initial.length === 4 && initial.every(Number.isFinite)
    ? { x: initial[0], y: initial[1], w: initial[2], h: initial[3] }
    : { x: 0, y: 0, w: meta.width, h: meta.height };
  const clampSel = () => {
    sel.x = Math.max(0, Math.min(meta.width - 1, sel.x));
    sel.y = Math.max(0, Math.min(meta.height - 1, sel.y));
    sel.w = Math.max(1, Math.min(meta.width - sel.x, sel.w));
    sel.h = Math.max(1, Math.min(meta.height - sel.y, sel.h));
  };
  clampSel();
  openModal({
    title: 'CROP // IMAGE WINDOW',
    subtitle: `${meta.name || 'image'} · ${meta.width}×${meta.height} native pixels`,
    iconName: 'crop', wide: true, iconPink: true,
    body: `
      <p class="formNote">Drag a rectangle over the image to pick the window, or use the numeric fields. Apply commits the crop to this tile; the original asset is untouched.</p>
      <div class="cropStage" id="cropStage">
        <img class="cropImg" alt="" draggable="false">
        <div class="cropRect" id="cropRect"></div>
      </div>
      <div class="row2">
        <div class="field"><span class="lbl">X</span><input class="uiIn" id="cropX" type="number" min="0" max="${meta.width - 1}" step="1"></div>
        <div class="field"><span class="lbl">Y</span><input class="uiIn" id="cropY" type="number" min="0" max="${meta.height - 1}" step="1"></div>
      </div>
      <div class="row2">
        <div class="field"><span class="lbl">WIDTH</span><input class="uiIn" id="cropW" type="number" min="1" max="${meta.width}" step="1"></div>
        <div class="field"><span class="lbl">HEIGHT</span><input class="uiIn" id="cropH" type="number" min="1" max="${meta.height}" step="1"></div>
      </div>`,
    footer: `<span class="mfNote" id="cropReadout"></span><button class="btn" data-modal-close>CANCEL</button><button class="btn accent" data-apply-crop>APPLY CROP</button>`,
    onMount: ({ card }) => {
      const img = card.querySelector('.cropImg');
      img.src = `/api/blob/${encodeURIComponent(it.asset)}`;
      const stage = card.querySelector('#cropStage');
      const rectEl = card.querySelector('#cropRect');
      const readout = card.querySelector('#cropReadout');
      const inputs = ['cropX', 'cropY', 'cropW', 'cropH'].map((id) => card.querySelector(`#${id}`));
      let dragging = null;
      // The image is rendered with object-fit: contain into the stage, so the
      // visible image is a letterboxed rect inside the stage. Both pointer
      // mapping and the selection overlay must use that same rect.
      const imageRect = () => {
        const r = stage.getBoundingClientRect();
        const k = Math.min(r.width / meta.width, r.height / meta.height);
        return { left: r.left + (r.width - meta.width * k) / 2, top: r.top + (r.height - meta.height * k) / 2, w: meta.width * k, h: meta.height * k, k };
      };
      const toNative = (ev) => {
        const { left, top, k } = imageRect();
        return {
          x: Math.max(0, Math.min(meta.width - 1, Math.round((ev.clientX - left) / k))),
          y: Math.max(0, Math.min(meta.height - 1, Math.round((ev.clientY - top) / k))),
        };
      };
      const paint = () => {
        clampSel();
        const { left, top, k } = imageRect();
        const r = stage.getBoundingClientRect();
        rectEl.style.left = `${left - r.left + sel.x * k}px`;
        rectEl.style.top = `${top - r.top + sel.y * k}px`;
        rectEl.style.width = `${sel.w * k}px`;
        rectEl.style.height = `${sel.h * k}px`;
        readout.textContent = `${sel.x},${sel.y},${sel.w},${sel.h}`;
        inputs[0].value = sel.x; inputs[1].value = sel.y; inputs[2].value = sel.w; inputs[3].value = sel.h;
      };
      const syncFromInputs = () => {
        sel = { x: Number(inputs[0].value) || 0, y: Number(inputs[1].value) || 0, w: Number(inputs[2].value) || 1, h: Number(inputs[3].value) || 1 };
        paint();
      };
      inputs.forEach((inp) => inp.addEventListener('change', syncFromInputs));
      stage.addEventListener('pointerdown', (ev) => {
        const p = toNative(ev);
        dragging = { start: p, cur: p };
        stage.setPointerCapture?.(ev.pointerId);
        ev.preventDefault();
      });
      stage.addEventListener('pointermove', (ev) => {
        if (!dragging) return;
        dragging.cur = toNative(ev);
        const a = dragging.start, b = dragging.cur;
        sel = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.max(1, Math.abs(b.x - a.x)), h: Math.max(1, Math.abs(b.y - a.y)) };
        paint();
      });
      stage.addEventListener('pointerup', () => { dragging = null; });
      img.addEventListener('load', paint);
      requestAnimationFrame(paint);
      card.querySelector('[data-apply-crop]').addEventListener('click', async () => {
        const latest = itemById(id);
        if (!latest) { closeModal(); return; }
        const crop = `${sel.x},${sel.y},${sel.w},${sel.h}`;
        await runOps([{ op: 'upsert', items: [cloneItem(latest, { crop })] }], 'crop image');
        closeModal();
        hooks.inspector();
        toast('ok', 'IMAGE CROPPED', `${crop} native px`);
      });
    },
  });
}

/** Quick full edit of one issue. ctx: { key }. */
export function openEditIssueModal(ctx = {}) {
  const key = ctx.key || S.selectedIssue;
  const iss = key ? issueByKey(key) : null;
  if (!iss) { toast('warn', 'NO ISSUE', 'select a card first'); return; }
  const cols = S.board.workflow.columns;
  openModal({
    title: `EDIT ISSUE // ${iss.key}`, subtitle: iss.kind + ' · ' + iss.status, iconName: 'flow', wide: false,
    body: `
      <form id="editIssueForm" class="formGrid" autocomplete="off">
        <div class="formError" id="eiError"></div>
        ${fld('TITLE', `<input class="uiIn" id="eiTitle" data-autofocus maxlength="256" value="${escapeHtml(iss.title)}" required>`)}
        ${fld('DESCRIPTION', `<textarea class="uiIn" id="eiDesc" rows="6">${escapeHtml(iss.description)}</textarea>`)}
        <div class="row2">
          ${fld('STATUS', `<select class="uiIn" id="eiStatus">${cols.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === iss.status ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}</select>`)}
          ${fld('KIND', `<select class="uiIn" id="eiKind">${ISSUE_KINDS.map((k) => `<option value="${k}" ${k === iss.kind ? 'selected' : ''}>${k.toUpperCase()}</option>`).join('')}</select>`)}
        </div>
        <div class="row2">
          ${fld('PRIORITY', `<select class="uiIn" id="eiPriority">${PRIORITIES.map((p) => `<option value="${p}" ${p === iss.priority ? 'selected' : ''}>${p.toUpperCase()}</option>`).join('')}</select>`)}
          ${fld('POINTS', `<input class="uiIn" id="eiPoints" type="number" min="0" max="1000" step="0.5" value="${Number(iss.points) || 0}">`)}
        </div>
        <div class="row2">
          ${fld('ASSIGNEE', `<input class="uiIn" id="eiAssignee" maxlength="64" value="${escapeHtml(iss.assignee || '')}">`)}
          ${fld('LABELS', `<input class="uiIn" id="eiLabels" value="${escapeHtml((iss.labels || []).join(', '))}">`)}
        </div>
      </form>`,
    footer: `<button class="btn danger" data-edit-delete>DELETE</button><span class="mfNote" style="flex:1"></span><button class="btn" data-modal-close>CANCEL</button><button class="btn accent" data-save-issue>SAVE</button>`,
    focus: '[data-autofocus]',
    onMount: ({ card }) => {
      const err = card.querySelector('#eiError');
      const save = async () => {
        const title = card.querySelector('#eiTitle').value.trim();
        if (!title) { err.textContent = 'title is required'; err.classList.add('show'); return; }
        const btn = card.querySelector('[data-save-issue]'); btn.disabled = true; btn.textContent = 'SAVING…';
        const res = await updateIssue(iss.key, {
          title, description: card.querySelector('#eiDesc').value,
          status: card.querySelector('#eiStatus').value,
          kind: card.querySelector('#eiKind').value,
          priority: card.querySelector('#eiPriority').value,
          assignee: card.querySelector('#eiAssignee').value.trim(),
          labels: card.querySelector('#eiLabels').value,
          points: Number(card.querySelector('#eiPoints').value) || 0,
        });
        btn.disabled = false; btn.textContent = 'SAVE';
        if (!res) { err.textContent = 'engine rejected the update'; err.classList.add('show'); return; }
        closeModal(); toast('ok', 'ISSUE UPDATED', `${iss.key}`);
      };
      card.querySelector('#editIssueForm').addEventListener('submit', (ev) => { ev.preventDefault(); save(); });
      card.querySelector('[data-save-issue]').addEventListener('click', save);
      card.querySelector('[data-edit-delete]').addEventListener('click', async () => {
        const ok = await confirmModal({ title: 'DELETE ISSUE', subtitle: iss.key, iconName: 'delete', danger: true, body: `<div class="confirmBody">Delete <b>${escapeHtml(iss.key)} — ${escapeHtml(iss.title.slice(0, 60))}</b> from the workflow?<br><span class="dangerText">Canvas items stay on the board; the issue can be restored with undo.</span></div>`, confirmLabel: 'DELETE ISSUE' });
        if (!ok) return;
        closeModal(true);
        const { deleteIssue } = await import('./workflow.js');
        const r = await deleteIssue(iss.key);
        if (r) { if (S.selectedIssue === iss.key) S.selectedIssue = null; hooks.workflow(); hooks.inspector(); toast('ok', 'ISSUE DELETED', iss.key); }
      });
    },
  });
}

/** Column editor modal. ctx: { id? } — omit id to create. */
export function openColumnModal(ctx = {}) {
  if (!S.board) return;
  const existing = ctx.id ? columnById(ctx.id) : null;
  const isNew = !existing;
  const col = existing || { id: '', name: 'NEW COLUMN', color: 'cyan', wip_limit: 0 };
  let color = PALETTE.includes(col.color) ? col.color : 'cyan';
  openModal({
    title: isNew ? 'NEW COLUMN // WORKFLOW' : `EDIT COLUMN // ${col.name}`, subtitle: 'lane name · signal colour · WIP limit', iconName: 'gear',
    body: `
      <form id="colForm" class="formGrid" autocomplete="off">
        <div class="formError" id="colError"></div>
        ${fld('COLUMN NAME', `<input class="uiIn" id="colName" data-autofocus maxlength="48" value="${escapeHtml(col.name)}" required>`)}
        ${fld('SIGNAL COLOUR', swatches(color, 'data-col-color'), 'Lane top-rail colour and card accent hints.')}
        ${fld('WIP LIMIT', `<input class="uiIn" id="colWip" type="number" min="0" max="99" step="1" value="${Number(col.wip_limit) || 0}">`, 'Optional work-in-progress cap. 0 = unlimited; counts turn gold above the limit.')}
      </form>`,
    footer: isNew
      ? `<span class="mfNote">Cards can be dragged into new lanes</span><button class="btn" data-modal-close>CANCEL</button><button class="btn accent" data-save-col>ADD COLUMN</button>`
      : `<button class="btn danger" data-del-col>DELETE LANE</button><span class="mfNote" style="flex:1"></span><button class="btn" data-modal-close>CANCEL</button><button class="btn accent" data-save-col>SAVE</button>`,
    focus: '[data-autofocus]',
    onMount: ({ card }) => {
      card.querySelectorAll('[data-col-color]').forEach((b) => b.addEventListener('click', () => {
        color = b.dataset.colColor;
        card.querySelectorAll('[data-col-color]').forEach((x) => x.classList.toggle('active', x === b));
        card.querySelector('#colError').classList.remove('show');
      }));
      const err = card.querySelector('#colError');
      const save = async () => {
        const name = card.querySelector('#colName').value.trim().toUpperCase();
        if (!name) { err.textContent = 'column name is required'; err.classList.add('show'); return; }
        const wip = Math.max(0, Math.min(99, Math.round(Number(card.querySelector('#colWip').value) || 0)));
        const btn = card.querySelector('[data-save-col]'); btn.disabled = true;
        let res;
        if (isNew) res = await addColumn({ name, color, wip_limit: wip });
        else res = await updateColumn({ ...col, name, color, wip_limit: wip });
        btn.disabled = false;
        if (!res) { err.textContent = 'engine rejected the column change'; err.classList.add('show'); return; }
        closeModal(); hooks.workflow(); hooks.inspector(); toast('ok', isNew ? 'COLUMN ADDED' : 'COLUMN UPDATED', name);
      };
      card.querySelector('#colForm').addEventListener('submit', (ev) => { ev.preventDefault(); save(); });
      card.querySelector('[data-save-col]').addEventListener('click', save);
      card.querySelector('#colName').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } });
      card.querySelector('[data-del-col]')?.addEventListener('click', async () => {
        const wf = S.board.workflow;
        const n = issuesInColumn(col.id).length;
        if (wf.columns.length <= 1) { err.textContent = 'at least one workflow column is required'; err.classList.add('show'); return; }
        const others = wf.columns.filter((c) => c.id !== col.id);
        const moveTo = others[0]?.id || '';
        if (n > 0) {
          const ok = await confirmModal({
            title: 'DELETE LANE', subtitle: `${col.name} · ${n} card${n === 1 ? '' : 's'}`, iconName: 'delete', danger: true,
            body: `<div class="confirmBody">Delete lane <b>${escapeHtml(col.name)}</b> and move its <b>${n}</b> card${n === 1 ? '' : 's'} to:</div><div class="field" style="margin-top:9px"><select class="uiIn" id="colMoveTo">${others.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('')}</select></div>`,
            confirmLabel: 'DELETE AND MOVE',
            onMount: ({ card: c2 }) => { const sel = c2.querySelector('#colMoveTo'); if (sel) { sel.value = moveTo; sel.addEventListener('change', () => { selectedDest = sel.value; }); } },
          });
          if (!ok) return;
          closeModal(true);
          const r = await deleteColumn(col.id, selectedDest || moveTo);
          if (r) { hooks.workflow(); hooks.inspector(); toast('ok', 'LANE DELETED', `${col.name} · cards moved`); }
        } else {
          const ok = await confirmModal({ title: 'DELETE LANE', subtitle: col.name, iconName: 'delete', danger: true, body: `<div class="confirmBody">Delete empty lane <b>${escapeHtml(col.name)}</b>? This can be undone.</div>`, confirmLabel: 'DELETE LANE' });
          if (!ok) return;
          closeModal(true);
          const r = await deleteColumn(col.id, moveTo);
          if (r) { hooks.workflow(); hooks.inspector(); toast('ok', 'LANE DELETED', col.name); }
        }
      });
    },
  });
  let selectedDest = '';
}
