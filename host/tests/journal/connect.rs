//! A file Connect writes is LEMON's own configuration (docs/extension.md sections 4.8 and 4.14):
//! the scan after a command stores the bytes of a Connect record's `afterSha256` as a baseline
//! without an event, never as a change of the command or of the agent, and measures later changes
//! against it. The bytes a Disconnect puts back (`beforeSha256`, or no file when it did not
//! exist) are LEMON's too. Real git repositories in temporary folders, synthetic sessions;
//! person@example.invalid is the author of the commits.
use crate::support::*;
use lemonade_host::journal::{Journal, JournalEvent};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::TempDir;

const SESSION: &str = "sess-connect";
const SETTINGS: &str = ".claude/settings.local.json";

fn git(root: &Path, args: &[&str]) {
    let status = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_AUTHOR_NAME", "Person")
        .env("GIT_AUTHOR_EMAIL", "person@example.invalid")
        .env("GIT_COMMITTER_NAME", "Person")
        .env("GIT_COMMITTER_EMAIL", "person@example.invalid")
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

/// Standard base64, as Connect stores `before`.
fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(ABC[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// The hooks Connect writes into the settings of a workspace (section 4.2), for the host root
/// `host`.
fn hooks_text(host: &Path) -> String {
    let bin = format!("{}/bin/lemonade-host", host.to_string_lossy());
    let entry = |phase: &str, matcher: Option<&str>, sync: bool| {
        let mut hook = json!({
            "type": "command", "command": bin,
            "args": ["record", "--root", host, "--source", "claude-code", "--phase", phase],
            "timeout": 10,
        });
        if !sync {
            hook["async"] = json!(true);
        }
        let mut item = json!({ "hooks": [hook] });
        if let Some(m) = matcher {
            item["matcher"] = json!(m);
        }
        json!([item])
    };
    let settings = json!({ "hooks": {
        "SessionStart": entry("post", None, true),
        "UserPromptSubmit": entry("post", None, false),
        "PreToolUse": entry("pre", Some("*"), true),
        "PostToolUse": entry("post", Some("*"), false),
        "PostToolUseFailure": entry("post", Some("*"), false),
        "Stop": entry("post", None, false),
        "SessionEnd": entry("post", None, false),
    }});
    format!("{}\n", serde_json::to_string_pretty(&settings).unwrap())
}

/// A git repository with committed files, a host root and its journal on disk.
struct Repo {
    _dir: TempDir,
    root: PathBuf,
    host: PathBuf,
    j: Journal,
    ws: String,
}

impl Repo {
    fn new(files: &[(&str, &str)]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let root = base.join("work");
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        // Claude Code adds the settings file to the person's own ignore file, which git would read.
        git(&root, &["config", "core.excludesFile", ""]);
        for (name, text) in files {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-q", "-m", "initial"]);
        let host = base.join("host");
        fs::create_dir_all(&host).unwrap();
        let mut j = Journal::open(&host).unwrap();
        let ws = j.open_workspace(root.to_str().unwrap()).unwrap().id;
        Self {
            _dir: dir,
            root,
            host,
            j,
            ws,
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    fn put(&self, name: &str, text: &str) {
        let path = self.path(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn record_path(&self) -> PathBuf {
        let full = self.path(SETTINGS).to_string_lossy().into_owned();
        let name = &hex::encode(Sha256::digest(full.as_bytes()))[..16];
        self.host
            .join("connect")
            .join("claude-code")
            .join(format!("{name}.json"))
    }

    /// "LEMON: Connect Claude Code" as section 4.14 does it: the record first, then the file.
    /// `before` is the file as it was, `None` when it did not exist.
    fn connect(&self, before: Option<&str>, after: &str) {
        let record = json!({
            "path": self.path(SETTINGS),
            "existed": before.is_some(),
            "before": base64(before.unwrap_or("").as_bytes()),
            "beforeSha256": sha(before.unwrap_or("")),
            "afterSha256": sha(after),
            "members": [{ "at": "/hooks/SessionStart" }, { "at": "/hooks/PreToolUse" }],
        });
        let path = self.record_path();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            format!("{}\n", serde_json::to_string_pretty(&record).unwrap()),
        )
        .unwrap();
        self.put(SETTINGS, after);
    }

    /// "Disconnect" when the file is as Connect left it: the bytes before, or no file (and no
    /// folder Connect made), then the record is deleted.
    fn disconnect(&self, before: Option<&str>) {
        match before {
            Some(text) => self.put(SETTINGS, text),
            None => {
                fs::remove_file(self.path(SETTINGS)).unwrap();
                fs::remove_dir(self.path(".claude")).unwrap();
            }
        }
        fs::remove_file(self.record_path()).unwrap();
    }

    fn start(&mut self, at: i64) {
        let root = self.root.clone();
        post(
            &mut self.j,
            at,
            &root,
            SESSION,
            "SessionStart",
            json!({"source": "startup"}),
        );
    }

    fn command(&mut self, at: i64, command: &str) {
        let root = self.root.clone();
        post(
            &mut self.j,
            at,
            &root,
            SESSION,
            "PostToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":command},
                   "tool_response":{"stdout":"","stderr":"","interrupted":false}}),
        );
    }

    fn scan(&mut self, now: i64) -> usize {
        self.j.scan_pending_now(now)
    }

    fn edits(&self) -> Vec<JournalEvent> {
        self.j
            .since(&self.ws, 0, 1000, T0 + 100_000)
            .unwrap()
            .events
            .into_iter()
            .filter(|e| e.kind == "edit")
            .collect()
    }

    /// `(hash, origin, event)` of every stored version of `path`, oldest first.
    fn versions(&self, path: &str) -> Vec<(String, String, Option<i64>)> {
        let mut stmt = self
            .j
            .db_for_tests()
            .prepare("SELECT hash, origin, event FROM versions WHERE path=?1 ORDER BY id")
            .unwrap();
        stmt.query_map([path], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }
}

fn level(edit: &JournalEvent) -> String {
    edit.confidence.as_ref().unwrap()["level"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn the_settings_connect_wrote_are_never_a_change_of_the_next_command() {
    // The evidence run: Connect wrote the hooks into a new settings file just before the turn,
    // and the next command (a printf) was credited with them.
    let mut r = Repo::new(&[("src/money.js", "export const add = (a, b) => a + b;\n")]);
    r.start(T0);
    let settings = hooks_text(&r.host);
    assert!(settings.lines().count() > 100);
    r.connect(None, &settings);
    r.put("notes.txt", "rounding to cents\n");
    let command = "printf 'rounding to cents\\n' > notes.txt";
    r.command(T0 + 100, command);
    assert_eq!(r.scan(T0 + 2000), 1);
    let edits = r.edits();
    assert_eq!(edits.len(), 1, "{edits:?}");
    // The command's own change is still its change.
    assert_eq!(edits[0].files, ["notes.txt"]);
    assert_eq!(level(&edits[0]), "command");
    // Connect's bytes are a baseline without an event: nobody's change.
    assert_eq!(
        r.versions(SETTINGS),
        [(sha(&settings), "baseline".to_owned(), None)]
    );
    let blame = r.j.blame(&r.ws, "", SETTINGS, &settings).unwrap();
    assert!(blame.ranges.is_empty(), "{:?}", blame.ranges);
    // A second scan finds nothing new.
    r.command(T0 + 3000, "ls");
    assert_eq!(r.scan(T0 + 5000), 0);
    assert_eq!(r.edits().len(), 1);
}

#[test]
fn a_command_that_changes_the_connected_settings_is_credited_with_its_difference_only() {
    let mut r = Repo::new(&[("src/money.js", "export const add = (a, b) => a + b;\n")]);
    r.start(T0);
    let settings = hooks_text(&r.host);
    r.connect(None, &settings);
    r.command(T0 + 100, "ls");
    assert_eq!(r.scan(T0 + 2000), 0);
    // The agent's command adds a permission to the settings Connect wrote.
    let changed = settings.replacen(
        "{\n",
        "{\n  \"permissions\": { \"allow\": [\"Bash(npm test)\"] },\n",
        1,
    );
    r.put(SETTINGS, &changed);
    let command = "node scripts/allow-npm-test.mjs";
    r.command(T0 + 3000, command);
    assert_eq!(r.scan(T0 + 5000), 1);
    let edits = r.edits();
    assert_eq!(edits.len(), 1, "{edits:?}");
    let edit = &edits[0];
    assert_eq!(edit.files, [SETTINGS]);
    assert_eq!(level(edit), "command");
    assert_eq!(
        (edit.detail["added"].clone(), edit.detail["removed"].clone()),
        (json!(1), json!(0))
    );
    assert_eq!(
        edit.summary,
        format!("Changed {SETTINGS} (+1 \u{2212}0) by {command}")
    );
    // Only the added line is the command's; Connect's lines are nobody's.
    let blame = r.j.blame(&r.ws, "", SETTINGS, &changed).unwrap();
    let lines: Vec<(usize, usize)> = blame.ranges.iter().map(|b| (b.start, b.end)).collect();
    assert_eq!(lines, [(2, 2)]);
    assert_eq!(blame.ranges[0].event, edit.seq);
}

#[test]
fn a_disconnect_that_puts_the_earlier_settings_back_is_not_credited() {
    let mut r = Repo::new(&[("src/money.js", "export const add = (a, b) => a + b;\n")]);
    // The person's own settings, not in git.
    let mine = "{\n  \"permissions\": { \"allow\": [\"Bash(npm test)\"] }\n}\n";
    r.put(SETTINGS, mine);
    r.start(T0);
    let settings = format!(
        "{{\n  \"permissions\": {{ \"allow\": [\"Bash(npm test)\"] }},\n{}",
        &hooks_text(&r.host)[2..]
    );
    r.connect(Some(mine), &settings);
    r.command(T0 + 100, "ls");
    assert_eq!(r.scan(T0 + 2000), 0);
    // Disconnect deletes its record once the bytes are back: the host remembers what it saw.
    r.disconnect(Some(mine));
    r.command(T0 + 3000, "npm test");
    assert_eq!(r.scan(T0 + 5000), 0);
    assert!(r.edits().is_empty(), "{:?}", r.edits());
    let versions = r.versions(SETTINGS);
    let last = versions.last().unwrap();
    assert_eq!(last, &(sha(mine), "baseline".to_owned(), None));
    // A later change by a command is the command's again.
    let changed = mine.replace("npm test", "npm run lint");
    r.put(SETTINGS, &changed);
    r.command(T0 + 6000, "node scripts/allow-lint.mjs");
    assert_eq!(r.scan(T0 + 8000), 1);
    assert_eq!(r.edits()[0].files, [SETTINGS]);
}

#[test]
fn a_disconnect_that_removes_the_settings_it_created_is_not_credited() {
    let mut r = Repo::new(&[("src/money.js", "export const add = (a, b) => a + b;\n")]);
    r.start(T0);
    let settings = hooks_text(&r.host);
    r.connect(None, &settings);
    r.command(T0 + 100, "ls");
    assert_eq!(r.scan(T0 + 2000), 0);
    r.disconnect(None);
    r.command(T0 + 3000, "npm test");
    assert_eq!(r.scan(T0 + 5000), 0);
    assert!(r.edits().is_empty(), "{:?}", r.edits());
    let versions = r.versions(SETTINGS);
    assert_eq!(
        versions.last().unwrap(),
        &(sha(""), "baseline".to_owned(), None)
    );
}

#[test]
fn a_record_of_another_file_or_other_bytes_does_not_hide_a_change() {
    let mut r = Repo::new(&[("src/money.js", "export const add = (a, b) => a + b;\n")]);
    r.start(T0);
    // Connect wrote other bytes than the file has now: the file is not Connect's write.
    let settings = hooks_text(&r.host);
    r.connect(None, &settings);
    let other = settings.replace("\"timeout\": 10", "\"timeout\": 30");
    r.put(SETTINGS, &other);
    r.command(T0 + 100, "node scripts/settings.mjs");
    assert_eq!(r.scan(T0 + 2000), 1);
    let edits = r.edits();
    assert_eq!(edits[0].files, [SETTINGS]);
    assert_eq!(level(&edits[0]), "command");
    let _: Value = edits[0].detail.clone();
}

/// The settings with one more member at the top, as a person adds it.
fn with_member(settings: &str, name: &str) -> String {
    settings.replacen("{\n", &format!("{{\n  \"{name}\": true,\n"), 1)
}

impl Repo {
    /// A second Connect after the person changed the file: the record keeps the hash of the first
    /// write (Disconnect then takes back only LEMON's entries) and names the bytes it wrote now.
    fn connect_again(&self, after: &str) {
        let path = self.record_path();
        let mut record: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        record["wroteSha256"] = json!(sha(after));
        fs::write(&path, record.to_string()).unwrap();
        self.put(SETTINGS, after);
    }

    /// What a Disconnect leaves of the bytes it wrote.
    fn trace(&self, text: &str) {
        let name = self.record_path().file_name().unwrap().to_owned();
        let folder = self.host.join("connect").join("removed");
        fs::create_dir_all(&folder).unwrap();
        let trace = json!({
            "path": self.path(SETTINGS),
            "existed": true,
            "beforeSha256": sha(text),
            "afterSha256": sha(text),
        });
        fs::write(folder.join(name), trace.to_string()).unwrap();
    }
}

#[test]
fn a_second_connect_after_the_person_changed_the_settings_is_not_credited() {
    let mut r = Repo::new(&[("src/money.js", "export const add = (a, b) => a + b;\n")]);
    r.start(T0);
    let settings = hooks_text(&r.host);
    r.connect(None, &settings);
    r.command(T0 + 100, "ls");
    assert_eq!(r.scan(T0 + 2000), 0);
    // The person adds a member, and Connect writes its hooks anew: for a changed LEMON root.
    let moved = with_member(&hooks_text(&r.host.join("moved")), "mine");
    r.connect_again(&moved);
    r.command(T0 + 3000, "npm test");
    assert_eq!(r.scan(T0 + 5000), 0, "{:?}", r.edits());
    assert!(r.edits().is_empty());
    let versions = r.versions(SETTINGS);
    let last = versions.last().unwrap();
    assert_eq!(last, &(sha(&moved), "baseline".to_owned(), None));
    // What a command changes after it is the command's, and only that.
    r.put(SETTINGS, &with_member(&moved, "theirs"));
    r.command(T0 + 6000, "node scripts/settings.mjs");
    assert_eq!(r.scan(T0 + 8000), 1);
    let edits = r.edits();
    assert_eq!(edits[0].files, [SETTINGS]);
    assert_eq!(
        (
            edits[0].detail["added"].clone(),
            edits[0].detail["removed"].clone()
        ),
        (json!(1), json!(0))
    );
}

#[test]
fn a_disconnect_that_takes_only_its_own_entries_out_is_not_credited() {
    for seen in [true, false] {
        let mut r = Repo::new(&[("src/money.js", "export const add = (a, b) => a + b;\n")]);
        r.start(T0);
        let settings = hooks_text(&r.host);
        r.connect(None, &settings);
        r.command(T0 + 100, "ls");
        assert_eq!(r.scan(T0 + 2000), 0);
        let left = "{\n  \"mine\": true\n}";
        // The scan can fall between the write of the file and the end of Connect's record.
        r.trace(left);
        r.put(SETTINGS, left);
        if seen {
            r.command(T0 + 2500, "ls");
            assert_eq!(r.scan(T0 + 4500), 0, "{:?}", r.edits());
        }
        fs::remove_file(r.record_path()).unwrap();
        r.command(T0 + 5000, "npm test");
        assert_eq!(r.scan(T0 + 7000), 0, "{:?}", r.edits());
        assert!(r.edits().is_empty());
        let versions = r.versions(SETTINGS);
        assert_eq!(
            versions.last().unwrap(),
            &(sha(left), "baseline".to_owned(), None)
        );
        // Another change is still the command's, and so is the removal of the file.
        r.put(SETTINGS, "{\n  \"mine\": false\n}");
        r.command(T0 + 8000, "node scripts/settings.mjs");
        assert_eq!(r.scan(T0 + 10_000), 1);
        assert_eq!(r.edits()[0].files, [SETTINGS]);
    }
}

#[test]
fn settings_connected_and_disconnected_between_two_scans_are_not_credited() {
    let mut r = Repo::new(&[("src/money.js", "export const add = (a, b) => a + b;\n")]);
    let mine = "{\n  \"mine\": true\n}\n";
    r.put(SETTINGS, mine);
    r.start(T0);
    r.connect(Some(mine), &with_member(&hooks_text(&r.host), "mine"));
    r.trace(mine);
    r.disconnect(Some(mine));
    r.command(T0 + 100, "npm test");
    assert_eq!(r.scan(T0 + 2000), 0, "{:?}", r.edits());
    assert!(r.edits().is_empty());
}
