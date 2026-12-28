//! A file that was there before an edit and whose content LEMON never had (docs/extension.md sections
//! 3.1, 13.1 and 13.5): it is `modified` and never `added`, no diff shows it whole as new, and no
//! revert deletes it. Each channel that stores an edit is asked for both: such a file, and one the
//! edit really made, which stays `added` and goes with its revert. Synthetic data only.
use super::attrib::{CALL, NEW, OLD, Rig, SESSION, captured};
use lemonade_host::{
    journal::{call_method_from, trim_payload},
    session::{DrivenSession, claude, codex},
    standin::iso,
    transcript::{Options, Transcripts, claude_slug},
};
use serde_json::{Value, json};
use std::{
    fs,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub(super) const FILE: &str = "src/money.js";
const NO_VERSION: &str = "changes.revertable.noVersion";

/// What was there before the turn. A file is as old as the test, so the turn begins later.
fn older(mut rig: Rig) -> Rig {
    rig.t0 += 120_000;
    rig
}

/// The turn is over: LEMON cannot pause any of these agents, and a revert under a running one waits
/// for that.
pub(super) fn turn_over(rig: &Rig) {
    rig.shared
        .with(|j| {
            j.db_for_tests()
                .execute("UPDATE sessions SET state='idle' WHERE state='running'", [])
                .unwrap();
            Ok(())
        })
        .unwrap();
}

/// The episode of the newest edit, and the edit.
pub(super) fn newest(rig: &Rig) -> (i64, i64) {
    let one = |column: &str| {
        rig.count(&format!(
            "SELECT {column} FROM events WHERE kind='edit' ORDER BY id DESC LIMIT 1"
        ))
    };
    (one("episode"), one("id"))
}

pub(super) fn view(rig: &Rig, episode: i64, path: &str) -> Value {
    rig.call(
        "changes.file",
        json!({ "workspace": rig.ws, "scope": { "episode": episode }, "path": path }),
    )
}

pub(super) fn preview(rig: &Rig, target: Value) -> Value {
    rig.call(
        "revert.preview",
        json!({ "workspace": rig.ws, "target": target }),
    )
}

/// The edit made the file: it is `added`, and its revert deletes it.
pub(super) fn is_new(rig: &Rig) {
    turn_over(rig);
    let (episode, event) = newest(rig);
    let file = view(rig, episode, FILE);
    assert_eq!(file["status"], "added", "{file:#}");
    assert_eq!(file["baseText"], "", "{file:#}");
    assert_eq!(file["revertable"], true, "{file:#}");
    let plan = preview(rig, json!({ "kind": "edit", "event": event }));
    assert_eq!(plan["files"][0]["action"], "delete", "{plan:#}");
    rig.apply(&plan);
    assert_eq!(rig.read(FILE), None);
}

/// Nobody can say what the file was: it stays, whatever is reverted, and every view says so.
pub(super) fn is_unrecorded(rig: &Rig) {
    let (episode, event) = newest(rig);
    let file = view(rig, episode, FILE);
    assert_eq!(file["status"], "modified", "{file:#}");
    assert_eq!(file["base"], Value::Null, "{file:#}");
    assert_eq!(file["baseText"], Value::Null, "{file:#}");
    assert_eq!(file["revertable"]["code"], NO_VERSION, "{file:#}");
    for edit in file["edits"].as_array().unwrap() {
        assert_eq!(edit["diff"], Value::Null, "{edit:#}");
        assert_eq!(edit["revertable"]["code"], NO_VERSION, "{edit:#}");
    }
    for target in [
        json!({ "kind": "edit", "event": event }),
        json!({ "kind": "episode", "episode": episode }),
    ] {
        let plan = preview(rig, target);
        assert_eq!(plan["ok"], false, "{plan:#}");
        assert_eq!(plan["files"][0]["action"], "refused", "{plan:#}");
        assert_eq!(plan["refusal"]["code"], "revert.refused.noVersion");
        assert_eq!(plan["ways"], json!([]), "nothing brings it back");
    }
    let version = json!({ "workspace": rig.ws, "id": file["head"] });
    let stored = call_method_from(&rig.shared, "journal.version", &version, rig.t0, false).unwrap();
    assert_eq!(stored["previous"], Value::Null);
    assert_eq!(stored["unrecorded"], true, "{stored:#}");
    assert!(rig.read(FILE).is_some());
}

/// A `PostToolUse` of a Claude Code edit tool with its answer.
fn claude_post(rig: &Rig, tool: &str, answer: Value) {
    rig.hook(
        "post",
        rig.t0 + 3000,
        json!({
            "hook_event_name": "PostToolUse", "tool_name": tool, "tool_use_id": CALL,
            "tool_input": { "file_path": "/work/src/money.js" }, "tool_response": answer,
        }),
        json!([captured("/work/src/money.js", Some(NEW))]),
    );
}

#[test]
fn a_claude_code_hook_that_could_not_read_the_file() {
    let rig = Rig::new(&[]);
    rig.put(FILE, OLD);
    rig.start();
    rig.hook(
        "pre",
        rig.t0 + 2000,
        json!({
            "hook_event_name": "PreToolUse", "tool_name": "Write", "tool_use_id": CALL,
            "tool_input": { "file_path": "/work/src/money.js", "content": "dropped" },
        }),
        json!([{ "path": "/work/src/money.js", "text": null, "hash": null, "size": 12 }]),
    );
    rig.put(FILE, NEW);
    rig.post("create", NEW);
    is_unrecorded(&rig);
}

#[test]
fn a_claude_code_post_hook_alone() {
    // The file was made in the turn and nothing says that it was there.
    let rig = Rig::new(&[]);
    rig.start();
    rig.put(FILE, NEW);
    rig.post("create", NEW);
    is_new(&rig);
    // It is older than the turn, whatever the answer calls it.
    let rig = older(Rig::new(&[]));
    rig.put(FILE, NEW);
    rig.start();
    rig.post("create", NEW);
    is_unrecorded(&rig);
    // A tool that replaces a file by another has the time of the new one: its answer says more.
    for (tool, answer) in [
        ("Write", json!({ "type": "update" })),
        ("Write", json!({ "type": "create", "originalFile": OLD })),
        ("Edit", json!({ "oldString": "a", "newString": "b" })),
        ("MultiEdit", json!({})),
        ("NotebookEdit", json!({})),
    ] {
        let rig = Rig::new(&[]);
        rig.start();
        rig.put(FILE, NEW);
        claude_post(&rig, tool, answer);
        is_unrecorded(&rig);
    }
    // An `Edit` of nothing makes the file.
    let rig = Rig::new(&[]);
    rig.start();
    rig.put(FILE, NEW);
    claude_post(&rig, "Edit", json!({ "oldString": "", "newString": NEW }));
    is_new(&rig);
}

/// One hook document of another agent; the payload names its session itself.
fn other_hook(rig: &Rig, source: &str, phase: &str, at: i64, mut payload: Value, files: Value) {
    trim_payload(&mut payload);
    let doc = json!({
        "v": 1, "source": source, "phase": phase, "at": rig.t0 + at, "cwd": "/work", "pid": 1,
        "payload": payload, "files": files,
    });
    let doc = serde_json::from_str(&rig.real(&doc.to_string())).unwrap();
    rig.shared
        .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
        .unwrap();
}

/// An `apply_patch` of Codex reported by its post hook, and by its pre hook when `before` is what
/// that one captured.
fn codex_patch(rig: &Rig, patch: &str, before: Option<Option<&str>>) {
    let hook = |name: &str, extra: Value| {
        let mut payload = json!({ "session_id": "cx-1", "cwd": "/work", "hook_event_name": name });
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        payload
    };
    let patch = json!({
        "tool_name": "apply_patch", "tool_use_id": CALL, "tool_input": { "command": patch },
    });
    let prompt = hook("UserPromptSubmit", json!({ "prompt": "Round the money" }));
    other_hook(rig, "codex", "post", 500, prompt, json!([]));
    if let Some(before) = before {
        let files = json!([captured("/work/src/money.js", before)]);
        other_hook(
            rig,
            "codex",
            "pre",
            2000,
            hook("PreToolUse", patch.clone()),
            files,
        );
    }
    rig.put(FILE, NEW);
    let files = json!([captured("/work/src/money.js", Some(NEW))]);
    other_hook(
        rig,
        "codex",
        "post",
        3000,
        hook("PostToolUse", patch),
        files,
    );
}

#[test]
fn a_codex_patch() {
    let add = "*** Begin Patch\n*** Add File: src/money.js\n+x\n*** End Patch";
    let update = "*** Begin Patch\n*** Update File: src/money.js\n@@\n+x\n*** End Patch";
    for before in [Some(None), None] {
        let rig = Rig::new(&[]);
        codex_patch(&rig, add, before);
        is_new(&rig);
    }
    let rig = Rig::new(&[]);
    codex_patch(&rig, update, None);
    is_unrecorded(&rig);
    // A patch that updates another file says nothing of this one.
    let rig = Rig::new(&[]);
    let both = "*** Begin Patch\n*** Update File: src/other.js\n@@\n+x\n*** Add File: src/money.js\n+x\n*** End Patch";
    codex_patch(&rig, both, None);
    is_new(&rig);
}

/// An edit of Cursor as its hooks report it: `afterFileEdit`, and `preToolUse` before it when
/// `before` is what that one captured.
fn cursor_edit(rig: &Rig, replaced: &str, before: Option<Option<&str>>) {
    let hook = |name: &str, extra: Value| {
        let mut payload = json!({
            "conversation_id": "cu-1", "session_id": "cu-1", "generation_id": "g-1",
            "cursor_version": "2026.12.15", "workspace_roots": ["/work"], "hook_event_name": name,
        });
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        payload
    };
    let prompt = hook("beforeSubmitPrompt", json!({ "prompt": "Round the money" }));
    other_hook(rig, "cursor", "post", 500, prompt, json!([]));
    if let Some(before) = before {
        let pre = hook(
            "preToolUse",
            json!({ "tool_name": "Write", "tool_use_id": CALL,
                    "tool_input": { "file_path": "/work/src/money.js" } }),
        );
        let files = json!([captured("/work/src/money.js", before)]);
        other_hook(rig, "cursor", "pre", 2000, pre, files);
    }
    rig.put(FILE, NEW);
    let after = hook(
        "afterFileEdit",
        json!({ "file_path": "/work/src/money.js",
                "edits": [{ "old_string": replaced, "new_string": NEW }] }),
    );
    let files = json!([captured("/work/src/money.js", Some(NEW))]);
    other_hook(rig, "cursor", "post", 3000, after, files);
}

#[test]
fn a_cursor_edit() {
    for before in [Some(None), None] {
        let rig = Rig::new(&[]);
        cursor_edit(&rig, "", before);
        is_new(&rig);
    }
    // The post hook alone, of an edit that replaced a text and of one in an older file.
    let rig = Rig::new(&[]);
    cursor_edit(&rig, "a - b", None);
    is_unrecorded(&rig);
    let rig = older(Rig::new(&[]));
    rig.put(FILE, OLD);
    cursor_edit(&rig, "", None);
    is_unrecorded(&rig);
}

fn driven(rig: &Rig, actor: &'static str) -> i64 {
    rig.shared
        .with(|j| {
            let session = j.driven_create(&DrivenSession {
                cwd: &rig.repo,
                actor,
                agent_session: Some(SESSION),
                title: String::new(),
                model: None,
                process: Value::Null,
                run: None,
                at: rig.t0,
            })?;
            j.driven_prompt(session, "Go", "Go", "lemon", rig.t0 + 500)?;
            Ok(session)
        })
        .unwrap()
}

#[test]
fn a_driven_claude_code() {
    let turn = |rig: &Rig, tool: &str, input: Value, result: Value| {
        let session = driven(rig, "claude-code");
        let call = json!({"type":"assistant","session_id":SESSION,"message":{"id":"msg_01",
            "model":"claude-opus-5-6","role":"assistant","content":[
              {"type":"tool_use","id":CALL,"name":tool,"input":input}]}});
        let answer = json!({"type":"user","session_id":SESSION,"message":{"role":"user","content":[
              {"type":"tool_result","tool_use_id":CALL,"content":"Done"}]},"tool_use_result":result});
        let mut parser = claude::Parser::new();
        let mut facts = Vec::new();
        rig.put(FILE, NEW);
        for line in [call, answer] {
            let line = serde_json::from_str(&rig.real(&line.to_string())).unwrap();
            facts.extend(parser.line(&line).facts);
        }
        rig.shared
            .with(|j| j.driven_facts(session, rig.t0 + 3000, &facts))
            .unwrap();
    };
    let path = "/work/src/money.js";
    let write = json!({ "file_path": path, "content": NEW });
    let rig = Rig::new(&[]);
    let result = json!({"type":"create","filePath":path,"originalFile":null});
    turn(&rig, "Write", write.clone(), result);
    is_new(&rig);
    // An update whose original text the answer does not hold.
    let rig = Rig::new(&[]);
    let result = json!({"type":"update","filePath":path,"originalFile":null});
    turn(&rig, "Write", write, result);
    is_unrecorded(&rig);
    let rig = Rig::new(&[]);
    let input = json!({ "file_path": path, "old_string": "a", "new_string": "b" });
    turn(&rig, "Edit", input, json!({ "filePath": path }));
    is_unrecorded(&rig);
}

#[test]
fn a_driven_codex() {
    for (kind, made) in [("add", true), ("update", false)] {
        let rig = Rig::new(&[]);
        let session = driven(&rig, "codex");
        rig.put(FILE, NEW);
        let item = json!({"method":"item/completed","params":{"threadId":SESSION,"turnId":"t-1",
            "item":{"type":"fileChange","id":CALL,"status":"completed","changes":[
              {"path":"/work/src/money.js","kind":{"type":kind,"move_path":null},"diff":"x"}]}}});
        let item = serde_json::from_str(&rig.real(&item.to_string())).unwrap();
        let facts = codex::Parser::new().message(&item).facts;
        assert!(!facts.is_empty());
        rig.shared
            .with(|j| j.driven_facts(session, rig.t0 + 3000, &facts))
            .unwrap();
        if made {
            is_new(&rig);
        } else {
            is_unrecorded(&rig);
        }
    }
}

/// The transcript of another agent that names the file, read by one pass.
fn other_transcript(rig: &Rig, file: &str, lines: &[Value]) {
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    let path = rig.env.home.join(rig.real(file));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, rig.real(&text)).unwrap();
    // A Cursor transcript has no times: the file's is the one of its lines.
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_millis(rig.t0 as u64 + 60_000))
        .unwrap();
    let options = Options {
        probe_billing: false,
        attach: false,
    };
    Transcripts::with_env(&rig.root, options, rig.env.clone()).pass(&rig.shared, true);
}

#[test]
fn a_codex_transcript_alone() {
    let thread = "01a28553-0000-7000-8000-0000000048ed";
    let told = |rig: &Rig, change: Value| {
        let start = json!({ "session_id": thread, "hook_event_name": "SessionStart",
            "source": "startup", "cwd": "/work" });
        other_hook(rig, "codex", "post", 0, start, json!([]));
        let item = |at: i64, item: Value| {
            json!({ "timestamp": iso(rig.t0 + at), "type": "event_msg", "payload": {
                "type": "item_completed", "thread_id": thread, "turn_id": "turn-1",
                "completed_at_ms": rig.t0 + at, "item": item } })
        };
        let lines = [
            json!({ "timestamp": iso(rig.t0), "type": "session_meta", "payload": {
                "id": thread, "cwd": "/work", "cli_version": "0.177.4" } }),
            item(
                500,
                json!({ "type": "UserMessage", "id": "item-1",
                "content": [{ "type": "text", "text": "Go", "text_elements": [] }] }),
            ),
            item(
                2000,
                json!({ "type": "FileChange", "id": "item-2", "status": "completed",
                "changes": { "/work/src/money.js": change } }),
            ),
        ];
        let file = format!(".codex/sessions/2026/12/22/rollout-2026-12-22T09-00-00-{thread}.jsonl");
        other_transcript(rig, &file, &lines);
    };
    let add = json!({ "type": "add", "content": NEW });
    let rig = Rig::new(&[]);
    rig.put(FILE, NEW);
    told(&rig, add.clone());
    is_new(&rig);
    // `Add File` also writes over a file that is there.
    let rig = older(Rig::new(&[]));
    rig.put(FILE, NEW);
    told(&rig, add);
    is_unrecorded(&rig);
    // An update holds no text of the file at all.
    let rig = Rig::new(&[]);
    rig.put(FILE, NEW);
    let diff = "@@ -1,2 +1,3 @@\n a\n+x\n b\n";
    told(
        &rig,
        json!({ "type": "update", "unified_diff": diff, "move_path": null }),
    );
    let file = view(&rig, newest(&rig).0, FILE);
    assert_eq!(file["status"], "modified", "{file:#}");
    assert_eq!(file["revertable"]["code"], NO_VERSION, "{file:#}");
}

#[test]
fn a_cursor_transcript_alone() {
    let told = |rig: &Rig| {
        let chat = "00000000-0000-4000-8000-000000000001";
        let start = json!({ "conversation_id": chat, "session_id": chat, "cwd": "/work",
            "cursor_version": "2026.12.15", "workspace_roots": ["/work"],
            "hook_event_name": "sessionStart" });
        other_hook(rig, "cursor", "post", 0, start, json!([]));
        let slug = claude_slug(&rig.repo.to_string_lossy());
        let slug = slug.trim_start_matches('-');
        let file = format!(".cursor/projects/{slug}/agent-transcripts/{chat}/{chat}.jsonl");
        let input = json!({ "path": "/work/src/money.js", "contents": NEW });
        let lines = [
            json!({ "role": "user", "message": { "content": [
                { "type": "text", "text": "<user_query>\nGo\n</user_query>" }] } }),
            json!({ "role": "assistant", "message": { "content": [
                { "type": "tool_use", "name": "Write", "input": input }] } }),
        ];
        other_transcript(rig, &file, &lines);
    };
    let rig = Rig::new(&[]);
    rig.put(FILE, NEW);
    told(&rig);
    is_new(&rig);
    let rig = older(Rig::new(&[]));
    rig.put(FILE, NEW);
    told(&rig);
    is_unrecorded(&rig);
}

#[test]
fn a_claude_code_transcript_alone() {
    // Its answer says that it made the file; the file on disk is older than the turn.
    let rig = older(Rig::new(&[]));
    rig.put(FILE, NEW);
    rig.start();
    rig.transcript("create", None, NEW);
    is_unrecorded(&rig);
    // Read long after the edit, when a checkout has written the file again.
    let mut rig = Rig::new(&[]);
    rig.t0 -= 3_600_000;
    rig.start();
    rig.put(FILE, NEW);
    rig.transcript("create", None, NEW);
    is_new(&rig);
    let mut rig = Rig::new(&[]);
    rig.t0 -= 3_600_000;
    rig.start();
    rig.put(FILE, NEW);
    rig.transcript("", None, NEW);
    is_unrecorded(&rig);
    let rig = Rig::new(&[]);
    rig.start();
    rig.put(FILE, NEW);
    rig.transcript("create", None, NEW);
    is_new(&rig);
    let rig = Rig::new(&[]);
    rig.start();
    rig.put(FILE, NEW);
    rig.transcript("update", None, NEW);
    is_unrecorded(&rig);
}

/// A command of the agent that left `text` in the file, and the scan that finds it.
fn command(rig: &Rig, call: &str, at: i64, text: &str) {
    rig.put(FILE, text);
    rig.hook(
        "post",
        at,
        json!({
            "hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_use_id": call,
            "tool_input": { "command": "node build.mjs" },
            "tool_response": { "stdout": "", "stderr": "", "interrupted": false },
        }),
        json!([]),
    );
    rig.shared
        .with(|j| {
            j.scan_pending_now(at + 1500);
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_file_a_command_wrote() {
    // The scan compares the times of files with those of the turn: it runs now, as in the host. A
    // file the command made is a matter of `look.rs`: here no look ran before it.
    let now = |rig: &mut Rig| rig.t0 = lemonade_host::transcript::now_ms() - 3000;
    let mut rig = Rig::new(&[]);
    now(&mut rig);
    rig.start();
    command(&rig, "toolu_c1", rig.t0 + 1500, NEW);
    is_unrecorded(&rig);
    // The file is older than the turn: nobody saw it before the command.
    let mut rig = Rig::new(&[]);
    rig.put(FILE, OLD);
    std::thread::sleep(Duration::from_secs(5));
    now(&mut rig);
    rig.start();
    command(&rig, "toolu_c1", rig.t0 + 1500, NEW);
    is_unrecorded(&rig);
}

#[test]
fn a_save_of_the_person() {
    let save = |rig: &Rig, text: &str| {
        let root = rig.repo.to_str().unwrap().to_owned();
        rig.shared
            .with(|j| j.record_vscode(&root, FILE, text, rig.t0))
            .unwrap();
    };
    let rig = Rig::new(&[]);
    rig.put(FILE, NEW);
    save(&rig, NEW);
    is_new(&rig);
    // An editor writes into the file that is there: it is older than its newest write.
    let rig = Rig::new(&[]);
    rig.put(FILE, NEW);
    let handle = fs::File::options()
        .write(true)
        .open(rig.repo.join(FILE))
        .unwrap();
    handle
        .set_modified(SystemTime::now() + Duration::from_secs(60))
        .unwrap();
    save(&rig, NEW);
    is_unrecorded(&rig);
}

#[test]
fn an_edit_another_tool_reports() {
    let report = |rig: &Rig| {
        let events = json!([
            { "kind": "prompt", "summary": "Go", "at": rig.t0 },
            { "kind": "edit", "summary": "Edited", "files": [FILE], "at": rig.t0 + 1000 },
        ]);
        let params = json!({
            "workspace": rig.repo, "tool": "my-agent", "session": "o-1", "events": events,
            "change": "c-1",
        });
        call_method_from(&rig.shared, "journal.ingest", &params, rig.t0 + 2000, false).unwrap();
    };
    let rig = Rig::new(&[]);
    rig.put(FILE, NEW);
    report(&rig);
    is_new(&rig);
    let rig = older(Rig::new(&[]));
    rig.put(FILE, NEW);
    report(&rig);
    is_unrecorded(&rig);
    // Git has the file: the edit is a change of the committed text.
    let rig = Rig::new(&[(FILE, OLD)]);
    rig.put(FILE, NEW);
    report(&rig);
    let file = view(&rig, newest(&rig).0, FILE);
    assert_eq!(file["status"], "modified", "{file:#}");
    assert_eq!(file["baseText"], OLD);
    assert_eq!((&file["added"], &file["removed"]), (&json!(1), &json!(0)));
}

#[test]
fn a_journal_of_an_older_lemon() {
    // No version before the edit and no word of it, as such a journal has it.
    let rig = Rig::new(&[]);
    rig.start();
    rig.put(FILE, NEW);
    rig.pre(None);
    rig.post("create", NEW);
    let old = |sql: &str| {
        rig.shared
            .with(|j| Ok(j.db_for_tests().execute(sql, []).unwrap()))
            .unwrap()
    };
    old("UPDATE events SET detail=json_remove(detail, '$.created') WHERE kind='edit'");
    old("UPDATE versions SET missing=NULL");
    // The empty baseline does not say whether there was no file or nobody knew one.
    is_unrecorded(&rig);
    old("DELETE FROM versions WHERE origin='baseline'");
    is_unrecorded(&rig);
    // The apply of a Run stores what it finds: without a version before it, it made the file.
    old("UPDATE events SET detail=json_set(detail, '$.run', 'cr-1') WHERE kind='edit'");
    is_new(&rig);
}

#[test]
fn a_revert_of_several_files_goes_on_without_it() {
    let rig = Rig::new(&[("src/kept.js", OLD)]);
    rig.start();
    rig.put(FILE, NEW);
    claude_post(&rig, "Write", json!({ "type": "update" }));
    let edit = |call: &str, at: i64, path: &str, before: Option<&str>| {
        let full = format!("/work/{path}");
        let input = json!({ "file_path": full, "content": "dropped" });
        for (phase, name, text) in [
            ("pre", "PreToolUse", before),
            ("post", "PostToolUse", Some(NEW)),
        ] {
            if phase == "post" {
                rig.put(path, NEW);
            }
            rig.hook(
                phase,
                rig.t0 + at,
                json!({ "hook_event_name": name, "tool_name": "Write", "tool_use_id": call,
                        "tool_input": input, "tool_response": {} }),
                json!([captured(&full, text)]),
            );
        }
    };
    edit("toolu_02", 4000, "src/kept.js", Some(OLD));
    edit("toolu_03", 5000, "src/new.js", None);
    let (episode, _) = newest(&rig);
    let session = rig.count("SELECT id FROM sessions ORDER BY id DESC LIMIT 1");
    turn_over(&rig);
    for target in [
        json!({ "kind": "session", "session": session }),
        json!({ "kind": "files", "episode": episode, "paths": [FILE, "src/kept.js", "src/new.js"] }),
        json!({ "kind": "episode", "episode": episode }),
    ] {
        let plan = preview(&rig, target);
        assert_eq!(plan["ok"], true, "{plan:#}");
        let files: Vec<(&str, &str)> = plan["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| (f["path"].as_str().unwrap(), f["action"].as_str().unwrap()))
            .collect();
        assert_eq!(
            files,
            [("src/kept.js", "restore"), ("src/new.js", "delete")]
        );
        let note = &plan["also"][0];
        assert_eq!(note["kind"], "note");
        assert_eq!(note["text"]["code"], "revert.also.unrecorded");
        assert_eq!(note["text"]["args"]["paths"], FILE);
        assert_eq!(
            note["text"]["text"],
            "src/money.js stays as it is: LEMON did not record its content before the change."
        );
        let others = plan["also"].as_array().unwrap();
        assert!(
            others
                .iter()
                .all(|a| !a["text"]["code"].as_str().unwrap().contains("rest")),
            "the change did edit it: {plan:#}"
        );
        if plan["target"]["kind"] == "episode" {
            rig.apply(&plan);
        }
    }
    assert_eq!(rig.read("src/kept.js").as_deref(), Some(OLD));
    assert_eq!(rig.read("src/new.js"), None);
    assert_eq!(rig.read(FILE).as_deref(), Some(NEW));
    // What is left has nothing to give back: refused, and no way forward promises otherwise.
    let plan = preview(&rig, json!({ "kind": "session", "session": session }));
    assert_eq!(plan["ok"], false, "{plan:#}");
    assert_eq!(plan["refusal"]["code"], "revert.refused.noVersion");
    assert_eq!(plan["ways"], json!([]));
}

#[test]
fn several_of_them_are_refused_in_one_sentence() {
    let rig = Rig::new(&[]);
    rig.start();
    for (n, name) in ["src/a.js", "src/b.js"].into_iter().enumerate() {
        let full = format!("/work/{name}");
        rig.put(name, NEW);
        rig.hook(
            "post",
            rig.t0 + 3000,
            json!({ "hook_event_name": "PostToolUse", "tool_name": "Write",
                    "tool_use_id": format!("toolu_{n}"), "tool_input": { "file_path": full },
                    "tool_response": { "type": "update" } }),
            json!([captured(&full, Some(NEW))]),
        );
    }
    let (episode, _) = newest(&rig);
    let plan = preview(&rig, json!({ "kind": "episode", "episode": episode }));
    assert_eq!(plan["refusal"]["code"], "revert.refused.noVersions");
    assert_eq!(plan["refusal"]["args"], json!({ "count": 2 }));
    assert_eq!(plan["ways"], json!([]));
}
