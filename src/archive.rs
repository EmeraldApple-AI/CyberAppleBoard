use crate::model::*;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const MAX_MANIFEST_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_BLOB_BYTES: u64 = 160 * 1024 * 1024;
pub const MAX_ASSETS: usize = 8_000;

#[derive(Debug, Clone)]
pub struct Asset {
    pub meta: AssetMeta,
    pub bytes: Arc<Vec<u8>>,
}

impl Asset {
    pub fn new(meta: AssetMeta, bytes: Vec<u8>) -> Self {
        Self { meta, bytes: Arc::new(bytes) }
    }
}

pub fn manifest_pretty(board: &BoardState) -> Result<Vec<u8>, String> {
    serde_json::to_vec_pretty(board).map_err(|e| format!("manifest serialize: {e}"))
}

fn temp_sibling(path: &Path) -> PathBuf {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "board.cboard".into());
    let stamp = now_ms();
    dir.join(format!(".{}.{}.{}.tmp", name, std::process::id(), stamp))
}

/// Write a complete .cboard archive atomically: `manifest.json` (deflated JSON), image blobs
/// stored without recompression at `blobs/<sha256>.<ext>`, and a trailing directory.
/// Returns the total archive size in bytes.
pub fn save(path: &Path, board: &BoardState, assets: &HashMap<String, Asset>) -> Result<u64, String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("create dir: {e}"))?;
        }
    }
    let tmp = temp_sibling(path);
    let manifest = manifest_pretty(board)?;

    let result = (|| -> Result<u64, String> {
        let file = File::create(&tmp).map_err(|e| format!("create tmp: {e}"))?;
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("manifest.json", opts).map_err(|e| format!("zip manifest header: {e}"))?;
        zip.write_all(&manifest).map_err(|e| format!("zip manifest write: {e}"))?;

        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut written = 0usize;
        for meta in &board.assets {
            let Some(asset) = assets.get(&meta.id) else {
                return Err(format!("asset {} missing from memory", meta.id));
            };
            let entry = format!("blobs/{}.{}", meta.id, meta.ext);
            zip.start_file(entry, stored).map_err(|e| format!("zip blob header: {e}"))?;
            zip.write_all(&asset.bytes).map_err(|e| format!("zip blob write: {e}"))?;
            written += 1;
        }
        let file = zip.finish().map_err(|e| format!("zip finish: {e}"))?;
        file.sync_all().map_err(|e| format!("sync: {e}"))?;
        drop(file);
        let len = fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
        // Zip archives with zero blobs still carry the manifest; written count is validated by reader.
        let _ = written;
        fs::rename(&tmp, path).map_err(|e| format!("rename archive: {e}"))?;
        Ok(len)
    })();

    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Load and validate a .cboard archive. Image bytes are checksum-verified against the asset id.
pub fn load(path: &Path) -> Result<(BoardState, HashMap<String, Asset>), String> {
    let file = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut zip = ZipArchive::new(file).map_err(|e| format!("not a valid .cboard archive: {e}"))?;

    let manifest_str = {
        let mut mf = zip.by_name("manifest.json").map_err(|_| "archive missing manifest.json".to_string())?;
        let mut s = String::new();
        let mut limited = Read::take(&mut mf, MAX_MANIFEST_BYTES + 1);
        limited.read_to_string(&mut s).map_err(|e| format!("read manifest: {e}"))?;
        if s.len() as u64 > MAX_MANIFEST_BYTES {
            return Err("manifest exceeds safety limit".into());
        }
        s
    };
    if manifest_str.trim().is_empty() {
        return Err("empty manifest".into());
    }
    let mut board: BoardState = serde_json::from_str(&manifest_str).map_err(|e| format!("manifest parse: {e}"))?;
    if board.app != APP_NAME {
        return Err(format!("not a CyberApple Board archive (app={})", board.app));
    }
    if board.schema == 0 || board.schema > SCHEMA_VERSION {
        return Err(format!("unsupported schema {} (this build reads up to {})", board.schema, SCHEMA_VERSION));
    }
    if board.items.len() > MAX_ITEMS {
        return Err("board exceeds item safety limit".into());
    }
    if board.assets.len() > MAX_ASSETS {
        return Err("archive exceeds asset safety limit".into());
    }

    let mut assets: HashMap<String, Asset> = HashMap::with_capacity(board.assets.len());
    let mut seen = HashMap::new();
    for meta in &mut board.assets {
        if !is_hex64(&meta.id) {
            return Err(format!("unsafe asset id '{}'", meta.id));
        }
        if seen.insert(meta.id.clone(), true).is_some() {
            return Err(format!("duplicate asset id {}", meta.id));
        }
        if meta.ext.is_empty() || meta.ext.len() > 8 || !meta.ext.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err(format!("unsafe asset extension '{}'", meta.ext));
        }
        meta.ext = meta.ext.to_ascii_lowercase();
        let entry = format!("blobs/{}.{}", meta.id, meta.ext);
        let bytes = {
            let bf = zip.by_name(&entry).map_err(|_| format!("archive missing {entry}"))?;
            let mut buf = Vec::with_capacity((meta.bytes.min(MAX_BLOB_BYTES) as usize).min(64 * 1024 * 1024));
            Read::take(bf, MAX_BLOB_BYTES + 1)
                .read_to_end(&mut buf)
                .map_err(|e| format!("read blob {entry}: {e}"))?;
            if buf.len() as u64 > MAX_BLOB_BYTES {
                return Err(format!("blob {entry} exceeds safety limit"));
            }
            buf
        };
        let digest = Sha256::digest(&bytes);
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        if hex != meta.id {
            return Err(format!("checksum mismatch for asset {} (blob corrupted)", meta.id));
        }
        meta.bytes = bytes.len() as u64;
        assets.insert(meta.id.clone(), Asset::new(meta.clone(), bytes));
    }

    // Every referenced image blob must be present, and item ids must be unique.
    let mut ids = std::collections::HashSet::new();
    for item in &board.items {
        if item.id.is_empty() || !ids.insert(item.id.clone()) {
            return Err(format!("duplicate or empty item id '{}'", item.id));
        }
        if item.kind == "image" && !assets.contains_key(&item.asset) {
            return Err(format!("image item {} references unknown asset {}", item.id, item.asset));
        }
        if item.is_connected() && (!ids_contains(&board.items, &item.from) || !ids_contains(&board.items, &item.to)) {
            // Note: endpoint check runs after collecting all ids, done below.
        }
    }
    for item in &board.items {
        if item.is_arrow() {
            if !item.from.is_empty() && !ids_contains(&board.items, &item.from) {
                return Err(format!("connector {} references missing source {}", item.id, item.from));
            }
            if !item.to.is_empty() && !ids_contains(&board.items, &item.to) {
                return Err(format!("connector {} references missing target {}", item.id, item.to));
            }
        }
    }
    for issue in &board.workflow.issues {
        if !board.workflow.column_exists(&issue.status) {
            return Err(format!("issue {} has unknown status {}", issue.key, issue.status));
        }
    }
    board.rev = board.rev.max(0);
    board.updated_ms = now_ms();
    Ok((board, assets))
}

fn ids_contains(items: &[Item], id: &str) -> bool {
    items.iter().any(|i| i.id == id)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}
