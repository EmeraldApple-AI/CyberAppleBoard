// Jira-style workflow board: columns, cards, drag-and-drop lanes, ordering, inline selection.
import { S, hooks, issueByKey } from './state.js';
import { PRIORITY_COLORS, hex, escapeHtml, formatAge, parseList, newId } from './geo.js';
import { runOps } from './actions.js';
import { icon, fillIcons } from './icons.js';

export function issueCounts() {
  const counts = {};
  const wf = S.board?.workflow;
  if (!wf) return counts;
  for (const c of wf.columns) counts[c.id] = 0;
  for (const i of wf.issues) counts[i.status] = (counts[i.status] || 0) + 1;
  return counts;
}
export function issuesInColumn(colId) {
  if (!S.board) return [];
  return S.board.workflow.issues.filter((i) => i.status === colId).sort((a, b) => (a.order || 0) - (b.order || 0));
}

function fullIssue(iss, patch = {}) {
  const out = {
    key: iss.key, title: iss.title, description: iss.description, status: iss.status, priority: iss.priority,
    kind: iss.kind, assignee: iss.assignee, labels: Array.isArray(iss.labels) ? iss.labels.slice() : parseList(iss.labels || ''),
    points: Number.isFinite(Number(iss.points)) ? Number(iss.points) : 0,
    item_ids: Array.isArray(iss.item_ids) ? iss.item_ids.slice() : [],
    order: Number.isFinite(Number(iss.order)) ? Number(iss.order) : 0,
    created_ms: iss.created_ms || 0, updated_ms: iss.updated_ms || 0,
    ...patch,
  };
  if (!Array.isArray(out.labels)) out.labels = parseList(out.labels || '');
  return out;
}

export function updateIssue(key, patch) {
  const cur = issueByKey(key);
  if (!cur) return Promise.resolve(null);
  const issue = fullIssue(cur, patch);
  return runOps([{ op: 'issue_upsert', issue }], `edit ${key}`);
}

export function updateIssueStatus(key, status, order = undefined) {
  const cur = issueByKey(key);
  if (!cur || !S.board.workflow.columns.some((c) => c.id === status)) return Promise.resolve(null);
  return runOps([{ op: 'issue_move', key, status, ...(order === undefined ? {} : { order }) }], `move ${key} → ${status}`);
}

/** Append a card to the end of target lane (or place at numeric order). */
export function moveIssue(key, status, order = undefined) {
  return updateIssueStatus(key, status, order);
}

export async function createIssue(draft = {}) {
  if (!S.board) return null;
  const payload = {
    op: 'issue_create',
    title: String(draft.title || '').trim(),
    description: String(draft.description || ''),
    status: draft.status || S.board.workflow.columns[0]?.id || 'todo',
    priority: draft.priority || 'medium',
    kind: draft.kind || 'task',
    assignee: String(draft.assignee || ''),
    labels: Array.isArray(draft.labels) ? draft.labels : parseList(draft.labels || ''),
    points: Number(draft.points) || 0,
    item_ids: Array.isArray(draft.item_ids) ? draft.item_ids : [],
  };
  if (!payload.title) return null;
  const resp = await runOps([payload], 'create issue');
  const key = resp?.created_issue_keys?.[0] || null;
  return key ? issueByKey(key) : null;
}

export function deleteIssue(key) {
  return runOps([{ op: 'issue_delete', key }], `delete ${key}`);
}

export function addColumn(column) {
  const col = { id: '', name: 'NEW COLUMN', color: 'cyan', wip_limit: 0, ...column };
  if (!col.id) col.id = newId('col');
  return runOps([{ op: 'column_add', column: col }], 'add column');
}
export function updateColumn(column) {
  return runOps([{ op: 'column_update', column: fullColumn(column) }], `edit column ${column.id}`);
}
export function deleteColumn(id, moveTo = undefined) {
  if (S.board.workflow.columns.length <= 1) return Promise.resolve(null);
  const payload = { op: 'column_delete', id };
  if (moveTo !== undefined) payload.move_to = moveTo;
  return runOps([payload], `delete column ${id}`);
}
function fullColumn(c) {
  return { id: c.id, name: String(c.name || '').slice(0, 48), color: c.color || 'cyan', wip_limit: Math.max(0, Math.min(99, Number(c.wip_limit) || 0)) };
}

/** Compute order value so `key` lands at `index` within destination lanes (index excluding the key itself). */
function orderAtIndex(destColId, key, index) {
  const siblings = issuesInColumn(destColId).filter((i) => i.key !== key);
  const clamped = Math.max(0, Math.min(siblings.length, index));
  const prev = siblings[clamped - 1] || null;
  const next = siblings[clamped] || null;
  if (prev && next) return (prev.order + next.order) / 2;
  if (prev) return prev.order + 1;
  if (next) return next.order - 1;
  return 0;
}

export async function moveIssueByDrop(key, destColId, index) {
  const cur = issueByKey(key);
  if (!cur || !S.board.workflow.columns.some((c) => c.id === destColId)) return null;
  const order = orderAtIndex(destColId, key, index);
  return updateIssueStatus(key, destColId, order);
}

export async function moveSelectedLane(dir) {
  const key = S.selectedIssue; const cur = key ? issueByKey(key) : null;
  if (!cur) return;
  const cols = S.board.workflow.columns;
  const idx = cols.findIndex((c) => c.id === cur.status);
  const next = cols[idx + dir];
  if (!next) return;
  const order = orderAtIndex(next.id, key, Number.MAX_SAFE_INTEGER);
  await updateIssueStatus(key, next.id, order);
  hooks.workflow(); hooks.inspector();
}

export async function reorderSelected(dir) {
  const key = S.selectedIssue; const cur = key ? issueByKey(key) : null;
  if (!cur) return;
  const sib = issuesInColumn(cur.status);
  const idx = sib.findIndex((i) => i.key === key);
  const target = idx + dir;
  if (target < 0 || target >= sib.length) return;
  // Move relative to neighbour: placing halfway between the neighbour and its outward neighbour.
  const neighbor = sib[target];
  const outward = sib[target + dir];
  let order;
  if (dir < 0) order = outward ? (neighbor.order + outward.order) / 2 : neighbor.order - 1;
  else order = outward ? (neighbor.order + outward.order) / 2 : neighbor.order + 1;
  await updateIssueStatus(key, cur.status, order);
  hooks.workflow(); hooks.inspector();
}

export async function addIssueAt(colId) {
  const key = await createIssue({ title: `New ${S.board.workflow.columns.find((c) => c.id === colId)?.name || 'issue'}`.replace(/^New /, 'Untitled '), status: colId });
  return key;
}

export function attachWorkflowInteractions() {
  const board = document.getElementById('wfBoard');
  const search = document.getElementById('wfSearch');
  if (board) {
    board.addEventListener('click', (ev) => {
      const add = ev.target.closest('[data-add-card]');
      if (add) { hooks.command?.('newIssue', { status: add.dataset.addCard, autoTitle: true }); return; }
      const gear = ev.target.closest('[data-col-gear]');
      if (gear) { hooks.command?.('editColumn', { id: gear.dataset.colGear }); return; }
      if (S.wfDrag) return;
      const cardEl = ev.target.closest('.wfCard');
      if (!cardEl) return;
      const key = cardEl.dataset.key;
      if (S.selectedIssue === key) return;
      S.selectedIssue = key;
      hooks.workflow(); hooks.inspector();
    });
    board.addEventListener('dblclick', (ev) => {
      const cardEl = ev.target.closest('.wfCard');
      if (cardEl) hooks.command?.('editIssue', { key: cardEl.dataset.key });
    });
    board.addEventListener('dragstart', (ev) => {
      const cardEl = ev.target.closest('.wfCard');
      if (!cardEl) return;
      const key = cardEl.dataset.key;
      S.wfDrag = key; S.wfDrop = null;
      ev.dataTransfer.effectAllowed = 'move';
      try { ev.dataTransfer.setData('text/plain', key); ev.dataTransfer.setData('application/x-cyberapple', key); } catch { /* ignore */ }
      requestAnimationFrame(() => cardEl.classList.add('dragging'));
    });
    board.addEventListener('dragend', () => {
      S.wfDrag = null; S.wfDrop = null;
      board.querySelectorAll('.wfCard.dropBefore,.wfCard.dropAfter,.wfCard.dragging').forEach((el) => el.classList.remove('dropBefore', 'dropAfter', 'dragging'));
      board.querySelectorAll('.wfCol.dropTarget').forEach((el) => el.classList.remove('dropTarget'));
    });
    board.addEventListener('dragover', (ev) => {
      if (!S.wfDrag) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      const colEl = ev.target.closest?.('.wfCol');
      if (!colEl) return;
      const colId = colEl.dataset.col;
      board.querySelectorAll('.wfCol.dropTarget').forEach((el) => { if (el !== colEl) el.classList.remove('dropTarget'); });
      colEl.classList.add('dropTarget');
      const cards = Array.from(colEl.querySelectorAll('.wfCard:not(.dragging):not(.wfHideCard)'));
      cards.forEach((c) => c.classList.remove('dropBefore', 'dropAfter'));
      const targetCard = ev.target.closest?.('.wfCard');
      let index = cards.length;
      let marker = null;
      if (targetCard && !targetCard.classList.contains('dragging') && !targetCard.classList.contains('wfHideCard')) {
        const rect = targetCard.getBoundingClientRect();
        const before = ev.clientY < rect.top + rect.height * 0.5;
        const pos = cards.indexOf(targetCard);
        if (pos >= 0) { index = before ? pos : pos + 1; marker = { el: targetCard, before }; }
      } else if (cards.length) {
        // pointer over empty space below cards: append at end; highlight last card lower edge
        marker = { el: cards[cards.length - 1], before: false };
      }
      if (marker) marker.el.classList.add(marker.before ? 'dropBefore' : 'dropAfter');
      S.wfDrop = { key: S.wfDrag, colId, index };
    });
    board.addEventListener('drop', (ev) => {
      if (!S.wfDrag) return;
      ev.preventDefault();
      const drop = S.wfDrop || { key: S.wfDrag, colId: null, index: 0 };
      const key = S.wfDrag;
      const colEl = ev.target.closest?.('.wfCol');
      let dest = drop.colId || colEl?.dataset.col || null;
      if (!dest) return;
      let idx = drop.index;
      if (colEl && colEl.dataset.col !== drop.colId) {
        // drop event target resolved to a different column; recompute index from DOM
        const cards = Array.from(colEl.querySelectorAll('.wfCard:not(.dragging):not(.wfHideCard)'));
        const tc = ev.target.closest?.('.wfCard');
        idx = tc ? aindexCard(cards, tc, ev.clientY) : cards.length;
      }
      S.wfDrag = null; S.wfDrop = null;
      board.querySelectorAll('.wfCard.dropBefore,.wfCard.dropAfter,.wfCard.dragging').forEach((el) => el.classList.remove('dropBefore', 'dropAfter', 'dragging'));
      board.querySelectorAll('.wfCol.dropTarget').forEach((el) => el.classList.remove('dropTarget'));
      moveIssueByDrop(key, dest, idx).then((r) => { if (r) { hooks.workflow(); hooks.inspector(); } });
    });
    function aindexCard(cards, tc, clientY) {
      const rect = tc.getBoundingClientRect();
      const pos = cards.indexOf(tc);
      return (clientY < rect.top + rect.height * 0.5) ? pos : pos + 1;
    }
  }
  if (search) {
    search.addEventListener('input', () => {
      S.wfQuery = search.value;
      applyWorkflowFilter();
    });
  }
  window.addEventListener('keydown', (ev) => {
    if (S.mode !== 'workflow' || S.modalOpen) return;
    const t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (ev.key === 'Escape' && S.selectedIssue) {
      S.selectedIssue = null; hooks.workflow(); hooks.inspector(); return;
    }
    if (ev.key === 'Enter' && S.selectedIssue) { ev.preventDefault(); hooks.command?.('editIssue', { key: S.selectedIssue }); return; }
    if (ev.altKey && S.selectedIssue && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault(); moveSelectedLane(ev.key === 'ArrowLeft' ? -1 : 1); return;
    }
    if (ev.altKey && S.selectedIssue && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
      ev.preventDefault(); reorderSelected(ev.key === 'ArrowUp' ? -1 : 1); return;
    }
  });
}

function applyWorkflowFilter() {
  const board = document.getElementById('wfBoard');
  if (!board) return;
  const q = String(S.wfQuery || '').trim().toLowerCase();
  board.querySelectorAll('.wfCard').forEach((el) => {
    el.classList.toggle('wfHideCard', !!q && !(el.dataset.search || '').includes(q));
  });
  // empty states remain; hide message text when query active? fine.
}

function matchesQuery(iss, q) {
  if (!q) return true;
  const hay = [iss.key, iss.title, iss.description, iss.assignee, iss.kind, iss.priority, ...(iss.labels || [])].join(' ').toLowerCase();
  return hay.includes(q);
}

function stat(label, value, cls = '') {
  return `<span class="wfStat ${cls}">${escapeHtml(label)}<b>${value}</b></span>`;
}

function cardHTML(iss, q) {
  const color = hex(PRIORITY_COLORS[iss.priority] || 'steel');
  const kindCls = iss.kind === 'task' ? '' : ` ${iss.kind}`;
  const hide = q && !matchesQuery(iss, q) ? ' wfHideCard' : '';
  const searchAttr = escapeHtml([iss.key, iss.title, iss.description, iss.assignee, iss.kind, iss.priority, ...(iss.labels || [])].join(' ').toLowerCase());
  const labels = iss.labels || [];
  const labelTags = labels.slice(0, 3).map((t) => `<span class="wfTag">${escapeHtml(t)}</span>`).join('') + (labels.length > 3 ? `<span class="wfTag">+${labels.length - 3}</span>` : '');
  const linked = (iss.item_ids || []).length;
  const owner = (iss.assignee || '').trim().slice(0, 1).toUpperCase() || '·';
  const doneCls = iss.status === 'done' ? ' done' : '';
  const selCls = S.selectedIssue === iss.key ? ' selected' : '';
  return `<article class="wfCard${doneCls}${selCls}${hide}" data-key="${escapeHtml(iss.key)}" data-search="${searchAttr}" style="--p:${color}" draggable="true" title="${escapeHtml(iss.title)}" aria-label="${escapeHtml(iss.key + ' ' + iss.title)}">
    <div class="wfCardTop"><span class="wfKey">${escapeHtml(iss.key)}</span><span class="wfKind${kindCls}">${escapeHtml(iss.kind)}</span><span class="wfPri">${escapeHtml(iss.priority)}</span></div>
    <h4 class="wfCardTitle">${escapeHtml(iss.title)}</h4>
    ${iss.description ? `<p class="wfCardDesc">${escapeHtml(iss.description.replace(/\n/g, ' '))}</p>` : ''}
    <div class="wfCardMeta">${labelTags}${Number(iss.points) ? `<span class="wfPts">${Number(iss.points)} pt</span>` : ''}${linked ? `<span class="wfLnk" title="${linked} linked canvas item${linked === 1 ? '' : 's'}">${icon('link', 9)}<span>${linked}</span></span>` : ''}<span class="wfOwner" title="assignee: ${escapeHtml(iss.assignee || 'unassigned')}">${escapeHtml(owner)}</span></div>
    <div class="wfCardFoot"><span class="age">upd ${formatAge(iss.updated_ms || iss.created_ms)}</span><span>${escapeHtml((iss.description || '').length ? 'notes' : 'quick card')}</span></div>
  </article>`;
}

function columnHTML(col, counts, q) {
  const issues = issuesInColumn(col.id);
  const n = issues.length;
  const over = col.wip_limit > 0 && n > col.wip_limit;
  const cards = issues.map((i) => cardHTML(i, q)).join('');
  const body = cards || `<div class="wfEmpty">NO CARDS IN LANE</div>`;
  return `<section class="wfCol" data-col="${escapeHtml(col.id)}" style="--c:${hex(col.color)}">
    <div class="wfColHead">
      <span class="wfColName" title="${escapeHtml(col.name)}">${escapeHtml(col.name)}</span>
      <span class="wfColCount${over ? ' over' : ''}" title="${over ? `WIP breach · limit ${col.wip_limit}` : `${n} card${n === 1 ? '' : 's'}${col.wip_limit ? ' · WIP limit ' + col.wip_limit : ''}`}">${col.wip_limit > 0 ? `${n}/${col.wip_limit}` : n}</span>
      <button class="wfColGear" data-col-gear="${escapeHtml(col.id)}" title="Edit column"><span data-ic="gear" data-size="13"></span></button>
    </div>
    <div class="wfCards">${body}<button class="wfAddCard" data-add-card="${escapeHtml(col.id)}" title="Create a card in this lane"><span data-ic="plus" data-size="11"></span> NEW CARD</button></div>
  </section>`;
}

export function renderWorkflow() {
  if (!S.board) return;
  const board = document.getElementById('wfBoard');
  const stats = document.getElementById('wfStats');
  const sub = document.getElementById('wfSub');
  if (!board) return;
  const wf = S.board.workflow;
  const q = String(S.wfQuery || '').trim().toLowerCase();
  const counts = issueCounts();
  const done = counts.done || 0;
  const total = wf.issues.length;
  const breach = wf.columns.filter((c) => c.wip_limit > 0 && (counts[c.id] || 0) > c.wip_limit).length;
  const openPts = wf.issues.filter((i) => i.status !== 'done').reduce((a, i) => a + (Number(i.points) || 0), 0);
  if (stats) {
    stats.innerHTML = `${stat('TOTAL', total)}${stat('OPEN', total - done)}${stat('DONE', done, 'done')}${stat('WIP BREACH', breach, breach ? 'warn' : '')}${stat('OPEN PT', openPts)}`;
  }
  if (sub) sub.textContent = `// ${S.board.title || 'project pipeline'} · ${wf.columns.length} lanes · drag cards`;
  const scrollTops = new Map();
  board.querySelectorAll('.wfCol').forEach((el) => { const list = el.querySelector('.wfCards'); if (list) scrollTops.set(el.dataset.col, list.scrollTop); });
  const scrollLeft = board.scrollLeft;
  board.innerHTML = wf.columns.map((c) => columnHTML(c, counts, q)).join('');
  fillIcons(board);
  board.querySelectorAll('.wfCol').forEach((el) => {
    const list = el.querySelector('.wfCards');
    const prev = scrollTops.get(el.dataset.col);
    if (list && prev) list.scrollTop = prev;
  });
  board.scrollLeft = scrollLeft;
  // The dragged card reference may vanish on re-render; drop is driven by S.wfDrag / S.wfDrop data.
}
