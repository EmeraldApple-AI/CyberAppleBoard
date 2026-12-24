//! Multi-board tab lifecycle: independent editing, switching history, save conflicts,
//! close-neighbor selection, stale-stash cleanup and the 16-tab cap.

use cyberapple_board::model::Item;
use cyberapple_board::server::{
    new_shared, perform_close_tab, perform_new, perform_save, perform_switch_tab, workspace_json,
    AppState, MAX_TABS,
};
use cyberapple_board::store::{Op, Store};
use serde_json::Value;

fn edit(shared: &AppState, item_id: &str, text: &str) {
    let mut s = shared.store.lock().expect("board lock");
    let item = Item::create(item_id, "sticky", 40.0, 50.0, 220.0, 140.0, text, "gold");
    s.apply_batch("test", "tabs-test", "edit note", vec![Op::Upsert { items: vec![item] }])
        .expect("valid note upsert");
}

fn workspace(shared: &AppState) -> Value {
    let s = shared.store.lock().expect("board lock");
    let bank = shared.tabs.lock().expect("tab lock");
    workspace_json(&s, &bank)
}

fn tab_ids(shared: &AppState) -> Vec<String> {
    workspace(shared)["tabs"]
        .as_array()
        .expect("tabs array")
        .iter()
        .map(|t| t["id"].as_str().unwrap_or("").to_string())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tabs_edit_switch_preserve_history_and_close_cleanup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let shared = new_shared(Store::blank("Root"), 0, dir.path().to_path_buf());

    let alpha = perform_new(&shared, "Alpha", None, false).await.expect("new Alpha tab");
    assert_eq!(alpha.rev, 1);
    assert!(!shared.store.lock().unwrap().dirty, "fresh blank tab should start clean");
    edit(&shared, "it_a", "alpha-one");
    let alpha_rev = { shared.store.lock().unwrap().board.rev };
    assert_eq!(alpha_rev, 2);

    let beta = perform_new(&shared, "Beta", None, false).await.expect("new Beta tab");
    assert_eq!(beta.rev, 1);
    edit(&shared, "it_b", "beta-one");

    assert_eq!(tab_ids(&shared), vec!["tab_1", "tab_2", "tab_3"]);
    let ws = workspace(&shared);
    assert_eq!(ws["active_id"], "tab_3");
    assert_eq!(ws["tabs"][1]["title"], "Alpha");
    assert_eq!(ws["tabs"][2]["title"], "Beta");
    assert_eq!(ws["tabs"][2]["dirty"], true);

    // Switching restores each independent document and its history stack.
    perform_switch_tab(&shared, "tab_2").await.expect("switch to Alpha");
    {
        let s = shared.store.lock().unwrap();
        assert_eq!(s.board.title, "Alpha");
        assert_eq!(s.board.items.len(), 1);
        assert_eq!(s.board.items[0].text, "alpha-one");
        assert_eq!(s.board.rev, 2);
        assert_eq!(s.undo.len(), 1);
        assert_eq!(s.redo.len(), 0);
    }
    edit(&shared, "it_a", "alpha-two");
    perform_switch_tab(&shared, "tab_3").await.expect("switch back to Beta");
    {
        let s = shared.store.lock().unwrap();
        assert_eq!(s.board.title, "Beta");
        assert_eq!(s.board.items[0].text, "beta-one");
        assert_eq!(s.board.rev, 2);
        assert_eq!(s.undo.len(), 1);
    }
    perform_switch_tab(&shared, "tab_2").await.expect("switch to Alpha again");
    {
        let s = shared.store.lock().unwrap();
        assert_eq!(s.board.items[0].text, "alpha-two");
        assert_eq!(s.board.rev, 3);
        assert_eq!(s.undo.len(), 2);
    }

    // Save Beta, then close the clean active Beta tab. It should activate its left neighbor
    // (Alpha) and must not leave a stale stash entry reserving Beta's path.
    let beta_dir = dir.path().join("beta.cboard");
    perform_switch_tab(&shared, "tab_3").await.expect("activate Beta");
    perform_save(&shared, &beta_dir).await.expect("save Beta");
    let closed = perform_close_tab(&shared, "tab_3", false).await.expect("close clean active Beta");
    assert!(closed.closed);
    assert_eq!(closed.active_id, "tab_2");
    assert_eq!(tab_ids(&shared), vec!["tab_1", "tab_2"]);
    {
        let bank = shared.tabs.lock().unwrap();
        assert_eq!(bank.active_id, "tab_2");
        assert!(bank.stash.iter().all(|t| t.id != "tab_3"), "closed tab leaked into stash");
    }
    // Save-as onto the closed tab's former path must not be blocked by a stale stash entry.
    perform_save(&shared, &beta_dir).await.expect("path of closed tab no longer reserved");
    assert!(perform_switch_tab(&shared, "tab_3").await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn save_conflicts_dirty_close_and_force_discard() {
    let dir = tempfile::tempdir().expect("tempdir");
    let shared = new_shared(Store::blank("Root"), 0, dir.path().to_path_buf());
    let alpha_path = dir.path().join("shared-name.cboard");

    perform_new(&shared, "Alpha", None, false).await.expect("new Alpha tab");
    perform_save(&shared, &alpha_path).await.expect("save Alpha");
    assert!(!shared.store.lock().unwrap().dirty);

    perform_new(&shared, "Beta", None, false).await.expect("new Beta tab");
    edit(&shared, "it_b", "unsaved beta");

    // Saving Beta as Alpha's open path is rejected across tabs and leaves Beta untouched.
    let conflict = perform_save(&shared, &alpha_path)
        .await
        .expect_err("path already open in another tab");
    assert!(conflict.contains("already open in another tab"), "unexpected error: {conflict}");
    {
        let s = shared.store.lock().unwrap();
        assert_eq!(s.board.title, "Beta");
        assert!(s.dirty);
    }
    let create_conflict = perform_new(&shared, "Gamma", Some(&alpha_path.to_string_lossy()), false)
        .await
        .expect_err("board_create must reject another tab's path before writing");
    assert!(create_conflict.contains("already open in another tab"), "unexpected error: {create_conflict}");
    assert_eq!(tab_ids(&shared).len(), 3);

    // Dirty close refuses without force, and force discards then activates Beta's neighbor (Alpha).
    let refused = perform_close_tab(&shared, "tab_3", false).await.expect_err("dirty close needs force");
    assert!(refused.contains("unsaved changes"), "unexpected error: {refused}");
    let forced = perform_close_tab(&shared, "tab_3", true).await.expect("forced discard");
    assert!(forced.closed);
    // Closing index 2 activates its previous neighbor, Alpha (tab_2).
    assert_eq!(forced.active_id, "tab_2");
    assert_eq!(tab_ids(&shared), vec!["tab_1", "tab_2"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn last_tab_close_yields_fresh_blank_and_cap_is_enforced() {
    let dir = tempfile::tempdir().expect("tempdir");
    let shared = new_shared(Store::blank("Root"), 0, dir.path().to_path_buf());

    // A fresh untitled blank is clean: closing the only tab without force needs no discard.
    let closed = perform_close_tab(&shared, "tab_1", false).await.expect("close clean only tab");
    assert_eq!(closed.active_id, "tab_2");
    assert_eq!(tab_ids(&shared), vec!["tab_2"]);
    {
        let s = shared.store.lock().unwrap();
        assert_eq!(s.board.title, "Untitled Board");
        assert_eq!(s.board.items.len(), 0);
        assert_eq!(s.board.rev, 1);
        assert!(!s.dirty, "closing last tab must yield a clean blank");
    }

    // Fill to the cap, then reject both memory and explicit-path creation without writing a file.
    while tab_ids(&shared).len() < MAX_TABS {
        perform_new(&shared, "Fill", None, false).await.expect("fill tab");
    }
    assert_eq!(tab_ids(&shared).len(), MAX_TABS);
    let capped_path = dir.path().join("must-not-exist.cboard");
    let cap_err = perform_new(&shared, "Overflow", Some(&capped_path.to_string_lossy()), false)
        .await
        .expect_err("tab cap");
    assert!(cap_err.contains("tab limit"), "unexpected error: {cap_err}");
    assert_eq!(tab_ids(&shared).len(), MAX_TABS);
    assert!(!capped_path.exists(), "capacity refusal must not write an archive first");

    // The dirty-only-tab force path also yields a fresh clean blank workspace.
    let fresh = new_shared(Store::blank("Solo"), 0, dir.path().to_path_buf());
    edit(&fresh, "it_solo", "dirty solo");
    assert!(perform_close_tab(&fresh, "tab_1", false).await.is_err());
    let last = perform_close_tab(&fresh, "tab_1", true).await.expect("force close only tab");
    assert_eq!(last.active_id, "tab_2");
    assert_eq!(tab_ids(&fresh), vec!["tab_2"]);
    assert!(!fresh.store.lock().unwrap().dirty);
}
