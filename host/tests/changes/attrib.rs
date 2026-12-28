//! The Changes view of an edit against the revert plan (docs/extension.md sections 3.3, 4.8,
//! 13.1, 13.5, 13.6 and 18): what the view gives as the file's base, its status and texts, and
//! whether `Revert file…` and `Revert this edit` can change anything, follow the plan of the same
//! target. The kinds of G8-ATTRIB-1: a pre-tool capture that arrives after its edit, an edit whose
//! baseline is HEAD or Connect's bytes (a version without an event), and an edit that only named a
//! stored version (HEAD's text, Connect's bytes, the version an earlier edit wrote). Sanitized
//! synthetic hook documents and transcript lines: `/work` stands for the checkout and
//! person@example.invalid for its author.
use lemonade_host::{
    changes,
    journal::{Shared, SpoolDoc},
    revert::{self, Reverts},
    transcript::{self, Env, Options, Transcripts, claude_slug},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::TempDir;

const SESSION: &str = "7d3c9a10-5e2b-4c1f-9a8e-2f6b1c0d4e5a";
const PROMPT: &str = "Round the money helpers to cents";
const LATER: &str = "Write the money helpers again";
const FILE: &str = "src/money.js";
const OLD: &str = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n";
const NEW: &str = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\nexport const cents = (x) => Math.round(x * 100) / 100;\n";
const NOTHING: &str = "changes.revertable.nothing";

fn sha(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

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

/// A time in Unix milliseconds as the transcript writes it (`2026-12-17T10:00:02.000Z`).
fn iso(ms: i64) -> String {
    let (secs, milli) = (ms.div_euclid(1000), ms.rem_euclid(1000));
    let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Days to the civil date (proleptic Gregorian).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{milli:03}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

/// A captured file of a hook document: its text, or missing.
fn captured(text: Option<&str>) -> Value {
    json!({ "path": "/work/src/money.js", "text": text, "hash": text.map(sha), "size": text.map(str::len) })
}

/// A Write of the file in a transcript: its call ID, the tool answer's `type` and
/// `originalFile`, and the text it wrote.
type Write<'a> = (&'a str, &'a str, Option<&'a str>, &'a str);

/// A checkout `<dir>/work` with a real git repository, a host root and its journal on disk.
struct Rig {
    _dir: TempDir,
    t0: i64,
    repo: PathBuf,
    root: PathBuf,
    env: Env,
    shared: Shared,
    reverts: Reverts,
    ws: String,
}

impl Rig {
    /// `committed` files are in HEAD; HEAD exists even when there are none.
    fn new(committed: &[(&str, &str)]) -> Rig {
        let dir = tempfile::Builder::new()
            .prefix("lemon-changes-")
            .tempdir()
            .unwrap();
        let base = canon(dir.path());
        let repo = base.join("work");
        fs::create_dir_all(repo.join("src")).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        for (name, text) in committed {
            fs::write(repo.join(name), text).unwrap();
        }
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "initial"]);
        let root = base.join("host");
        fs::create_dir_all(&root).unwrap();
        let home = base.join("home");
        fs::create_dir_all(&home).unwrap();
        let env = Env {
            codex_home: home.join(".codex"),
            claude_dir: home.join(".claude"),
            home,
        };
        let shared = Shared::open(&root);
        let ws = shared
            .with(|j| j.open_workspace(repo.to_str().unwrap()))
            .unwrap()
            .id;
        Rig {
            _dir: dir,
            // A minute ago, so that the transcript reader finds the session as a recent one.
            t0: (transcript::now_ms() / 1000 - 60) * 1000,
            reverts: Reverts::new(&root),
            repo,
            root,
            env,
            shared,
            ws,
        }
    }

    /// A text of the documents with `/work` put back as the checkout's folder.
    fn real(&self, text: &str) -> String {
        let quoted = serde_json::to_string(&self.repo.to_string_lossy()).unwrap();
        text.replace("/work", &quoted[1..quoted.len() - 1])
    }

    fn put(&self, text: &str) {
        fs::write(self.repo.join(FILE), text).unwrap();
    }

    /// Ingests one Claude Code hook document.
    fn hook(&self, phase: &str, at: i64, payload: Value, files: Value) {
        let mut payload = payload;
        payload["session_id"] = json!(SESSION);
        payload["cwd"] = json!("/work");
        let doc = json!({
            "v": 1, "source": "claude-code", "phase": phase, "at": at, "cwd": "/work", "pid": 1,
            "payload": payload, "files": files,
        });
        let doc: SpoolDoc = serde_json::from_str(&self.real(&doc.to_string())).unwrap();
        self.shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    fn prompt(&self, at: i64, prompt: &str) {
        self.hook(
            "post",
            at,
            json!({ "hook_event_name": "UserPromptSubmit", "prompt": prompt }),
            json!([]),
        );
    }

    /// The session starts and the person's prompt starts its episode.
    fn start(&self) {
        self.hook(
            "post",
            self.t0,
            json!({ "hook_event_name": "SessionStart", "source": "startup" }),
            json!([]),
        );
        self.prompt(self.t0 + 500, PROMPT);
    }

    /// The pre-tool and post-tool hooks of a Write: the file before and after it.
    fn hooks(&self, call: &str, at: i64, before: Option<&str>, kind: &str, after: &str) {
        let input = json!({ "file_path": "/work/src/money.js", "content": "dropped" });
        self.hook(
            "pre",
            at,
            json!({ "hook_event_name": "PreToolUse", "tool_name": "Write", "tool_use_id": call,
                    "tool_input": input }),
            json!([captured(before)]),
        );
        self.hook(
            "post",
            at + 1000,
            json!({ "hook_event_name": "PostToolUse", "tool_name": "Write", "tool_use_id": call,
                    "tool_input": input,
                    "tool_response": { "type": kind, "filePath": "/work/src/money.js" } }),
            json!([captured(Some(after))]),
        );
    }

    fn stop(&self, at: i64) {
        self.hook(
            "post",
            at,
            json!({ "hook_event_name": "Stop", "last_assistant_message": "Done." }),
            json!([]),
        );
    }

    /// A transcript of one turn, `prompt` at `at` and its Writes a second apart, read by one
    /// pass of the transcript reader.
    fn transcript(&self, prompt: &str, at: i64, writes: &[Write<'_>]) {
        let mut lines = vec![
            json!({"type":"user","uuid":format!("u{at}"),"sessionId":SESSION,"timestamp":iso(at),
                   "cwd":"/work","message":{"role":"user","content":prompt}}),
        ];
        for (n, (call, kind, original, after)) in (0i64..).zip(writes) {
            lines.push(json!({"type":"assistant","uuid":format!("a{at}-{n}"),"sessionId":SESSION,
                   "timestamp":iso(at + 1000 + n * 1000),"cwd":"/work",
                   "message":{"id":format!("msg_{at}_{n}"),"model":"claude-opus-5-6","role":"assistant","content":[
                     {"type":"tool_use","id":call,"name":"Write",
                      "input":{"file_path":"/work/src/money.js","content":after}}],
                   "usage":{"input_tokens":3,"output_tokens":40,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}));
            lines.push(json!({"type":"user","uuid":format!("r{at}-{n}"),"sessionId":SESSION,
                   "timestamp":iso(at + 1500 + n * 1000),"cwd":"/work",
                   "message":{"role":"user","content":[
                     {"type":"tool_result","tool_use_id":call,"content":"File written: /work/src/money.js"}]},
                   "toolUseResult":{"type":kind,"filePath":"/work/src/money.js","content":after,
                     "structuredPatch":[],"originalFile":original}}));
        }
        let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
        let dir = self
            .env
            .claude_dir
            .join("projects")
            .join(claude_slug(&self.repo.to_string_lossy()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{SESSION}.jsonl")), self.real(&text)).unwrap();
        Transcripts::with_env(
            &self.root,
            Options {
                probe_billing: false,
                attach: false,
            },
            self.env.clone(),
        )
        .pass(&self.shared, true);
    }

    /// "LEMON: Connect" wrote the file (section 4.14, a record of a file that did not exist), and
    /// the scan after the agent's next command found Connect's bytes (section 4.8).
    fn connect(&self, after: &str) {
        let record = json!({
            "path": self.repo.join(FILE), "existed": false, "before": "",
            "beforeSha256": sha(""), "afterSha256": sha(after), "members": [],
        });
        let dir = self.root.join("connect").join("claude-code");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("money.json"), record.to_string()).unwrap();
        self.put(after);
        self.hook(
            "post",
            self.t0 + 800,
            json!({ "hook_event_name": "PostToolUse", "tool_name": "Bash",
                    "tool_input": { "command": "ls" },
                    "tool_response": { "stdout": "", "stderr": "", "interrupted": false } }),
            json!([]),
        );
        let stored = self
            .shared
            .with(|j| Ok(j.scan_pending_now(self.t0 + 3000)))
            .unwrap();
        assert_eq!(stored, 0, "Connect's bytes are nobody's change");
    }

    /// `(event, origin)` of every stored version of the file, oldest first.
    fn versions(&self) -> Vec<(Option<i64>, String)> {
        self.shared
            .with(|j| {
                let c = j.db_for_tests();
                let mut stmt = c
                    .prepare("SELECT event, origin FROM versions WHERE path=?1 ORDER BY id")
                    .unwrap();
                Ok(stmt
                    .query_map([FILE], |r| Ok((r.get(0)?, r.get(1)?)))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect())
            })
            .unwrap()
    }

    fn episodes(&self) -> Vec<i64> {
        self.shared
            .with(|j| {
                let c = j.db_for_tests();
                let mut stmt = c
                    .prepare(
                        "SELECT e.id FROM episodes e JOIN sessions s ON s.id=e.session
                         WHERE s.agent_session=?1 ORDER BY e.id",
                    )
                    .unwrap();
                Ok(stmt
                    .query_map([SESSION], |r| r.get(0))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect())
            })
            .unwrap()
    }

    fn call(&self, method: &str, params: Value) -> Value {
        let now = self.t0 + 60_000;
        if method.starts_with("changes.") {
            changes::call_method(&self.shared, method, &params, now).unwrap()
        } else {
            revert::call_method(&self.reverts, &self.shared, method, &params, now).unwrap()
        }
    }

    /// The file as `changes.file` gives it in the episode.
    fn view(&self, episode: i64) -> Value {
        self.call(
            "changes.file",
            json!({ "workspace": self.ws, "scope": { "episode": episode }, "path": FILE }),
        )
    }

    fn preview(&self, target: Value) -> Value {
        self.call(
            "revert.preview",
            json!({ "workspace": self.ws, "target": target }),
        )
    }

    /// The view of the file in `episode` against the plans of its targets: the episode, the
    /// file and each edit. Where a plan has nothing to do, the view's `revertable` says so;
    /// where it restores, the view offers the action; the file's base text is what the plan
    /// restores (the file on disk is what the episode left). Returns the view.
    fn agree(&self, episode: i64) -> Value {
        let view = self.view(episode);
        let file = self.preview(json!({ "kind": "file", "episode": episode, "path": FILE }));
        let whole = self.preview(json!({ "kind": "episode", "episode": episode }));
        for plan in [&file, &whole] {
            check(&view["revertable"], plan, &view);
        }
        if file["ok"] == true {
            assert_eq!(
                file["files"][0]["result"]["text"], view["baseText"],
                "{file}"
            );
        }
        for edit in view["edits"].as_array().unwrap() {
            let plan = self.preview(json!({ "kind": "edit", "event": edit["event"] }));
            check(&edit["revertable"], &plan, edit);
        }
        view
    }
}

/// What the view says of a target (`revertable`) agrees with its plan.
fn check(revertable: &Value, plan: &Value, shown: &Value) {
    let nothing = plan["refusal"]["code"] == "revert.refused.nothing";
    if nothing {
        assert_eq!(revertable["code"], NOTHING, "{shown}\n{plan}");
        assert_eq!(
            revertable["text"],
            "This change left the file as it was before, so there is nothing to undo."
        );
    } else {
        assert_eq!(plan["ok"], true, "{plan}");
        assert_eq!(revertable, &json!(true), "{shown}\n{plan}");
    }
}

fn edits_revertable(view: &Value) -> Vec<Value> {
    view["edits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| match &e["revertable"] {
            Value::Bool(true) => json!(true),
            sentence => sentence["code"].clone(),
        })
        .collect()
}

#[test]
fn a_late_capture_is_the_base_the_view_shows_and_the_revert_restores() {
    // The transcript is read before the spool: the pre-tool capture arrives after the edit.
    let rig = Rig::new(&[(FILE, OLD)]);
    rig.start();
    rig.put(NEW);
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[("toolu_01Money", "create", None, NEW)],
    );
    rig.hooks("toolu_01Money", rig.t0 + 2000, Some(OLD), "create", NEW);
    rig.stop(rig.t0 + 9000);
    let view = rig.agree(rig.episodes()[0]);
    assert_eq!(view["status"], "modified");
    assert_eq!(view["baseText"], OLD);
    assert_eq!(view["headText"], NEW);
    assert_eq!(edits_revertable(&view), [json!(true)]);
}

#[test]
fn a_late_capture_of_a_file_git_does_not_know_is_the_base_too() {
    let rig = Rig::new(&[]);
    rig.put(OLD);
    rig.start();
    rig.put(NEW);
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[("toolu_01Money", "create", None, NEW)],
    );
    rig.hooks("toolu_01Money", rig.t0 + 2000, Some(OLD), "create", NEW);
    rig.stop(rig.t0 + 9000);
    let view = rig.agree(rig.episodes()[0]);
    assert_eq!(view["status"], "modified");
    assert_eq!(view["baseText"], OLD);
}

#[test]
fn an_edit_whose_baseline_is_head_shows_head_as_its_base() {
    // Only the transcript reports the Write: HEAD's text is stored first, without an event.
    let rig = Rig::new(&[(FILE, OLD)]);
    rig.start();
    rig.put(NEW);
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[("toolu_01Money", "create", None, NEW)],
    );
    rig.stop(rig.t0 + 9000);
    assert_eq!(rig.versions()[0], (None, "baseline".to_owned()));
    let view = rig.agree(rig.episodes()[0]);
    assert_eq!(view["status"], "modified");
    assert_eq!(view["baseText"], OLD);
    assert_eq!(edits_revertable(&view), [json!(true)]);
}

#[test]
fn an_edit_that_only_named_heads_text_left_the_file_as_it_was() {
    let rig = Rig::new(&[(FILE, OLD)]);
    rig.start();
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[("toolu_01Money", "update", Some(OLD), OLD)],
    );
    rig.stop(rig.t0 + 9000);
    // The edit names HEAD's version and wrote none of its own.
    assert_eq!(rig.versions(), [(None, "baseline".to_owned())]);
    let view = rig.agree(rig.episodes()[0]);
    // Not a new file: the file existed, and the change is empty.
    assert_eq!(view["status"], "modified");
    assert_eq!(view["base"], view["head"]);
    assert_eq!(view["baseText"], OLD);
    assert_eq!(view["headText"], OLD);
    assert_eq!(
        (view["added"].clone(), view["removed"].clone()),
        (json!(0), json!(0))
    );
    assert_eq!(view["revertable"]["code"], NOTHING);
    assert_eq!(edits_revertable(&view), [json!(NOTHING)]);
    // The confidence is the one stored with the edit: the plan does not use it.
    assert_eq!(view["edits"][0]["confidence"]["level"], "likely");
}

#[test]
fn an_edit_that_names_heads_text_before_a_real_change_keeps_the_file_existing() {
    let rig = Rig::new(&[(FILE, OLD)]);
    rig.start();
    rig.put(NEW);
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[
            ("toolu_01Money", "update", Some(OLD), OLD),
            ("toolu_02Money", "update", Some(OLD), NEW),
        ],
    );
    rig.stop(rig.t0 + 9000);
    let view = rig.agree(rig.episodes()[0]);
    assert_eq!(view["status"], "modified");
    assert_eq!(view["baseText"], OLD);
    assert_eq!(view["headText"], NEW);
    assert_eq!(view["revertable"], true);
    // The first edit changed nothing; the second added the line the revert removes.
    assert_eq!(edits_revertable(&view), [json!(NOTHING), json!(true)]);
}

#[test]
fn an_edit_that_puts_head_back_has_the_late_capture_as_its_base() {
    // HEAD has OLD, the person's uncommitted text is NEW, and the agent writes OLD again: the
    // edit first names HEAD's text, and the late capture shows what it replaced.
    let rig = Rig::new(&[(FILE, OLD)]);
    rig.put(NEW);
    rig.start();
    rig.put(OLD);
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[("toolu_01Money", "update", Some(NEW), OLD)],
    );
    rig.hooks("toolu_01Money", rig.t0 + 2000, Some(NEW), "update", OLD);
    rig.stop(rig.t0 + 9000);
    let view = rig.agree(rig.episodes()[0]);
    assert_eq!(view["status"], "modified");
    assert_eq!(view["baseText"], NEW);
    assert_eq!(view["headText"], OLD);
    assert_eq!(edits_revertable(&view), [json!(true)]);
}

#[test]
fn an_edit_whose_baseline_is_connects_bytes_shows_them_as_its_base() {
    let rig = Rig::new(&[]);
    rig.start();
    rig.connect(OLD);
    assert_eq!(rig.versions(), [(None, "baseline".to_owned())]);
    rig.put(NEW);
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[("toolu_01Money", "update", Some(OLD), NEW)],
    );
    rig.stop(rig.t0 + 9000);
    let view = rig.agree(rig.episodes()[0]);
    assert_eq!(view["status"], "modified");
    assert_eq!(view["baseText"], OLD);
    assert_eq!(edits_revertable(&view), [json!(true)]);
}

#[test]
fn an_edit_that_only_named_connects_bytes_left_the_file_as_it_was() {
    let rig = Rig::new(&[]);
    rig.start();
    rig.connect(OLD);
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[("toolu_01Money", "update", Some(OLD), OLD)],
    );
    rig.stop(rig.t0 + 9000);
    assert_eq!(rig.versions(), [(None, "baseline".to_owned())]);
    let view = rig.agree(rig.episodes()[0]);
    // Connect's bytes are no creation of the agent's.
    assert_eq!(view["status"], "modified");
    assert_eq!(view["baseText"], OLD);
    assert_eq!(view["revertable"]["code"], NOTHING);
    assert_eq!(edits_revertable(&view), [json!(NOTHING)]);
}

#[test]
fn an_edit_that_only_named_an_earlier_edits_version_is_not_shown_with_that_change() {
    // Episode 1 adds the line through the hooks; episode 2 writes the same text again, and only
    // the transcript reports it.
    let rig = Rig::new(&[(FILE, OLD)]);
    rig.start();
    rig.put(NEW);
    rig.hooks("toolu_01Money", rig.t0 + 2000, Some(OLD), "update", NEW);
    rig.stop(rig.t0 + 9000);
    let later = rig.t0 + 20_000;
    rig.prompt(later, LATER);
    rig.transcript(LATER, later, &[("toolu_02Money", "update", Some(NEW), NEW)]);
    rig.stop(later + 9000);
    let episodes = rig.episodes();
    assert_eq!(episodes.len(), 2, "{:?}", rig.versions());
    let first = rig.agree(episodes[0]);
    assert_eq!(first["baseText"], OLD);
    assert_eq!(first["revertable"], true);
    // Episode 2 left the file as episode 1 did: its view shows no change of its own.
    let second = rig.agree(episodes[1]);
    assert_eq!(second["status"], "modified");
    assert_eq!(second["baseText"], NEW);
    assert_eq!(second["headText"], NEW);
    assert_eq!(second["revertable"]["code"], NOTHING);
    assert_eq!(edits_revertable(&second), [json!(NOTHING)]);
}

#[test]
fn a_file_the_edit_created_stays_added_and_revertable() {
    let rig = Rig::new(&[]);
    rig.start();
    rig.put(NEW);
    rig.transcript(
        PROMPT,
        rig.t0 + 500,
        &[("toolu_01Money", "create", None, NEW)],
    );
    rig.hooks("toolu_01Money", rig.t0 + 2000, None, "create", NEW);
    rig.stop(rig.t0 + 9000);
    let episode = rig.episodes()[0];
    let view = rig.view(episode);
    assert_eq!(view["status"], "added");
    assert_eq!(view["base"], Value::Null);
    assert_eq!(view["baseText"], "");
    assert_eq!(view["revertable"], true);
    assert_eq!(edits_revertable(&view), [json!(true)]);
    let plan = rig.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(plan["files"][0]["action"], "delete", "{plan}");
}
