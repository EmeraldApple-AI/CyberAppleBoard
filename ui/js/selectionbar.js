// Floating selection command bar over the canvas (duplicate / delete / lock / group / align / collage / flow).
import { S, hooks, itemById } from './state.js';
import { selectedBaseItems, isArrow } from './geo.js';
import {
  duplicateSelection, deleteSelection, toggleLockSelection, groupSelection, ungroupSelection,
  alignSelection, autoCollageSelection, autoFlowSelection,
} from './actions.js';
import { fillIcons } from './icons.js';
import { toast } from './ui.js';

let bound = false;

function iconBtn(action, iconName, title, extraClass = '') {
  return `<button class="selBtn icon${extraClass ? ' ' + extraClass : ''}" data-sel="${action}" title="${title}" aria-label="${title}"><span data-ic="${iconName}" data-size="14"></span></button>`;
}

function build() {
  const sel = S.board ? S.board.items.filter((i) => S.selection.has(i.id)) : [];
  if (!sel.length || S.mode !== 'canvas') return '';
  const base = selectedBaseItems(S.board.items, S.selection);
  const arrows = sel.filter(isArrow).length;
  const allLocked = base.length > 0 && base.every((i) => i.locked);
  const grouped = base.some((i) => i.group);
  // Values must match alignSelection(): left|centerX|right|top|middleY|bottom|distributeX|distributeY.
  const alignSet = [['left', 'alignLeft', 'ALIGN LEFT'], ['centerX', 'alignCenterX', 'ALIGN CENTER X'], ['right', 'alignRight', 'ALIGN RIGHT'], ['top', 'alignTop', 'ALIGN TOP'], ['middleY', 'alignMiddleY', 'ALIGN MIDDLE Y'], ['bottom', 'alignBottom', 'ALIGN BOTTOM']];
  const distSet = [['distributeX', 'distributeX', 'DISTRIBUTE X'], ['distributeY', 'distributeY', 'DISTRIBUTE Y']];
  const parts = [];
  parts.push(`<span class="selCount">${sel.length} SELECTED${arrows ? ' · ' + arrows + ' LINK' : ''}</span>`);
  parts.push(iconBtn('duplicate', 'duplicate', 'Duplicate selection — Ctrl+D'));
  parts.push(iconBtn('delete', 'delete', 'Delete selection — Del'));
  parts.push(`<span class="selSep"></span>`);
  if (base.length) parts.push(iconBtn('lock', base.some((i) => i.locked) ? 'unlock' : 'lock', allLocked ? 'Unlock selection' : 'Lock selection'));
  if (base.length > 1 && base.some((i) => !i.group)) parts.push(iconBtn('group', 'select', 'Group selection — Ctrl+G'));
  if (grouped) parts.push(iconBtn('ungroup', 'unlock', 'Ungroup selection — Ctrl+Shift+G'));
  if (base.length > 1) {
    parts.push(`<span class="selSep"></span>`);
    for (const [a, ic, ti] of alignSet) parts.push(iconBtn('align:' + a, ic, ti));
    if (base.length > 2) for (const [a, ic, ti] of distSet) parts.push(iconBtn('align:' + a, ic, ti));
  }
  if (base.length > 1) {
    parts.push(`<span class="selSep"></span>`);
    parts.push(`<button class="selBtn accent" data-sel="collage" title="Auto-grid the selected images into a collage — Ctrl+E"><span data-ic="collage" data-size="14"></span>COLLAGE</button>`);
    parts.push(`<button class="selBtn lime" data-sel="autoflow" title="Auto-wire flow across the selected nodes"><span data-ic="autoflow" data-size="14"></span>AUTO FLOW</button>`);
  }
  return parts.join('');
}

export function renderSelectionBar() {
  const root = document.getElementById('selectionBar');
  if (!root) return;
  const html = build();
  if (root._last === html) return;
  root._last = html;
  root.innerHTML = html;
  root.classList.toggle('hidden', !html);
  if (html) fillIcons(root);
}

function onClick(ev) {
  const btn = ev.target.closest('button[data-sel]');
  if (!btn) return;
  const sel = btn.dataset.sel;
  if (sel === 'duplicate') duplicateSelection();
  else if (sel === 'delete') deleteSelection();
  else if (sel === 'lock') toggleLockSelection();
  else if (sel === 'group') groupSelection();
  else if (sel === 'ungroup') ungroupSelection();
  else if (sel === 'collage') autoCollageSelection();
  else if (sel === 'autoflow') autoFlowSelection();
  else if (sel.startsWith('align:')) alignSelection(sel.slice(6));
}

export function attachSelectionBar() {
  if (bound) return;
  bound = true;
  const root = document.getElementById('selectionBar');
  if (root) root.addEventListener('click', onClick);
  hooks.selectionBar = renderSelectionBar;
  renderSelectionBar();
}
