//! `<root>/settings.json` (docs/extension.md section 8.4): the value of `lemon.risk.alwaysAsk` the
//! extension of this computer last sent with `approval.configure`, so that it holds with no window
//! open. `{ "v": 1, "risk": { "alwaysAsk": true } }`; absent or unreadable means `true`.
//!
//! `"codex": { "waitMs": 60000 }` in it is `codexWaitMs` of `app.settings` for Connect, which writes the
//! limit of Codex's hook by it and runs without a host too (docs/desktop.md section 4.5).
use crate::{
    coderun::held::held,
    journal::{read_retrying, rename_retrying},
};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};

pub const FILE: &str = "settings.json";

/// `lemon.risk.alwaysAsk` as the host knows it, read at each rule decision.
pub fn always_ask(root: &Path) -> bool {
    read_retrying(&root.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_slice::<Value>(&text).ok())
        .filter(|doc| doc["v"] == json!(1))
        .and_then(|doc| doc["risk"]["alwaysAsk"].as_bool())
        .unwrap_or(true)
}

static TEMP: AtomicU64 = AtomicU64::new(0);

pub fn store_always_ask(root: &Path, value: bool) -> std::io::Result<()> {
    store(root, "risk", "alwaysAsk", &json!(value))
}

pub fn store_codex_wait(root: &Path, ms: i64) -> std::io::Result<()> {
    store(root, "codex", "waitMs", &json!(ms))
}

/// Writes the value to a temporary file and renames it over the settings file. Other keys of a
/// version 1 file are kept, so one that another program holds is an error and stays as it is.
fn store(root: &Path, group: &str, key: &str, value: &Value) -> std::io::Result<()> {
    let path = root.join(FILE);
    let there = match read_retrying(&path) {
        Err(error) if held(&error) => return Err(error),
        read => read.ok(),
    };
    let mut doc = there
        .and_then(|text| serde_json::from_slice::<Value>(&text).ok())
        .filter(|doc| doc.is_object() && doc["v"] == json!(1))
        .unwrap_or_else(|| json!({ "v": 1 }));
    if !doc[group].is_object() {
        doc[group] = json!({});
    }
    doc[group][key] = value.clone();
    fs::create_dir_all(root)?;
    let temp = root.join(format!(
        ".{FILE}.{}.{}.tmp",
        std::process::id(),
        TEMP.fetch_add(1, Ordering::SeqCst)
    ));
    let written = (|| {
        let mut file = fs::File::create(&temp)?;
        file.write_all(format!("{doc:#}\n").as_bytes())?;
        file.sync_all()?;
        drop(file);
        rename_retrying(&temp, &path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn absent_or_unreadable_is_on_and_a_stored_value_holds() {
        let dir = tempfile::tempdir().unwrap();
        assert!(always_ask(dir.path()));
        fs::write(dir.path().join(FILE), "not json").unwrap();
        assert!(always_ask(dir.path()));
        store_always_ask(dir.path(), false).unwrap();
        assert!(!always_ask(dir.path()));
        let doc: Value =
            serde_json::from_str(&fs::read_to_string(dir.path().join(FILE)).unwrap()).unwrap();
        assert_eq!(doc, json!({"v": 1, "risk": {"alwaysAsk": false}}));
        store_codex_wait(dir.path(), 540_000).unwrap();
        let doc: Value =
            serde_json::from_str(&fs::read_to_string(dir.path().join(FILE)).unwrap()).unwrap();
        let both = json!({"v": 1, "risk": {"alwaysAsk": false}, "codex": {"waitMs": 540_000}});
        assert_eq!(doc, both, "each keeps the other");
        #[cfg(windows)]
        {
            use crate::journal::hold_for;
            let path = dir.path().join(FILE);
            fs::write(&path, r#"{"v":1,"risk":{"alwaysAsk":false},"more":7}"#).unwrap();
            // For longer than a request waits: nothing changes, and the window hears of it.
            let other = hold_for(&path, 2_000);
            assert!(store_always_ask(dir.path(), true).is_err());
            other.join().unwrap();
            assert!(!always_ask(dir.path()));
            let other = hold_for(&path, 100);
            assert!(!always_ask(dir.path()));
            other.join().unwrap();
            let other = hold_for(&path, 100);
            store_always_ask(dir.path(), true).unwrap();
            other.join().unwrap();
            let doc: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert_eq!(doc["more"], 7);
        }
        store_always_ask(dir.path(), true).unwrap();
        assert!(always_ask(dir.path()));
        let left: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "no temporary file is left");
    }
}
