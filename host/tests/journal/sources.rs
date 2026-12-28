//! Codex (docs/extension.md section 5.5) and Cursor (section 5.6) in the journal: synthetic
//! payloads for every row of the two tables, on the same model as Claude Code.
use super::support::*;
use lemonade_host::journal::{Journal, JournalEvent, SpoolDoc, SpoolFile};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

// The tests of sections 5.8 and 5.9 live in their own files, registered here.
#[path = "codex_exit.rs"]
mod codex_exit;
#[path = "commands.rs"]
mod commands;
#[path = "connect.rs"]
mod connect;
#[path = "notes.rs"]
mod notes;

fn source_doc(
    source: &str,
    phase: &str,
    at: i64,
    cwd: &Path,
    payload: Value,
    files: Vec<SpoolFile>,
) -> SpoolDoc {
    let mut d = doc(phase, at, cwd, payload, files);
    d.source = source.to_owned();
    d
}

fn kinds(events: &[JournalEvent]) -> Vec<&str> {
    events.iter().map(|e| e.kind.as_str()).collect()
}

// --- Codex ----------------------------------------------------------------------------------

struct Codex {
    cwd: PathBuf,
    session: &'static str,
}

impl Codex {
    fn payload(&self, name: &str, extra: Value) -> Value {
        let mut p = json!({
            "session_id": self.session, "turn_id": "turn-1", "hook_event_name": name,
            "cwd": self.cwd, "model": "gpt-test-1", "transcript_path": null,
        });
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        p
    }

    fn send(&self, j: &mut Journal, at: i64, phase: &str, name: &str, extra: Value) -> usize {
        self.send_files(j, at, phase, name, extra, vec![])
    }

    fn send_files(
        &self,
        j: &mut Journal,
        at: i64,
        phase: &str,
        name: &str,
        extra: Value,
        files: Vec<SpoolFile>,
    ) -> usize {
        let d = source_doc(
            "codex",
            phase,
            at,
            &self.cwd,
            self.payload(name, extra),
            files,
        );
        j.ingest_document(&d, None).unwrap()
    }

    /// The two hooks of one `apply_patch`: `before` and `after` give each file's text.
    fn patch(
        &self,
        j: &mut Journal,
        at: i64,
        patch: &str,
        files: &[(&Path, Option<&str>, Option<&str>)],
    ) -> usize {
        let input = json!({ "command": patch });
        let pre: Vec<SpoolFile> = files.iter().map(|(p, b, _)| file(p, *b)).collect();
        let n = self.send_files(
            j,
            at,
            "pre",
            "PreToolUse",
            json!({"tool_name":"apply_patch","tool_input":input}),
            pre,
        );
        assert_eq!(n, 0, "a baseline is not an event");
        let post: Vec<SpoolFile> = files.iter().map(|(p, _, a)| file(p, *a)).collect();
        self.send_files(
            j,
            at + 1,
            "post",
            "PostToolUse",
            json!({"tool_name":"apply_patch","tool_input":input,"tool_response":"Success. Updated the following files"}),
            post,
        )
    }
}

#[test]
fn a_codex_session_has_every_row_of_the_table() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cx = Codex {
        cwd: rig.main.clone(),
        session: "019d1234-aaaa-bbbb-cccc-0123456789ab",
    };
    let a = rig.main.join("src/a.txt");
    let b = rig.main.join("src/b.txt");
    let moved = rig.main.join("src/moved.txt");
    let c = rig.main.join("src/c.txt");
    let j = &mut rig.journal;

    // SessionStart: episode opened, model, `source` as the reason.
    assert_eq!(
        cx.send(j, T0, "post", "SessionStart", json!({"source":"startup"})),
        1
    );
    // UserPromptSubmit: first prompt sets the title; turn_id is ignored.
    assert_eq!(
        cx.send(
            j,
            T0 + 10,
            "post",
            "UserPromptSubmit",
            json!({"prompt":"Add a retry helper\nand test it"})
        ),
        1
    );
    // apply_patch adding a file.
    let add = "*** Begin Patch\n*** Add File: src/a.txt\n+one\n+two\n+three\n*** End Patch\n";
    assert_eq!(
        cx.patch(j, T0 + 20, add, &[(&a, None, Some("one\ntwo\nthree\n"))]),
        1
    );
    // apply_patch updating a file that has no stored version yet: the baseline comes first.
    let update = "*** Begin Patch\n*** Update File: src/b.txt\n@@\n-old\n+new\n*** End Patch\n";
    assert_eq!(
        cx.patch(
            j,
            T0 + 30,
            update,
            &[(&b, Some("keep\nold\n"), Some("keep\nnew\n"))]
        ),
        1
    );
    // Updating and moving, and deleting, in one patch: every path is an edit.
    let move_delete = "*** Begin Patch\n*** Update File: src/a.txt\n*** Move to: src/moved.txt\n@@\n-two\n+TWO\n*** Add File: src/c.txt\n+ccc\n*** Delete File: src/b.txt\n*** End Patch\n";
    assert_eq!(
        cx.patch(
            j,
            T0 + 40,
            move_delete,
            &[
                (&a, Some("one\ntwo\nthree\n"), None),
                (&moved, None, Some("one\nTWO\nthree\n")),
                (&c, None, Some("ccc\n")),
                (&b, Some("keep\nnew\n"), None),
            ]
        ),
        4
    );
    // Bash: a failure through PostToolUse (Codex runs it for failed commands too), then a check
    // that passes, then a command whose response is a string.
    assert_eq!(
        cx.send(
            j,
            T0 + 50,
            "post",
            "PostToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":"cargo test --locked"},
                   "tool_response":{"exit_code":101,"output":"thread 'main' panicked"}}),
        ),
        1
    );
    cx.send(
        j,
        T0 + 51,
        "post",
        "PostToolUse",
        json!({"tool_name":"Bash","tool_input":{"command":"cargo test --locked"},
               "tool_response":{"metadata":{"exit_code":0},"stdout":"ok","stderr":"warn"}, "duration_ms": 700}),
    );
    cx.send(
        j,
        T0 + 52,
        "post",
        "PostToolUse",
        json!({"tool_name":"Bash","tool_input":{"command":"ls"},"tool_response":"Exit code: 0\nWall time: 0.1 seconds\nOutput:\nfiles"}),
    );
    // Any other tool is a tool event.
    cx.send(
        j,
        T0 + 60,
        "post",
        "PostToolUse",
        json!({"tool_name":"mcp__docs__search","tool_input":{"q":"retry"},"tool_response":{}}),
    );
    // Stop: the message, episode idle. SessionEnd: ended.
    assert_eq!(
        cx.send(
            j,
            T0 + 70,
            "post",
            "Stop",
            json!({"last_assistant_message":"Added the helper and its test.","stop_hook_active":false})
        ),
        1
    );
    assert_eq!(
        j.sessions(&ws.id, 5, None, None, T0 + 71).unwrap()[0].state,
        "idle"
    );
    cx.send(j, T0 + 80, "post", "SessionEnd", json!({"reason":"exit"}));

    let all = j.since(&ws.id, 0, 1000, T0 + 100).unwrap();
    assert_eq!(all.sessions.len(), 1);
    assert_eq!(all.episodes.len(), 1);
    let ep = &all.sessions[0];
    assert_eq!(
        (ep.actor.as_str(), ep.agent_session.as_deref()),
        ("codex", Some(cx.session))
    );
    assert_eq!(ep.title, "Add a retry helper");
    assert_eq!(ep.model.as_deref(), Some("gpt-test-1"));
    assert_eq!(ep.state, "ended");
    assert_eq!(ep.ended, Some(T0 + 80));
    assert_eq!(ep.branch.as_deref(), Some("main"));
    assert_eq!(
        (
            ep.counts.prompts,
            ep.counts.edits,
            ep.counts.commands,
            ep.counts.failures
        ),
        (1, 6, 3, 1)
    );
    assert_eq!(ep.verification.state, "passed");
    assert_eq!(ep.verification.checks.len(), 1);
    assert_eq!(
        kinds(&all.events),
        [
            "session", "prompt", "edit", "edit", "edit", "edit", "edit", "edit", "command",
            "command", "command", "tool", "message", "session"
        ]
    );
    assert!(all.events.iter().all(|e| e.actor == "codex"));
    assert_eq!(all.events[0].detail["reason"], "startup");
    assert_eq!(all.events[1].summary, "Prompt: Add a retry helper");

    // The edits: an added file, an updated one, then a patch that moves, adds and deletes.
    let edits: Vec<&JournalEvent> = all.events.iter().filter(|e| e.kind == "edit").collect();
    let shape: Vec<(&str, i64, i64)> = edits
        .iter()
        .map(|e| {
            (
                e.detail["path"].as_str().unwrap(),
                e.detail["added"].as_i64().unwrap(),
                e.detail["removed"].as_i64().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        shape,
        [
            ("src/a.txt", 3, 0),
            ("src/b.txt", 1, 1),
            ("src/a.txt", 0, 3),
            ("src/moved.txt", 3, 0),
            ("src/c.txt", 1, 0),
            ("src/b.txt", 0, 2),
        ]
    );
    assert_eq!(edits[2].summary, "Deleted src/a.txt (-3)");
    assert_eq!(edits[0].files, ["src/a.txt"]);
    // Exact versions: the second update's version holds the text after it, and its baseline
    // (the text before) is the previous version.
    let updated = j
        .version(&ws.id, edits[1].detail["version"].as_i64().unwrap())
        .unwrap();
    assert_eq!(updated.text.as_deref(), Some("keep\nnew\n"));
    assert_eq!(updated.previous.as_deref(), Some("keep\nold\n"));
    // A deleted file is the empty text as its next version.
    let gone = j
        .version(&ws.id, edits[2].detail["version"].as_i64().unwrap())
        .unwrap();
    assert_eq!(gone.text.as_deref(), Some(""));
    assert_eq!(gone.previous.as_deref(), Some("one\ntwo\nthree\n"));

    // Commands: a failure, a check that passed (stdout and stderr joined), a string response.
    let cmds: Vec<&JournalEvent> = all.events.iter().filter(|e| e.kind == "command").collect();
    assert_eq!(cmds[0].summary, "Ran cargo test --locked (exit 101)");
    assert_eq!(cmds[0].detail["exitCode"], 101);
    assert_eq!(cmds[0].detail["failed"], true);
    assert_eq!(cmds[0].detail["check"], true);
    assert_eq!(cmds[0].detail["output"], "thread 'main' panicked");
    assert_eq!(cmds[1].summary, "Ran cargo test --locked (passed)");
    assert_eq!(cmds[1].detail["exitCode"], 0);
    assert_eq!(cmds[1].detail["output"], "ok\nwarn");
    assert_eq!(cmds[1].detail["durationMs"], 700);
    assert_eq!(cmds[2].summary, "Ran ls");
    assert_eq!(cmds[2].detail["exitCode"], 0);
    assert_eq!(cmds[2].detail["failed"], false);
    assert!(
        cmds[2].detail["output"]
            .as_str()
            .unwrap()
            .ends_with("files")
    );
    let tool = all.events.iter().find(|e| e.kind == "tool").unwrap();
    assert_eq!(tool.detail["name"], "mcp__docs__search");
    assert_eq!(tool.detail["failed"], false);
    assert_eq!(
        all.events[12].detail["text"],
        "Added the helper and its test."
    );
    assert_eq!(all.events[13].detail["phase"], "end");
    assert_eq!(all.events[13].detail["reason"], "exit");

    // Blame names codex on its lines, also after a move; a deleted file has none.
    let moved_blame = j
        .blame(&ws.id, "", "src/moved.txt", "one\nTWO\nthree\n")
        .unwrap();
    assert_eq!(moved_blame.ranges.len(), 1);
    assert_eq!(
        (
            moved_blame.ranges[0].actor.as_str(),
            moved_blame.ranges[0].episode
        ),
        ("codex", ep.id)
    );
    let c_blame = j.blame(&ws.id, "", "src/c.txt", "ccc\n").unwrap();
    assert_eq!(c_blame.ranges[0].actor, "codex");
    let a_blame = j.blame(&ws.id, "", "src/a.txt", "").unwrap();
    assert!(a_blame.known && a_blame.ranges.is_empty());
    for e in &all.events {
        assert_eq!(e.detail["kind"], Value::String(e.kind.clone()));
        assert!(e.summary.chars().count() <= 140);
    }
}

#[test]
fn the_exit_status_of_a_codex_command_follows_the_contract() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cx = Codex {
        cwd: rig.main.clone(),
        session: "codex-exit-0001",
    };
    let j = &mut rig.journal;
    let responses = [
        json!({"exit_code": 2, "output": "bad"}),
        json!({"exitCode": 3, "stdout": "o", "stderr": "e"}),
        json!({"metadata": {"exit_code": 4}, "output": "m"}),
        json!("Exit code: 5\nOutput:\nboom"),
        json!("Exit code: 0\nfine"),
        json!("just text, no code"),
        json!({"output": "no code at all"}),
        json!({"exit_code": 0, "output": "fine"}),
    ];
    for (n, response) in responses.into_iter().enumerate() {
        cx.send(
            j,
            T0 + n as i64,
            "post",
            "PostToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":"run-it"},"tool_response":response}),
        );
    }
    let events = j.since(&ws.id, 0, 100, T0 + 20).unwrap().events;
    let got: Vec<(Value, Value)> = events
        .iter()
        .map(|e| (e.detail["exitCode"].clone(), e.detail["failed"].clone()))
        .collect();
    assert_eq!(
        got,
        [
            (json!(2), json!(true)),
            (json!(3), json!(true)),
            (json!(4), json!(true)),
            (json!(5), json!(true)),
            (json!(0), json!(false)),
            (Value::Null, json!(false)),
            (Value::Null, json!(false)),
            (json!(0), json!(false)),
        ]
    );
    assert_eq!(events[0].summary, "Ran run-it (exit 2)");
    assert_eq!(events[5].summary, "Ran run-it");
    assert_eq!(events[1].detail["output"], "o\ne");
    assert_eq!(events[5].detail["output"], "just text, no code");
    let ep = &j.sessions(&ws.id, 5, None, None, T0 + 20).unwrap()[0];
    assert_eq!((ep.counts.commands, ep.counts.failures), (8, 4));
}

#[test]
fn codex_other_hooks_and_pre_tool_use_of_other_tools_store_nothing() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cx = Codex {
        cwd: rig.main.clone(),
        session: "codex-none-0001",
    };
    let target = rig.main.join("src/x.txt");
    let j = &mut rig.journal;
    assert_eq!(
        cx.send_files(
            j,
            T0,
            "pre",
            "PreToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":"ls"}}),
            vec![file(&target, Some("x\n"))]
        ),
        0
    );
    assert_eq!(
        cx.send(j, T0 + 1, "post", "PermissionRequest", json!({})),
        0
    );
    assert_eq!(cx.send(j, T0 + 2, "post", "PostCompact", json!({})), 0);
    let mut nameless = cx.payload("Stop", json!({}));
    nameless["session_id"] = json!("");
    let d = source_doc("codex", "post", T0 + 3, &cx.cwd, nameless, vec![]);
    assert_eq!(j.ingest_document(&d, None).unwrap(), 0);
    assert!(
        j.sessions(&ws.id, 5, None, None, T0 + 5)
            .unwrap()
            .is_empty()
    );
    // A Bash baseline stored no version either.
    assert!(!j.blame(&ws.id, "", "src/x.txt", "x\n").unwrap().known);
    // Stop without a message is a `session` stop event and the episode is idle.
    assert_eq!(cx.send(j, T0 + 6, "post", "Stop", json!({})), 1);
    let events = j.since(&ws.id, 0, 10, T0 + 7).unwrap().events;
    assert_eq!(events[0].detail["phase"], "stop");
    assert_eq!(
        j.sessions(&ws.id, 5, None, None, T0 + 7).unwrap()[0].state,
        "idle"
    );
}

#[test]
fn a_codex_patch_of_a_file_outside_the_tree_keeps_its_absolute_path_and_gets_no_version() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cx = Codex {
        cwd: rig.main.clone(),
        session: "codex-out-0001",
    };
    let outside = rig.main.parent().unwrap().join("elsewhere.txt");
    let j = &mut rig.journal;
    let patch = "*** Begin Patch\n*** Add File: ../elsewhere.txt\n+x\n*** End Patch\n";
    assert_eq!(cx.patch(j, T0, patch, &[(&outside, None, Some("x\n"))]), 1);
    let event = j.since(&ws.id, 0, 10, T0 + 5).unwrap().events.remove(0);
    assert_eq!(event.kind, "tool");
    assert!(event.summary.contains(outside.to_str().unwrap()));
    assert_eq!(event.files, Vec::<String>::new());
}

// --- Cursor ---------------------------------------------------------------------------------

struct Cursor {
    cwd: PathBuf,
    conversation: &'static str,
}

impl Cursor {
    fn payload(&self, name: &str, extra: Value) -> Value {
        let mut p = json!({
            "conversation_id": self.conversation, "generation_id": "gen-1",
            "hook_event_name": name, "cursor_version": "2.0.0", "model": "cursor-test-1",
            "workspace_roots": [self.cwd], "user_email": null, "transcript_path": null,
        });
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        p
    }

    fn doc(&self, at: i64, name: &str, extra: Value, files: Vec<SpoolFile>) -> SpoolDoc {
        let phase = if name == "preToolUse" { "pre" } else { "post" };
        source_doc(
            "cursor",
            phase,
            at,
            &self.cwd,
            self.payload(name, extra),
            files,
        )
    }

    fn send(&self, j: &mut Journal, at: i64, name: &str, extra: Value) -> usize {
        j.ingest_document(&self.doc(at, name, extra, vec![]), None)
            .unwrap()
    }

    fn send_files(
        &self,
        j: &mut Journal,
        at: i64,
        name: &str,
        extra: Value,
        files: Vec<SpoolFile>,
    ) -> usize {
        j.ingest_document(&self.doc(at, name, extra, files), None)
            .unwrap()
    }

    /// `preToolUse`, `postToolUse` and `afterFileEdit` of one edit tool.
    fn edit(
        &self,
        j: &mut Journal,
        at: i64,
        tool: &str,
        path: &Path,
        before: Option<&str>,
        after: &str,
    ) -> usize {
        let input = json!({"file_path": path});
        let n = self.send_files(
            j,
            at,
            "preToolUse",
            json!({"tool_name":tool,"tool_input":input}),
            vec![file(path, before)],
        );
        assert_eq!(n, 0);
        let stored = self.send_files(
            j,
            at + 1,
            "afterFileEdit",
            json!({"file_path": path, "edits":[{"old_string":"a","new_string":"b"}]}),
            vec![file(path, Some(after))],
        );
        // The tool's own `postToolUse` has nothing to add.
        assert_eq!(
            self.send(
                j,
                at + 2,
                "postToolUse",
                json!({"tool_name":tool,"tool_input":input,"tool_output":"{}"})
            ),
            0
        );
        stored
    }
}

#[test]
fn a_cursor_file_listing_with_an_empty_pattern_names_its_glob() {
    // The shapes of a real Cursor 3.35.4 session (docs/extension.md 5.6): a Grep with an empty
    // pattern lists files, tool_output is JSON in a string, a failed Shell has no exit code.
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cu = Cursor {
        cwd: rig.main.clone(),
        conversation: "13ee850c-0000-4000-8000-000000000001",
    };
    let j = &mut rig.journal;
    cu.send(
        j,
        T0,
        "beforeSubmitPrompt",
        json!({"prompt":"Run npm test","attachments":[]}),
    );
    cu.send(
        j,
        T0 + 10,
        "postToolUse",
        json!({"tool_name":"Grep",
               "tool_input":{"pattern":"","glob":"**/*.{js,json}","output_mode":"files_with_matches"},
               "tool_output":"{\"pattern\":\"\",\"success\":true}","duration":58}),
    );
    cu.send(
        j,
        T0 + 20,
        "postToolUse",
        json!({"tool_name":"Grep","tool_input":{"pattern":"","output_mode":"files_with_matches"},
               "tool_output":"{}"}),
    );
    cu.send(
        j,
        T0 + 30,
        "postToolUseFailure",
        json!({"tool_name":"Shell","tool_input":{"command":"npm test","cwd":"","timeout":30000},
               "error_message":"> cart@1.0.0 test\n> node --test\n","failure_type":"error",
               "duration":5606,"is_interrupt":false}),
    );
    let all = j.since(&ws.id, 0, 1000, T0 + 100).unwrap();
    let summaries: Vec<&str> = all.events.iter().map(|e| e.summary.as_str()).collect();
    assert_eq!(
        summaries,
        vec![
            "Prompt: Run npm test",
            "Searched files for **/*.{js,json}",
            "Used Grep",
            "Ran npm test (failed)"
        ]
    );
    assert_eq!(all.events[3].detail["exitCode"], Value::Null);
    assert_eq!(all.events[3].detail["durationMs"], 5606);
}

/// The answers of a real Cursor 3.35.4 session (2026-12-23), whose `postToolUse` came for both.
#[test]
fn a_cursor_mcp_call_its_server_answered_with_an_error_failed() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cu = Cursor {
        cwd: rig.main.clone(),
        conversation: "13ee850c-0000-4000-8000-000000000002",
    };
    let j = &mut rig.journal;
    cu.send(
        j,
        T0,
        "beforeSubmitPrompt",
        json!({"prompt":"Read the decisions","attachments":[]}),
    );
    for (at, tool, output) in [
        (
            10,
            "MCP:get_decisions",
            json!({"content":[{"type":"text","text":"LEMON does not know which project.\nMore."}],
                   "isError":true}),
        ),
        (
            20,
            "MCP:get_decisions",
            json!({"content":[{"type":"text","text":"No decisions."}],"isError":false}),
        ),
        (30, "MCP:search", json!({"isError":true})),
        // Only an MCP server answers in this form.
        (40, "TodoWrite", json!({"isError":true})),
    ] {
        cu.send(
            j,
            T0 + at,
            "postToolUse",
            json!({"tool_name":tool,"tool_input":{},"tool_output":output.to_string()}),
        );
    }
    let all = j.since(&ws.id, 0, 1000, T0 + 100).unwrap();
    let said: Vec<_> = all.events[1..]
        .iter()
        .map(|e| (e.summary.as_str(), e.detail["failed"] == true))
        .collect();
    assert_eq!(
        said,
        [
            (
                "MCP:get_decisions failed: LEMON does not know which project.",
                true
            ),
            ("Used MCP:get_decisions", false),
            ("MCP:search failed: ", true),
            ("Used TodoWrite", false),
        ]
    );
    assert_eq!(all.episodes[0].counts.failures, 2);
}

#[test]
fn a_cursor_session_has_every_row_of_the_table() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cu = Cursor {
        cwd: rig.main.clone(),
        conversation: "6f1c0000-aaaa-bbbb-cccc-00112233",
    };
    let a = rig.main.join("src/a.txt");
    let j = &mut rig.journal;

    // sessionStart carries `session_id`, the other hooks `conversation_id`.
    let mut start = cu.payload("sessionStart", json!({"is_background_agent": false}));
    start["session_id"] = json!(cu.conversation);
    start.as_object_mut().unwrap().remove("conversation_id");
    assert_eq!(
        j.ingest_document(
            &source_doc("cursor", "post", T0, &cu.cwd, start, vec![]),
            None
        )
        .unwrap(),
        1
    );
    assert_eq!(
        cu.send(
            j,
            T0 + 10,
            "beforeSubmitPrompt",
            json!({"prompt":"Rename the helper\nand fix callers","attachments":[]})
        ),
        1
    );
    assert_eq!(cu.edit(j, T0 + 20, "Write", &a, None, "one\ntwo\n"), 1);
    assert_eq!(
        cu.edit(
            j,
            T0 + 30,
            "StrReplace",
            &a,
            Some("one\ntwo\n"),
            "one\nTWO\nthree\n"
        ),
        1
    );
    // Shell: the exit code is in the JSON of tool_output.
    assert_eq!(
        cu.send(
            j,
            T0 + 40,
            "postToolUse",
            json!({"tool_name":"Shell","tool_input":{"command":"cargo test --locked","cwd":"/"},
                   "tool_output":"{\"exitCode\":101,\"stdout\":\"running\",\"stderr\":\"panicked\"}",
                   "duration": 2300}),
        ),
        1
    );
    cu.send(
        j,
        T0 + 41,
        "postToolUse",
        json!({"tool_name":"Shell","tool_input":{"command":"cargo test --locked"},
               "tool_output":"{\"exitCode\":0,\"output\":\"ok\"}"}),
    );
    cu.send(
        j,
        T0 + 42,
        "postToolUse",
        json!({"tool_name":"Shell","tool_input":{"command":"echo hi"},"tool_output":"hi\n"}),
    );
    // Read, Grep, Glob are reads; any other tool is a tool event.
    cu.send(
        j,
        T0 + 50,
        "postToolUse",
        json!({"tool_name":"Read","tool_input":{"file_path": a},"tool_output":"{}"}),
    );
    cu.send(
        j,
        T0 + 51,
        "postToolUse",
        json!({"tool_name":"Grep","tool_input":{"pattern":"helper","path": rig.main.join("src")},"tool_output":"{}"}),
    );
    cu.send(
        j,
        T0 + 52,
        "postToolUse",
        json!({"tool_name":"Glob","tool_input":{"glob_pattern":"*.rs","target_directory": rig.main},"tool_output":"{}"}),
    );
    cu.send(
        j,
        T0 + 53,
        "postToolUse",
        json!({"tool_name":"WebSearch","tool_input":{"search_term":"x"},"tool_output":"{}"}),
    );
    // Failures: Shell becomes a failed command with error_message, others a failed tool.
    assert_eq!(
        cu.send(
            j,
            T0 + 60,
            "postToolUseFailure",
            json!({"tool_name":"Shell","tool_input":{"command":"sleep 99"},
                   "error_message":"Command timed out after 30s","failure_type":"timeout"}),
        ),
        1
    );
    cu.send(
        j,
        T0 + 61,
        "postToolUseFailure",
        json!({"tool_name":"MCP:search","tool_input":{},"error_message":"server closed"}),
    );
    // afterAgentResponse is the message; stop is idle with its status; sessionEnd ends.
    cu.send(
        j,
        T0 + 70,
        "afterAgentResponse",
        json!({"text":"I renamed it and fixed the callers."}),
    );
    assert_eq!(
        cu.send(
            j,
            T0 + 71,
            "stop",
            json!({"status":"completed","loop_count":0})
        ),
        1
    );
    assert_eq!(
        j.sessions(&ws.id, 5, None, None, T0 + 72).unwrap()[0].state,
        "idle"
    );
    cu.send(
        j,
        T0 + 80,
        "sessionEnd",
        json!({"reason":"completed","duration_ms":9000}),
    );

    let all = j.since(&ws.id, 0, 1000, T0 + 100).unwrap();
    assert_eq!(all.sessions.len(), 1);
    assert_eq!(all.episodes.len(), 1);
    let ep = &all.sessions[0];
    assert_eq!(
        (ep.actor.as_str(), ep.agent_session.as_deref()),
        ("cursor", Some(cu.conversation))
    );
    assert_eq!(ep.title, "Rename the helper");
    assert_eq!(ep.model.as_deref(), Some("cursor-test-1"));
    assert_eq!(ep.state, "ended");
    assert_eq!(ep.ended, Some(T0 + 80));
    assert_eq!(
        (
            ep.counts.prompts,
            ep.counts.edits,
            ep.counts.commands,
            ep.counts.failures
        ),
        (1, 2, 4, 3)
    );
    assert_eq!(ep.verification.state, "passed");
    assert_eq!(
        kinds(&all.events),
        [
            "session", "prompt", "edit", "edit", "command", "command", "command", "read", "read",
            "read", "tool", "risk", "command", "tool", "message", "session", "session"
        ]
    );
    assert!(all.events.iter().all(|e| e.actor == "cursor"));
    let shell = &all.events[4];
    assert_eq!(shell.summary, "Ran cargo test --locked (exit 101)");
    assert_eq!(shell.detail["exitCode"], 101);
    assert_eq!(shell.detail["failed"], true);
    assert_eq!(shell.detail["check"], true);
    assert_eq!(shell.detail["output"], "running\npanicked");
    assert_eq!(shell.detail["durationMs"], 2300);
    assert_eq!(all.events[5].summary, "Ran cargo test --locked (passed)");
    assert_eq!(all.events[5].detail["output"], "ok");
    // Output that is not JSON is the output; no exit code is known and nothing failed.
    assert_eq!(all.events[6].detail["exitCode"], Value::Null);
    assert_eq!(all.events[6].detail["failed"], false);
    assert_eq!(all.events[6].detail["output"], "hi\n");
    assert_eq!(all.events[7].detail["paths"], json!(["src/a.txt"]));
    assert_eq!(all.events[8].detail["paths"], json!(["src"]));
    assert_eq!(all.events[10].detail["name"], "WebSearch");
    assert_eq!(all.events[11].detail["signal"]["kind"], "network");
    assert_eq!(all.events[11].detail["signal"]["severity"], "warn");
    assert_eq!(
        all.events[11].detail["signal"]["text"]["code"],
        "risk.network.tool"
    );
    assert_eq!(
        all.events[11].detail["signal"]["text"]["args"],
        json!({"tool": "WebSearch"})
    );
    assert_eq!(all.events[11].detail["signal"]["event"], all.events[10].id);
    let failed = &all.events[12];
    assert_eq!(failed.summary, "Ran sleep 99 (failed)");
    assert_eq!(failed.detail["failed"], true);
    assert_eq!(failed.detail["exitCode"], Value::Null);
    assert_eq!(failed.detail["output"], "Command timed out after 30s");
    assert_eq!(all.events[13].detail["name"], "MCP:search");
    assert_eq!(all.events[13].detail["failed"], true);
    assert_eq!(
        all.events[14].detail["text"],
        "I renamed it and fixed the callers."
    );
    assert_eq!(all.events[15].detail["phase"], "stop");
    assert_eq!(all.events[15].detail["reason"], "completed");
    assert_eq!(all.events[16].detail["phase"], "end");
    // Versions are exact and blame names cursor.
    let second = j
        .version(&ws.id, all.events[3].detail["version"].as_i64().unwrap())
        .unwrap();
    assert_eq!(second.text.as_deref(), Some("one\nTWO\nthree\n"));
    assert_eq!(second.previous.as_deref(), Some("one\ntwo\n"));
    let blame = j
        .blame(&ws.id, "", "src/a.txt", "one\nTWO\nthree\n")
        .unwrap();
    assert_eq!(
        blame
            .ranges
            .iter()
            .map(|r| (r.start, r.end, r.actor.as_str()))
            .collect::<Vec<_>>(),
        [(1, 1, "cursor"), (2, 3, "cursor")]
    );
}

#[test]
fn cursor_tools_that_edit_files_say_nothing_in_post_tool_use_and_the_workspace_comes_from_roots() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cu = Cursor {
        cwd: rig.main.clone(),
        conversation: "cursor-roots-0001",
    };
    let j = &mut rig.journal;
    for tool in [
        "Write",
        "Edit",
        "StrReplace",
        "MultiEdit",
        "Delete",
        "ApplyPatch",
    ] {
        assert_eq!(
            cu.send(
                j,
                T0,
                "postToolUse",
                json!({"tool_name":tool,"tool_input":{},"tool_output":"{}"})
            ),
            0,
            "{tool}"
        );
    }
    assert!(j.sessions(&ws.id, 5, None, None, T0).unwrap().is_empty());
    // No `cwd` in the payload and an unrelated process folder: the first workspace root is used.
    let elsewhere = tempfile::tempdir().unwrap();
    let d = source_doc(
        "cursor",
        "post",
        T0 + 1,
        elsewhere.path(),
        cu.payload("beforeSubmitPrompt", json!({"prompt":"hello"})),
        vec![],
    );
    assert_eq!(j.ingest_document(&d, None).unwrap(), 1);
    let eps = j.sessions(&ws.id, 5, None, None, T0 + 2).unwrap();
    assert_eq!(eps.len(), 1, "the episode is in the workspace of the roots");
    // An empty reply, an unknown hook and a missing conversation store nothing.
    assert_eq!(
        cu.send(j, T0 + 3, "afterAgentResponse", json!({"text":""})),
        0
    );
    assert_eq!(
        cu.send(j, T0 + 4, "afterShellExecution", json!({"command":"ls"})),
        0
    );
    assert_eq!(
        cu.send(
            j,
            T0 + 5,
            "stop",
            json!({"conversation_id":"","status":"completed"})
        ),
        0
    );
    assert_eq!(
        j.sessions(&ws.id, 5, None, None, T0 + 6).unwrap()[0]
            .counts
            .prompts,
        1
    );
}

#[test]
fn a_conversation_that_arrives_through_both_channels_is_recorded_once() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let native = Cursor {
        cwd: cwd.clone(),
        conversation: "both-channels-native",
    };
    let a = rig.main.join("src/a.txt");
    let j = &mut rig.journal;
    // The Claude Code channel of Cursor: source claude-code, `cursor_version` in the payload.
    let through_claude = |j: &mut Journal,
                          at: i64,
                          conversation: &str,
                          name: &str,
                          extra: Value| {
        let mut p = json!({"conversation_id":conversation,"hook_event_name":name,"cwd":cwd,"cursor_version":"2.0.0"});
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        j.ingest_document(&doc("post", at, &cwd, p, vec![]), None)
            .unwrap()
    };

    // 1. The native channel speaks first: the Claude Code channel of that conversation is ignored.
    assert_eq!(
        native.send(
            j,
            T0,
            "beforeSubmitPrompt",
            json!({"prompt":"Do the thing"})
        ),
        1
    );
    assert_eq!(
        through_claude(
            j,
            T0 + 1,
            native.conversation,
            "UserPromptSubmit",
            json!({"prompt":"Do the thing"})
        ),
        0
    );
    assert_eq!(
        through_claude(
            j,
            T0 + 2,
            native.conversation,
            "PostToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":"ls"}})
        ),
        0
    );
    assert_eq!(native.edit(j, T0 + 5, "Write", &a, None, "x1\n"), 1);
    assert_eq!(
        through_claude(j, T0 + 8, native.conversation, "Stop", json!({})),
        0
    );
    assert_eq!(
        native.send(j, T0 + 9, "stop", json!({"status":"completed"})),
        1
    );

    // 2. The Claude Code channel speaks first: the native channel takes the conversation over with
    // its first document, and what the other one stored is not stored again.
    let other = Cursor {
        cwd: cwd.clone(),
        conversation: "both-channels-claude",
    };
    assert_eq!(
        through_claude(
            j,
            T0 + 20,
            other.conversation,
            "UserPromptSubmit",
            json!({"prompt":"Other thing", "generation_id":"gen-1"})
        ),
        1
    );
    assert_eq!(
        other.send(
            j,
            T0 + 21,
            "beforeSubmitPrompt",
            json!({"prompt":"Other thing"})
        ),
        0
    );
    assert_eq!(
        other.send(
            j,
            T0 + 22,
            "postToolUse",
            json!({"tool_name":"Shell","tool_input":{"command":"ls"},"tool_output":"{}"})
        ),
        1
    );
    let b = cwd.join("src/b.txt");
    assert_eq!(
        other.send_files(
            j,
            T0 + 23,
            "afterFileEdit",
            json!({"file_path": b}),
            vec![file(&b, Some("y\n"))]
        ),
        1
    );
    assert_eq!(
        other.send(j, T0 + 24, "sessionEnd", json!({"reason":"completed"})),
        1
    );
    // What the other channel says from then on is dropped, however late it comes.
    for (at, name, extra) in [
        (
            T0 + 25,
            "PostToolUse",
            json!({"tool_name":"Shell","tool_input":{"command":"ls"}}),
        ),
        (T0 + 26, "SessionEnd", json!({"reason":"completed"})),
    ] {
        assert_eq!(
            through_claude(j, at, other.conversation, name, extra),
            0,
            "{name}"
        );
    }

    let all = j.since(&ws.id, 0, 1000, T0 + 100).unwrap();
    assert_eq!(all.sessions.len(), 2, "one session per conversation");
    assert_eq!(all.episodes.len(), 2, "one episode per prompt");
    let first = all
        .sessions
        .iter()
        .find(|e| e.agent_session.as_deref() == Some(native.conversation))
        .unwrap();
    assert_eq!((first.counts.prompts, first.counts.edits), (1, 1));
    assert_eq!(first.state, "idle");
    let events_of =
        |id: i64| -> Vec<&JournalEvent> { all.events.iter().filter(|e| e.session == id).collect() };
    assert_eq!(
        kinds(&events_of(first.id).into_iter().cloned().collect::<Vec<_>>()),
        ["prompt", "edit", "session"]
    );
    let second = all
        .sessions
        .iter()
        .find(|e| e.agent_session.as_deref() == Some(other.conversation))
        .unwrap();
    assert_eq!((second.counts.prompts, second.counts.edits), (1, 1));
    assert_eq!(second.state, "ended");
    assert_eq!(
        kinds(
            &events_of(second.id)
                .into_iter()
                .cloned()
                .collect::<Vec<_>>()
        ),
        ["prompt", "command", "edit", "session"]
    );
    let blame = j.blame(&ws.id, "", "src/a.txt", "x1\n").unwrap();
    assert_eq!(blame.ranges.len(), 1);
}

#[test]
fn the_native_channel_takes_over_a_conversation_stored_before_it_existed() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let cu = Cursor {
        cwd: cwd.clone(),
        conversation: "legacy-conv-0001",
    };
    let j = &mut rig.journal;
    let p = json!({"conversation_id":cu.conversation,"hook_event_name":"UserPromptSubmit","cwd":cwd,"cursor_version":"1","prompt":"old"});
    assert_eq!(
        j.ingest_document(&doc("post", T0, &cwd, p, vec![]), None)
            .unwrap(),
        1
    );
    // A session from before the channels were stored has no row for one, and none of the marks by
    // which a native report finds its event.
    j.db_for_tests()
        .execute("DELETE FROM session_channels", [])
        .unwrap();
    j.db_for_tests().execute("DELETE FROM calls", []).unwrap();
    assert_eq!(
        cu.send(j, T0 + 1, "beforeSubmitPrompt", json!({"prompt":"new"})),
        1
    );
    let late = json!({"conversation_id":cu.conversation,"hook_event_name":"UserPromptSubmit","cwd":cwd,"cursor_version":"1","prompt":"new"});
    assert_eq!(
        j.ingest_document(&doc("post", T0 + 2, &cwd, late, vec![]), None)
            .unwrap(),
        0
    );
    let sessions = j.sessions(&ws.id, 5, None, None, T0 + 3).unwrap();
    assert_eq!((sessions.len(), sessions[0].counts.prompts), (1, 2));
}

// --- The Cursor terminal agent (section 5.6): gaps filled from the transcript ----------------

const AGENT_HOOKS: &str = include_str!("fixtures/cursor-agent-2026.12.15-hooks.jsonl");
const AGENT_TRANSCRIPT: &str = include_str!("fixtures/cursor-agent-2026.12.15-transcript.jsonl");

/// The recorded session of cursor-agent 2026.12.15 in a temporary checkout: its four payloads
/// (`sessionStart`, the failed `npm test`, the chained note, `sessionEnd`) with the checkout in
/// place of `/work/units`, and `transcript_path` pointing at `transcript` (not written yet).
struct Agent {
    rig: Rig,
    ws: String,
    transcript: PathBuf,
    hooks: Vec<Value>,
}

fn replace_in(value: &mut Value, from: &str, to: &str) {
    match value {
        Value::String(text) => *text = text.replace(from, to),
        Value::Array(items) => items.iter_mut().for_each(|v| replace_in(v, from, to)),
        Value::Object(map) => map.values_mut().for_each(|v| replace_in(v, from, to)),
        _ => {}
    }
}

impl Agent {
    fn new() -> Self {
        let mut rig = Rig::new();
        let ws = rig.workspace().id;
        let transcript = rig.dir.path().join("agent-transcript.jsonl");
        let main = rig.main.to_string_lossy().into_owned();
        let hooks = AGENT_HOOKS
            .lines()
            .map(|line| {
                let mut hook: Value = serde_json::from_str(line).unwrap();
                replace_in(&mut hook, "/work/units", &main);
                hook["transcript_path"] = json!(transcript);
                hook
            })
            .collect::<Vec<_>>();
        assert_eq!(hooks.len(), 4);
        Self {
            rig,
            ws,
            transcript,
            hooks,
        }
    }

    fn write_transcript(&self, text: &str) {
        std::fs::write(&self.transcript, text).unwrap();
    }

    fn send(&mut self, at: i64, payload: &Value) -> usize {
        let d = source_doc(
            "cursor",
            "post",
            at,
            &self.rig.main,
            payload.clone(),
            vec![],
        );
        self.rig.journal.ingest_document(&d, None).unwrap()
    }

    /// Hook `index` of the recording.
    fn recorded(&mut self, index: usize) -> usize {
        let payload = self.hooks[index].clone();
        self.send(T0 + 100 * index as i64, &payload)
    }

    /// A payload of the same conversation.
    fn hook(&self, name: &str, extra: Value) -> Value {
        let mut payload = self.hooks[3].clone();
        payload["hook_event_name"] = json!(name);
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        payload
    }

    fn events(&self) -> Vec<JournalEvent> {
        self.rig
            .journal
            .since(&self.ws, 0, 1000, T0 + 100_000)
            .unwrap()
            .events
    }
}

const AGENT_PROMPT: &str = "Run `npm test` and look at the failure. Fix src/units.js so the test passes. Then create src/kelvin.js with a single shell command (for example printf or a heredoc), not a file edit, exporting toKelvin(c). I did not say what to do below absolute zero, so decide that yourself. Run `npm test` again and say in one sentence what you changed.";

#[test]
fn a_headless_cursor_session_gets_its_prompt_and_reply_from_the_transcript() {
    let mut a = Agent::new();
    a.write_transcript(AGENT_TRANSCRIPT);
    // sessionStart is a session event: the transcript is not read for it.
    assert_eq!(a.recorded(0), 1);
    // The failed `npm test` is the first other event: the prompt comes before it.
    assert_eq!(a.recorded(1), 2);
    // The chained note: the command and its decision.
    assert_eq!(a.recorded(2), 2);
    // sessionEnd: the reply comes before it.
    assert_eq!(a.recorded(3), 2);

    let events = a.events();
    assert_eq!(
        kinds(&events),
        [
            "session", "prompt", "command", "command", "decision", "message", "session"
        ]
    );
    assert!(events.iter().all(|e| e.actor == "cursor"));
    let session = events[0].session;
    assert!(events.iter().all(|e| e.session == session));
    // The session start comes before the first instruction; every later event is of its episode.
    let episode = events[1].episode;
    assert!(episode.is_some());
    assert_eq!(events[0].episode, None);
    assert!(events[1..].iter().all(|e| e.episode == episode));
    assert!(events.windows(2).all(|w| w[0].seq < w[1].seq));

    let prompt = &events[1];
    assert_eq!(prompt.detail["text"], AGENT_PROMPT);
    assert_eq!(
        prompt.summary,
        format!("Prompt: {}", &AGENT_PROMPT[..140 - "Prompt: ".len() - 1]) + "…"
    );
    let message = &events[5];
    let reply = message.detail["text"].as_str().unwrap();
    assert!(
        reply.starts_with("Tests pass.\n\nI corrected `toCelsius`"),
        "{reply}"
    );
    assert!(reply.ends_with("floored at 0 K for inputs below absolute zero."));
    assert!(message.summary.starts_with("Replied: Tests pass."));
    assert_eq!(events[6].summary, "Session ended");

    let found = a
        .rig
        .journal
        .session(&a.ws, session, None, None, T0 + 100_000)
        .unwrap();
    let ep = &found.session;
    // Cut after a whole word, with the sign that more follows.
    assert_eq!(
        ep.title,
        "Run `npm test` and look at the failure. Fix src/units.js so the test passes.…"
    );
    assert_eq!(ep.counts.prompts, 1);
    assert_eq!((ep.actor.as_str(), ep.state), ("cursor", "ended"));
    assert_eq!(ep.model.as_deref(), Some("composer-2.5"));
    let why = a
        .rig
        .journal
        .episode(&a.ws, episode.unwrap(), T0 + 100_000)
        .unwrap();
    assert_eq!(why.episode.title, ep.title);
    assert_eq!(why.session.id, session);
    assert_eq!(why.events.len(), events.len() - 1);
    // The chained note of the recording is an assumption of this episode.
    let decisions = a.rig.journal.decision_records(&a.ws).unwrap();
    assert_eq!(decisions.len(), 1);
    assert_eq!(decisions[0].key, "below-absolute-zero");
    assert_eq!(decisions[0].session, Some(session));
    assert_eq!(decisions[0].episode, episode);
    assert_eq!(why.decisions, decisions);
}

#[test]
fn a_turn_cut_before_any_answer_gets_no_reply_from_an_earlier_turn() {
    let mut a = Agent::new();
    let line = |role: &str, text: &str| {
        json!({"role": role, "message": {"content": [{"type": "text", "text": text}]}}).to_string()
    };
    a.write_transcript(
        &[
            line("user", "<user_query>\nfirst question\n</user_query>"),
            line("assistant", "first answer"),
            json!({"type": "turn_ended", "status": "success"}).to_string(),
            line("user", "<user_query>\nsecond question\n</user_query>"),
        ]
        .join("\n"),
    );
    a.recorded(0);
    a.recorded(1);
    a.recorded(3);
    let events = a.events();
    assert_eq!(kinds(&events), ["session", "prompt", "command", "session"]);
    assert_eq!(events[1].detail["text"], "second question");
}

#[test]
fn the_prompt_of_the_transcript_is_the_last_user_line_without_its_wrappers() {
    let line = |role: &str, text: &str| {
        json!({"role": role, "message": {"content": [{"type": "text", "text": text}]}}).to_string()
    };
    let cases = [
        // The last user line, its `user_query`, trimmed; the timestamp is dropped.
        (
            [
                line("user", "<user_query>\nfirst\n</user_query>"),
                line("assistant", "answer"),
                line(
                    "user",
                    "<timestamp>Friday, Dec 18, 2026</timestamp>\n<user_query>\n  second one\nwith two lines \n</user_query>",
                ),
            ]
            .join("\n"),
            "second one\nwith two lines",
        ),
        // Without the tags, the text itself; without a timestamp, as it is.
        (line("user", "  plain text  "), "plain text"),
        (
            line("user", "<timestamp>t</timestamp>\n\nonly a timestamp and text"),
            "only a timestamp and text",
        ),
        // Only the first text part counts.
        (
            json!({"role":"user","message":{"content":[
                {"type":"tool_result"},
                {"type":"text","text":"<user_query>part one</user_query>"},
                {"type":"text","text":"part two"}]}})
            .to_string(),
            "part one",
        ),
    ];
    for (n, (transcript, expected)) in cases.into_iter().enumerate() {
        let mut a = Agent::new();
        a.write_transcript(&format!("{transcript}\n{{\"type\":\"turn_ended\"}}\n"));
        a.recorded(1);
        let events = a.events();
        assert_eq!(kinds(&events), ["prompt", "command"], "case {n}");
        assert_eq!(events[0].detail["text"], expected, "case {n}");
    }
    // A user line that says nothing, and a transcript without one, give no prompt.
    for transcript in [
        line(
            "user",
            "<timestamp>t</timestamp>\n<user_query>\n \n</user_query>",
        ),
        line("assistant", "no user line"),
        "not json\n{\"type\":\"turn_ended\"}".to_owned(),
        String::new(),
    ] {
        let mut a = Agent::new();
        a.write_transcript(&transcript);
        a.recorded(1);
        assert_eq!(kinds(&a.events()), ["command"], "{transcript}");
    }
}

#[test]
fn an_episode_with_a_before_submit_prompt_gets_no_second_prompt() {
    let mut a = Agent::new();
    a.write_transcript(AGENT_TRANSCRIPT);
    a.recorded(0);
    let prompt = a.hook("beforeSubmitPrompt", json!({"prompt": "Typed in the app"}));
    // The hook's own prompt is stored alone, not after one of the transcript.
    assert_eq!(a.send(T0 + 10, &prompt), 1);
    a.recorded(1);
    a.recorded(2);
    let events = a.events();
    assert_eq!(
        kinds(&events),
        ["session", "prompt", "command", "command", "decision"]
    );
    assert_eq!(events[1].detail["text"], "Typed in the app");
    let found = a
        .rig
        .journal
        .session(&a.ws, events[0].session, None, None, T0 + 100_000)
        .unwrap();
    assert_eq!(found.session.title, "Typed in the app");
    assert_eq!(found.session.counts.prompts, 1);
    assert_eq!(found.episodes.len(), 1);
    assert_eq!(found.episodes[0].title, "Typed in the app");
    // A prompt that came before a tool event of its own is not repeated either.
    assert_eq!(a.recorded(3), 2, "its reply is still missing");
    assert_eq!(
        events_of(&a, "prompt"),
        ["Typed in the app"],
        "one prompt in all"
    );
}

fn events_of(a: &Agent, kind: &str) -> Vec<String> {
    a.events()
        .iter()
        .filter(|e| e.kind == kind)
        .map(|e| e.detail["text"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn an_episode_whose_latest_prompt_has_a_message_gets_no_second_message() {
    let mut a = Agent::new();
    a.write_transcript(AGENT_TRANSCRIPT);
    a.recorded(0);
    let prompt = a.hook("beforeSubmitPrompt", json!({"prompt": "Typed in the app"}));
    a.send(T0 + 10, &prompt);
    a.recorded(1);
    let reply = a.hook(
        "afterAgentResponse",
        json!({"text": "Answered by the hook"}),
    );
    assert_eq!(a.send(T0 + 20, &reply), 1);
    // sessionEnd stores only itself.
    assert_eq!(a.recorded(3), 1);
    assert_eq!(events_of(&a, "message"), ["Answered by the hook"]);

    // A second prompt in the conversation that nobody answered gets the reply of the
    // transcript at its end; a second sessionEnd then adds nothing.
    let again = a.hook("beforeSubmitPrompt", json!({"prompt": "Another one"}));
    a.send(T0 + 330, &again);
    assert_eq!(a.send(T0 + 340, &a.hooks[3].clone()), 2);
    assert_eq!(a.send(T0 + 350, &a.hooks[3].clone()), 0);
    let replies = events_of(&a, "message");
    assert_eq!(replies.len(), 2);
    assert!(replies[1].starts_with("Tests pass."));
    assert_eq!(events_of(&a, "prompt"), ["Typed in the app", "Another one"]);
}

#[test]
fn a_missing_or_unreadable_transcript_adds_nothing() {
    let missing = ["", "relative/transcript.jsonl", "does-not-exist"];
    for (n, path) in missing.into_iter().enumerate() {
        let mut a = Agent::new();
        let shown = if path.starts_with("does") {
            a.rig.dir.path().join(path).to_string_lossy().into_owned()
        } else {
            path.to_owned()
        };
        for hook in &mut a.hooks {
            hook["transcript_path"] = json!(shown);
        }
        for i in 0..4 {
            a.recorded(i);
        }
        let events = a.events();
        assert_eq!(
            kinds(&events),
            ["session", "command", "command", "decision", "session"],
            "case {n}"
        );
        let found = a
            .rig
            .journal
            .session(&a.ws, events[0].session, None, None, T0 + 100_000);
        let found = found.unwrap();
        assert_eq!(found.session.title, "Session 0a0141a1");
        assert_eq!(found.session.counts.prompts, 0);
        assert!(found.episodes.is_empty(), "case {n}");
    }
    // A folder is no transcript, and neither is a payload without the field or with another type.
    let mut a = Agent::new();
    let folder = a.rig.dir.path().to_string_lossy().into_owned();
    for hook in &mut a.hooks {
        hook["transcript_path"] = json!(folder);
    }
    a.hooks[1]
        .as_object_mut()
        .unwrap()
        .remove("transcript_path");
    a.hooks[3]["transcript_path"] = json!(7);
    for i in 0..4 {
        a.recorded(i);
    }
    assert_eq!(
        kinds(&a.events()),
        ["session", "command", "command", "decision", "session"]
    );
    // Without a prompt in the episode there is no reply to find, and the session has ended already:
    // sessionEnd stores nothing.
    a.write_transcript(AGENT_TRANSCRIPT);
    let end = a.hook("sessionEnd", json!({"transcript_path": a.transcript}));
    assert_eq!(a.send(T0 + 500, &end), 0);
}

#[test]
fn only_the_last_512_kib_of_a_transcript_are_read() {
    let filler = |bytes: usize| {
        let line = json!({"role":"assistant","message":{"content":[
            {"type":"tool_use","name":"Read","input":{"path":"x".repeat(1000)}}]}})
        .to_string();
        let mut out = String::new();
        while out.len() < bytes {
            out.push_str(&line);
            out.push('\n');
        }
        out
    };
    let user = |text: &str| {
        json!({"role":"user","message":{"content":[{"type":"text","text":text}]}}).to_string()
    };
    // The user line lies before the last 512 KiB: it is not read.
    let mut a = Agent::new();
    a.write_transcript(&format!("{}\n{}", user("too far back"), filler(600 * 1024)));
    a.recorded(1);
    assert_eq!(kinds(&a.events()), ["command"]);
    // Inside it, behind a first line that the cut splits, it is.
    let mut a = Agent::new();
    a.write_transcript(&format!(
        "{}\n{}\n{}",
        user("too far back"),
        filler(400 * 1024),
        user("near the end")
    ));
    a.recorded(1);
    let events = a.events();
    assert_eq!(kinds(&events), ["prompt", "command"]);
    assert_eq!(events[0].detail["text"], "near the end");
}

/// Section 4.6: `stop` says how the turn ended, and one that the person or an error stopped is no
/// done one.
#[test]
fn a_turn_the_person_or_an_error_stopped_in_cursor_is_interrupted() {
    for (status, state) in [
        ("completed", "done"),
        ("error", "interrupted"),
        ("aborted", "interrupted"),
    ] {
        let mut a = Agent::new();
        a.recorded(0);
        let prompt = a.hook("beforeSubmitPrompt", json!({"prompt": "Rename the helper"}));
        a.send(T0 + 10, &prompt);
        let stop = a.hook("stop", json!({"status": status}));
        a.send(T0 + 20, &stop);
        let all = a.rig.journal.since(&a.ws, 0, 1000, T0 + 30).unwrap();
        assert_eq!(all.sessions[0].state, "idle", "{status}");
        let turn = &all.episodes[0];
        assert_eq!(
            (turn.state.as_str(), turn.ended),
            (state, Some(T0 + 20)),
            "{status}"
        );
        // The next instruction leaves it as it ended.
        let next = a.hook("beforeSubmitPrompt", json!({"prompt": "Only in src"}));
        a.send(T0 + 40, &next);
        let all = a.rig.journal.since(&a.ws, 0, 1000, T0 + 50).unwrap();
        let states: Vec<&str> = all.episodes.iter().map(|e| e.state.as_str()).collect();
        assert_eq!(all.sessions[0].state, "running", "{status}");
        assert!(
            states.contains(&state) && states.contains(&"running"),
            "{status}: {states:?}"
        );
    }
}

/// In `-p` mode the end of the session is the only thing that tells how its turn ended.
#[test]
fn a_cursor_session_that_ends_in_a_turn_says_whether_it_was_finished() {
    for (reason, state) in [
        ("completed", "done"),
        ("error", "interrupted"),
        ("aborted", "interrupted"),
        ("user_close", "interrupted"),
    ] {
        let mut a = Agent::new();
        a.recorded(0);
        let prompt = a.hook("beforeSubmitPrompt", json!({"prompt": "Rename the helper"}));
        a.send(T0 + 10, &prompt);
        let end = a.hook("sessionEnd", json!({"reason": reason}));
        a.send(T0 + 20, &end);
        let all = a.rig.journal.since(&a.ws, 0, 1000, T0 + 30).unwrap();
        assert_eq!(all.sessions[0].state, "ended", "{reason}");
        let turn = &all.episodes[0];
        assert_eq!(
            (turn.state.as_str(), turn.ended),
            (state, Some(T0 + 20)),
            "{reason}"
        );
    }
}

#[test]
fn a_desktop_session_that_starts_before_any_transcript_exists_is_unchanged() {
    let mut a = Agent::new();
    // The conversation of the desktop app: sessionStart, then hooks of its own for the rest.
    assert_eq!(a.recorded(0), 1);
    a.write_transcript(AGENT_TRANSCRIPT);
    let prompt = a.hook("beforeSubmitPrompt", json!({"prompt": "From the hook"}));
    assert_eq!(a.send(T0 + 10, &prompt), 1);
    assert_eq!(a.recorded(1), 1);
    let reply = a.hook("afterAgentResponse", json!({"text": "Hook reply"}));
    assert_eq!(a.send(T0 + 20, &reply), 1);
    let stop = a.hook("stop", json!({"status": "completed"}));
    assert_eq!(a.send(T0 + 30, &stop), 1);
    assert_eq!(a.recorded(3), 1);
    let events = a.events();
    assert_eq!(
        kinds(&events),
        [
            "session", "prompt", "command", "message", "session", "session"
        ]
    );
    assert_eq!(events[1].detail["text"], "From the hook");
    assert_eq!(events[3].detail["text"], "Hook reply");
    let ep = a
        .rig
        .journal
        .session(&a.ws, events[0].session, None, None, T0 + 100_000);
    let ep = ep.unwrap().session;
    assert_eq!(ep.title, "From the hook");
    assert_eq!((ep.counts.prompts, ep.state), (1, "ended"));
}
