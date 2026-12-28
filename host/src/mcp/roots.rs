//! The folders the client has open (`roots/list` of MCP), for a server that was started outside a
//! project (docs/extension.md section 10.5). The Cursor app starts the servers of
//! `~/.cursor/mcp.json` in the home folder, in another process than the one that runs its hooks:
//! neither the working folder nor the ancestry of the server says which project a call is about.
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{Condvar, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

/// How long the calls of a server wait for the client's answer, from the moment it was asked. A
/// client that never answers delays the first call by this and no later one.
pub const WAIT: Duration = Duration::from_secs(2);

/// The ID of the request, the only one the server sends.
pub const ID: &str = "lemon-roots";

#[derive(Default)]
struct State {
    /// The client said in `initialize` that it names its folders.
    offered: bool,
    /// When it was asked.
    asked: Option<Instant>,
    answered: bool,
    /// The first folder of its answer that is one of this computer.
    folder: Option<String>,
}

#[derive(Default)]
pub struct Roots {
    state: Mutex<State>,
    answered: Condvar,
}

impl Roots {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The `capabilities` of `initialize`: a client that does not name `roots` is never asked.
    pub fn offered(&self, capabilities: &Value) {
        self.state().offered = capabilities["roots"].is_object();
    }

    /// The client opened or closed a folder: the next call asks it again.
    pub fn changed(&self) {
        let mut state = self.state();
        state.asked = None;
        state.answered = false;
    }

    /// The client's answer. An error has no `result`, and names no folder.
    pub fn answer(&self, result: &Value) {
        let folder = result["roots"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|root| root["uri"].as_str())
            .find_map(folder_of);
        let mut state = self.state();
        state.folder = folder.map(|folder| folder.to_string_lossy().into_owned());
        state.answered = true;
        self.answered.notify_all();
    }

    /// The first folder the client has open. `ask` sends the request, once: the answer is kept.
    pub fn folder(&self, ask: impl FnOnce()) -> Option<String> {
        let mut state = self.state();
        if !state.offered {
            return None;
        }
        let asked = *state.asked.get_or_insert_with(|| {
            ask();
            Instant::now()
        });
        let left = WAIT.saturating_sub(asked.elapsed());
        let (state, _) = self
            .answered
            .wait_timeout_while(state, left, |state| !state.answered)
            .unwrap_or_else(PoisonError::into_inner);
        state.folder.clone()
    }
}

/// The folder of this computer that a root names: with a `file:` URI, as the protocol asks for, whose
/// path a client may leave as it is, or with the plain path, as the Cursor app writes it (3.35.4,
/// real session of 2026-12-23).
fn folder_of(root: &str) -> Option<PathBuf> {
    let paths = match root.strip_prefix("file://") {
        Some(written) => [decoded(written), Some(written.to_owned())]
            .into_iter()
            .flatten()
            .map(|path| after_scheme(&path))
            .collect(),
        None => vec![root.to_owned()],
    };
    paths
        .iter()
        .map(|path| PathBuf::from(from_drive(path)))
        .find(|path| path.is_absolute() && path.is_dir())
}

/// `%20` and the like as the bytes they stand for; `None` when they are no valid text.
fn decoded(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = (bytes[at] == b'%')
            .then(|| text.get(at + 1..at + 3))
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        out.push(hex.unwrap_or(bytes[at]));
        at += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).ok()
}

/// What follows `file://` as a path: `/home/a`, on Windows also `server/share/a` as
/// `//server/share/a`.
fn after_scheme(path: &str) -> String {
    let path = path.strip_prefix("localhost").unwrap_or(path);
    if cfg!(windows) && !path.starts_with('/') {
        return format!("//{path}");
    }
    path.to_owned()
}

/// `/C:/Users/a` as `C:/Users/a` on Windows, any other path as it is.
fn from_drive(path: &str) -> &str {
    match path.as_bytes() {
        [b'/', _, b':', ..] if cfg!(windows) => &path[1..],
        _ => path,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A `file:` URI of `path` as VS Code and Cursor write it: `:`, spaces and letters outside
    /// ASCII are escaped, and a drive letter follows a `/`.
    fn uri(path: &std::path::Path) -> String {
        let text = path.to_string_lossy().replace('\\', "/");
        let mut out = String::from(if text.starts_with('/') {
            "file://"
        } else {
            "file:///"
        });
        for byte in text.bytes() {
            if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
                out.push(char::from(byte));
            } else {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
        out
    }

    #[test]
    fn a_root_names_its_folder_with_escapes_as_written_or_as_a_plain_path() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("내 앱 100%25");
        std::fs::create_dir(&folder).unwrap();
        let escaped = uri(&folder);
        assert!(!escaped.contains(' ') && escaped.is_ascii(), "{escaped}");
        let same = |found: Option<PathBuf>| {
            let found = found.expect("the folder is found");
            assert_eq!(
                std::fs::canonicalize(found).unwrap(),
                std::fs::canonicalize(&folder).unwrap()
            );
        };
        same(folder_of(&escaped));
        // Claude Code writes the path as it is.
        let slashes = folder.to_string_lossy().replace('\\', "/");
        let plain = if slashes.starts_with('/') {
            format!("file://{slashes}")
        } else {
            format!("file:///{slashes}")
        };
        same(folder_of(&plain));
        // The Cursor app writes no URI at all.
        same(folder_of(&folder.to_string_lossy()));
        if cfg!(windows) {
            same(folder_of(&format!("/{slashes}")));
        }
        for other in [
            "vscode-remote://ssh-remote%2Bhost/home/a",
            "file:///no/such/folder/of/lemon",
            "file://relative/no/such/folder",
            "/no/such/folder/of/lemon",
            // A plain name is no place: it would be one of the folder the server was started in.
            "src",
            ".",
            "",
        ] {
            assert_eq!(folder_of(other), None, "{other}");
        }
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "a").unwrap();
        assert_eq!(folder_of(&uri(&file)), None, "a file is no folder");
    }

    #[test]
    fn the_first_folder_of_this_computer_is_the_one() {
        let dir = tempfile::tempdir().unwrap();
        let (one, two) = (dir.path().join("one"), dir.path().join("two"));
        std::fs::create_dir(&one).unwrap();
        std::fs::create_dir(&two).unwrap();
        let roots = Roots::default();
        roots.offered(&json!({"roots": {"listChanged": false}}));
        let answer = |list: &[String]| {
            let list: Vec<_> = list.iter().map(|uri| json!({"uri": uri})).collect();
            json!({"roots": list})
        };
        let found = roots.folder(|| {
            // The answer comes on the thread that reads, never on the one that asks.
        });
        assert_eq!(found, None, "nobody answered");
        roots.answer(&answer(&[
            "vscode-vfs://github/a/b".to_owned(),
            uri(&one),
            uri(&two),
        ]));
        let ends = |name: &str| {
            let folder = roots.folder(|| panic!("asked once")).unwrap();
            assert!(folder.replace('\\', "/").ends_with(name), "{folder}");
        };
        ends("/one");
        // Another folder is open now: the next call asks again.
        roots.changed();
        let asked = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|scope| {
            let call = scope
                .spawn(|| roots.folder(|| asked.store(true, std::sync::atomic::Ordering::SeqCst)));
            while !asked.load(std::sync::atomic::Ordering::SeqCst) {
                std::thread::yield_now();
            }
            roots.answer(&answer(&[uri(&two)]));
            let folder = call.join().unwrap().unwrap();
            assert!(folder.replace('\\', "/").ends_with("/two"), "{folder}");
        });
    }

    #[test]
    fn a_client_that_offers_no_folders_is_not_asked_and_a_silent_one_delays_one_call() {
        let roots = Roots::default();
        roots.offered(&json!({}));
        assert_eq!(roots.folder(|| panic!("not offered")), None);
        roots.offered(&json!({"roots": {}}));
        let started = Instant::now();
        assert_eq!(roots.folder(|| ()), None);
        assert!(started.elapsed() >= WAIT);
        let again = Instant::now();
        assert_eq!(roots.folder(|| panic!("asked once")), None);
        assert!(again.elapsed() < WAIT / 2);
        // An error answers too, and an answer that comes late is taken by the next call.
        roots.answer(&Value::Null);
        assert_eq!(roots.folder(|| panic!("asked once")), None);
    }
}
