//! End-to-end checks for the archive engine, board operation log, workflow and asset guardrails.

use base64::Engine as _;
use cyberapple_board::archive::{self, Asset};
use cyberapple_board::model::{BoardState, Column, Item};
use cyberapple_board::store::{Op, Store};
use std::fs::File;

const TINY_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z+AAQQxwFgBPUgd73wi7jgAAAABJRU5ErkJggg==";
const OTHER_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAUAAAAECAIAAADJUWIXAAAAEUlEQVR4nGPgurMFGTGQyAcA9CUgCakyK24AAAAASUVORK5CYII=";

fn decode(raw: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(raw).expect("valid fixture base64")
}

#[test]
fn archive_roundtrip_embeds_verified_image_bytes() {
    let bytes = decode(TINY_PNG);
    let mut store = Store::blank("Archive roundtrip");
    let added = store.add_asset(bytes.clone(), Some("probe.png"), None).expect("valid png");
    assert_eq!(added.meta.id, archive::sha256_hex(&bytes));
    assert_eq!((added.meta.width, added.meta.height, added.meta.ext.as_str()), (3, 2, "png"));
    assert!(added.changed);
    assert_eq!(added.rev, 2);

    let mut item = Item::create("it_probe_image", "image", 96.0, 128.0, 210.0, 140.0, "", "steel");
    item.asset = added.meta.id.clone();
    item.fit = "contain".into();
    let out = store
        .apply_batch("test", "client", "add image item", vec![Op::Upsert { items: vec![item.clone()] }])
        .expect("valid upsert");
    assert_eq!(out.rev, 3);
    assert!(out.history);

    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("roundtrip.cboard");
    let snap = store.save_snapshot(&path).expect("snapshot");
    let written = archive::save(&path, &snap.board, &snap.assets).expect("save archive");
    assert!(written > 0 && path.is_file());

    // Machine-readable zip layout: manifest JSON + stored binary blob.
    let file = File::open(&path).expect("open archive");
    let mut zip = zip::ZipArchive::new(file).expect("valid zip");
    let mut manifest_text = String::new();
    std::io::Read::read_to_string(&mut zip.by_name("manifest.json").expect("manifest entry present"), &mut manifest_text)
        .expect("read manifest");
    let manifest_json: serde_json::Value = serde_json::from_str(&manifest_text).expect("manifest parses as json");
    assert_eq!(manifest_json["app"], "CyberAppleBoard");
    assert_eq!(manifest_json["schema"], 1);
    assert_eq!(manifest_json["items"][0]["id"], "it_probe_image");
    assert_eq!(manifest_json["assets"][0]["id"], added.meta.id.as_str());

    let blob = zip
        .by_name(&format!("blobs/{}.png", added.meta.id))
        .expect("blob entry present");
    assert_eq!(blob.compression(), zip::CompressionMethod::Stored);
    drop(blob);
    drop(zip);

    let (board, assets) = archive::load(&path).expect("archive loads");
    assert_eq!(board.app, "CyberAppleBoard");
    assert_eq!(board.title, "Archive roundtrip");
    assert_eq!(board.items.len(), 1);
    let restored = board.items.iter().find(|i| i.id == "it_probe_image").expect("item survived");
    assert_eq!(restored.asset, added.meta.id);
    assert_eq!((restored.x, restored.y, restored.w, restored.h), (96.0, 128.0, 210.0, 140.0));
    let restored_blob = assets.get(&added.meta.id).expect("asset blob survived");
    assert_eq!(&*restored_blob.bytes, &bytes);

    // Store::from_file_clean must load the saved state as clean (not dirty), with history empty.
    let loaded = Store::from_file_clean(path.clone()).expect("clean load");
    assert!(!loaded.dirty);
    assert_eq!(loaded.board.rev, 3);
    assert!(loaded.undo.is_empty() && loaded.redo.is_empty());
    assert_eq!(loaded.board.assets[0].bytes, bytes.len() as u64);
}

#[test]
fn undo_redo_walks_history_and_new_edit_clears_redo() {
    let mut store = Store::blank("Undo stack");
    let make = |text: &str| {
        let mut it = Item::create("it_note_one", "sticky", 32.0, 64.0, 220.0, 140.0, text, "gold");
        it.shape = "sticker".into();
        Op::Upsert { items: vec![it] }
    };
    store.apply_batch("test", "c", "create note", vec![make("alpha")]).unwrap();
    store.apply_batch("test", "c", "edit note", vec![make("beta")]).unwrap();
    assert_eq!(store.board.rev, 3);
    assert_eq!(store.board.items[0].text, "beta");
    assert_eq!(store.undo.len(), 2);

    let undone = store.undo().expect("undo edit");
    assert_eq!(undone, "edit note");
    assert_eq!(store.board.rev, 4);
    assert_eq!(store.board.items.len(), 1);
    assert_eq!(store.board.items[0].text, "alpha");
    assert_eq!(store.redo.len(), 1);

    let redone = store.redo().expect("redo edit");
    assert_eq!(redone, "edit note");
    assert_eq!(store.board.rev, 5);
    assert_eq!(store.board.items[0].text, "beta");

    // Any new history-bearing edit discards the redo branch.
    store.undo().unwrap();
    assert_eq!(store.redo.len(), 1);
    store.apply_batch("test", "c", "new edit", vec![make("gamma")]).unwrap();
    assert!(store.redo.is_empty());
    assert_eq!(store.board.items[0].text, "gamma");
}

#[test]
fn invalid_url_in_a_batch_rolls_back_atomically() {
    let mut store = Store::blank("Atomic rollback");
    let note = Item::create("it_first", "sticky", 10.0, 20.0, 200.0, 130.0, "safe", "cyan");
    let mut bad_link = Item::create("it_second", "link", 300.0, 20.0, 240.0, 90.0, "bad", "violet");
    bad_link.url = "javascript:alert(1)".into();
    let error = store
        .apply_batch(
            "test",
            "c",
            "poisoned batch",
            vec![Op::Upsert { items: vec![note] }, Op::Upsert { items: vec![bad_link] }],
        )
        .expect_err("javascript URL must be rejected");
    assert!(error.contains("http://"), "unexpected error: {error}");
    assert!(store.board.items.is_empty(), "the earlier op in the same batch must roll back too");
    assert_eq!(store.board.rev, 1);
    assert!(store.undo.is_empty());
}

#[test]
fn workflow_issue_and_column_lifecycle() {
    let mut store = Store::blank("Workflow engine");
    let out = store
        .apply_batch(
            "test",
            "c",
            "create issue",
            vec![Op::IssueCreate {
                title: "  Ship the cycle  ".into(),
                description: "Created by automated test".into(),
                status: Some("doing".into()),
                priority: Some("HIGH".into()),
                kind: Some("story".into()),
                assignee: "hermes".into(),
                labels: vec![" ui ".into(), "ui".into(), "mcp".into()],
                points: 5.0,
                item_ids: vec![],
                order: None,
            }],
        )
        .expect("issue create");
    assert_eq!(out.created_issue_keys, vec!["CAB-101"]);
    let issue = store.board.workflow.issues[0].clone();
    assert_eq!(issue.title, "Ship the cycle");
    assert_eq!(issue.status, "doing");
    assert_eq!(issue.labels, vec!["ui", "mcp"]);
    assert!(issue.updated_ms > 0);

    let out = store
        .apply_batch(
            "test",
            "c",
            "move issue",
            vec![Op::IssueMove { key: "CAB-101".into(), status: "done".into(), order: Some(7.0) }],
        )
        .expect("issue move");
    let moved = store.board.workflow.issue("CAB-101").expect("issue exists");
    assert_eq!((moved.status.as_str(), moved.order), ("done", 7.0));
    assert_eq!(out.created_issue_keys.len(), 0);

    let mut edited = store.board.workflow.issue("CAB-101").unwrap().clone();
    edited.priority = "critical".into();
    edited.points = 8.0;
    edited.labels = vec!["verified".into()];
    store
        .apply_batch("test", "c", "edit issue", vec![Op::IssueUpsert { issue: edited }])
        .expect("issue update");
    let edited = store.board.workflow.issue("CAB-101").unwrap();
    assert_eq!(edited.priority, "critical");
    assert_eq!(edited.points, 8.0);
    assert_eq!(edited.labels, vec!["verified"]);

    let column = Column { id: "blocked".into(), name: "BLOCKED".into(), color: "red".into(), wip_limit: 2 };
    store
        .apply_batch("test", "c", "add column", vec![Op::ColumnAdd { column }])
        .expect("add empty column");
    assert_eq!(store.board.workflow.columns.len(), 5);
    let out = store
        .apply_batch("test", "c", "delete occupied lane", vec![Op::ColumnDelete { id: "done".into(), move_to: None }])
        .expect("deleting an occupied lane auto-moves its issues to a surviving lane");
    assert_eq!(out.applied.len(), 1);
    match &out.applied[0] {
        Op::ColumnDelete { id, move_to } => {
            assert_eq!(id, "done");
            assert_eq!(move_to.as_deref(), Some("todo"));
        }
        other => panic!("unexpected canonical op: {other:?}"),
    }
    assert_eq!(store.board.workflow.columns.len(), 4);
    assert!(store.board.workflow.column("blocked").is_some());
    assert_eq!(store.board.workflow.issue("CAB-101").unwrap().status, "todo");
    store.undo().expect("undo lane delete restores the column and issue");
    assert_eq!(store.board.workflow.columns.len(), 5);
    assert_eq!(store.board.workflow.issue("CAB-101").unwrap().status, "done");

    store
        .apply_batch("test", "c", "delete issue", vec![Op::IssueDelete { key: "CAB-101".into() }])
        .expect("delete issue");
    assert!(store.board.workflow.issue("CAB-101").is_none());
    store.undo().expect("undo delete issue restores the issue");
    assert!(store.board.workflow.issue("CAB-101").is_some());
}

#[test]
fn asset_dedupe_path_safety_and_format_guardrails() {
    let mut store = Store::blank("Asset guardrails");
    let bytes = decode(OTHER_PNG);
    let first = store
        .add_asset(bytes.clone(), Some("..\\..\\evil\\shot.png"), Some("text/plain"))
        .expect("valid png with traversal-style filename");
    assert_eq!(first.meta.name, "shot.png");
    assert!(!first.meta.name.contains('/') && !first.meta.name.contains('\\'));
    assert_eq!(first.meta.mime, "image/png");
    assert_eq!((first.meta.width, first.meta.height), (5, 4));
    assert_eq!(first.rev, 2);

    let duplicate = store.add_asset(bytes.clone(), Some("copy.png"), None).expect("dedupe");
    assert!(!duplicate.changed);
    assert_eq!(duplicate.meta.id, first.meta.id);
    assert_eq!(store.board.assets.len(), 1);
    assert_eq!(store.assets.len(), 1);
    assert_eq!(store.board.rev, 2, "dedupe must not bump the revision");

    let error = store.add_asset(b"not an image".to_vec(), Some("x.png"), None).expect_err("reject non-image");
    assert!(error.contains("unsupported image format"));
    assert!(store.add_asset(vec![], None, None).is_err());
    assert_eq!(store.board.assets.len(), 1);

    // An image item pointing at an absent asset must be rejected before any mutation.
    let mut orphan = Item::create("it_orphan", "image", 0.0, 0.0, 100.0, 80.0, "", "steel");
    orphan.asset = "0".repeat(64);
    assert!(store.apply_batch("t", "c", "orphan", vec![Op::Upsert { items: vec![orphan] }]).is_err());
    assert!(store.board.items.is_empty());
}

#[test]
fn manifest_validation_rejects_foreign_and_unsafe_archives() {
    use cyberapple_board::model::AssetMeta;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    let dir = tempfile::tempdir().unwrap();

    // 1) An archive produced by a different application fails the app marker check.
    let foreign_path = dir.path().join("foreign.cboard");
    let mut foreign = BoardState::new("Foreign archive");
    foreign.app = "SomeOtherApp".into();
    let bytes = archive::save(&foreign_path, &foreign, &Default::default()).expect("zip saved");
    assert!(bytes > 0);
    let error = archive::load(&foreign_path).expect_err("foreign manifest must fail validation");
    assert!(error.contains("not a CyberApple Board archive"), "unexpected error: {error}");

    // 2) Handwritten archive with a traversal asset id must be rejected before blob access.
    let unsafe_path = dir.path().join("unsafe.cboard");
    let mut unsafe_board = BoardState::new("Unsafe asset id");
    let mut meta = AssetMeta::default();
    meta.id = "../../evil".into();
    meta.ext = "png".into();
    meta.mime = "image/png".into();
    meta.name = "evil".into();
    unsafe_board.assets.push(meta);
    {
        let file = File::create(&unsafe_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .start_file("manifest.json", SimpleFileOptions::default().compression_method(CompressionMethod::Deflated))
            .unwrap();
        writer.write_all(&serde_json::to_vec(&unsafe_board).unwrap()).unwrap();
        writer.finish().unwrap();
    }
    let error = archive::load(&unsafe_path).expect_err("unsafe asset id must fail");
    assert!(error.contains("unsafe asset id"), "unexpected error: {error}");

    // 3) The same manual archive layout loads cleanly once the asset id is a valid SHA-256 hex digest.
    let blob = decode(TINY_PNG);
    let sha = archive::sha256_hex(&blob);
    let good_path = dir.path().join("good.cboard");
    let mut good = BoardState::new("Good");
    let mut good_meta = AssetMeta::default();
    good_meta.id = sha.clone();
    good_meta.ext = "png".into();
    good_meta.mime = "image/png".into();
    good_meta.width = 3;
    good_meta.height = 2;
    good_meta.bytes = blob.len() as u64;
    good_meta.name = "tiny.png".into();
    good.assets.push(good_meta.clone());
    let mut map: std::collections::HashMap<String, Asset> = Default::default();
    map.insert(sha.clone(), Asset::new(good_meta, blob));
    archive::save(&good_path, &good, &map).unwrap();
    let (loaded, assets) = archive::load(&good_path).unwrap();
    assert_eq!(loaded.assets[0].id, sha);
    assert_eq!(assets[&sha].meta.width, 3);
}
