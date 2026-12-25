// Toasts, modal host, clipboard helpers — framework-free DOM UI primitives.
import { S } from './state.js';
import { icon, fillIcons } from './icons.js';
import { escapeHtml } from './geo.js';

const toastHost = () => document.getElementById('toasts');

/** kind: ok | err | warn | mcp | info */
export function toast(kind = 'info', title, body, ttl = 4600) {
  const host = toastHost();
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<div class="tBody"><span class="tTitle">${escapeHtml(title || '')}</span>${escapeHtml(body || '')}</div><button class="tX" aria-label="Dismiss">×</button>`;
  el.querySelector('.tX').addEventListener('click', () => remove());
  const remove = () => { el.style.opacity = '0'; el.style.transition = 'opacity .14s'; setTimeout(() => el.remove(), 150); };
  host.appendChild(el);
  while (host.children.length > 5) host.firstElementChild.remove();
  let timer = setTimeout(remove, ttl);
  el.addEventListener('mouseenter', () => { clearTimeout(timer); timer = null; });
  el.addEventListener('mouseleave', () => { clearTimeout(timer); timer = setTimeout(remove, 1800); });
  return el;
}

let modalState = null;

export function modalOpen() { return !!modalState; }
export function refreshModalIcons(root = document.getElementById('modalRoot')) { fillIcons(root); }

/**
 * Generic modal renderer. `body` is trusted internal HTML. onMount(refs), onClose(), focus selector via refs.
 */
export function openModal(opts) {
  const root = document.getElementById('modalRoot');
  if (!root) return;
  closeModal(true);
  const { title, subtitle = '', iconName = 'spark', iconPink = false, wide = false, pink = false, body = '', footer = '', onMount = null, onClose = null, focus = null, className = '' } = opts;
  const cardClass = `modalCard${wide ? ' wide' : ''}${pink ? ' pink' : ''}${className ? ' ' + className : ''}`;
  root.innerHTML = `
    <div class="modalBackdrop" data-modal-backdrop>
      <div class="${cardClass}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title || 'Dialog')}" tabindex="-1">
        <div class="modalHead">
          <span class="mhGlyph${iconPink ? ' pink' : ''}" data-ic="${escapeHtml(iconName)}"></span>
          <div class="mhTxt"><h3 class="mhTitle">${escapeHtml(title || '')}</h3>${subtitle ? `<span class="mhSub">${escapeHtml(subtitle)}</span>` : ''}</div>
          <button class="mhClose" data-modal-close aria-label="Close"><span data-ic="close"></span></button>
        </div>
        <div class="modalBody">${body}</div>
        ${footer ? `<div class="modalFoot">${footer}</div>` : ''}
      </div>
    </div>`;
  root.classList.add('active');
  S.modalOpen = true;
  fillIcons(root);
  const backdrop = root.querySelector('[data-modal-backdrop]');
  const card = root.querySelector('.modalCard');
  backdrop.addEventListener('mousedown', (ev) => { if (ev.target === backdrop) closeModal(); });
  root.querySelectorAll('[data-modal-close]').forEach((b) => b.addEventListener('click', () => closeModal()));
  modalState = {
    root, card, onClose,
    returnFocus: document.activeElement && document.activeElement.classList?.contains('x') ? null : document.activeElement,
  };
  const keyHandler = (ev) => {
    if (!modalState) return;
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeModal(); return; }
    if (ev.key === 'Tab') {
      const foc = Array.from(card.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
        .filter((el) => !el.disabled && el.offsetParent !== null);
      if (!foc.length) { ev.preventDefault(); return; }
      const first = foc[0], last = foc[foc.length - 1];
      if (ev.shiftKey && (document.activeElement === first || !card.contains(document.activeElement))) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && (document.activeElement === last || !card.contains(document.activeElement))) { ev.preventDefault(); first.focus(); }
    }
  };
  window.addEventListener('keydown', keyHandler, true);
  modalState.keyHandler = keyHandler;
  if (onMount) onMount({ root, card, close: closeModal });
  if (focus) {
    const el = card.querySelector(focus) || card;
    if (el) setTimeout(() => { try { el.focus({ preventScroll: true }); } catch { /* ignore */ } }, 30);
  }
}

export function closeModal(silent = false) {
  const root = document.getElementById('modalRoot');
  if (!root) { S.modalOpen = false; return; }
  const st = modalState;
  modalState = null;
  root.classList.remove('active');
  root.innerHTML = '';
  S.modalOpen = false;
  if (st) {
    if (st.keyHandler) window.removeEventListener('keydown', st.keyHandler, true);
    if (!silent) {
      try { st.onClose?.(); } catch (err) { console.error(err); }
      if (st.returnFocus && typeof st.returnFocus.focus === 'function') {
        try { st.returnFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    }
  }
}

/** Small confirmation modal. Resolves true/false. */
export function confirmModal({ title, subtitle = '', body = '', confirmLabel = 'CONFIRM', accent = false, danger = false, onMount = null }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => { if (settled) return; settled = true; resolve(v); };
    openModal({
      title, subtitle, iconName: danger ? 'delete' : 'help', iconPink: danger || accent, pink: danger || accent,
      body,
      footer: `<button class="btn" data-modal-close>CANCEL</button><button class="btn ${danger ? 'danger' : (accent ? 'accent' : 'lime')}" data-confirm>${escapeHtml(confirmLabel)}</button>`,
      focus: '[data-confirm]',
      onMount: (refs) => {
        refs.root.querySelector('[data-confirm]').addEventListener('click', () => { finish(true); closeModal(); });
        onMount?.(refs);
      },
      onClose: () => finish(false),
    });
  });
}

export async function copyText(text, okTitle = 'COPIED') {
  try {
    await navigator.clipboard.writeText(text);
    toast('ok', okTitle, String(text).slice(0, 90));
  } catch {
    // fallback textarea
    try {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      toast('ok', okTitle, 'clipboard unavailable — copied via fallback');
    } catch { toast('err', 'COPY FAILED', 'clipboard unavailable'); }
  }
}

/**
 * Write a CyberApple Board payload to the OS clipboard as plain text.
 * The native `paste` event in app.js reads it back — one clipboard,
 * no separate board clipboard.
 */
export function writeBoardClipboard(items) {
  const payload = JSON.stringify({ app: 'CyberAppleBoard', items });
  try {
    navigator.clipboard.writeText(payload).catch(() => {
      // Fallback for non-secure contexts: write via a hidden textarea.
      const ta = document.createElement('textarea');
      ta.value = payload; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
    });
  } catch {
    // Fallback for non-secure contexts: write via a hidden textarea.
    const ta = document.createElement('textarea');
    ta.value = payload; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
}
