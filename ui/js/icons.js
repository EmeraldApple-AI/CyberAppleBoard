// Minimal inline icon set — hand-authored for CyberApple Board, no external assets.
const P = {
  new: '<path d="M6 3h9l5 5v13H6z"/><path d="M15 3v5h5"/><path d="M12 11v6M9 14h6"/>',
  open: '<path d="M3 7V4h7l2 2h9v13H3z"/><path d="M3 9h21"/>',
  save: '<path d="M5 3h12l3 4v14H4V3z"/><path d="M8 3v6h8V3"/><path d="M8 13h8v7H8z"/>',
  saveAs: '<path d="M5 3h12l3 4v14H5z"/><path d="M8 3v5h6"/><path d="M15 13v8M11 17h8"/>',
  undo: '<path d="M9 6L4 11l5 5"/><path d="M4 11h9a6 6 0 0 1 6 6v1"/>',
  redo: '<path d="M15 6l5 5-5 5"/><path d="M20 11h-9a6 6 0 0 0-6 6v1"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="M11 8v6M8 11h6M16 16l4 4"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="M8 11h6M16 16l4 4"/>',
  fit: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
  select: '<path d="M4 3l14 9-6 1 4 6-2 1-4-6-4 4z"/>',
  pan: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  sticky: '<path d="M5 3h14v11l-4 4H5zM15 18v-5h4"/>',
  text: '<path d="M5 5h14M12 5v14"/>',
  title: '<path d="M4 5h16M12 5v9M7 18h10"/>',
  shape: '<path d="M12 3l9 9-9 9-9-9z"/>',
  link: '<path d="M8 5h11v11H8zM12 8v5M9 11h6"/><path d="M6 8v11h11"/>',
  image: '<path d="M3 5h18v14H3z"/><path d="M3 16l5-5 4 4 3-3 4 4"/><circle cx="8" cy="9" r="1.5"/>',
  connect: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M7.8 16.2L16.2 7.8"/>',
  arrow: '<path d="M4 12h15M13 7l6 5-6 5"/>',
  board: '<path d="M4 4h7v6H4zM13 4h7v6h-7zM4 14h7v6H4zM13 14h7v6h-7z"/>',
  flow: '<path d="M4 4h5v16H4zM10 4h5v9h-5zM16 4h4v12h-4z"/>',
  mcp: '<path d="M12 2l8 5v10l-8 5-8-5V7z"/><path d="M12 8v8M8.5 10.5h7"/>',
  crop: '<rect x="4" y="4" width="16" height="16" fill="none"/><path d="M4 10h16M10 4v16" fill="none"/><rect x="8" y="8" width="8" height="8" fill="none"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 1-1.5 1.5-1.5 3M12 17.3v.2"/>',
  collapse: '<path d="M4 4h16v16H4zM15 4v16M9 9l-3 3 3 3"/>',
  copy: '<path d="M8 8h11v11H8zM5 16V5h11"/>',
  delete: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  duplicate: '<path d="M8 4h11v11"/><path d="M6 8h11v12H6z"/>',
  lock: '<path d="M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<path d="M6 11h12v9H6zM8 11V8a4 4 0 0 1 7-2.5"/>',
  collage: '<path d="M3 4h8v7H3zM13 4h7v7h-7zM3 13h8v7H3zM13 13h7v7h-7z"/>',
  alignLeft: '<path d="M4 3v18M8 7h11v4H8zM8 14h7v4H8z"/>',
  alignCenterX: '<path d="M12 3v18M6 7h12v4H6zM8 14h8v4H8z"/>',
  alignRight: '<path d="M20 3v18M5 7h11v4H5zM9 14h7v4H9z"/>',
  alignTop: '<path d="M3 4h18M7 8h4v11H7zM14 8h4v7h-4z"/>',
  alignMiddleY: '<path d="M3 12h18M7 6h4v12H7zM14 8h4v8h-4z"/>',
  alignBottom: '<path d="M3 20h18M7 5h4v11H7zM14 9h4v7h-4z"/>',
  distributeX: '<path d="M4 4v16M20 4v16M9 7h2v10H9zM13 7h2v10h-2z"/>',
  distributeY: '<path d="M4 4h16M4 20h16M7 9h10v2H7zM9 13h10v2H9z"/>',
  gridLayout: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>',
  autoflow: '<path d="M3 7h6v5H3zM15 12h6v5h-6z"/><path d="M9 9.5l6 3M15 9.5v3h-3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  gear: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2.7v3M12 18.3v3M2.7 12h3M18.3 12h3M5.4 5.4l2.1 2.1M16.5 16.5l2.1 2.1M5.4 18.6l2.1-2.1M16.5 7.5l2.1-2.1"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M16 16l4.5 4.5"/>',
  close: '<path d="M5 5l14 14M19 5L5 19"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M8 6H5v13h13v-3"/>',
  check: '<path d="M4 12l5 5L20 5"/>',
  spark: '<path d="M12 3v5M12 16v5M4 12h5M15 12h5M6 6l3 3M15 15l3 3M18 6l-3 3M9 15l-3 3"/>',
};

export function icon(name, size = 16) {
  const body = P[name];
  if (!body) return '';
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${body}</svg>`;
}

export function fillIcons(root = document) {
  root.querySelectorAll('[data-ic]').forEach((el) => {
    const name = el.dataset.ic;
    if (el.dataset.icDone === '1') return;
    el.innerHTML = icon(name, Number(el.dataset.size || 16));
    el.dataset.icDone = '1';
  });
}
