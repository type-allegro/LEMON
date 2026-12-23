//! Tests of attribution confidence (docs/extension.md section 18): AT1 to AT6.
use crate::support::*;
use lemon_host::journal::{Journal, JournalEvent};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tempfile::TempDir;

const SESSION: &str = "sess-a";
const OTHER: &str = "sess-b";

fn git(root: &Path, args: &[&str]) {
    let status = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.invalid")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.invalid")
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

/// A git repository with committed files, an in-memory journal and its workspace.
struct Repo {
    _dir: TempDir,
    root: PathBuf,
    j: Journal,
    ws: String,
}

impl Repo {
    fn new(files: &[(&str, &str)]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = canon(dir.path()).join("repo");
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        for (name, text) in files {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        git(&root, &["add", "-A"]);
        git(&root, &["commit", "-q", "-m", "initial"]);
        let mut j = Journal::memory().unwrap();
        let ws = j.open_workspace(root.to_str().unwrap()).unwrap().id;
        Self {
            _dir: dir,
            root,
            j,
            ws,
        }
    }

    fn put(&self, name: &str, text: &str) {
        let path = self.root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn start(&mut self, session: &str, at: i64) {
        let root = self.root.clone();
        post(
            &mut self.j,
            at,
            &root,
            session,
            "SessionStart",
            json!({"source": "startup"}),
        );
    }

    fn prompt(&mut self, session: &str, at: i64) {
        let root = self.root.clone();
        post(
            &mut self.j,
            at,
            &root,
            session,
            "UserPromptSubmit",
            json!({"prompt": "Please change the file"}),
        );
    }

    fn command(&mut self, session: &str, at: i64, command: &str) {
        let root = self.root.clone();
        post(
            &mut self.j,
            at,
            &root,
            session,
            "PostToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":command},
                   "tool_response":{"stdout":"","stderr":"","interrupted":false}}),
        );
    }

    fn scan(&mut self, now: i64) -> usize {
        self.j.scan_pending_now(now)
    }

    fn events(&self) -> Vec<JournalEvent> {
        self.j
            .since(&self.ws, 0, 1000, T0 + 100_000)
            .unwrap()
            .events
    }

    fn edits(&self) -> Vec<JournalEvent> {
        self.events()
            .into_iter()
            .filter(|e| e.kind == "edit")
            .collect()
    }

    fn origin(&self, path: &str) -> String {
        self.j
            .db_for_tests()
            .query_row(
                "SELECT origin FROM versions WHERE path=?1 ORDER BY id DESC LIMIT 1",
                [path],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn blame(&self, path: &str, body: &str) -> Value {
        serde_json::to_value(self.j.blame_view(&self.ws, "", path, body).unwrap()).unwrap()
    }
}

/// A file changed long before any turn of these tests.
const LONG_AGO: Duration = Duration::from_secs(40 * 365 * 86_400);

fn age_file(path: &Path, ago: Duration) {
    let file = fs::File::options().write(true).open(path).unwrap();
    file.set_modified(std::time::SystemTime::now() - ago)
        .unwrap();
}

fn level(confidence: &Option<Value>) -> &str {
    confidence.as_ref().unwrap()["level"].as_str().unwrap()
}

// AT1
#[test]
fn a_hook_capture_and_a_save_are_exact() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let file_path = rig.main.join("src/a.ts");
    let main = rig.main.clone();
    write_tool(
        &mut rig.journal,
        T0 + 100,
        &main,
        SESSION,
        &file_path,
        None,
        "export const a = 1;\nexport const b = 2;\n",
    );
    let events = rig
        .journal
        .since(&ws.id, 0, 100, T0 + 10_000)
        .unwrap()
        .events;
    let edit = events.iter().find(|e| e.kind == "edit").unwrap();
    let confidence = edit.confidence.clone().unwrap();
    assert_eq!(confidence["level"], "exact");
    assert_eq!(confidence["percent"], Value::Null);
    assert_eq!(confidence["reason"]["code"], "confidence.exact.hook");
    assert_eq!(
        confidence["reason"]["text"],
        "LEMON saved a copy of the file right after the agent's call, and this is the change it holds."
    );

    // Blame carries the confidence of the event that wrote each line, and no mark of its own.
    let blame = rig
        .journal
        .blame_view(
            &ws.id,
            "",
            "src/a.ts",
            "export const a = 1;\nexport const b = 2;\n",
        )
        .unwrap();
    let blame = serde_json::to_value(blame).unwrap();
    let range = &blame["ranges"][0];
    assert_eq!(
        (range["start"].clone(), range["end"].clone()),
        (json!(1), json!(2))
    );
    assert_eq!(range["confidence"]["level"], "exact");
    assert_eq!(range["unattributed"], false);
    assert_eq!(range["exact"], true);
    assert_eq!(range["event"], json!(edit.id));
    assert_eq!(range["session"], json!(edit.session));
    // The contract 1 fields are still there.
    assert_eq!(range["episode"], json!(edit.session));
    assert_eq!(range["actor"], "claude-code");

    // A person's save is exact, too.
    let root = rig.main.to_string_lossy().into_owned();
    rig.journal
        .record_vscode(&root, "src/b.ts", "export const saved = true;\n", T0 + 5000)
        .unwrap();
    let blame = serde_json::to_value(
        rig.journal
            .blame_view(&ws.id, "", "src/b.ts", "export const saved = true;\n")
            .unwrap(),
    )
    .unwrap();
    let range = &blame["ranges"][0];
    assert_eq!(range["actor"], "person");
    assert_eq!(range["confidence"]["level"], "exact");
    assert_eq!(
        range["confidence"]["reason"]["code"],
        "confidence.exact.save"
    );
}

// AT2
#[test]
fn a_command_change_with_one_running_session_is_by_command_with_the_command_text() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\nthree\n")]);
    r.start(SESSION, T0);
    r.prompt(SESSION, T0 + 10);
    r.put("src/a.txt", "one\nTWO\nthree\n");
    let command = "node scripts/generate.mjs --out src/a.txt";
    r.command(SESSION, T0 + 100, command);
    assert_eq!(r.scan(T0 + 2000), 1);
    let edit = &r.edits()[0];
    let confidence = edit.confidence.clone().unwrap();
    assert_eq!(confidence["level"], "command");
    assert_eq!(confidence["percent"], Value::Null);
    assert_eq!(confidence["reason"]["code"], "confidence.command.line");
    assert_eq!(confidence["reason"]["text"], command);
    assert_eq!(confidence["reason"]["args"]["command"], command);
    assert!(edit.detail.get("others").is_none());

    // A bare utility is named by its program.
    r.put("src/a.txt", "one\nTWO\nthree\nfour\n");
    r.command(SESSION, T0 + 3000, "cd src && sed -i 's/x/y/' a.txt");
    assert_eq!(r.scan(T0 + 5000), 1);
    let edits = r.edits();
    let conf = edits[1].confidence.clone().unwrap();
    assert_eq!(conf["level"], "command");
    assert_eq!(conf["reason"]["code"], "confidence.command.tool");
    assert_eq!(conf["reason"]["text"], "By a sed command");

    // Blame shows it, and it is no promotion: the lines are still By command.
    let blame = r.blame("src/a.txt", "one\nTWO\nthree\nfour\n");
    let ranges = blame["ranges"].as_array().unwrap();
    assert_eq!(ranges.len(), 2);
    assert_eq!(ranges[0]["confidence"]["level"], "command");
    assert_eq!(ranges[0]["unattributed"], false);
}

// AT3
#[test]
fn a_command_change_with_two_running_sessions_lists_the_other_one() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\nthree\n")]);
    r.start(SESSION, T0);
    r.prompt(SESSION, T0 + 10);
    r.start(OTHER, T0 + 20);
    r.prompt(OTHER, T0 + 30);
    r.put("src/a.txt", "one\nTWO\nthree\n");
    r.command(SESSION, T0 + 100, "node scripts/generate.mjs");
    assert_eq!(r.scan(T0 + 2000), 1);
    let sessions = r.j.since(&r.ws, 0, 1000, T0 + 5000).unwrap().sessions;
    let other = sessions
        .iter()
        .find(|s| s.agent_session.as_deref() == Some(OTHER))
        .unwrap();
    let mine = sessions
        .iter()
        .find(|s| s.agent_session.as_deref() == Some(SESSION))
        .unwrap();
    let edit = &r.edits()[0];
    assert_eq!(edit.session, mine.id);
    assert_eq!(edit.detail["others"], json!([other.id]));
    let confidence = edit.confidence.clone().unwrap();
    assert_eq!(confidence["level"], "command");
    assert_eq!(confidence["reason"]["text"], "node scripts/generate.mjs");

    // A session that ended before the turn started is not "at the same time".
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\nthree\n")]);
    r.start(OTHER, T0);
    let root = r.root.clone();
    post(
        &mut r.j,
        T0 + 5,
        &root,
        OTHER,
        "SessionEnd",
        json!({"reason": "other"}),
    );
    r.start(SESSION, T0 + 20_000);
    r.prompt(SESSION, T0 + 20_010);
    r.put("src/a.txt", "one\nTWO\nthree\n");
    r.command(SESSION, T0 + 20_100, "node scripts/generate.mjs");
    assert_eq!(r.scan(T0 + 22_000), 1);
    assert!(r.edits()[0].detail.get("others").is_none());
}

// AT4
#[test]
fn an_outside_change_is_an_outside_version_and_its_lines_are_unattributed() {
    let mut r = Repo::new(&[("src/a.txt", "one\ntwo\nthree\n")]);
    // A person's `git checkout` in a terminal without shell integration, long before the turn.
    r.put("src/a.txt", "one\nTWO changed outside\nthree\n");
    age_file(&r.root.join("src/a.txt"), LONG_AGO);
    r.start(SESSION, T0);
    r.prompt(SESSION, T0 + 10);
    r.command(SESSION, T0 + 100, "npm test");
    assert_eq!(r.scan(T0 + 2000), 0);
    assert!(r.edits().is_empty());
    assert_eq!(r.origin("src/a.txt"), "outside");

    let blame = r.blame("src/a.txt", "one\nTWO changed outside\nthree\n");
    assert_eq!(blame["known"], true);
    let ranges = blame["ranges"].as_array().unwrap();
    assert_eq!(ranges.len(), 1, "{ranges:?}");
    let range = &ranges[0];
    assert_eq!(
        (range["start"].clone(), range["end"].clone()),
        (json!(2), json!(2))
    );
    assert_eq!(range["unattributed"], true);
    assert_eq!(range["event"], Value::Null);
    assert_eq!(range["session"], Value::Null);
    assert_eq!(range["episode"], Value::Null);
    assert_eq!(range["actor"], Value::Null);
    assert_eq!(range["at"], Value::Null);
    assert_eq!(range["confidence"]["level"], "unattributed");
    assert_eq!(
        range["confidence"]["reason"]["code"],
        "confidence.unattributed.outside"
    );
    assert_eq!(
        range["confidence"]["reason"]["text"],
        "LEMON saw this change but not who made it. It happened outside a recorded session, for \
         example in a terminal without shell integration or another program."
    );
    // The contract 1 form of blame still names no one for these lines.
    let old =
        r.j.blame(&r.ws, "", "src/a.txt", "one\nTWO changed outside\nthree\n")
            .unwrap();
    assert!(old.known && old.ranges.is_empty());

    // The agent then rewrites another line during its turn: that line is its own, the outside
    // line keeps its mark.
    r.put("src/a.txt", "one\nTWO changed outside\nTHREE\n");
    r.command(SESSION, T0 + 3000, "node scripts/generate.mjs");
    assert_eq!(r.scan(T0 + 5000), 1);
    let blame = r.blame("src/a.txt", "one\nTWO changed outside\nTHREE\n");
    let ranges = blame["ranges"].as_array().unwrap();
    assert_eq!(ranges.len(), 2, "{ranges:?}");
    assert_eq!(ranges[0]["unattributed"], true);
    assert_eq!(ranges[0]["start"], 2);
    assert_eq!(ranges[1]["unattributed"], false);
    assert_eq!(ranges[1]["start"], 3);
    assert_eq!(ranges[1]["confidence"]["level"], "command");
    assert_eq!(r.origin("src/a.txt"), "event");
}

// AT5
#[test]
fn the_likely_percentage_follows_the_formula() {
    let claimed = Journal::claimed_lines(
        "export function total(items) {\n  return items.reduce(sum, 0);\n}\n\nexport const zero = 0;\nlet unused = 1;\n",
    );
    assert_eq!(
        claimed,
        [
            "export function total(items) {",
            "return items.reduce(sum, 0);",
            "export const zero = 0;",
            "let unused = 1;"
        ]
    );
    let full: Vec<&str> = claimed.clone();
    let half: Vec<&str> = claimed[..2].to_vec();
    let none: Vec<&str> = vec!["something else entirely"];
    // (inserted lines, seconds from the tool call) and the percentage:
    // round(40 + 30·c + 30·t), t = 1 up to 2 s and 0 at 120 s.
    let table: [(&[&str], i64, Option<i64>); 9] = [
        (&full, 1, Some(100)),
        (&full, 60, Some(85)),
        (&full, 200, Some(70)),
        (&half, 1, Some(85)),
        (&half, 60, Some(70)),
        (&half, 200, Some(55)),
        (&none, 1, Some(70)),
        (&none, 60, Some(55)),
        (&none, 200, None),
    ];
    for (inserted, seconds, expected) in table {
        let at = 1_000_000;
        let v = Journal::likely_confidence(&claimed, inserted, Some(at), at + seconds * 1000);
        match expected {
            Some(percent) => {
                assert_eq!(v["level"], "likely", "{seconds} s {inserted:?}");
                assert_eq!(v["percent"], json!(percent), "{seconds} s {inserted:?}");
            }
            None => {
                assert_eq!(v["level"], "unattributed");
                assert_eq!(v["percent"], Value::Null);
                assert_eq!(v["reason"]["code"], "confidence.unattributed.low");
                assert_eq!(v["reason"]["args"]["percent"], 40);
            }
        }
    }
    // The sentence of the hover.
    let v = Journal::likely_confidence(&full, &full, Some(1_000_000), 1_009_000);
    // t = 1 − (9 000 − 2 000) / 118 000
    assert_eq!(v["percent"], 98);
    assert_eq!(
        v["reason"]["text"],
        "100% of the agent's lines are in this change, stored 9 s after its tool call."
    );
    assert_eq!(v["reason"]["code"], "confidence.likely.computed");
    assert_eq!(v["reason"]["args"], json!({"content": 1.0, "seconds": 9}));
    // An action without a time has t = 0.
    let v = Journal::likely_confidence(&full, &full, None, 1_009_000);
    assert_eq!(v["percent"], 70);
    // "Only running": c is 1 with known content, else 0.5.
    assert_eq!(
        Journal::only_running_confidence(true, Some(0), 500)["percent"],
        100
    );
    assert_eq!(
        Journal::only_running_confidence(false, Some(0), 500)["percent"],
        85
    );

    // A stored likely confidence is shown by blame; a match below 50 is Unattributed.
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let main = rig.main.clone();
    let a = rig.main.join("src/a.ts");
    let b = rig.main.join("src/b.ts");
    write_tool(
        &mut rig.journal,
        T0 + 100,
        &main,
        SESSION,
        &a,
        None,
        "export const a = 1;\n",
    );
    write_tool(
        &mut rig.journal,
        T0 + 200,
        &main,
        SESSION,
        &b,
        None,
        "export const b = 1;\n",
    );
    let events = rig
        .journal
        .since(&ws.id, 0, 100, T0 + 10_000)
        .unwrap()
        .events;
    let edits: Vec<&JournalEvent> = events.iter().filter(|e| e.kind == "edit").collect();
    // Imported edits get their confidence from the match, and never a better one afterwards.
    let db = rig.journal.db_for_tests();
    db.execute("UPDATE events SET confidence=NULL WHERE kind='edit'", [])
        .unwrap();
    let likely = Journal::likely_confidence(&full, &half, Some(0), 1_000);
    let weak = Journal::likely_confidence(&full, &none, Some(0), 200_000);
    rig.journal
        .set_edit_confidence(edits[0].id, &likely)
        .unwrap();
    rig.journal.set_edit_confidence(edits[1].id, &weak).unwrap();
    rig.journal
        .set_edit_confidence(edits[0].id, &Journal::exact_confidence("hook").unwrap())
        .unwrap();
    let again = rig
        .journal
        .since(&ws.id, 0, 100, T0 + 10_000)
        .unwrap()
        .events;
    let stored: Vec<&JournalEvent> = again.iter().filter(|e| e.kind == "edit").collect();
    assert_eq!(level(&stored[0].confidence), "likely");
    assert_eq!(stored[0].confidence.as_ref().unwrap()["percent"], 85);
    assert_eq!(level(&stored[1].confidence), "unattributed");
    let blame = serde_json::to_value(
        rig.journal
            .blame_view(&ws.id, "", "src/b.ts", "export const b = 1;\n")
            .unwrap(),
    )
    .unwrap();
    assert_eq!(blame["ranges"][0]["unattributed"], true);
    assert_eq!(blame["ranges"][0]["confidence"]["level"], "unattributed");
    // A line found by content is Likely, 70%.
    let found = serde_json::to_value(
        rig.journal
            .blame_view(
                &ws.id,
                "",
                "src/a.ts",
                "export const a = 1;\nexport const moved = 1;\nexport const a = 1;\n",
            )
            .unwrap(),
    )
    .unwrap();
    let ranges = found["ranges"].as_array().unwrap();
    assert!(!ranges.is_empty());
    assert_eq!(ranges[0]["confidence"]["level"], "likely");
}

// AT6
#[test]
fn a_hook_capture_of_the_same_call_makes_one_event_exact() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let main = rig.main.clone();
    let a = rig.main.join("src/a.ts");
    write_tool(
        &mut rig.journal,
        T0 + 100,
        &main,
        SESSION,
        &a,
        None,
        "export const a = 1;\n",
    );
    let before = rig
        .journal
        .since(&ws.id, 0, 100, T0 + 10_000)
        .unwrap()
        .events;
    let edit = before.iter().find(|e| e.kind == "edit").unwrap().clone();
    // The stream reported the edit without a capture: Likely, until the capture arrives.
    let streamed = Journal::likely_confidence(
        &["export const a = 1;"],
        &["export const a = 1;"],
        Some(T0),
        T0 + 3000,
    );
    rig.journal
        .db_for_tests()
        .execute(
            "UPDATE events SET confidence=?2 WHERE id=?1",
            rusqlite::params![edit.id, streamed.to_string()],
        )
        .unwrap();
    assert!(rig.journal.confirm_capture(edit.id, "hook").unwrap());
    let after = rig
        .journal
        .since(&ws.id, 0, 100, T0 + 10_000)
        .unwrap()
        .events;
    let edits: Vec<&JournalEvent> = after.iter().filter(|e| e.kind == "edit").collect();
    assert_eq!(edits.len(), 1, "one event");
    assert_eq!(edits[0].id, edit.id);
    assert!(edits[0].seq > edit.seq);
    assert_eq!(level(&edits[0].confidence), "exact");
    // Reporting it again changes nothing, and nothing but a capture raises a confidence.
    assert!(!rig.journal.confirm_capture(edit.id, "hook").unwrap());
    assert!(rig.journal.confirm_capture(edit.id, "save").is_err());
}

// The wire: `journal.blame` keeps the fields of contract 1 and adds the confidence ones.
#[tokio::test(flavor = "multi_thread")]
async fn journal_blame_over_the_wire_has_the_contract_one_fields_and_the_confidence_ones() {
    use lemon_host::{rpc::Host, transport::Service};
    let root = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();
    let repo = canon(work.path()).join("repo");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    fs::write(repo.join("a.txt"), "one\n").unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "initial"]);
    let (stop, _stopping) = tokio::sync::watch::channel(false);
    let host = std::sync::Arc::new(Host::open(root.path(), stop).unwrap());
    let repo_text = repo.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || {
        let call = |method: &str, params: Value| -> Value {
            let frame =
                json!({"jsonrpc":"2.0","protocol":1,"id":"t1","method":method,"params":params});
            serde_json::from_slice(&host.request(frame.to_string().as_bytes(), false)).unwrap()
        };
        let opened = call("journal.open", json!({"root": repo_text}));
        let ws = opened["result"]["id"].as_str().unwrap().to_owned();
        let body = "one\nsaved by a person\n";
        let stored = call(
            "journal.record",
            json!({"source":"vscode","payload":{"root":repo_text,"path":"a.txt","text":body}}),
        );
        assert!(stored.get("error").is_none(), "{stored}");
        let reply = call(
            "journal.blame",
            json!({"workspace": ws, "tree": "", "path": "a.txt", "text": body}),
        );
        let range = &reply["result"]["ranges"][0];
        for key in ["start", "end", "event", "episode", "actor", "at", "exact"] {
            assert!(range.get(key).is_some(), "contract 1 field {key}: {reply}");
        }
        assert_eq!(range["session"], range["episode"]);
        assert_eq!(range["unattributed"], false);
        assert_eq!(range["confidence"]["level"], "exact");
        assert_eq!(reply["result"]["known"], true);
    })
    .await
    .unwrap();
}
