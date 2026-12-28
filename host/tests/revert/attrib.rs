//! Attribution that a revert relies on (docs/extension.md sections 3.3, 4.2, 13.5 and 18): a file
//! that existed before an edit (a pre-tool capture, a stored version, or the file in git) is never
//! a creation, whatever the tool's answer says, so reverting the edit's episode restores it; a file
//! the edit really created is deleted. Sanitized synthetic hook documents, transcript lines and
//! stream lines: `/work` stands for the checkout and person@example.invalid for its author.
use lemonade_host::{
    changes,
    journal::{Shared, SpoolDoc},
    revert::{self, Reverts},
    session::{DrivenSession, claude::Parser},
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

pub(super) const SESSION: &str = "7d3c9a10-5e2b-4c1f-9a8e-2f6b1c0d4e5a";
pub(super) const CALL: &str = "toolu_01Money";
const PROMPT: &str = "Round the money helpers to cents";
pub(super) const OLD: &str =
    "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n";
pub(super) const NEW: &str = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\nexport const cents = (x) => Math.round(x * 100) / 100;\n";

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

pub(super) fn git(root: &Path, args: &[&str]) {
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
pub(super) fn captured(path: &str, text: Option<&str>) -> Value {
    json!({ "path": path, "text": text, "hash": text.map(sha), "size": text.map(str::len) })
}

/// A checkout `<dir>/work` with a real git repository, a host root and its journal.
pub(super) struct Rig {
    _dir: TempDir,
    /// The session's start: a minute ago, so that the transcript reader finds it as a recent
    /// session.
    pub(super) t0: i64,
    pub(super) repo: PathBuf,
    pub(super) root: PathBuf,
    pub(super) env: Env,
    pub(super) shared: Shared,
    pub(super) reverts: Reverts,
    pub(super) ws: String,
}

impl Rig {
    /// `committed` files are in HEAD; HEAD exists even when there are none.
    pub(super) fn new(committed: &[(&str, &str)]) -> Rig {
        let dir = tempfile::Builder::new()
            .prefix("lemon-attrib-")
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
    pub(super) fn real(&self, text: &str) -> String {
        let quoted = serde_json::to_string(&self.repo.to_string_lossy()).unwrap();
        text.replace("/work", &quoted[1..quoted.len() - 1])
    }

    pub(super) fn put(&self, rel: &str, text: &str) {
        fs::write(self.repo.join(rel), text).unwrap();
    }

    pub(super) fn read(&self, rel: &str) -> Option<String> {
        fs::read_to_string(self.repo.join(rel)).ok()
    }

    /// Ingests one Claude Code hook document.
    pub(super) fn hook(&self, phase: &str, at: i64, payload: Value, files: Value) {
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

    /// The session starts and the person's prompt starts its episode.
    pub(super) fn start(&self) {
        self.hook(
            "post",
            self.t0,
            json!({ "hook_event_name": "SessionStart", "source": "startup" }),
            json!([]),
        );
        self.hook(
            "post",
            self.t0 + 500,
            json!({ "hook_event_name": "UserPromptSubmit", "prompt": PROMPT }),
            json!([]),
        );
    }

    /// The pre-tool hook of the Write, with what it captured of the file before the edit.
    pub(super) fn pre(&self, before: Option<&str>) {
        self.pre_call(CALL, self.t0 + 2000, before);
    }

    pub(super) fn pre_call(&self, call: &str, at: i64, before: Option<&str>) {
        self.hook(
            "pre",
            at,
            json!({
                "hook_event_name": "PreToolUse", "tool_name": "Write", "tool_use_id": call,
                "tool_input": { "file_path": "/work/src/money.js", "content": "dropped" },
            }),
            json!([captured("/work/src/money.js", before)]),
        );
    }

    /// The post-tool hook of the Write: the answer the agent's tool gave, and the file after it.
    pub(super) fn post(&self, kind: &str, after: &str) {
        self.post_call(CALL, self.t0 + 3000, kind, after);
    }

    pub(super) fn post_call(&self, call: &str, at: i64, kind: &str, after: &str) {
        self.hook(
            "post",
            at,
            json!({
                "hook_event_name": "PostToolUse", "tool_name": "Write", "tool_use_id": call,
                "tool_input": { "file_path": "/work/src/money.js", "content": "dropped" },
                "tool_response": { "type": kind, "filePath": "/work/src/money.js" },
            }),
            json!([captured("/work/src/money.js", Some(after))]),
        );
    }

    pub(super) fn stop(&self) {
        self.hook(
            "post",
            self.t0 + 9000,
            json!({ "hook_event_name": "Stop", "last_assistant_message": "Added cents." }),
            json!([]),
        );
    }

    /// The transcript of the turn: the prompt, the Write of `after` and its result as the tool
    /// answered it (`kind` and `original`), read by one pass of the transcript reader.
    pub(super) fn transcript(&self, kind: &str, original: Option<&str>, after: &str) {
        self.transcript_calls(&[(CALL, kind, original, after)]);
    }

    /// The transcript of a turn of several Writes of the file: `(call, kind, original, after)`,
    /// one second apart.
    pub(super) fn transcript_calls(&self, calls: &[(&str, &str, Option<&str>, &str)]) {
        let mut lines = vec![
            json!({"type":"user","uuid":"u1","sessionId":SESSION,"timestamp":iso(self.t0 + 500),"cwd":"/work",
                   "message":{"role":"user","content":PROMPT}}),
        ];
        for (n, (call, kind, original, after)) in (0i64..).zip(calls) {
            lines.push(json!({"type":"assistant","uuid":format!("a{n}"),"sessionId":SESSION,
                   "timestamp":iso(self.t0 + 1500 + n * 1000),"cwd":"/work",
                   "message":{"id":format!("msg_{n}"),"model":"claude-opus-5-6","role":"assistant","content":[
                     {"type":"tool_use","id":call,"name":"Write",
                      "input":{"file_path":"/work/src/money.js","content":after}}],
                   "usage":{"input_tokens":3,"output_tokens":40,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}));
            lines.push(json!({"type":"user","uuid":format!("r{n}"),"sessionId":SESSION,
                   "timestamp":iso(self.t0 + 2000 + n * 1000),"cwd":"/work",
                   "message":{"role":"user","content":[
                     {"type":"tool_result","tool_use_id":call,"content":"File created successfully at: /work/src/money.js"}]},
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
        let transcripts = Transcripts::with_env(
            &self.root,
            Options {
                probe_billing: false,
                attach: false,
            },
            self.env.clone(),
        );
        transcripts.pass(&self.shared, true);
    }

    pub(super) fn count(&self, sql: &str) -> i64 {
        self.shared
            .with(|j| Ok(j.db_for_tests().query_row(sql, [], |r| r.get(0)).unwrap()))
            .unwrap()
    }

    pub(super) fn episode(&self) -> i64 {
        self.count(&format!(
            "SELECT e.id FROM episodes e JOIN sessions s ON s.id=e.session
             WHERE s.agent_session='{SESSION}' ORDER BY e.id LIMIT 1"
        ))
    }

    pub(super) fn call(&self, method: &str, params: Value) -> Value {
        let now = self.t0 + 60_000;
        if method.starts_with("changes.") {
            changes::call_method(&self.shared, method, &params, now).unwrap()
        } else {
            revert::call_method(&self.reverts, &self.shared, method, &params, now).unwrap()
        }
    }

    /// The preview of reverting the episode, and the one file it names.
    pub(super) fn preview(&self) -> (Value, Value) {
        let preview = self.call(
            "revert.preview",
            json!({ "workspace": self.ws, "target": { "kind": "episode", "episode": self.episode() } }),
        );
        let files = preview["files"].as_array().unwrap().clone();
        assert_eq!(files.len(), 1, "{preview}");
        assert_eq!(files[0]["path"], "src/money.js");
        (preview.clone(), files[0].clone())
    }

    pub(super) fn apply(&self, preview: &Value) {
        assert_eq!(preview["ok"], true, "{preview}");
        self.call(
            "revert.apply",
            json!({
                "workspace": self.ws, "preview": preview["id"], "digest": preview["digest"],
                "retire": [], "change": "attrib-1",
            }),
        );
    }

    /// The status the Changes tab gives the file in the episode.
    pub(super) fn status(&self) -> Value {
        let list = self.call(
            "changes.list",
            json!({ "workspace": self.ws, "scope": { "episode": self.episode() } }),
        );
        list["files"][0]["status"].clone()
    }
}

#[test]
fn an_existing_file_the_tool_answer_calls_created_is_restored_when_the_transcript_comes_first() {
    // The evidence run: hooks and transcript after Connect, src/money.js in git, and the tool
    // answer says "create". The transcript is read before the spool, so the pre-tool capture
    // arrives after the edit is stored.
    let rig = Rig::new(&[("src/money.js", OLD)]);
    rig.start();
    rig.put("src/money.js", NEW);
    rig.transcript("create", None, NEW);
    rig.pre(Some(OLD));
    rig.post("create", NEW);
    rig.stop();
    assert_eq!(rig.status(), "modified");
    let (preview, file) = rig.preview();
    assert_eq!(file["action"], "restore", "{file}");
    assert_eq!(file["result"]["text"], OLD);
    rig.apply(&preview);
    assert_eq!(rig.read("src/money.js").as_deref(), Some(OLD));
}

#[test]
fn an_untracked_file_that_existed_is_restored_by_the_capture_that_comes_after_the_transcript() {
    // Git does not know the file; only the late pre-tool capture says it existed.
    let rig = Rig::new(&[]);
    rig.put("src/money.js", OLD);
    rig.start();
    rig.put("src/money.js", NEW);
    rig.transcript("create", None, NEW);
    rig.pre(Some(OLD));
    rig.post("create", NEW);
    rig.stop();
    assert_eq!(rig.status(), "modified");
    let (preview, file) = rig.preview();
    assert_eq!(file["action"], "restore", "{file}");
    assert_eq!(file["result"]["text"], OLD);
    // Only the line the edit added is the agent's.
    let blame = rig
        .shared
        .with(|j| j.blame(&rig.ws, "", "src/money.js", NEW))
        .unwrap();
    let lines: Vec<(usize, usize)> = blame.ranges.iter().map(|r| (r.start, r.end)).collect();
    assert_eq!(lines, [(3, 3)], "{:?}", blame.ranges);
    rig.apply(&preview);
    assert_eq!(rig.read("src/money.js").as_deref(), Some(OLD));
}

#[test]
fn the_late_capture_and_not_head_is_what_the_revert_restores() {
    // The person changed the file without committing; the capture holds that text.
    let mine = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b; // mine\n";
    let after = format!("{mine}export const cents = (x) => Math.round(x * 100) / 100;\n");
    let rig = Rig::new(&[("src/money.js", OLD)]);
    rig.put("src/money.js", mine);
    rig.start();
    rig.put("src/money.js", &after);
    rig.transcript("update", Some(mine), &after);
    rig.pre(Some(mine));
    rig.post("update", &after);
    rig.stop();
    let (preview, file) = rig.preview();
    assert_eq!(file["action"], "restore", "{file}");
    assert_eq!(file["result"]["text"], mine);
    rig.apply(&preview);
    assert_eq!(rig.read("src/money.js").as_deref(), Some(mine));
}

#[test]
fn a_file_the_edit_really_created_is_deleted_by_the_episode_revert() {
    let rig = Rig::new(&[]);
    rig.start();
    rig.put("src/money.js", NEW);
    rig.transcript("create", None, NEW);
    rig.pre(None);
    rig.post("create", NEW);
    rig.stop();
    assert_eq!(rig.status(), "added");
    let (preview, file) = rig.preview();
    assert_eq!(file["action"], "delete", "{file}");
    rig.apply(&preview);
    assert!(!rig.repo.join("src/money.js").exists());
}

#[test]
fn a_created_file_that_head_holds_but_the_capture_says_was_missing_is_deleted() {
    // The person deleted the committed file; the agent wrote it again. The pre-tool capture says
    // it was missing, so git's copy is not what existed before the edit.
    let rig = Rig::new(&[("src/money.js", OLD)]);
    fs::remove_file(rig.repo.join("src/money.js")).unwrap();
    rig.start();
    rig.put("src/money.js", NEW);
    rig.transcript("create", None, NEW);
    rig.pre(None);
    rig.post("create", NEW);
    rig.stop();
    let (preview, file) = rig.preview();
    assert_eq!(file["action"], "delete", "{file}");
    rig.apply(&preview);
    assert!(!rig.repo.join("src/money.js").exists());
}

#[test]
fn an_edit_with_no_capture_of_a_file_in_git_is_an_update() {
    // No pre-tool or post-tool hook for the call: only the transcript reports the Write.
    let rig = Rig::new(&[("src/money.js", OLD)]);
    rig.start();
    rig.put("src/money.js", NEW);
    rig.transcript("create", None, NEW);
    rig.stop();
    assert_eq!(rig.status(), "modified");
    let (preview, file) = rig.preview();
    assert_eq!(file["action"], "restore", "{file}");
    assert_eq!(file["result"]["text"], OLD);
    rig.apply(&preview);
    assert_eq!(rig.read("src/money.js").as_deref(), Some(OLD));
}

#[test]
fn a_write_that_leaves_a_file_in_git_as_it_was_is_never_deleted_by_the_revert() {
    let rig = Rig::new(&[("src/money.js", OLD)]);
    rig.start();
    rig.transcript("update", Some(OLD), OLD);
    rig.stop();
    // The edit only named HEAD's text: the file was as it is now before it, so there is nothing
    // to revert, and above all nothing to delete.
    let target = json!({ "kind": "episode", "episode": rig.episode() });
    let preview = rig.call(
        "revert.preview",
        json!({ "workspace": rig.ws, "target": target }),
    );
    assert_eq!(preview["ok"], false, "{preview}");
    assert_eq!(preview["files"], json!([]));
    assert_eq!(preview["also"][0]["text"]["code"], "revert.also.gone");
    assert_eq!(preview["also"][0]["text"]["args"]["paths"], "src/money.js");
    assert_eq!(preview["refusal"]["code"], "revert.refused.nothing");
    assert_eq!(rig.read("src/money.js").as_deref(), Some(OLD));
}

#[test]
fn two_edits_stored_before_their_captures_are_both_updates_of_what_the_hooks_saw() {
    // Two Writes of an untracked file are read from the transcript before either pre-tool
    // capture: the history is rebuilt under both edits.
    let mid = format!("{OLD}export const mul = (a, b) => a * b;\n");
    let rig = Rig::new(&[]);
    rig.put("src/money.js", OLD);
    rig.start();
    rig.put("src/money.js", NEW);
    rig.transcript_calls(&[
        (CALL, "create", None, mid.as_str()),
        ("toolu_02Money", "create", None, NEW),
    ]);
    rig.pre_call(CALL, rig.t0 + 1200, Some(OLD));
    rig.post_call(CALL, rig.t0 + 1800, "create", &mid);
    rig.pre_call("toolu_02Money", rig.t0 + 2200, Some(&mid));
    rig.post_call("toolu_02Money", rig.t0 + 2800, "create", NEW);
    rig.stop();
    assert_eq!(rig.status(), "modified");
    // The first edit added one line and the second changed the line it had added.
    let counts: Vec<(i64, i64)> = rig
        .shared
        .with(|j| {
            let c = j.db_for_tests();
            let mut stmt = c
                .prepare(
                    "SELECT json_extract(detail, '$.added'), json_extract(detail, '$.removed')
                     FROM events WHERE kind='edit' ORDER BY id",
                )
                .unwrap();
            Ok(stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect())
        })
        .unwrap();
    assert_eq!(counts, [(1, 0), (1, 1)]);
    let (preview, file) = rig.preview();
    assert_eq!(file["action"], "restore", "{file}");
    assert_eq!(file["result"]["text"], OLD);
    rig.apply(&preview);
    assert_eq!(rig.read("src/money.js").as_deref(), Some(OLD));
}

#[test]
fn an_edit_that_puts_head_back_is_reverted_to_the_text_the_capture_saw() {
    // HEAD has OLD, the person's uncommitted text is NEW, and the agent writes OLD again. The
    // edit first only names HEAD's text; the late capture shows the file it replaced.
    let rig = Rig::new(&[("src/money.js", OLD)]);
    rig.put("src/money.js", NEW);
    rig.start();
    rig.put("src/money.js", OLD);
    rig.transcript("update", Some(NEW), OLD);
    rig.pre(Some(NEW));
    rig.post("update", OLD);
    rig.stop();
    let (preview, file) = rig.preview();
    assert_eq!(file["action"], "restore", "{file}");
    assert_eq!(file["result"]["text"], NEW);
    rig.apply(&preview);
    assert_eq!(rig.read("src/money.js").as_deref(), Some(NEW));
}

#[test]
fn a_driven_stream_answer_that_calls_an_update_a_creation_keeps_its_original_file() {
    // A driven Claude Code session: the tool result says "create" but carries the original text of
    // a file git does not know.
    let rig = Rig::new(&[]);
    rig.put("src/money.js", OLD);
    let session = rig
        .shared
        .with(|j| {
            j.driven_create(&DrivenSession {
                cwd: &rig.repo,
                actor: "claude-code",
                agent_session: Some(SESSION),
                title: String::new(),
                model: None,
                process: Value::Null,
                run: None,
                at: rig.t0,
            })
        })
        .unwrap();
    rig.shared
        .with(|j| j.driven_prompt(session, PROMPT, PROMPT, "lemon", rig.t0 + 500))
        .unwrap();
    let use_line = json!({"type":"assistant","session_id":SESSION,"message":{"id":"msg_01",
        "model":"claude-opus-5-6","role":"assistant","content":[
          {"type":"tool_use","id":CALL,"name":"Write",
           "input":{"file_path":"/work/src/money.js","content":NEW}}]}});
    let result_line = json!({"type":"user","session_id":SESSION,"message":{"role":"user","content":[
          {"type":"tool_result","tool_use_id":CALL,"content":"File created successfully at: /work/src/money.js"}]},
        "tool_use_result":{"type":"create","filePath":"/work/src/money.js","content":NEW,
          "structuredPatch":[],"originalFile":OLD}});
    let mut parser = Parser::new();
    let mut facts = Vec::new();
    let use_line: Value = serde_json::from_str(&rig.real(&use_line.to_string())).unwrap();
    facts.extend(parser.line(&use_line).facts);
    rig.put("src/money.js", NEW);
    let result_line: Value = serde_json::from_str(&rig.real(&result_line.to_string())).unwrap();
    facts.extend(parser.line(&result_line).facts);
    rig.shared
        .with(|j| j.driven_facts(session, rig.t0 + 3000, &facts))
        .unwrap();
    let episode = rig.count(&format!(
        "SELECT id FROM episodes WHERE session={session} ORDER BY id LIMIT 1"
    ));
    let preview = rig.call(
        "revert.preview",
        json!({ "workspace": rig.ws, "target": { "kind": "episode", "episode": episode } }),
    );
    let file = &preview["files"][0];
    assert_eq!(file["path"], "src/money.js");
    assert_eq!(file["action"], "restore", "{file}");
    assert_eq!(file["result"]["text"], OLD);
}
