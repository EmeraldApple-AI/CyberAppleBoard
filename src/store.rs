use crate::archive::{self, Asset, MAX_BLOB_BYTES};
use crate::model::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

pub const HISTORY_CAP: usize = 200;
pub const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub label: String,
    pub board: BoardState,
}

/// A batch of board mutations accepted by the HTTP API. `origin` is filled by the server
/// ("ui", "mcp", "system"), `client` is the caller's id.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpBatch {
    #[serde(default)]
    pub client: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub ops: Vec<Op>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct IssueDraft {
    pub title: String,
    pub description: String,
    pub status: Option<String>,
    pub priority: Option<String>,
    pub kind: Option<String>,
    pub assignee: String,
    pub labels: Vec<String>,
    pub points: f64,
    pub item_ids: Vec<String>,
    pub order: Option<f64>,
}
impl Default for IssueDraft {
    fn default() -> Self {
        Self {
            title: String::new(),
            description: String::new(),
            status: None,
            priority: None,
            kind: None,
            assignee: String::new(),
            labels: Vec::new(),
            points: 0.0,
            item_ids: Vec::new(),
            order: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    Upsert {
        items: Vec<Item>,
    },
    Delete {
        ids: Vec<String>,
    },
    SetMeta {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        camera: Option<Camera>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        settings: Option<BoardSettings>,
    },
    SetWorkflow {
        workflow: Workflow,
    },
    IssueCreate {
        title: String,
        #[serde(default)]
        description: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        status: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        priority: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        #[serde(default)]
        assignee: String,
        #[serde(default)]
        labels: Vec<String>,
        #[serde(default)]
        points: f64,
        #[serde(default)]
        item_ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        order: Option<f64>,
    },
    IssueUpsert {
        issue: Issue,
    },
    IssueDelete {
        key: String,
    },
    IssueMove {
        key: String,
        status: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        order: Option<f64>,
    },
    ColumnAdd {
        column: Column,
    },
    ColumnUpdate {
        column: Column,
    },
    ColumnDelete {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        move_to: Option<String>,
    },
}

impl Op {
    pub fn affects_history(&self) -> bool {
        match self {
            Op::SetMeta { title, .. } => title.is_some(),
            _ => true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct OpsOutcome {
    pub rev: u64,
    pub applied: Vec<Op>,
    pub created_issue_keys: Vec<String>,
    pub history: bool,
}

#[derive(Debug, Clone)]
pub struct SaveSnapshot {
    pub board: BoardState,
    pub assets: HashMap<String, Asset>,
    pub path: PathBuf,
    pub rev: u64,
}

#[derive(Debug, Clone)]
pub struct AddAssetOutcome {
    pub meta: AssetMeta,
    pub changed: bool,
    pub rev: u64,
}

pub struct Store {
    pub board: BoardState,
    pub assets: HashMap<String, Asset>,
    pub path: Option<PathBuf>,
    pub dirty: bool,
    pub undo: Vec<HistoryEntry>,
    pub redo: Vec<HistoryEntry>,
    pub last_saved_ms: u64,
    pub last_saved_bytes: u64,
    pub last_error: Option<String>,
    pub last_error_ms: u64,
}

impl Store {
    pub fn blank(title: &str) -> Self {
        let mut board = BoardState::new(title);
        board.rev = 1;
        Self {
            board,
            assets: HashMap::new(),
            path: None,
            // A blank untitled workspace has no unsaved edits yet; the first content/title edit
            // marks it dirty. Saving still works explicitly via Save / Save As.
            dirty: false,
            undo: Vec::new(),
            redo: Vec::new(),
            last_saved_ms: 0,
            last_saved_bytes: 0,
            last_error: None,
            last_error_ms: 0,
        }
    }

    pub fn welcome(title: &str, path: PathBuf) -> Self {
        let mut board = BoardState::seed_welcome(title);
        board.rev = 1;
        Self {
            board,
            assets: HashMap::new(),
            path: Some(path),
            dirty: true,
            undo: Vec::new(),
            redo: Vec::new(),
            last_saved_ms: 0,
            last_saved_bytes: 0,
            last_error: None,
            last_error_ms: 0,
        }
    }

    pub fn from_file(path: PathBuf) -> Result<Self, String> {
        let (board, assets) = archive::load(&path)?;
        Ok(Self {
            board,
            assets,
            path: Some(path),
            dirty: false,
            undo: Vec::new(),
            redo: Vec::new(),
            last_saved_ms: now_ms(),
            last_saved_bytes: 0,
            last_error: None,
            last_error_ms: 0,
        })
    }

    pub fn from_file_clean(path: PathBuf) -> Result<Self, String> {
        let mut s = Self::from_file(path)?;
        if let Ok(meta) = fs::metadata(s.path.as_ref().unwrap()) {
            s.last_saved_bytes = meta.len();
        }
        Ok(s)
    }

    pub fn rev(&self) -> u64 {
        self.board.rev
    }

    pub fn undo_depth(&self) -> usize {
        self.undo.len()
    }
    pub fn redo_depth(&self) -> usize {
        self.redo.len()
    }

    /// Serialize the board without copying image bytes. Used after every mutation batch;
    /// `updated_ms` changes are persisted, the view/camera is stored with the board.
    pub fn save_snapshot(&self, path: &Path) -> Result<SaveSnapshot, String> {
        let mut assets = HashMap::new();
        for meta in &self.board.assets {
            let Some(a) = self.assets.get(&meta.id) else {
                return Err(format!("asset {} missing from memory", meta.id));
            };
            assets.insert(meta.id.clone(), Asset { meta: meta.clone(), bytes: a.bytes.clone() });
        }
        Ok(SaveSnapshot { board: self.board.clone(), assets, path: path.to_path_buf(), rev: self.board.rev })
    }

    pub fn note_saved(&mut self, saved_rev: u64, bytes: u64) -> bool {
        self.last_saved_ms = now_ms();
        self.last_saved_bytes = bytes;
        self.last_error = None;
        self.dirty = self.board.rev != saved_rev;
        !self.dirty
    }

    pub fn asset_mime(&self, id: &str) -> Option<String> {
        self.assets.get(id).map(|a| a.meta.mime.clone())
    }

    pub fn asset_bytes(&self, id: &str) -> Option<(Vec<u8>, String)> {
        self.assets.get(id).map(|a| ((*a.bytes).clone(), a.meta.mime.clone()))
    }

    /// Validate and store image bytes. The asset id is the SHA-256 of the bytes, so duplicate
    /// screenshots are deduplicated automatically. Adds the asset metadata to the manifest and
    /// bumps the revision if anything changed.
    pub fn add_asset(&mut self, data: Vec<u8>, filename: Option<&str>, _mime_hint: Option<&str>) -> Result<AddAssetOutcome, String> {
        if data.is_empty() {
            return Err("image is empty".into());
        }
        if data.len() > MAX_BLOB_BYTES as usize {
            return Err(format!("image exceeds {} MB safety cap", MAX_BLOB_BYTES / (1024 * 1024)));
        }
        let (ext, mime) = sniff_image_format(&data)?;
        let size = imagesize::blob_size(&data).map_err(|e| format!("invalid image bytes: {e}"))?;
        if size.width == 0 || size.height == 0 || size.width > 80_000 || size.height > 80_000 {
            return Err("image dimensions out of range".into());
        }
        let id = archive::sha256_hex(&data);
        let existing_meta = self.assets.get(&id).map(|a| a.meta.clone());
        let meta = AssetMeta {
            id: id.clone(),
            ext: ext.to_string(),
            mime: mime.to_string(),
            width: size.width as u32,
            height: size.height as u32,
            bytes: data.len() as u64,
            name: clean_asset_name(filename, &ext),
            added_ms: existing_meta.as_ref().map(|m| m.added_ms).filter(|t| *t > 0).unwrap_or_else(now_ms),
        };
        let already_in_manifest = self.board.assets.iter().any(|m| m.id == id);
        let known_blob = self.assets.contains_key(&id);
        let mut changed = false;
        if !known_blob {
            self.assets.insert(id.clone(), Asset::new(meta.clone(), data));
            changed = true;
        }
        if !already_in_manifest {
            self.board.assets.push(meta.clone());
            changed = true;
        }
        if changed {
            self.board.rev += 1;
            self.board.updated_ms = now_ms();
            self.dirty = true;
        }
        Ok(AddAssetOutcome { meta, changed, rev: self.board.rev })
    }

    /// Apply a batch atomically to a clone. On error the live board is untouched. Supports
    /// item creation/deletion, board metadata, complete workflows, Jira-style issues and columns.
    pub fn apply_batch(&mut self, _origin: &str, _client: &str, label: &str, raw_ops: Vec<Op>) -> Result<OpsOutcome, String> {
        if raw_ops.is_empty() {
            return Err("empty operation batch".into());
        }
        let before = self.board.clone();
        let mut next = self.board.clone();
        let mut applied: Vec<Op> = Vec::new();
        let mut created_issue_keys: Vec<String> = Vec::new();
        let mut history = false;

        for op in raw_ops {
            if op.affects_history() {
                history = true;
            }
            let canonical = apply_one(&mut next, op, &self.assets, &mut created_issue_keys)?;
            applied.extend(canonical);
        }

        validate_board(&next, &self.assets)?;

        let mut normalized = next;
        normalized.app = APP_NAME.to_string();
        normalized.schema = SCHEMA_VERSION;
        if normalized.workflow.next_number <= normalized.workflow.max_issue_number() {
            normalized.workflow.next_number = normalized.workflow.max_issue_number() + 1;
        }
        normalized.updated_ms = now_ms();
        normalized.rev = self.board.rev + 1;

        if history {
            let clean_label = if label.trim().is_empty() { "edit".to_string() } else { label.trim().chars().take(80).collect() };
            self.undo.push(HistoryEntry { label: clean_label, board: before });
            if self.undo.len() > HISTORY_CAP {
                let drop = self.undo.len() - HISTORY_CAP;
                self.undo.drain(0..drop);
            }
            self.redo.clear();
        }
        self.board = normalized;
        self.dirty = true;
        Ok(OpsOutcome {
            rev: self.board.rev,
            applied,
            created_issue_keys,
            history,
        })
    }

    pub fn undo(&mut self) -> Result<String, String> {
        let Some(entry) = self.undo.pop() else {
            return Err("nothing to undo".into());
        };
        let current = self.board.clone();
        let label = entry.label.clone();
        let mut restored = entry.board;
        restored.rev = self.board.rev + 1;
        restored.updated_ms = now_ms();
        self.redo.push(HistoryEntry { label: label.clone(), board: current });
        self.board = restored;
        self.dirty = true;
        Ok(label)
    }

    pub fn redo(&mut self) -> Result<String, String> {
        let Some(entry) = self.redo.pop() else {
            return Err("nothing to redo".into());
        };
        let current = self.board.clone();
        let label = entry.label.clone();
        let mut restored = entry.board;
        restored.rev = self.board.rev + 1;
        restored.updated_ms = now_ms();
        self.undo.push(HistoryEntry { label: label.clone(), board: current });
        self.board = restored;
        self.dirty = true;
        Ok(label)
    }

    /// Add a fully-formed item using the shared mutation path (used by MCP convenience tools).
    pub fn add_item_with_ids(&mut self, client: &str, label: &str, items: Vec<Item>) -> Result<OpsOutcome, String> {
        self.apply_batch("mcp", client, label, vec![Op::Upsert { items }])
    }

    pub fn summary_json(&self) -> serde_json::Value {
        let mut counts = serde_json::Map::new();
        for k in ITEM_KINDS {
            counts.insert(k.to_string(), serde_json::json!(self.board.items.iter().filter(|i| i.kind == k).count()));
        }
        let done = self.board.workflow.issues.iter().filter(|i| i.status == "done").count();
        serde_json::json!({
            "title": self.board.title,
            "rev": self.board.rev,
            "items": self.board.items.len(),
            "itemKinds": counts,
            "assets": self.board.assets.len(),
            "imageBytes": self.board.assets.iter().map(|a| a.bytes).sum::<u64>(),
            "issues": self.board.workflow.issues.len(),
            "issuesDone": done,
            "columns": self.board.workflow.columns.len(),
            "undoDepth": self.undo.len(),
            "redoDepth": self.redo.len(),
            "dirty": self.dirty,
            "file": self.path.as_ref().map(|p| p.to_string_lossy().to_string()),
        })
    }
}

pub fn sniff_image_format(bytes: &[u8]) -> Result<(&'static str, &'static str), String> {
    if bytes.len() < 12 {
        return Err("image file is too small".into());
    }
    let b = bytes;
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok(("png", "image/png"));
    }
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Ok(("jpg", "image/jpeg"));
    }
    if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        return Ok(("gif", "image/gif"));
    }
    if b.starts_with(b"RIFF") && b.len() >= 12 && &b[8..12] == b"WEBP" {
        return Ok(("webp", "image/webp"));
    }
    if b.starts_with(b"BM") {
        return Ok(("bmp", "image/bmp"));
    }
    Err("unsupported image format (PNG, JPEG, GIF, WebP, BMP only)".into())
}

fn clean_asset_name(filename: Option<&str>, ext: &str) -> String {
    let fallback = format!("image.{}", ext);
    let Some(raw) = filename else { return fallback };
    let base = raw.replace('\\', "/");
    let name = base.rsplit('/').next().unwrap_or("");
    let cleaned: String = name.chars().filter(|c| !c.is_control() && *c != '"' && *c != '<' && *c != '>').take(96).collect();
    if cleaned.trim().is_empty() { fallback } else { cleaned.trim().to_string() }
}

fn apply_one(next: &mut BoardState, op: Op, assets: &HashMap<String, Asset>, created_keys: &mut Vec<String>) -> Result<Vec<Op>, String> {
    match op {
        Op::Upsert { items } => {
            let mut seen = HashSet::new();
            let mut accepted = Vec::new();
            for item in items {
                validate_item_fields(&item)?;
                if !seen.insert(item.id.clone()) {
                    return Err(format!("duplicate item id '{}' in upsert batch", item.id));
                }
                if item.kind == "image" && !assets.contains_key(&item.asset) {
                    return Err(format!("image item {} references unknown asset {}", item.id, item.asset));
                }
                accepted.push(item);
            }
            for item in &accepted {
                if let Some(existing) = next.items.iter_mut().find(|i| i.id == item.id) {
                    *existing = item.clone();
                } else {
                    if next.items.len() >= MAX_ITEMS {
                        return Err("item safety cap reached".into());
                    }
                    next.items.push(item.clone());
                }
            }
            Ok(vec![Op::Upsert { items: accepted }])
        }
        Op::Delete { ids } => {
            let drop: HashSet<String> = ids.into_iter().collect();
            if drop.is_empty() {
                return Ok(vec![]);
            }
            let before = next.items.len();
            next.items.retain(|i| !drop.contains(&i.id));
            // A connector with a missing endpoint is meaningless: cascade-delete its dependants.
            next.items.retain(|i| {
                if i.is_arrow() {
                    if !i.from.is_empty() && drop.contains(&i.from) { return false; }
                    if !i.to.is_empty() && drop.contains(&i.to) { return false; }
                }
                true
            });
            let remaining: HashSet<String> = next.items.iter().map(|i| i.id.clone()).collect();
            for issue in &mut next.workflow.issues {
                issue.item_ids.retain(|id| remaining.contains(id));
            }
            let applied_ids: Vec<String> = drop.iter().cloned().collect();
            if before == next.items.len() {
                return Ok(vec![Op::Delete { ids: applied_ids }]);
            }
            Ok(vec![Op::Delete { ids: applied_ids }])
        }
        Op::SetMeta { title, camera, settings } => {
            let mut out = Op::SetMeta { title: None, camera: None, settings: None };
            if let Op::SetMeta { title: out_title, camera: out_camera, settings: out_settings } = &mut out {
                if let Some(t) = title {
                    let ct = clean_single_line(&t, 100);
                    if ct.is_empty() {
                        return Err("board title cannot be empty".into());
                    }
                    next.title = ct.clone();
                    *out_title = Some(ct);
                }
                if let Some(c) = camera {
                    if !c.x.is_finite() || !c.y.is_finite() || !c.zoom.is_finite() {
                        return Err("camera contains non-finite values".into());
                    }
                    let c = Camera { x: c.x.clamp(-1e8, 1e8), y: c.y.clamp(-1e8, 1e8), zoom: c.zoom.clamp(0.05, 8.0) };
                    next.view.camera = c.clone();
                    *out_camera = Some(c);
                }
                if let Some(s) = settings {
                    validate_settings(&s)?;
                    next.view.settings = s.clone();
                    *out_settings = Some(s);
                }
            }
            Ok(vec![out])
        }
        Op::SetWorkflow { workflow } => {
            validate_workflow_values(&workflow)?;
            // Item references are validated against the current board after the whole batch.
            next.workflow = workflow.clone();
            Ok(vec![Op::SetWorkflow { workflow: workflow.clone() }])
        }
        Op::IssueCreate {
            title,
            description,
            status,
            priority,
            kind,
            assignee,
            labels,
            points,
            item_ids,
            order,
        } => {
            let fields = IssueDraft {
                title,
                description,
                status,
                priority,
                kind,
                assignee,
                labels,
                points,
                item_ids,
                order,
            };
            let issue = create_issue(next, fields)?;
            let key = issue.key.clone();
            created_keys.push(key);
            next.workflow.issues.push(issue.clone());
            Ok(vec![Op::IssueUpsert { issue }])
        }
        Op::IssueUpsert { issue } => {
            let mut incoming = issue;
            validate_issue_fields(&incoming, next)?;
            let now = now_ms();
            if let Some(existing) = next.workflow.issues.iter().find(|i| i.key == incoming.key) {
                incoming.created_ms = existing.created_ms;
                incoming.updated_ms = now;
                let _ = &incoming;
                if let Some(slot) = next.workflow.issues.iter_mut().find(|i| i.key == incoming.key) {
                    *slot = incoming.clone();
                }
            } else {
                incoming.created_ms = now;
                incoming.updated_ms = now;
                if incoming.order == 0.0 && next.workflow.issues.iter().any(|i| i.status == incoming.status) {
                    incoming.order = next.workflow.next_order(&incoming.status);
                }
                if next.workflow.issues.len() >= MAX_ISSUES {
                    return Err("issue safety cap reached".into());
                }
                next.workflow.issues.push(incoming.clone());
            }
            Ok(vec![Op::IssueUpsert { issue: incoming }])
        }
        Op::IssueDelete { key } => {
            if !next.workflow.issues.iter().any(|i| i.key == key) {
                return Err(format!("issue {} not found", key));
            }
            next.workflow.issues.retain(|i| i.key != key);
            Ok(vec![Op::IssueDelete { key }])
        }
        Op::IssueMove { key, status, order } => {
            if !next.workflow.column_exists(&status) {
                return Err(format!("unknown workflow column '{}'", status));
            }
            let target_order = order.unwrap_or_else(|| {
                next.workflow.issues
                    .iter()
                    .filter(|i| i.status == status && i.key != key)
                    .map(|i| i.order)
                    .fold(-1.0_f64, f64::max) + 1.0
            });
            if !target_order.is_finite() {
                return Err("issue order must be finite".into());
            }
            let Some(issue) = next.workflow.issues.iter_mut().find(|i| i.key == key) else {
                return Err(format!("issue {} not found", key));
            };
            issue.status = status.clone();
            issue.order = target_order;
            issue.updated_ms = now_ms();
            Ok(vec![Op::IssueMove { key, status, order: Some(target_order) }])
        }
        Op::ColumnAdd { mut column } => {
            if column.id.is_empty() {
                column.id = new_id("col");
            }
            validate_column(&column, Some(next))?;
            next.workflow.columns.push(column.clone());
            Ok(vec![Op::ColumnAdd { column }])
        }
        Op::ColumnUpdate { column } => {
            let Some(existing) = next.workflow.columns.iter().find(|c| c.id == column.id) else {
                return Err(format!("column '{}' not found", column.id));
            };
            let mut merged = existing.clone();
            if !column.name.trim().is_empty() { merged.name = column.name.clone(); }
            if !column.color.trim().is_empty() { merged.color = column.color.clone(); }
            merged.wip_limit = column.wip_limit;
            validate_column(&merged, None)?;
            if let Some(slot) = next.workflow.columns.iter_mut().find(|c| c.id == column.id) {
                *slot = merged.clone();
            }
            Ok(vec![Op::ColumnUpdate { column: merged }])
        }
        Op::ColumnDelete { id, move_to } => {
            let Some(pos) = next.workflow.columns.iter().position(|c| c.id == id) else {
                return Err(format!("column '{}' not found", id));
            };
            if next.workflow.columns.len() <= 1 {
                return Err("at least one workflow column is required".into());
            }
            let dest = match move_to.filter(|s| !s.is_empty() && s != &id) {
                Some(d) => {
                    if !next.workflow.column_exists(&d) { return Err(format!("destination column '{}' not found", d)); }
                    d
                }
                None => next.workflow.columns.iter().find(|c| c.id != id).map(|c| c.id.clone()).unwrap_or_default(),
            };
            if dest.is_empty() {
                return Err("no destination column available".into());
            }
            next.workflow.columns.remove(pos);
            let mut max_order = next.workflow.issues.iter().filter(|i| i.status == dest).map(|i| i.order).fold(-1.0_f64, f64::max);
            for issue in next.workflow.issues.iter_mut().filter(|i| i.status == id) {
                max_order += 1.0;
                issue.status = dest.clone();
                issue.order = max_order;
                issue.updated_ms = now_ms();
            }
            Ok(vec![Op::ColumnDelete { id, move_to: Some(dest) }])
        }
    }
}

fn create_issue(next: &mut BoardState, fields: IssueDraft) -> Result<Issue, String> {
    let title = clean_single_line(&fields.title, 256);
    if title.is_empty() {
        return Err("issue title cannot be empty".into());
    }
    let status = fields.status.filter(|s| !s.is_empty()).unwrap_or_else(|| "todo".to_string());
    if !next.workflow.column_exists(&status) {
        return Err(format!("unknown workflow column '{}'", status));
    }
    let key = next_key(&mut next.workflow);
    let now = now_ms();
    let order = fields.order.filter(|o| o.is_finite()).unwrap_or_else(|| next.workflow.next_order(&status));
    let mut issue = Issue {
        key,
        title,
        description: fields.description.chars().take(50_000).collect(),
        status,
        priority: fields.priority.filter(|p| PRIORITIES.contains(&p.as_str())).unwrap_or_else(|| "medium".into()),
        kind: fields.kind.filter(|k| ISSUE_KINDS.contains(&k.as_str())).unwrap_or_else(|| "task".into()),
        assignee: clean_single_line(&fields.assignee, 64),
        labels: clean_labels(fields.labels),
        points: if fields.points.is_finite() { fields.points.clamp(0.0, 1000.0) } else { 0.0 },
        item_ids: fields.item_ids.into_iter().take(200).collect(),
        order,
        created_ms: now,
        updated_ms: now,
    };
    issue.title = clean_single_line(&issue.title, 256);
    validate_issue_fields(&issue, next)?;
    Ok(issue)
}

pub fn next_key(wf: &mut Workflow) -> String {
    let max = wf.max_issue_number();
    if wf.next_number <= max { wf.next_number = max + 1; }
    loop {
        let key = format!("CAB-{}", wf.next_number);
        wf.next_number += 1;
        if wf.issue(&key).is_none() {
            return key;
        }
    }
}

fn validate_settings(s: &BoardSettings) -> Result<(), String> {
    if !(s.grid.is_finite() && (4.0..=512.0).contains(&s.grid)) {
        return Err("grid size must be between 4 and 512".into());
    }
    if !["dots", "grid", "circuit", "plain"].contains(&s.background.as_str()) {
        return Err("background must be dots, grid, circuit or plain".into());
    }
    Ok(())
}

fn validate_column(c: &Column, existing: Option<&BoardState>) -> Result<(), String> {
    if !id_ok(&c.id, 48) {
        return Err("column id must be 1-48 chars of letters, digits, _ - . :".into());
    }
    if c.name.trim().is_empty() || c.name.chars().count() > 48 {
        return Err("column name must be 1-48 characters".into());
    }
    if !PALETTE.contains(&c.color.as_str()) {
        return Err(format!("column color must be one of {:?}", PALETTE));
    }
    if c.wip_limit > 999 {
        return Err("column WIP limit out of range".into());
    }
    if let Some(b) = existing {
        if b.workflow.columns.len() >= 24 {
            return Err("workflow column safety cap reached".into());
        }
        if b.workflow.columns.iter().any(|x| x.id == c.id) {
            return Err(format!("column id '{}' already exists", c.id));
        }
    }
    Ok(())
}

fn clean_labels(labels: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in labels {
        let label: String = raw.trim().chars().take(40).collect();
        if label.is_empty() || out.iter().any(|l| l == &label) {
            continue;
        }
        out.push(label);
        if out.len() >= 30 {
            break;
        }
    }
    out
}

fn validate_issue_fields(i: &Issue, board: &BoardState) -> Result<(), String> {
    if !id_ok(&i.key, 40) || i.key.chars().filter(|c| *c == '-').count() > 4 {
        return Err("issue key is invalid".into());
    }
    if i.title.trim().is_empty() || i.title.chars().count() > 256 {
        return Err("issue title must be 1-256 characters".into());
    }
    if i.description.chars().count() > 50_000 {
        return Err("issue description exceeds 50k characters".into());
    }
    if !board.workflow.column_exists(&i.status) {
        return Err(format!("unknown workflow column '{}'", i.status));
    }
    if !PRIORITIES.contains(&i.priority.as_str()) {
        return Err(format!("priority must be one of {:?}", PRIORITIES));
    }
    if !ISSUE_KINDS.contains(&i.kind.as_str()) {
        return Err(format!("issue kind must be one of {:?}", ISSUE_KINDS));
    }
    if i.assignee.chars().count() > 64 {
        return Err("assignee too long".into());
    }
    if !i.points.is_finite() || !(0.0..=1000.0).contains(&i.points) {
        return Err("points must be 0-1000".into());
    }
    if !i.order.is_finite() || i.order.abs() > 1e12 {
        return Err("issue order must be finite".into());
    }
    if i.labels.len() > 30 || i.labels.iter().any(|l| l.chars().count() > 40) {
        return Err("labels exceed limits".into());
    }
    if i.item_ids.len() > 200 {
        return Err("issue links to board items are capped at 200".into());
    }
    let exists: HashSet<&str> = board.items.iter().map(|it| it.id.as_str()).collect();
    if let Some(bad) = i.item_ids.iter().find(|id| !exists.contains(id.as_str())) {
        return Err(format!("issue {} links to missing board item {}", i.key, bad));
    }
    Ok(())
}

fn validate_workflow_values(wf: &Workflow) -> Result<(), String> {
    if wf.columns.is_empty() || wf.columns.len() > 24 {
        return Err("workflow must have 1-24 columns".into());
    }
    if wf.issues.len() > MAX_ISSUES {
        return Err("issue safety cap exceeded".into());
    }
    let mut col_ids = HashSet::new();
    for c in &wf.columns {
        validate_column(c, None)?;
        if !col_ids.insert(c.id.clone()) {
            return Err(format!("duplicate column id {}", c.id));
        }
    }
    let mut keys = HashSet::new();
    for i in &wf.issues {
        if !keys.insert(i.key.clone()) {
            return Err(format!("duplicate issue key {}", i.key));
        }
        if !col_ids.contains(&i.status) {
            return Err(format!("issue {} has unknown status {}", i.key, i.status));
        }
        if i.title.trim().is_empty() {
            return Err(format!("issue {} has empty title", i.key));
        }
        if !PRIORITIES.contains(&i.priority.as_str()) {
            return Err(format!("issue {} has invalid priority", i.key));
        }
        if !ISSUE_KINDS.contains(&i.kind.as_str()) {
            return Err(format!("issue {} has invalid kind", i.key));
        }
    }
    Ok(())
}

pub fn id_ok(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'))
}

fn validate_item_fields(it: &Item) -> Result<(), String> {
    if !id_ok(&it.id, 80) {
        return Err(format!("invalid item id '{}': use letters/digits/_/-/./: up to 80 chars", it.id));
    }
    if !ITEM_KINDS.contains(&it.kind.as_str()) {
        return Err(format!("item {} has unsupported kind '{}'; allowed: {:?}", it.id, it.kind, ITEM_KINDS));
    }
    if !it.x.is_finite() || !it.y.is_finite() || it.x.abs() > 1e7 || it.y.abs() > 1e7 {
        return Err(format!("item {} has invalid position", it.id));
    }
    if !it.w.is_finite() || !it.h.is_finite() || it.w.abs() > 1e6 || it.h.abs() > 1e6 {
        return Err(format!("item {} has invalid size", it.id));
    }
    if !it.is_arrow() && (it.w < 8.0 || it.h < 8.0) {
        return Err(format!("item {} must be at least 8×8 units", it.id));
    }
    if it.text.chars().count() > MAX_TEXT {
        return Err(format!("item {} text exceeds safety limit", it.id));
    }
    if it.url.chars().count() > 2048 {
        return Err(format!("item {} url too long", it.id));
    }
    if !it.url.is_empty() && !has_prefix_keyword(&it.url) {
        return Err(format!("item {} url must start with http://, https:// or mailto:", it.id));
    }
    if !PALETTE.contains(&it.color.as_str()) {
        return Err(format!("item {} color must be one of {:?}", it.id, PALETTE));
    }
    if !["body", "title", "mono"].contains(&it.style.as_str()) {
        return Err(format!("item {} style must be body, title or mono", it.id));
    }
    if !["rounded", "rect", "pill", "diamond", "box", "sticker"].contains(&it.shape.as_str()) {
        return Err(format!("item {} has unsupported shape '{}'", it.id, it.shape));
    }
    if !["cover", "contain"].contains(&it.fit.as_str()) {
        return Err(format!("item {} fit must be cover or contain", it.id));
    }
    if !it.crop.is_empty() {
        if it.kind != "image" {
            return Err(format!("item {} crop is only valid on image items", it.id));
        }
        let parts: Vec<&str> = it.crop.split(',').collect();
        if parts.len() != 4 {
            return Err(format!("item {} crop must be x,y,w,h", it.id));
        }
        let nums: Result<Vec<f64>, _> = parts.iter().map(|p| p.trim().parse::<f64>()).collect();
        let nums = nums.map_err(|_| format!("item {} crop must be numeric x,y,w,h", it.id))?;
        if !nums.iter().all(|n| n.is_finite()) || nums[0] < 0.0 || nums[1] < 0.0 || nums[2] < 1.0 || nums[3] < 1.0 {
            return Err(format!("item {} crop must have x>=0, y>=0, w>=1, h>=1", it.id));
        }
    }
    if !it.caption.is_empty() && it.caption.chars().count() > 256 {
        return Err(format!("item {} caption exceeds safety limit", it.id));
    }
    if !["", "none", "classic", "polaroid", "tape", "corner"].contains(&it.frame.as_str()) {
        return Err(format!("item {} frame must be none, classic, polaroid, tape or corner", it.id));
    }
    if !it.frame.is_empty() && it.kind != "image" {
        return Err(format!("item {} frame is only valid on image items", it.id));
    }
    if !it.caption.is_empty() && it.kind != "image" {
        return Err(format!("item {} caption is only valid on image items", it.id));
    }
    if !it.rotate.is_finite() || !(0.0..=360.0).contains(&it.rotate) {
        return Err(format!("item {} rotate must be 0..360 degrees", it.id));
    }
    if !it.brightness.is_finite() || !(0.0..=200.0).contains(&it.brightness) {
        return Err(format!("item {} brightness must be 0..200 percent", it.id));
    }
    if !it.contrast.is_finite() || !(0.0..=200.0).contains(&it.contrast) {
        return Err(format!("item {} contrast must be 0..200 percent", it.id));
    }
    if !it.saturation.is_finite() || !(0.0..=200.0).contains(&it.saturation) {
        return Err(format!("item {} saturation must be 0..200 percent", it.id));
    }
    if !it.hue.is_finite() || !(-180.0..=180.0).contains(&it.hue) {
        return Err(format!("item {} hue must be -180..180 degrees", it.id));
    }
    if !it.vignette.is_finite() || !(0.0..=100.0).contains(&it.vignette) {
        return Err(format!("item {} vignette must be 0..100", it.id));
    }
    if !it.vignette_radius.is_finite() || !(0.0..=100.0).contains(&it.vignette_radius) {
        return Err(format!("item {} vignette_radius must be 0..100", it.id));
    }
    if it.kind != "image"
        && (it.rotate != 0.0
            || it.brightness != 100.0
            || it.contrast != 100.0
            || it.saturation != 100.0
            || it.hue != 0.0
            || it.vignette != 0.0
            || it.vignette_radius != 50.0)
    {
        return Err(format!("item {} image transform/effects are only valid on image items", it.id));
    }
    if !ROUTES.contains(&it.route.as_str()) {
        return Err(format!("item {} route must be auto, elbow or straight", it.id));
    }
    for side in [&it.from_side, &it.to_side] {
        if !side.is_empty() && !SIDES.contains(&side.as_str()) {
            return Err(format!("item {} has invalid connector side '{}'", it.id, side));
        }
    }
    if it.kind == "arrow" {
        let has_from = !it.from.is_empty();
        let has_to = !it.to.is_empty();
        if has_from != has_to {
            return Err(format!("connector {} must reference both a source and target item", it.id));
        }
        if !has_from {
            let x2 = it.x2.ok_or_else(|| format!("free arrow {} requires x2", it.id))?;
            let y2 = it.y2.ok_or_else(|| format!("free arrow {} requires y2", it.id))?;
            if !x2.is_finite() || !y2.is_finite() || x2.abs() > 1e7 || y2.abs() > 1e7 {
                return Err(format!("free arrow {} endpoint is invalid", it.id));
            }
        }
    } else if it.asset.len() > 64 || it.from.len() > 80 || it.to.len() > 80 {
        return Err(format!("item {} has an overlong reference", it.id));
    }
    if it.group.len() > 80 {
        return Err(format!("item {} group id too long", it.id));
    }
    if it.tags.len() > 24 || it.tags.iter().any(|t| t.chars().count() > 48) {
        return Err(format!("item {} tags exceed limits", it.id));
    }
    Ok(())
}

fn validate_board(board: &BoardState, assets: &HashMap<String, Asset>) -> Result<(), String> {
    if board.items.len() > MAX_ITEMS {
        return Err("item safety cap exceeded".into());
    }
    let mut ids = HashSet::new();
    let manifest_ids: HashSet<&str> = board.assets.iter().map(|a| a.id.as_str()).collect();
    for it in &board.items {
        validate_item_fields(it)?;
        if !ids.insert(it.id.clone()) {
            return Err(format!("duplicate item id '{}'", it.id));
        }
        if it.kind == "image" {
            if !assets.contains_key(&it.asset) || !manifest_ids.contains(it.asset.as_str()) {
                return Err(format!("image item {} references unknown asset", it.id));
            }
        }
    }
    for it in &board.items {
        if it.is_arrow() {
            if !it.from.is_empty() {
                if !ids.contains(&it.from) {
                    return Err(format!("connector {} source '{}' does not exist", it.id, it.from));
                }
                if !it.to.is_empty() && !ids.contains(&it.to) {
                    return Err(format!("connector {} target '{}' does not exist", it.id, it.to));
                }
            }
        }
        if !it.group.is_empty() && !id_ok(&it.group, 80) {
            return Err(format!("item {} has invalid group id", it.id));
        }
    }
    let mut asset_seen = HashSet::new();
    for a in &board.assets {
        if !is_hex64(&a.id) || !asset_seen.insert(a.id.clone()) {
            return Err(format!("invalid or duplicate asset entry '{}'", a.id));
        }
        let Some(stored) = assets.get(&a.id) else {
            return Err(format!("manifest asset {} missing from blob storage", a.id));
        };
        if stored.meta.mime != a.mime || stored.meta.width != a.width || stored.meta.height != a.height {
            return Err(format!("manifest asset {} does not match stored blob", a.id));
        }
    }
    validate_workflow_values(&board.workflow)?;
    for issue in &board.workflow.issues {
        if let Some(bad) = issue.item_ids.iter().find(|id| !ids.contains(*id)) {
            return Err(format!("issue {} references missing item {}", issue.key, bad));
        }
    }
    Ok(())
}

pub fn format_bytes(n: u64) -> String {
    if n >= 1024 * 1024 {
        format!("{:.1} MB", n as f64 / (1024.0 * 1024.0))
    } else if n >= 1024 {
        format!("{:.1} KB", n as f64 / 1024.0)
    } else {
        format!("{n} B")
    }
}

/// Load any asset file bytes helper for MCP `source_path`. Restricts extensions to images.
pub fn read_image_file(path: &Path) -> Result<Vec<u8>, String> {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp") {
        return Err("source_path must be an image (.png/.jpg/.jpeg/.webp/.gif/.bmp)".into());
    }
    let meta = fs::metadata(path).map_err(|e| format!("stat image: {e}"))?;
    if meta.len() > MAX_BLOB_BYTES {
        return Err("image exceeds safety cap".into());
    }
    fs::read(path).map_err(|e| format!("read image: {e}"))
}

