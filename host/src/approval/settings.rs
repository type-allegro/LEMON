//! `<root>/settings.json` (docs/extension.md section 8.4): the value of `lemon.risk.alwaysAsk` the
//! extension of this computer last sent with `approval.configure`, so that it holds with no window
//! open. `{ "v": 1, "risk": { "alwaysAsk": true } }`; absent or unreadable means `true`.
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
    fs::read_to_string(root.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(|doc| doc["v"] == json!(1))
        .and_then(|doc| doc["risk"]["alwaysAsk"].as_bool())
        .unwrap_or(true)
}

static TEMP: AtomicU64 = AtomicU64::new(0);

/// Writes the value to a temporary file and renames it over the settings file. Other keys of a
/// version 1 file are kept.
pub fn store_always_ask(root: &Path, value: bool) -> std::io::Result<()> {
    let path = root.join(FILE);
    let mut doc = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(|doc| doc.is_object() && doc["v"] == json!(1))
        .unwrap_or_else(|| json!({ "v": 1 }));
    if !doc["risk"].is_object() {
        doc["risk"] = json!({});
    }
    doc["risk"]["alwaysAsk"] = json!(value);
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
        fs::rename(&temp, &path)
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
