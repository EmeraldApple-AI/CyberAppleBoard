// HTTP bridge between the embedded UI and the local Rust server. No framework, no build step.
const enc = new TextEncoder();
const CLIENT_ID = (() => {
  const a = new Uint8Array(10);
  (globalThis.crypto || { getRandomValues: (x) => { for (let i = 0; i < x.length; i++) x[i] = (i * 251 + 17) & 255; return x; } }).getRandomValues(a);
  return 'ui_' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
})();

async function parseBody(res) {
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || text.slice(0, 400) || `HTTP ${res.status} ${res.statusText}`;
    const err = new Error(String(msg));
    err.status = res.status;
    throw err;
  }
  return data;
}

async function jsonPost(path, body, extraHeaders = {}) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body ?? {}),
  });
  return parseBody(res);
}

export function clientId() { return CLIENT_ID; }

export async function fetchState() {
  const t0 = performance.now();
  const res = await fetch('/api/state', { cache: 'no-store' });
  const data = await parseBody(res);
  data._latencyMs = performance.now() - t0;
  return data;
}
export async function fetchInfo() {
  const res = await fetch('/api/info', { cache: 'no-store' });
  return parseBody(res);
}

/** Send an atomic batch of Rust `Op`s. The server responds with canonical applied ops. */
export async function sendOps(ops, label) {
  const t0 = performance.now();
  const resp = await jsonPost('/api/op', { client: CLIENT_ID, label: label || 'edit', ops });
  resp._latencyMs = performance.now() - t0;
  return resp;
}

/** Upload raw image bytes. Returns {meta, changed, rev}. */
export async function uploadAsset(bytes, filename) {
  const res = await fetch('/api/asset', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-origin': 'ui',
      'x-client': CLIENT_ID,
      'x-filename': encodeURIComponent(filename || 'image.png'),
    },
    body: bytes,
  });
  return parseBody(res);
}

export async function apiOpen(path) {
  return jsonPost('/api/file/open', path ? { path } : {});
}
export async function apiSaveNow() {
  const res = await fetch('/api/file/save-now', { method: 'POST' });
  return parseBody(res);
}
export async function apiSave(path) {
  return jsonPost('/api/file/save', path ? { path } : {});
}
export async function apiSaveAs() {
  return jsonPost('/api/file/save-as', {});
}
export async function apiOpenDialog() {
  const res = await fetch('/api/dialog/open', { method: 'POST' });
  return parseBody(res);
}
export async function fetchTabs() {
  const res = await fetch('/api/tabs', { cache: 'no-store' });
  return parseBody(res);
}
export async function apiSelectTab(id) {
  return jsonPost('/api/tabs/select', { id });
}
export async function apiCloseTab(id, force = false) {
  return jsonPost('/api/tabs/close', { id, force: !!force });
}
export async function apiNew({ title, force } = {}) {
  return jsonPost('/api/file/new', { title: title || 'Untitled Board', force: !!force });
}
export async function apiUndo() {
  const res = await fetch('/api/undo', { method: 'POST' });
  return parseBody(res);
}
export async function apiRedo() {
  const res = await fetch('/api/redo', { method: 'POST' });
  return parseBody(res);
}
export async function apiOpenUrl(url) {
  return jsonPost('/api/open-url', { url });
}
export function blobUrl(id) { return `/api/blob/${encodeURIComponent(id)}`; }
export { enc };
