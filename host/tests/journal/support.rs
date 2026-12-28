//! Builders shared by the journal tests.
#![allow(dead_code)]
use lemonade_host::journal::{Journal, SpoolDoc, SpoolFile, Workspace};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tempfile::TempDir;

pub const T0: i64 = 1_800_000_000_000;

/// `fs::canonicalize` without the verbatim prefix Windows adds, the form the host reports paths in.
pub fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

pub fn sha(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

/// A synthetic checkout: `<dir>/main` with a `.git` folder on branch `main`.
pub struct Rig {
    pub dir: TempDir,
    pub main: PathBuf,
    pub journal: Journal,
}

impl Rig {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let main = base.join("main");
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::create_dir_all(main.join("src")).unwrap();
        Self {
            dir,
            main,
            journal: Journal::memory().unwrap(),
        }
    }

    /// A worktree `<dir>/wt` of the main checkout, on branch `feature`.
    pub fn worktree(&self) -> PathBuf {
        let base = self.main.parent().unwrap();
        let wt = base.join("wt");
        let admin = self.main.join(".git/worktrees/wt");
        fs::create_dir_all(&admin).unwrap();
        fs::write(admin.join("HEAD"), "ref: refs/heads/feature\n").unwrap();
        fs::create_dir_all(&wt).unwrap();
        fs::write(wt.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
        wt
    }

    pub fn workspace(&mut self) -> Workspace {
        self.journal
            .open_workspace(self.main.to_str().unwrap())
            .unwrap()
    }
}

pub fn file(path: &Path, text: Option<&str>) -> SpoolFile {
    SpoolFile {
        path: path.to_string_lossy().into_owned(),
        text: text.map(str::to_owned),
        hash: text.map(sha),
        size: text.map(|t| t.len() as u64),
    }
}

pub fn doc(phase: &str, at: i64, cwd: &Path, payload: Value, files: Vec<SpoolFile>) -> SpoolDoc {
    SpoolDoc {
        v: 1,
        source: "claude-code".to_owned(),
        phase: phase.to_owned(),
        at,
        cwd: cwd.to_string_lossy().into_owned(),
        pid: 1,
        payload,
        files,
    }
}

/// A Claude Code hook payload.
pub fn hook(session: &str, name: &str, cwd: &Path, extra: Value) -> Value {
    let mut payload = json!({"session_id": session, "hook_event_name": name, "cwd": cwd});
    for (k, v) in extra.as_object().unwrap() {
        payload[k] = v.clone();
    }
    payload
}

pub fn post(
    j: &mut Journal,
    at: i64,
    cwd: &Path,
    session: &str,
    name: &str,
    extra: Value,
) -> usize {
    j.ingest_document(
        &doc("post", at, cwd, hook(session, name, cwd, extra), vec![]),
        None,
    )
    .unwrap()
}

/// PreToolUse and PostToolUse of a `Write` of `path`. `before` and `after` are the file's
/// text at the two moments.
pub fn write_tool(
    j: &mut Journal,
    at: i64,
    cwd: &Path,
    session: &str,
    path: &Path,
    before: Option<&str>,
    after: &str,
) -> usize {
    let input = json!({"file_path": path, "content": "dropped"});
    let pre = hook(
        session,
        "PreToolUse",
        cwd,
        json!({"tool_name": "Write", "tool_input": input}),
    );
    j.ingest_document(&doc("pre", at, cwd, pre, vec![file(path, before)]), None)
        .unwrap();
    let after_hook = hook(
        session,
        "PostToolUse",
        cwd,
        json!({"tool_name": "Write", "tool_input": input, "tool_response": {"type": "update"}}),
    );
    j.ingest_document(
        &doc(
            "post",
            at + 1,
            cwd,
            after_hook,
            vec![file(path, Some(after))],
        ),
        None,
    )
    .unwrap()
}

/// Runs passes of the host until no scan waits, however long Git takes to list the tree: a pass
/// leaves a listing that outlasts it to a later one, on a busy machine as well (section 5.8).
pub fn passes_until_scanned(shared: &lemonade_host::journal::Shared) {
    loop {
        lemonade_host::journal::ingest_spool(shared);
        if shared.with(|j| Ok(j.scans_waiting())).unwrap() == 0 {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}
