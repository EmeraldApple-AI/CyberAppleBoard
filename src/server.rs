use crate::archive;
use crate::model::*;
use crate::store::*;
use crate::ui_assets::UiAssets;
use crate::workspace;
use raw_window_handle::{
    DisplayHandle, HandleError, HasDisplayHandle, HasWindowHandle, RawDisplayHandle,
    RawWindowHandle, WindowHandle, WindowsDisplayHandle, Win32WindowHandle,
};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path as AxPath, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path as FsPath, PathBuf};
use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{broadcast, mpsc, Mutex as TokioMutex};
use tokio_stream::wrappers::ReceiverStream;
use tokio_stream::StreamExt;

pub const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const MAX_REQUEST_BYTES: usize = 68 * 1024 * 1024;
pub const AUTOSAVE_DEBOUNCE_MS: u64 = 1100;

pub const MAX_TABS: usize = 16;

pub struct StashedTab {
    pub id: String,
    pub store: Store,
}

/// Inactive boards live here; the active board remains in `Shared::store` so every existing
/// engine and MCP entry point continues to operate on "the current tab" unchanged.
pub struct TabBank {
    pub active_id: String,
    pub next_id: u64,
    pub order: Vec<String>,
    pub stash: Vec<StashedTab>,
}

impl TabBank {
    fn new(active_id: String) -> Self {
        Self {
            order: vec![active_id.clone()],
            active_id,
            next_id: 2,
            stash: Vec::new(),
        }
    }
}

pub struct Shared {
    pub store: Mutex<Store>,
    pub tabs: Mutex<TabBank>,
    pub tx: broadcast::Sender<ServerEvent>,
    pub save_lock: TokioMutex<()>,
    pub port: u16,
    pub data_dir: PathBuf,
    pub started_ms: u64,
    pub last_latency_us: AtomicU64,
    pub parent_hwnd: AtomicIsize,
}

pub type AppState = Arc<Shared>;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerEvent {
    Ops {
        rev: u64,
        origin: String,
        client: String,
        label: String,
        ops: Vec<Op>,
        history: bool,
        file: Option<String>,
        dirty: bool,
        undo: usize,
        redo: usize,
        workspace: Value,
    },
    Asset {
        rev: u64,
        origin: String,
        client: String,
        asset: AssetMeta,
        file: Option<String>,
        dirty: bool,
        undo: usize,
        redo: usize,
        workspace: Value,
    },
    Reset {
        rev: u64,
        state: BoardState,
        file: Option<String>,
        dirty: bool,
        undo: usize,
        redo: usize,
        saved_at_ms: u64,
        saved_bytes: u64,
        workspace: Value,
    },
    Saved {
        rev: u64,
        saved_rev: u64,
        file: Option<String>,
        dirty: bool,
        saved_at_ms: u64,
        saved_bytes: u64,
        undo: usize,
        redo: usize,
        workspace: Value,
    },
}

pub fn file_string(s: &Store) -> Option<String> {
    s.path.as_ref().map(|p| p.to_string_lossy().replace('\\', "/"))
}

fn tab_meta_json(id: &str, s: &Store, active: bool) -> Value {
    json!({
        "id": id,
        "title": s.board.title,
        "file": file_string(s),
        "dirty": s.dirty,
        "rev": s.board.rev,
        "undo": s.undo.len(),
        "redo": s.redo.len(),
        "saved_at_ms": s.last_saved_ms,
        "saved_bytes": s.last_saved_bytes,
        "active": active,
    })
}

/// Caller holds the active store guard first and then the tab-bank guard.
pub fn workspace_json(active: &Store, bank: &TabBank) -> Value {
    let mut tabs = Vec::with_capacity(bank.order.len());
    for id in &bank.order {
        if *id == bank.active_id {
            tabs.push(tab_meta_json(id, active, true));
        } else if let Some(st) = bank.stash.iter().find(|t| t.id == *id) {
            tabs.push(tab_meta_json(id, &st.store, false));
        }
    }
    json!({ "active_id": bank.active_id, "tabs": tabs })
}

pub fn reset_from_store(s: &Store, bank: &TabBank) -> ServerEvent {
    ServerEvent::Reset {
        rev: s.board.rev,
        state: s.board.clone(),
        file: file_string(s),
        dirty: s.dirty,
        undo: s.undo.len(),
        redo: s.redo.len(),
        saved_at_ms: s.last_saved_ms,
        saved_bytes: s.last_saved_bytes,
        workspace: workspace_json(s, bank),
    }
}

pub fn new_shared(store: Store, port: u16, data_dir: PathBuf) -> AppState {
    let (tx, _rx) = broadcast::channel(256);
    Arc::new(Shared {
        store: Mutex::new(store),
        tabs: Mutex::new(TabBank::new("tab_1".to_string())),
        tx,
        save_lock: TokioMutex::new(()),
        port,
        data_dir,
        started_ms: now_ms(),
        last_latency_us: AtomicU64::new(0),
        parent_hwnd: AtomicIsize::new(0),
    })
}

impl Shared {
    pub fn set_parent_hwnd(&self, hwnd: isize) {
        self.parent_hwnd.store(hwnd, Ordering::Relaxed);
    }
    pub fn broadcast(&self, ev: ServerEvent) {
        let _ = self.tx.send(ev);
    }
    pub fn info(&self) -> Value {
        json!({
            "app": APP_NAME,
            "version": SERVER_VERSION,
            "port": self.port,
            "mcp_url": format!("http://127.0.0.1:{}/mcp", self.port),
            "api_url": format!("http://127.0.0.1:{}/api", self.port),
            "data_dir": self.data_dir.to_string_lossy().replace('\\', "/"),
            "started_ms": self.started_ms,
            "last_latency_us": self.last_latency_us.load(Ordering::Relaxed),
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SaveInfo {
    pub path: String,
    pub rev: u64,
    pub saved_rev: u64,
    pub dirty: bool,
    pub saved_at_ms: u64,
    pub saved_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenInfo {
    pub opened: bool,
    pub cancelled: bool,
    pub path: Option<String>,
    pub rev: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NewInfo {
    pub created: bool,
    pub path: Option<String>,
    pub rev: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CloseInfo {
    pub closed: bool,
    pub active_id: String,
    pub path: Option<String>,
    pub rev: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct UndoInfo {
    pub ok: bool,
    pub label: String,
    #[serde(flatten)]
    pub reset: ServerEvent,
}

type ApiResult<T> = Result<T, (StatusCode, String)>;

fn api_err(status: StatusCode, msg: impl Into<String>) -> (StatusCode, String) {
    (status, msg.into())
}

fn lock_store(shared: &Shared) -> ApiResult<std::sync::MutexGuard<'_, Store>> {
    shared.store.lock().map_err(|_| api_err(StatusCode::INTERNAL_SERVER_ERROR, "board store poisoned"))
}

fn lock_tabs(shared: &Shared) -> ApiResult<std::sync::MutexGuard<'_, TabBank>> {
    shared.tabs.lock().map_err(|_| api_err(StatusCode::INTERNAL_SERVER_ERROR, "tab store poisoned"))
}

fn store_guard(shared: &Shared) -> Result<std::sync::MutexGuard<'_, Store>, String> {
    shared.store.lock().map_err(|_| "board store poisoned".to_string())
}

fn tabs_guard(shared: &Shared) -> Result<std::sync::MutexGuard<'_, TabBank>, String> {
    shared.tabs.lock().map_err(|_| "tab store poisoned".to_string())
}

fn find_open_tab(active: &Store, bank: &TabBank, target: &FsPath) -> Option<String> {
    let wanted = canonical_or_abs(target);
    if active.path.as_ref().map(|p| canonical_or_abs(p)) == Some(wanted.clone()) {
        return Some(bank.active_id.clone());
    }
    bank.stash
        .iter()
        .find(|t| t.store.path.as_ref().map(|p| canonical_or_abs(p)) == Some(wanted.clone()))
        .map(|t| t.id.clone())
}

pub fn normalize_cboard_path(input: &str, data_dir: &FsPath) -> Result<PathBuf, String> {
    let trimmed = input.trim().trim_matches('"');
    if trimmed.is_empty() {
        return Err("path cannot be empty".into());
    }
    let mut p = PathBuf::from(trimmed);
    let has_ext = p.extension().map(|e| e.to_string_lossy().eq_ignore_ascii_case(FILE_EXT)).unwrap_or(false);
    if !has_ext {
        p.set_extension(FILE_EXT);
    }
    if p.is_dir() {
        return Err(format!("{} is a directory; choose a .cboard file", p.display()));
    }
    if !p.is_absolute() {
        let base = std::env::current_dir().map_err(|e| format!("cwd unavailable: {e}"))?;
        p = base.join(p);
    }
    if p.parent().map(|x| x.as_os_str().is_empty()).unwrap_or(true) {
        p = data_dir.join(p.file_name().unwrap_or_default());
    }
    Ok(p)
}

fn sanitize_filename(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .take(64)
        .collect();
    let clean = cleaned.trim().trim_matches('.');
    if clean.is_empty() { "board".into() } else { clean.to_string() }
}

fn dialog_directory(shared: &Shared) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(s) = shared.store.lock() {
        if let Some(parent) = s.path.as_ref().and_then(|p| p.parent()) {
            candidates.push(parent.to_path_buf());
        }
    }
    candidates.push(shared.data_dir.clone());
    let home = std::env::var_os("USERPROFILE")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("HOME").filter(|v| !v.is_empty()))
        .map(PathBuf::from);
    if let Some(home) = home.as_ref() {
        candidates.push(home.join("Documents"));
        candidates.push(home.clone());
    }
    candidates.push(std::env::temp_dir());
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd);
    }
    workspace::first_existing_dir(&candidates)
}

/// Minimal owner-handle wrapper so native dialogs are modal to the app window and appear in
/// front of it instead of behind the WebView.
struct ParentWindow(isize);

impl HasWindowHandle for ParentWindow {
    fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
        let hwnd = std::num::NonZeroIsize::new(self.0).ok_or(HandleError::Unavailable)?;
        Ok(unsafe { WindowHandle::borrow_raw(RawWindowHandle::Win32(Win32WindowHandle::new(hwnd))) })
    }
}

impl HasDisplayHandle for ParentWindow {
    fn display_handle(&self) -> Result<DisplayHandle<'_>, HandleError> {
        Ok(unsafe {
            DisplayHandle::borrow_raw(RawDisplayHandle::Windows(WindowsDisplayHandle::new()))
        })
    }
}

fn dialog_parent_hwnd(shared: &Shared) -> isize {
    shared.parent_hwnd.load(Ordering::Relaxed)
}

fn pick_open_dialog(start_dir: Option<PathBuf>, parent_hwnd: isize) -> Option<PathBuf> {
    let mut dialog = rfd::FileDialog::new()
        .set_title("OPEN BOARD // .cboard archive")
        .add_filter("CyberApple Board", &["cboard", "zip"]);
    if let Some(dir) = start_dir.filter(|p| p.is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    if parent_hwnd != 0 {
        dialog = dialog.set_parent(&ParentWindow(parent_hwnd));
    }
    dialog.pick_file()
}

fn pick_save_dialog(start_dir: Option<PathBuf>, title: &str, parent_hwnd: isize) -> Option<PathBuf> {
    let file_name = format!("{}.cboard", sanitize_filename(title));
    let mut dialog = rfd::FileDialog::new()
        .set_title("EXPORT BOARD // .cboard archive")
        .add_filter("CyberApple Board", &["cboard"])
        .set_file_name(&file_name);
    if let Some(dir) = start_dir.filter(|p| p.is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    if parent_hwnd != 0 {
        dialog = dialog.set_parent(&ParentWindow(parent_hwnd));
    }
    dialog.save_file()
}

fn canonical_or_abs(p: &FsPath) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

fn switch_locked(s: &mut Store, bank: &mut TabBank, id: &str) -> Result<(), String> {
    if bank.active_id == id {
        return Ok(());
    }
    if !bank.order.iter().any(|x| x == id) {
        return Err(format!("unknown tab id '{id}'"));
    }
    let Some(pos) = bank.stash.iter().position(|t| t.id == id) else {
        return Err(format!("tab '{id}' has no stashed board"));
    };
    let target = bank.stash.remove(pos).store;
    let old_id = std::mem::replace(&mut bank.active_id, id.to_string());
    let old_store = std::mem::replace(s, target);
    bank.stash.push(StashedTab { id: old_id, store: old_store });
    Ok(())
}

/// Serialize the currently active board into a .cboard archive, atomically.
/// Caller must already hold `Shared::save_lock`; this keeps the active tab stable from
/// snapshot creation through archive write and save-bookkeeping.
async fn save_with_path(shared: &AppState, path: &FsPath) -> Result<SaveInfo, String> {
    let path = PathBuf::from(path);
    let snapshot = {
        let s = store_guard(shared)?;
        let bank = tabs_guard(shared)?;
        let wanted = canonical_or_abs(&path);
        if s.path.as_ref().map(|p| canonical_or_abs(p)) != Some(wanted.clone()) {
            let elsewhere = bank.stash.iter().any(|t| {
                t.store.path.as_ref().map(|p| canonical_or_abs(p)) == Some(wanted.clone())
            });
            if elsewhere {
                return Err("that .cboard path is already open in another tab; switch to it or close that tab first".into());
            }
        }
        s.save_snapshot(&path)?
    };
    let snap_rev = snapshot.rev;
    let target = snapshot.path.clone();
    let board = snapshot.board;
    let assets = snapshot.assets;
    let save_path = target.clone();
    let bytes = tokio::task::spawn_blocking(move || archive::save(&save_path, &board, &assets))
        .await
        .map_err(|e| format!("save worker failed: {e}"))?
        .map_err(|e| {
            if let Ok(mut s) = shared.store.lock() {
                s.last_error = Some(e.clone());
                s.last_error_ms = now_ms();
            }
            format!("save failed: {e}")
        })?;
    let (info, event) = {
        let mut s = store_guard(shared)?;
        let bank = tabs_guard(shared)?;
        s.path = Some(target.clone());
        s.note_saved(snap_rev, bytes);
        let file = file_string(&s);
        let rev = s.board.rev;
        let dirty = s.dirty;
        let undo = s.undo.len();
        let redo = s.redo.len();
        let saved_at = s.last_saved_ms;
        let workspace = workspace_json(&s, &bank);
        let info = SaveInfo {
            path: file.clone().unwrap_or_else(|| target.to_string_lossy().replace('\\', "/")),
            rev,
            saved_rev: snap_rev,
            dirty,
            saved_at_ms: saved_at,
            saved_bytes: bytes,
        };
        let event = ServerEvent::Saved {
            rev,
            saved_rev: snap_rev,
            file,
            dirty,
            saved_at_ms: saved_at,
            saved_bytes: bytes,
            undo,
            redo,
            workspace,
        };
        (info, event)
    };
    shared.broadcast(event);
    Ok(info)
}

pub async fn perform_save(shared: &AppState, path: &FsPath) -> Result<SaveInfo, String> {
    let _guard = shared.save_lock.lock().await;
    save_with_path(shared, path).await
}

/// Save the active tab against its existing path when it is dirty. Reads the path only after the
/// save lock is held, so a tab switch cannot redirect a queued autosave into another tab's file.
pub async fn perform_autosave(shared: &AppState) -> Result<Option<SaveInfo>, String> {
    let _guard = shared.save_lock.lock().await;
    let target = {
        let s = store_guard(shared)?;
        let now = now_ms();
        let quiet = now.saturating_sub(s.board.updated_ms) >= AUTOSAVE_DEBOUNCE_MS;
        let recently_failed = s.last_error.is_some() && now.saturating_sub(s.last_error_ms) < 3500;
        if s.dirty && quiet && !recently_failed {
            s.path.clone()
        } else {
            None
        }
    };
    match target {
        Some(path) => Ok(Some(save_with_path(shared, &path).await?)),
        None => Ok(None),
    }
}

/// Save-now variant for explicit API use: no debounce, but the path and active tab are fixed
/// under the same save lock as the archive write.
pub async fn perform_save_current(shared: &AppState) -> Result<Option<SaveInfo>, String> {
    let _guard = shared.save_lock.lock().await;
    let target = {
        let s = store_guard(shared)?;
        if s.dirty {
            s.path.clone()
        } else {
            None
        }
    };
    match target {
        Some(path) => Ok(Some(save_with_path(shared, &path).await?)),
        None => Ok(None),
    }
}

pub async fn perform_open(shared: &AppState, target: &FsPath) -> Result<OpenInfo, String> {
    let _save_guard = shared.save_lock.lock().await;
    let target = PathBuf::from(target);
    {
        let mut s = store_guard(shared)?;
        let mut bank = tabs_guard(shared)?;
        if let Some(existing) = find_open_tab(&s, &bank, &target) {
            switch_locked(&mut s, &mut bank, &existing)?;
            let path = file_string(&s);
            let rev = s.board.rev;
            let ev = reset_from_store(&s, &bank);
            shared.broadcast(ev);
            return Ok(OpenInfo { opened: true, cancelled: false, path, rev });
        }
    }
    let target_for_load = target.clone();
    let loaded = tokio::task::spawn_blocking(move || Store::from_file_clean(target_for_load))
        .await
        .map_err(|e| format!("open worker failed: {e}"))??;
    let (path, rev, ev) = {
        let mut s = store_guard(shared)?;
        let mut bank = tabs_guard(shared)?;
        // A save/open racing the load could have opened the same file; reuse that tab.
        if let Some(existing) = find_open_tab(&s, &bank, &target) {
            switch_locked(&mut s, &mut bank, &existing)?;
            let ev = reset_from_store(&s, &bank);
            shared.broadcast(ev);
            return Ok(OpenInfo {
                opened: true,
                cancelled: false,
                path: file_string(&s),
                rev: s.board.rev,
            });
        }
        if bank.order.len() >= MAX_TABS {
            return Err(format!("tab limit reached ({MAX_TABS}); close a tab first"));
        }
        let id = format!("tab_{}", bank.next_id);
        bank.next_id += 1;
        let old_id = std::mem::replace(&mut bank.active_id, id.clone());
        bank.order.push(id);
        let old_store = std::mem::replace(&mut *s, loaded);
        bank.stash.push(StashedTab { id: old_id, store: old_store });
        let path = file_string(&s);
        let rev = s.board.rev;
        let ev = reset_from_store(&s, &bank);
        (path, rev, ev)
    };
    shared.broadcast(ev);
    Ok(OpenInfo { opened: true, cancelled: false, path, rev })
}

pub async fn perform_new(
    shared: &AppState,
    title: &str,
    path: Option<&str>,
    _force: bool,
) -> Result<NewInfo, String> {
    // New always opens a tab, so an unsaved current workspace is never discarded.
    let title = if title.trim().is_empty() { "Untitled Board" } else { title.trim() };
    let mut new_store = Store::blank(title);
    let mut path_out = None;
    let _save_guard = shared.save_lock.lock().await;
    if path.is_some() {
        let bank = tabs_guard(shared)?;
        if bank.order.len() >= MAX_TABS {
            return Err(format!("tab limit reached ({MAX_TABS}); close a tab first"));
        }
    }
    if let Some(p) = path {
        let target = normalize_cboard_path(p, &shared.data_dir)?;
        {
            let s = store_guard(shared)?;
            let bank = tabs_guard(shared)?;
            if find_open_tab(&s, &bank, &target).is_some() {
                return Err("that .cboard path is already open in another tab; switch to it or close that tab first".into());
            }
        }
        let snapshot = new_store.save_snapshot(&target)?;
        let save_path = snapshot.path.clone();
        let bytes = tokio::task::spawn_blocking(move || archive::save(&save_path, &snapshot.board, &snapshot.assets))
            .await
            .map_err(|e| format!("save worker failed: {e}"))??;
        let target_file = target.to_string_lossy().replace('\\', "/");
        new_store.path = Some(target.clone());
        new_store.note_saved(new_store.board.rev, bytes);
        path_out = Some(target_file);
    }
    let (rev, ev) = {
        let mut s = store_guard(shared)?;
        let mut bank = tabs_guard(shared)?;
        if bank.order.len() >= MAX_TABS {
            return Err(format!("tab limit reached ({MAX_TABS}); close a tab first"));
        }
        let id = format!("tab_{}", bank.next_id);
        bank.next_id += 1;
        let old_id = std::mem::replace(&mut bank.active_id, id.clone());
        bank.order.push(id);
        let old_store = std::mem::replace(&mut *s, new_store);
        bank.stash.push(StashedTab { id: old_id, store: old_store });
        let rev = s.board.rev;
        let ev = reset_from_store(&s, &bank);
        (rev, ev)
    };
    shared.broadcast(ev);
    Ok(NewInfo { created: true, path: path_out, rev })
}

pub async fn perform_switch_tab(shared: &AppState, id: &str) -> Result<OpenInfo, String> {
    let _save_guard = shared.save_lock.lock().await;
    let mut s = store_guard(shared)?;
    let mut bank = tabs_guard(shared)?;
    switch_locked(&mut s, &mut bank, id)?;
    let path = file_string(&s);
    let rev = s.board.rev;
    let ev = reset_from_store(&s, &bank);
    shared.broadcast(ev);
    Ok(OpenInfo { opened: true, cancelled: false, path, rev })
}

pub async fn perform_close_tab(shared: &AppState, id: &str, force: bool) -> Result<CloseInfo, String> {
    let _save_guard = shared.save_lock.lock().await;
    let mut s = store_guard(shared)?;
    let mut bank = tabs_guard(shared)?;
    if !bank.order.iter().any(|x| x == id) {
        return Err(format!("unknown tab id '{id}'"));
    }
    if bank.active_id == id {
        if s.dirty && !force {
            return Err("this tab has unsaved changes; pass force=true to discard it".into());
        }
        let idx = bank.order.iter().position(|x| x == id).unwrap_or(0);
        if bank.order.len() == 1 {
            let new_id = format!("tab_{}", bank.next_id);
            bank.next_id += 1;
            let _old = std::mem::replace(&mut *s, Store::blank("Untitled Board"));
            bank.order = vec![new_id.clone()];
            bank.active_id = new_id;
            bank.stash.clear();
        } else {
            let next_idx = if idx > 0 { idx - 1 } else { idx + 1 };
            let neighbor = bank.order[next_idx].clone();
            switch_locked(&mut s, &mut bank, &neighbor)?;
            bank.order.retain(|x| x != id);
            // switch_locked stashes the closed active board; it must not remain discoverable as
            // a background tab after it has left the tab order.
            bank.stash.retain(|t| t.id != id);
        }
    } else if let Some(pos) = bank.stash.iter().position(|t| t.id == id) {
        if bank.stash[pos].store.dirty && !force {
            return Err("this tab has unsaved changes; pass force=true to discard it".into());
        }
        bank.stash.remove(pos);
        bank.order.retain(|x| x != id);
    } else {
        return Err(format!("unknown tab id '{id}'"));
    }
    let active_id = bank.active_id.clone();
    let path = file_string(&s);
    let rev = s.board.rev;
    let ev = reset_from_store(&s, &bank);
    shared.broadcast(ev);
    Ok(CloseInfo { closed: true, active_id, path, rev })
}

pub async fn perform_undo(shared: &AppState) -> Result<String, String> {
    let mut s = store_guard(shared)?;
    let bank = tabs_guard(shared)?;
    let label = s.undo()?;
    let ev = reset_from_store(&s, &bank);
    shared.broadcast(ev);
    Ok(label)
}

pub async fn perform_redo(shared: &AppState) -> Result<String, String> {
    let mut s = store_guard(shared)?;
    let bank = tabs_guard(shared)?;
    s.redo()?;
    let ev = reset_from_store(&s, &bank);
    shared.broadcast(ev);
    Ok("redo".to_string())
}

/// Synchronous flush used by the desktop window when its close button / titlebar is hit.
/// Every dirty tab that has a file path is saved, not just the active one.
pub fn flush_on_exit_blocking(shared: &AppState) -> Result<(), String> {
    let mut jobs: Vec<(Option<String>, crate::store::SaveSnapshot)> = Vec::new();
    {
        let s = shared.store.lock().map_err(|_| "board store poisoned".to_string())?;
        let mut bank = shared.tabs.lock().map_err(|_| "tab store poisoned".to_string())?;
        if s.dirty {
            if let Some(path) = s.path.clone() {
                jobs.push((None, s.save_snapshot(&path)?));
            }
        }
        for st in &mut bank.stash {
            if !st.store.dirty {
                continue;
            }
            if let Some(path) = st.store.path.clone() {
                jobs.push((Some(st.id.clone()), st.store.save_snapshot(&path)?));
            }
        }
    }
    let mut first_error = None;
    for (tab_id, snapshot) in jobs {
        let save_path = snapshot.path.clone();
        match archive::save(&save_path, &snapshot.board, &snapshot.assets) {
            Ok(bytes) => {
                let rev = snapshot.rev;
                match tab_id {
                    None => {
                        if let Ok(mut s) = shared.store.lock() {
                            s.note_saved(rev, bytes);
                        }
                    }
                    Some(id) => {
                        if let Ok(mut bank) = shared.tabs.lock() {
                            if let Some(st) = bank.stash.iter_mut().find(|t| t.id == id) {
                                st.store.note_saved(rev, bytes);
                            }
                        }
                    }
                }
            }
            Err(e) => {
                if first_error.is_none() {
                    first_error = Some(e);
                }
            }
        }
    }
    match first_error {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

pub fn router(shared: AppState) -> Router {
    Router::new()
        .route("/", get(ui_root))
        .route("/favicon.ico", get(ui_favicon))
        .route("/ui/{*path}", get(ui_file))
        .route("/api/state", get(api_state))
        .route("/api/info", get(api_info))
        .route("/api/op", post(api_op))
        .route("/api/asset", post(api_asset))
        .route("/api/blob/{id}", get(api_blob))
        .route("/api/events", get(api_events))
        .route("/api/file/save", post(api_save))
        .route("/api/file/save-as", post(api_save_as))
        .route("/api/file/save-now", post(api_save_now))
        .route("/api/file/open", post(api_open))
        .route("/api/file/new", post(api_new))
        .route("/api/tabs", get(api_tabs))
        .route("/api/tabs/select", post(api_tabs_select))
        .route("/api/tabs/close", post(api_tabs_close))
        .route("/api/undo", post(api_undo))
        .route("/api/redo", post(api_redo))
        .route("/api/open-url", post(api_open_url))
        .route("/api/dialog/open", post(api_dialog_open))
        .route("/api/dialog/save-as", post(api_dialog_save_as))
        .route("/mcp", get(crate::mcp::mcp_get).post(crate::mcp::mcp_post))
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BYTES))
        .with_state(shared)
}

pub async fn serve(shared: AppState, listener: tokio::net::TcpListener) -> Result<(), String> {
    spawn_autosave(shared.clone());
    let app = router(shared);
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|e| format!("server exited: {e}"))
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

fn guess_mime(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "txt" | "md" => "text/plain; charset=utf-8",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn embedded_response(path: &str) -> Response {
    let clean = path.trim_start_matches('/');
    if clean.is_empty() || clean.contains("..") {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    let key = if clean == "/" { "index.html" } else { clean };
    let Some(file) = UiAssets::get(key) else {
        return (StatusCode::NOT_FOUND, format!("missing embedded asset: {key}")).into_response();
    };
    let mime = guess_mime(key);
    let mut headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(mime) {
        headers.insert(header::CONTENT_TYPE, v);
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    (headers, file.data.into_owned()).into_response()
}

async fn ui_root() -> Response {
    embedded_response("index.html")
}
async fn ui_favicon() -> Response {
    embedded_response("favicon.ico")
}
async fn ui_file(AxPath(path): AxPath<String>) -> Response {
    embedded_response(&path)
}

async fn api_info(State(state): State<AppState>) -> Json<Value> {
    let mut info = state.info();
    if let Ok(s) = state.store.lock() {
        info["rev"] = json!(s.board.rev);
        info["dirty"] = json!(s.dirty);
        info["file"] = json!(file_string(&s));
        info["title"] = json!(s.board.title);
    }
    Json(info)
}

async fn api_state(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let latency_start = std::time::Instant::now();
    let s = lock_store(&state)?;
    let bank = lock_tabs(&state)?;
    let workspace = workspace_json(&s, &bank);
    let v = json!({
        "type": "state",
        "rev": s.board.rev,
        "state": s.board,
        "file": file_string(&s),
        "dirty": s.dirty,
        "undo": s.undo.len(),
        "redo": s.redo.len(),
        "saved_at_ms": s.last_saved_ms,
        "saved_bytes": s.last_saved_bytes,
        "workspace": workspace,
    });
    state.last_latency_us.store(latency_start.elapsed().as_micros() as u64, Ordering::Relaxed);
    Ok(Json(v))
}

#[derive(Debug, Deserialize)]
struct BatchRequest {
    #[serde(default)]
    client: String,
    #[serde(default)]
    label: String,
    ops: Vec<Op>,
}

#[derive(Debug, Serialize)]
struct BatchResponse {
    rev: u64,
    applied: Vec<Op>,
    created_issue_keys: Vec<String>,
    history: bool,
    undo: usize,
    redo: usize,
    dirty: bool,
}

async fn api_op(State(state): State<AppState>, headers: HeaderMap, Json(req): Json<BatchRequest>) -> ApiResult<Json<BatchResponse>> {
    let start = std::time::Instant::now();
    let origin = headers
        .get("x-origin")
        .and_then(|v| v.to_str().ok())
        .filter(|s| matches!(*s, "mcp" | "test"))
        .unwrap_or("ui")
        .to_string();
    let client = if req.client.is_empty() { "ui-anonymous".to_string() } else { req.client };
    let (resp, event) = {
        let mut s = lock_store(&state)?;
        let outcome = s.apply_batch(&origin, &client, &req.label, req.ops).map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
        let bank = lock_tabs(&state)?;
        let workspace = workspace_json(&s, &bank);
        let file = file_string(&s);
        let dirty = s.dirty;
        let undo = s.undo.len();
        let redo = s.redo.len();
        let resp = BatchResponse {
            rev: outcome.rev,
            applied: outcome.applied.clone(),
            created_issue_keys: outcome.created_issue_keys,
            history: outcome.history,
            undo,
            redo,
            dirty,
        };
        let event = ServerEvent::Ops {
            rev: outcome.rev,
            origin,
            client,
            label: if req.label.trim().is_empty() { "edit".into() } else { req.label },
            ops: outcome.applied,
            history: outcome.history,
            file,
            dirty,
            undo,
            redo,
            workspace,
        };
        (resp, event)
    };
    state.broadcast(event);
    state.last_latency_us.store(start.elapsed().as_micros() as u64, Ordering::Relaxed);
    Ok(Json(resp))
}

#[derive(Debug, Serialize)]
struct AssetResponse {
    meta: AssetMeta,
    changed: bool,
    rev: u64,
}

async fn api_asset(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult<Json<AssetResponse>> {
    let filename = headers
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .map(|s| urlencoding::decode(s).map(|x| x.to_string()).unwrap_or_else(|_| s.to_string()));
    let client = headers
        .get("x-client")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("ui-anonymous")
        .chars()
        .take(80)
        .collect::<String>();
    let origin = headers
        .get("x-origin")
        .and_then(|v| v.to_str().ok())
        .filter(|s| matches!(*s, "mcp" | "test"))
        .unwrap_or("ui")
        .to_string();
    let data = body.to_vec();
    let (outcome, event) = {
        let mut s = lock_store(&state)?;
        let outcome = s.add_asset(data, filename.as_deref(), None).map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
        let event = if outcome.changed {
            let bank = lock_tabs(&state)?;
            Some(ServerEvent::Asset {
                rev: outcome.rev,
                origin,
                client,
                asset: outcome.meta.clone(),
                file: file_string(&s),
                dirty: s.dirty,
                undo: s.undo.len(),
                redo: s.redo.len(),
                workspace: workspace_json(&s, &bank),
            })
        } else {
            None
        };
        (outcome, event)
    };
    if let Some(event) = event {
        state.broadcast(event);
    }
    Ok(Json(AssetResponse { meta: outcome.meta, changed: outcome.changed, rev: outcome.rev }))
}

async fn api_blob(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    if !is_hex64(&id) {
        return (StatusCode::NOT_FOUND, "blob not found").into_response();
    }
    let found = match state.store.lock() {
        Ok(s) => s.asset_bytes(&id),
        Err(_) => None,
    };
    let Some((bytes, mime)) = found else {
        return (StatusCode::NOT_FOUND, "blob not found").into_response();
    };
    let mut headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&mime) {
        headers.insert(header::CONTENT_TYPE, v);
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    headers.insert("x-asset-id", HeaderValue::from_str(&id).unwrap_or(HeaderValue::from_static("")));
    (headers, bytes).into_response()
}

fn live_snapshot_locked(shared: &Shared) -> Option<String> {
    let s = shared.store.lock().ok()?;
    let bank = shared.tabs.lock().ok()?;
    serde_json::to_string(&reset_from_store(&s, &bank)).ok()
}

async fn api_events(State(state): State<AppState>) -> Sse<impl tokio_stream::Stream<Item = Result<Event, std::convert::Infallible>>> {
    let (tx, rx) = mpsc::channel::<String>(128);
    // Subscribe before taking the snapshot so an edit landing in between is queued rather than
    // lost. Older queued events are ignored client-side by revision, preventing stale regression.
    let mut brx = state.tx.subscribe();
    if let Some(initial) = live_snapshot_locked(&state) {
        let _ = tx.try_send(initial);
    }
    let st = state.clone();
    tokio::spawn(async move {
        loop {
            match brx.recv().await {
                Ok(ev) => {
                    if let Ok(payload) = serde_json::to_string(&ev) {
                        if tx.send(payload).await.is_err() {
                            break;
                        }
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    // Slow client: send a fresh full snapshot instead of trying to replay drops.
                    let Some(payload) = live_snapshot_locked(&st) else { continue };
                    if tx.send(payload).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
    let stream = ReceiverStream::new(rx).map(|payload| Ok(Event::default().data(payload)));
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ka"))
}

#[derive(Debug, Deserialize, Default)]
struct SaveRequest {
    #[serde(default)]
    path: Option<String>,
}

async fn api_save(State(state): State<AppState>, Json(req): Json<SaveRequest>) -> ApiResult<Json<Value>> {
    if let Some(p) = req.path.as_deref() {
        let target = normalize_cboard_path(p, &state.data_dir).map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
        let info = perform_save(&state, &target).await.map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        return Ok(Json(json!({ "saved": true, "cancelled": false, "info": info })));
    }
    // Freeze the active board for the whole pick-and-save sequence. The OS picker blocks this
    // request, so holding the save lock only pauses other saves/tab switches, never the UI event loop.
    let _guard = state.save_lock.lock().await;
    let (cur, title) = {
        let s = lock_store(&state)?;
        (s.path.clone(), s.board.title.clone())
    };
    let target = if let Some(cur) = cur {
        cur
    } else {
        let dir = dialog_directory(&state);
        let hwnd = dialog_parent_hwnd(&state);
        let picked = tokio::task::spawn_blocking(move || pick_save_dialog(dir, &title, hwnd))
            .await
            .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("dialog worker: {e}")))?;
        let Some(picked) = picked else {
            return Ok(Json(json!({ "saved": false, "cancelled": true })));
        };
        normalize_cboard_path(&picked.to_string_lossy(), &state.data_dir).map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?
    };
    let info = save_with_path(&state, &target).await.map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(json!({ "saved": true, "cancelled": false, "info": info })))
}

async fn api_save_as(State(state): State<AppState>, Json(req): Json<SaveRequest>) -> ApiResult<Json<Value>> {
    if let Some(p) = req.path.as_deref() {
        let target = normalize_cboard_path(p, &state.data_dir).map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
        let info = perform_save(&state, &target).await.map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        return Ok(Json(json!({ "saved": true, "cancelled": false, "info": info })));
    }
    let _guard = state.save_lock.lock().await;
    let dir = dialog_directory(&state);
    let title = lock_store(&state).map(|s| s.board.title.clone()).unwrap_or_else(|_| "board".into());
    let hwnd = dialog_parent_hwnd(&state);
    let picked = tokio::task::spawn_blocking(move || pick_save_dialog(dir, &title, hwnd))
        .await
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("dialog worker: {e}")))?;
    let Some(picked) = picked else {
        return Ok(Json(json!({ "saved": false, "cancelled": true })));
    };
    let target = normalize_cboard_path(&picked.to_string_lossy(), &state.data_dir).map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
    let info = save_with_path(&state, &target).await.map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(json!({ "saved": true, "cancelled": false, "info": info })))
}

async fn api_save_now(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let info = perform_save_current(&state).await.map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    if let Some(info) = info {
        return Ok(Json(json!(info)));
    }
    let dirty = lock_store(&state)?.dirty;
    Ok(Json(json!({ "saved": false, "dirty": dirty })))
}

#[derive(Debug, Deserialize, Default)]
struct OpenRequest {
    #[serde(default)]
    path: Option<String>,
}

async fn api_open(State(state): State<AppState>, Json(req): Json<OpenRequest>) -> ApiResult<Json<OpenInfo>> {
    let target = match req.path.as_deref() {
        Some(p) => normalize_cboard_path(p, &state.data_dir).map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?,
        None => {
            let dir = dialog_directory(&state);
            let hwnd = dialog_parent_hwnd(&state);
            let picked = tokio::task::spawn_blocking(move || pick_open_dialog(dir, hwnd))
                .await
                .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("dialog worker: {e}")))?;
            let Some(p) = picked else {
                return Ok(Json(OpenInfo { opened: false, cancelled: true, path: None, rev: 0 }));
            };
            normalize_cboard_path(&p.to_string_lossy(), &state.data_dir).map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?
        }
    };
    let info = perform_open(&state, &target).await.map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(info))
}

#[derive(Debug, Deserialize, Default)]
struct NewRequest {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    force: bool,
}

async fn api_new(State(state): State<AppState>, Json(req): Json<NewRequest>) -> ApiResult<Json<NewInfo>> {
    let title = req.title.unwrap_or_else(|| "Untitled Board".into());
    let info = perform_new(&state, &title, req.path.as_deref(), req.force)
        .await
        .map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(info))
}

async fn api_undo(State(state): State<AppState>) -> ApiResult<Json<ServerEvent>> {
    let ev = {
        let mut s = lock_store(&state)?;
        let bank = lock_tabs(&state)?;
        s.undo().map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
        reset_from_store(&s, &bank)
    };
    state.broadcast(ev.clone());
    Ok(Json(ev))
}

async fn api_redo(State(state): State<AppState>) -> ApiResult<Json<ServerEvent>> {
    let ev = {
        let mut s = lock_store(&state)?;
        let bank = lock_tabs(&state)?;
        s.redo().map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
        reset_from_store(&s, &bank)
    };
    state.broadcast(ev.clone());
    Ok(Json(ev))
}

fn tab_error(e: String) -> (StatusCode, String) {
    let code = if e.contains("poisoned") {
        StatusCode::INTERNAL_SERVER_ERROR
    } else if e.contains("unsaved changes") {
        StatusCode::CONFLICT
    } else if e.contains("unknown tab") {
        StatusCode::NOT_FOUND
    } else {
        StatusCode::BAD_REQUEST
    };
    api_err(code, e)
}

async fn api_tabs(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let s = lock_store(&state)?;
    let bank = lock_tabs(&state)?;
    Ok(Json(json!({ "workspace": workspace_json(&s, &bank) })))
}

#[derive(Debug, Deserialize)]
struct TabSelectRequest {
    id: String,
}

async fn api_tabs_select(State(state): State<AppState>, Json(req): Json<TabSelectRequest>) -> ApiResult<Json<OpenInfo>> {
    let info = perform_switch_tab(&state, &req.id).await.map_err(tab_error)?;
    Ok(Json(info))
}

#[derive(Debug, Deserialize)]
struct TabCloseRequest {
    id: String,
    #[serde(default)]
    force: bool,
}

async fn api_tabs_close(State(state): State<AppState>, Json(req): Json<TabCloseRequest>) -> ApiResult<Json<CloseInfo>> {
    let info = perform_close_tab(&state, &req.id, req.force).await.map_err(tab_error)?;
    Ok(Json(info))
}

#[derive(Debug, Deserialize)]
struct UrlRequest {
    url: String,
}

async fn api_open_url(Json(req): Json<UrlRequest>) -> ApiResult<Json<Value>> {
    let u = req.url.trim();
    let lower = u.to_ascii_lowercase();
    let scheme_ok = ["http://", "https://", "mailto:"]
        .iter()
        .any(|prefix| lower.starts_with(prefix) && u.len() > prefix.len());
    let unsafe_chars = u.chars().any(|c| c.is_control() || c.is_whitespace());
    if u.len() > 2048 || !scheme_ok || unsafe_chars {
        return Err(api_err(StatusCode::BAD_REQUEST, "only http://, https:// and mailto: links can be opened"));
    }
    let url = u.to_string();
    tokio::task::spawn_blocking(move || webbrowser::open(&url))
        .await
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("open worker: {e}")))?
        .map_err(|e| api_err(StatusCode::BAD_REQUEST, format!("could not open browser: {e}")))?;
    Ok(Json(json!({"ok": true})))
}

/// Native dialogs are also exposed as direct endpoints so the UI can show a busy state around
/// the blocking OS dialog and apply its own post-dialog selection.
async fn api_dialog_open(State(state): State<AppState>) -> ApiResult<Json<OpenInfo>> {
    api_open(State(state), Json(OpenRequest { path: None })).await
}

async fn api_dialog_save_as(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    api_save_as(State(state), Json(SaveRequest { path: None })).await
}

pub fn spawn_autosave(shared: AppState) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(280));
        loop {
            tick.tick().await;
            let target = match shared.store.lock() {
                Ok(s) => {
                    let now = now_ms();
                    let quiet = now.saturating_sub(s.board.updated_ms) >= AUTOSAVE_DEBOUNCE_MS;
                    let recently_failed = s.last_error.is_some() && now.saturating_sub(s.last_error_ms) < 3500;
                    if s.dirty && quiet && !recently_failed {
                        s.path.clone()
                    } else {
                        None
                    }
                }
                Err(_) => None,
            };
            if target.is_some() {
                // Re-read the active tab's path under the save lock; never save a stale path
                // captured before another tab became active.
                let _ = perform_autosave(&shared).await;
            }
        }
    });
}

pub fn start_runtime_thread(
    shared: AppState,
    ready: std::sync::mpsc::Sender<Result<u16, String>>,
) -> tokio::runtime::Handle {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()
        .expect("tokio runtime");
    let handle = rt.handle().clone();
    std::thread::spawn(move || {
        rt.block_on(async move {
            match tokio::net::TcpListener::bind(("127.0.0.1", shared.port)).await {
                Ok(listener) => {
                    let _ = ready.send(Ok(shared.port));
                    if let Err(e) = serve(shared, listener).await {
                        eprintln!("server: {e}");
                    }
                }
                Err(e) => {
                    let _ = ready.send(Err(format!("cannot bind 127.0.0.1:{}: {e}", shared.port)));
                }
            }
        });
    });
    handle
}
