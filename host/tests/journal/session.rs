//! A synthetic Claude Code session, worktrees and the Cursor stand-in.
use super::support::*;
use lemonade_host::journal::{Journal, Resolved, SpoolFile, resolve};
use serde_json::{Value, json};
use std::{fs, path::Path};

fn kinds(events: &[lemonade_host::journal::JournalEvent]) -> Vec<&str> {
    events.iter().map(|e| e.kind.as_str()).collect()
}

#[test]
fn a_session_becomes_one_episode_with_its_events_counts_and_verification() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let a = cwd.join("src/a.txt");
    let b = cwd.join("src/b.txt");
    let j = &mut rig.journal;
    let s = "0123abcd-4567-89ef-0123-456789abcdef";

    assert_eq!(
        post(
            j,
            T0,
            &cwd,
            s,
            "SessionStart",
            json!({"source":"startup","model":"claude-test-1"})
        ),
        1
    );
    let prompt = "Make the parser stricter\nand keep the tests green";
    assert_eq!(
        post(
            j,
            T0 + 10,
            &cwd,
            s,
            "UserPromptSubmit",
            json!({"prompt": prompt})
        ),
        1
    );
    assert_eq!(
        write_tool(j, T0 + 20, &cwd, s, &a, None, "one\ntwo\nthree\n"),
        1
    );
    assert_eq!(
        write_tool(j, T0 + 30, &cwd, s, &b, Some("old\n"), "old\nnew\n"),
        1
    );
    // A failing check, reported through PostToolUseFailure, then the same check passing.
    let first = post(
        j,
        T0 + 40,
        &cwd,
        s,
        "PostToolUseFailure",
        json!({"tool_name":"Bash","tool_input":{"command":"cd host && cargo test --locked"},
               "error":"Exit code 101\nthread panicked\nfailures: 1", "duration_ms": 1500}),
    );
    assert_eq!(first, 1);
    let mid = j.since(&ws.id, 0, 1000, T0 + 41).unwrap();
    let ep = &mid.episodes[0];
    assert_eq!(ep.verification.state, "failed");
    assert_eq!(ep.counts.failures, 1);
    // An edit after the check makes it stale.
    write_tool(
        j,
        T0 + 50,
        &cwd,
        s,
        &a,
        Some("one\ntwo\nthree\n"),
        "one\ntwo\nthree\nfour\n",
    );
    let stale = j.sessions(&ws.id, 10, None, None, T0 + 51).unwrap();
    assert_eq!(stale[0].verification.state, "stale");
    assert_eq!(stale[0].verification.checks.len(), 1);
    assert_eq!(
        post(
            j,
            T0 + 60,
            &cwd,
            s,
            "PostToolUse",
            json!({"tool_name":"Bash","tool_input":{"command":"cd host && cargo test --locked"},
                   "tool_response":{"stdout":"ok\n","stderr":"","interrupted":false}, "duration_ms": 900}),
        ),
        1
    );
    // A read, a tool, a subagent payload of the same session.
    post(
        j,
        T0 + 70,
        &cwd,
        s,
        "PostToolUse",
        json!({"tool_name":"Read","tool_input":{"file_path": a},"tool_response":{"x":"dropped"}}),
    );
    post(
        j,
        T0 + 71,
        &cwd,
        s,
        "PostToolUse",
        json!({"tool_name":"WebFetch","tool_input":{"url":"https://example.invalid"},"agent_id":"sub-1"}),
    );
    post(
        j,
        T0 + 80,
        &cwd,
        s,
        "Stop",
        json!({"last_assistant_message":"Done: the parser is stricter."}),
    );
    assert_eq!(
        j.sessions(&ws.id, 10, None, None, T0 + 81).unwrap()[0].state,
        "idle"
    );
    post(j, T0 + 90, &cwd, s, "SessionEnd", json!({"reason":"other"}));

    let all = j.since(&ws.id, 0, 1000, T0 + 100).unwrap();
    assert_eq!(all.sessions.len(), 1);
    assert_eq!(all.episodes.len(), 1);
    assert_eq!(all.episodes[0].number, 1);
    assert_eq!(all.episodes[0].title, "Make the parser stricter");
    let ep = &all.sessions[0];
    assert_eq!(ep.actor, "claude-code");
    assert_eq!(ep.episodes, [all.episodes[0].id]);
    assert_eq!(ep.title, "Make the parser stricter");
    assert_eq!(ep.agent_session.as_deref(), Some(s));
    assert_eq!(ep.model.as_deref(), Some("claude-test-1"));
    assert_eq!(ep.tree, "");
    assert_eq!(ep.branch.as_deref(), Some("main"));
    assert_eq!(ep.state, "ended");
    assert_eq!(ep.ended, Some(T0 + 90));
    assert_eq!((ep.started, ep.updated), (T0, T0 + 90));
    assert_eq!(
        (
            ep.counts.prompts,
            ep.counts.edits,
            ep.counts.commands,
            ep.counts.failures
        ),
        (1, 3, 2, 1)
    );
    assert_eq!(ep.verification.state, "passed");
    assert_eq!(ep.verification.checks.len(), 1);
    assert_eq!(ep.verification.checks[0].exit_code, Some(0));
    assert_eq!(
        kinds(&all.events),
        [
            "session", "prompt", "edit", "edit", "command", "edit", "command", "read", "tool",
            "risk", "message", "session"
        ]
    );
    assert!(all.events.windows(2).all(|w| w[0].seq < w[1].seq));
    assert_eq!(all.last, ep.seq.max(all.events.last().unwrap().seq));

    let edit = &all.events[2];
    assert_eq!(edit.files, ["src/a.txt"]);
    assert_eq!(edit.detail["path"], "src/a.txt");
    assert_eq!(
        (
            edit.detail["added"].as_i64(),
            edit.detail["removed"].as_i64()
        ),
        (Some(3), Some(0))
    );
    let second = &all.events[3];
    assert_eq!(
        (
            second.detail["added"].as_i64(),
            second.detail["removed"].as_i64()
        ),
        (Some(1), Some(0))
    );
    let failed = &all.events[4];
    assert_eq!(failed.detail["exitCode"], 101);
    assert_eq!(failed.detail["failed"], true);
    assert_eq!(failed.detail["check"], true);
    assert_eq!(failed.detail["durationMs"], 1500);
    assert_eq!(failed.detail["output"], "thread panicked\nfailures: 1");
    let passed = &all.events[6];
    assert_eq!(
        (
            passed.detail["exitCode"].as_i64(),
            passed.detail["failed"].as_bool()
        ),
        (Some(0), Some(false))
    );
    assert_eq!(passed.detail["output"], "ok\n");
    assert_eq!(all.events[7].detail["paths"], json!(["src/a.txt"]));
    assert_eq!(all.events[8].detail["name"], "WebFetch");
    assert_eq!(all.events[8].detail["failed"], false);
    assert_eq!(all.events[9].detail["signal"]["kind"], "network");
    assert_eq!(all.events[9].detail["signal"]["severity"], "warn");
    assert_eq!(
        all.events[9].detail["signal"]["text"]["code"],
        "risk.network.url"
    );
    assert_eq!(
        all.events[9].detail["signal"]["text"]["args"],
        json!({"host": "example.invalid"})
    );
    assert_eq!(all.events[9].detail["signal"]["event"], all.events[8].id);
    assert_eq!(
        all.events[10].detail["text"],
        "Done: the parser is stricter."
    );
    assert_eq!(all.events[11].detail["phase"], "end");
    assert!(
        all.events
            .iter()
            .all(|e| e.summary.chars().count() <= 140 && !e.summary.contains('\n'))
    );
    for e in &all.events {
        assert_eq!(e.detail["kind"], Value::String(e.kind.clone()));
    }
    // The second edit of src/a.txt stores a version with the first as its previous text.
    let version = j.version(&ws.id, edit_version(&all.events[5])).unwrap();
    assert_eq!(version.text.as_deref(), Some("one\ntwo\nthree\nfour\n"));
    assert_eq!(version.previous.as_deref(), Some("one\ntwo\nthree\n"));
    // The baseline of b.txt exists, the session view lists the events, and the episode view
    // lists every one after the session start.
    let session = j.session(&ws.id, ep.id, None, None, T0 + 100).unwrap();
    assert_eq!(session.events.len(), 12);
    let view = j.episode(&ws.id, all.episodes[0].id, T0 + 100).unwrap();
    assert_eq!(view.events, all.events[1..]);
    assert_eq!(view.session.id, ep.id);
}

fn edit_version(event: &lemonade_host::journal::JournalEvent) -> i64 {
    event.detail["version"].as_i64().unwrap()
}

#[test]
fn a_session_without_a_start_event_and_a_title_of_80_characters() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        "abcdefghijkl",
        "PostToolUse",
        json!({"tool_name":"Glob","tool_input":{"pattern":"*.rs"}}),
    );
    let first = &j.sessions(&ws.id, 5, None, None, T0).unwrap()[0];
    assert_eq!(first.title, "Session abcdefgh");
    post(
        j,
        T0 + 1,
        &cwd,
        "abcdefghijkl",
        "UserPromptSubmit",
        json!({"prompt": format!("\n{}\nsecond", "x".repeat(200))}),
    );
    post(
        j,
        T0 + 2,
        &cwd,
        "abcdefghijkl",
        "UserPromptSubmit",
        json!({"prompt": "later"}),
    );
    let ep = &j.sessions(&ws.id, 5, None, None, T0).unwrap()[0];
    assert_eq!(ep.title, format!("{}…", "x".repeat(79)));
    assert_eq!(ep.counts.prompts, 2);
    // Events of other hooks and sessions without an ID store nothing.
    assert_eq!(
        post(j, T0 + 3, &cwd, "abcdefghijkl", "Notification", json!({})),
        0
    );
    assert_eq!(post(j, T0 + 3, &cwd, "", "Stop", json!({})), 0);
}

#[test]
fn an_episode_without_events_for_six_hours_reads_as_ended() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    post(
        &mut rig.journal,
        T0,
        &cwd,
        "sess-1",
        "UserPromptSubmit",
        json!({"prompt":"go"}),
    );
    let j = &rig.journal;
    assert_eq!(
        j.sessions(&ws.id, 5, None, None, T0 + 1000).unwrap()[0].state,
        "running"
    );
    let late = j
        .sessions(&ws.id, 5, None, None, T0 + 6 * 3600 * 1000)
        .unwrap();
    assert_eq!(late[0].state, "ended");
    assert_eq!(late[0].ended, Some(T0));
}

#[test]
fn a_worktree_is_a_tree_of_its_main_workspace() {
    let mut rig = Rig::new();
    let wt = rig.worktree();
    fs::create_dir_all(wt.join("pkg")).unwrap();
    let found: Resolved = resolve(&wt.join("pkg"));
    assert_eq!(found.root, rig.main);
    assert_eq!(found.tree, "../wt");
    assert_eq!(found.tree_abs, wt);
    let main = resolve(&rig.main.join("src"));
    assert_eq!(
        (main.root.clone(), main.tree.as_str()),
        (rig.main.clone(), "")
    );

    let ws = rig.workspace();
    let j = &mut rig.journal;
    // Opening a path inside the worktree gives the main workspace.
    assert_eq!(j.open_workspace(wt.to_str().unwrap()).unwrap(), ws);
    let f = wt.join("pkg/w.txt");
    let cwd = wt.join("pkg");
    post(j, T0, &cwd, "wt-session", "SessionStart", json!({}));
    assert_eq!(
        write_tool(
            j,
            T0 + 5,
            &cwd,
            "wt-session",
            &f,
            None,
            "worktree line one\n"
        ),
        1
    );
    assert_eq!(j.workspaces().unwrap().len(), 1);
    let ep = &j.sessions(&ws.id, 5, None, None, T0 + 10).unwrap()[0];
    assert_eq!(ep.tree, "../wt");
    assert_eq!(ep.branch.as_deref(), Some("feature"));
    let events = j.since(&ws.id, 0, 100, T0 + 10).unwrap().events;
    assert_eq!(events[1].detail["path"], "pkg/w.txt");
    // Blame is per tree: the worktree knows the file, the main checkout does not.
    let known = j
        .blame(&ws.id, "../wt", "pkg/w.txt", "worktree line one\n")
        .unwrap();
    assert!(known.known);
    assert_eq!(known.ranges.len(), 1);
    assert!(
        !j.blame(&ws.id, "", "pkg/w.txt", "worktree line one\n")
            .unwrap()
            .known
    );
    // A file of the main checkout is an edit of that tree; one of no checkout of the repository
    // keeps its absolute path and gets no version.
    let main = rig.main.join("src").join("o.txt");
    let outside = rig.main.parent().unwrap().join("elsewhere").join("o.txt");
    for (at, path) in [(20, &main), (30, &outside)] {
        let mut payload = hook(
            "wt-session",
            "PostToolUse",
            &cwd,
            json!({"tool_name":"Write","tool_input":{"file_path": path}}),
        );
        payload["tool_response"] = json!({});
        let files = vec![file(path, Some("outside\n"))];
        let n = j
            .ingest_document(&doc("post", T0 + at, &cwd, payload, files), None)
            .unwrap();
        assert_eq!(n, 1);
    }
    // The write outside every checkout is a risk of its own; the one in the main checkout is none.
    let mut events = j.since(&ws.id, 0, 100, T0 + 40).unwrap().events;
    assert_eq!(events.iter().filter(|e| e.kind == "risk").count(), 1);
    events.retain(|e| e.kind != "risk");
    let last = events.pop().unwrap();
    assert_eq!(last.kind, "tool");
    assert_eq!(last.files, Vec::<String>::new());
    assert!(last.summary.contains(outside.to_str().unwrap()));
    let other = events.pop().unwrap();
    assert_eq!(other.kind, "edit");
    assert_eq!(other.detail["path"], "src/o.txt");
    assert_eq!(other.detail["tree"], "");
}

#[test]
fn a_directory_without_git_is_its_own_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let base = canon(dir.path());
    let found = resolve(&base);
    // Some machines keep a `.git` in a parent of the temporary folder.
    if base.ancestors().all(|a| !a.join(".git").exists()) {
        assert_eq!(found.root, base);
        assert!(found.gitdir.is_none());
    }
    assert_eq!(found.tree, "");
}

#[test]
fn cursor_payloads_through_claude_hooks_are_attributed_to_cursor() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    let base = |name: &str, extra: Value| {
        let mut p = json!({"conversation_id":"conv-1234567890","hook_event_name":name,"cwd":cwd,"cursor_version":"9.9.9"});
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        p
    };
    for (n, payload) in [
        base("UserPromptSubmit", json!({"prompt":"Rename the helper"})),
        base(
            "PostToolUse",
            json!({"tool_name":"Shell","tool_input":{"command":"ls"}}),
        ),
        base("Stop", json!({})),
    ]
    .into_iter()
    .enumerate()
    {
        // `--source claude-code` is what the hooks name; the payload decides.
        let d = doc("post", T0 + n as i64, &cwd, payload, vec![]);
        assert_eq!(j.ingest_document(&d, None).unwrap(), 1);
    }
    let all = j.since(&ws.id, 0, 100, T0 + 10).unwrap();
    assert_eq!(all.sessions.len(), 1);
    assert_eq!(all.episodes.len(), 1);
    let ep = &all.sessions[0];
    assert_eq!(
        (ep.actor.as_str(), ep.agent_session.as_deref()),
        ("cursor", Some("conv-1234567890"))
    );
    assert_eq!(ep.title, "Rename the helper");
    assert_eq!(ep.counts.prompts, 1);
    // The event names of Claude Code are read as those of Cursor's own hooks (section 4.2).
    assert_eq!(kinds(&all.events), ["prompt", "command", "session"]);
    assert!(all.events.iter().all(|e| e.actor == "cursor"));
    assert_eq!(all.events[1].detail["command"], "ls");
    assert_eq!(all.events[1].detail["failed"], false);
    assert_eq!(all.events[2].detail["phase"], "stop");
    assert_eq!(ep.state, "idle");
}

#[test]
fn interrupted_and_unparsed_failures_have_no_exit_code() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        "s",
        "PostToolUse",
        json!({"tool_name":"Bash","tool_input":{"command":"sleep 99"},"tool_response":{"interrupted":true,"stdout":"","stderr":""}}),
    );
    post(
        j,
        T0 + 1,
        &cwd,
        "s",
        "PostToolUseFailure",
        json!({"tool_name":"Bash","tool_input":{"command":"x"},"error":"Command timed out","is_interrupt":true}),
    );
    post(
        j,
        T0 + 2,
        &cwd,
        "s",
        "PostToolUseFailure",
        json!({"tool_name":"Edit","tool_input":{"file_path":"/x"},"error":"String not found"}),
    );
    post(
        j,
        T0 + 3,
        &cwd,
        "s",
        "PostToolUse",
        json!({"tool_name":"PowerShell","tool_input":{"command":"Get-Date"},"tool_response":{"stdout":"today"}}),
    );
    let events = j.since(&ws.id, 0, 100, T0 + 5).unwrap().events;
    assert_eq!(
        (
            events[0].detail["exitCode"].clone(),
            events[0].detail["failed"].clone()
        ),
        (Value::Null, json!(true))
    );
    assert_eq!(
        (
            events[1].detail["exitCode"].clone(),
            events[1].detail["failed"].clone()
        ),
        (Value::Null, json!(true))
    );
    assert_eq!(events[1].detail["output"], "Command timed out");
    assert_eq!(events[2].kind, "tool");
    assert_eq!(events[2].detail["failed"], true);
    assert_eq!(events[2].files, Vec::<String>::new());
    assert_eq!(
        (
            events[3].detail["exitCode"].clone(),
            events[3].detail["failed"].clone()
        ),
        (json!(0), json!(false))
    );
    assert_eq!(events[3].detail["durationMs"], Value::Null);
    let ep = &j.sessions(&ws.id, 5, None, None, T0 + 5).unwrap()[0];
    assert_eq!(
        (ep.counts.commands, ep.counts.failures, ep.counts.edits),
        (3, 3, 0)
    );
}

#[test]
fn episodes_page_by_started_time_newest_first_and_filter_by_session() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    // Two prompts in sess-a and one in sess-b: three episodes of section 22.2.
    for (at, id, prompt) in [
        (T0, "sess-a", "first"),
        (T0 + 10, "sess-b", "second"),
        (T0 + 20, "sess-a", "third"),
    ] {
        post(
            j,
            at,
            &cwd,
            id,
            "UserPromptSubmit",
            json!({ "prompt": prompt }),
        );
    }
    let first = j.episodes(&ws.id, 2, None, None, T0 + 50).unwrap();
    assert_eq!(
        first.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(),
        ["third", "second"]
    );
    assert_eq!(first.iter().map(|e| e.number).collect::<Vec<_>>(), [3, 2]);
    assert_eq!(
        first.iter().map(|e| e.via.as_deref()).collect::<Vec<_>>(),
        [Some("agent-ui"), Some("agent-ui")]
    );
    let next = j
        .episodes(&ws.id, 2, Some(first[1].started), None, T0 + 50)
        .unwrap();
    assert_eq!(
        next.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(),
        ["first"]
    );
    // The first prompt's episode ended at the second prompt of its session.
    assert_eq!(
        (next[0].state.as_str(), next[0].ended),
        ("done", Some(T0 + 20))
    );
    let a = first[0].session;
    let of_a = j.episodes(&ws.id, 10, None, Some(a), T0 + 50).unwrap();
    assert_eq!(
        of_a.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(),
        ["third", "first"]
    );
    assert!(of_a.iter().all(|e| e.session == a));
    assert!(j.episodes(&ws.id, 0, None, None, T0).is_err());
    assert!(j.episodes(&ws.id, 501, None, None, T0).is_err());
}

#[test]
fn sessions_page_by_updated_time_newest_first() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    for (n, id) in ["sess-a", "sess-b", "sess-c"].into_iter().enumerate() {
        post(
            j,
            T0 + 10 * n as i64,
            &cwd,
            id,
            "UserPromptSubmit",
            json!({"prompt": id}),
        );
    }
    let first = j.sessions(&ws.id, 2, None, None, T0 + 50).unwrap();
    assert_eq!(
        first.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(),
        ["sess-c", "sess-b"]
    );
    let records = j.episode_records(&ws.id, T0 + 50).unwrap();
    let number = |id: i64| records.iter().find(|e| e.session == id).map(|e| e.number);
    assert_eq!(
        first.iter().map(|e| number(e.id)).collect::<Vec<_>>(),
        [Some(3), Some(2)]
    );
    let next = j
        .sessions(&ws.id, 2, Some(first[1].updated), None, T0 + 50)
        .unwrap();
    assert_eq!(
        next.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(),
        ["sess-a"]
    );
    assert!(j.sessions(&ws.id, 0, None, None, T0).is_err());
    assert!(j.sessions(&ws.id, 501, None, None, T0).is_err());
}

#[test]
fn a_check_that_passed_says_so_and_other_commands_keep_their_wording() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    let ok = |command: &str| json!({"tool_name":"Bash","tool_input":{"command":command},"tool_response":{"stdout":"ok","stderr":"","interrupted":false}});
    let failure = |command: &str, error: &str| json!({"tool_name":"Bash","tool_input":{"command":command},"error":error});
    post(j, T0, &cwd, "s", "PostToolUse", ok("npm test"));
    post(
        j,
        T0 + 1,
        &cwd,
        "s",
        "PostToolUseFailure",
        failure("npm test -- checkout", "Exit code 1\nnope"),
    );
    post(
        j,
        T0 + 2,
        &cwd,
        "s",
        "PostToolUse",
        ok("cd app && cargo test --locked"),
    );
    post(j, T0 + 3, &cwd, "s", "PostToolUse", ok("ls -la"));
    post(
        j,
        T0 + 4,
        &cwd,
        "s",
        "PostToolUseFailure",
        failure("ls /nowhere", "Exit code 2\nmissing"),
    );
    post(
        j,
        T0 + 5,
        &cwd,
        "s",
        "PostToolUse",
        json!({"tool_name":"Bash","tool_input":{"command":"npm test"},"tool_response":{"interrupted":true,"stdout":""}}),
    );
    post(
        j,
        T0 + 6,
        &cwd,
        "s",
        "PostToolUseFailure",
        failure("cargo clippy", "Command timed out"),
    );
    post(
        j,
        T0 + 7,
        &cwd,
        "s",
        "PostToolUse",
        json!({"tool_name":"PowerShell","tool_input":{"command":"npm run lint"},"tool_response":{"stdout":"ok"}}),
    );
    let summaries: Vec<String> = j
        .since(&ws.id, 0, 100, T0 + 9)
        .unwrap()
        .events
        .into_iter()
        .filter(|e| e.kind == "command")
        .map(|e| e.summary)
        .collect();
    assert_eq!(
        summaries,
        [
            "Ran npm test (passed)",
            "Ran npm test -- checkout (exit 1)",
            "Ran cd app && cargo test --locked (passed)",
            "Ran ls -la",
            "Ran ls /nowhere (exit 2)",
            "Ran npm test (failed)",
            "Ran cargo clippy (failed)",
            "Ran npm run lint (passed)",
        ]
    );
}

/// What `journal.session` says of the edit the window shows (section 6.4), of the newest session.
fn shown(rig: &Rig, workspace: &str, now: i64) -> Value {
    let j = &rig.journal;
    let id = j.sessions(workspace, 10, None, None, now).unwrap()[0].id;
    let view = j.session(workspace, id, None, None, now).unwrap();
    // The diff is computed for the answer: no event of the journal holds it.
    assert!(view.events.iter().all(|e| e.detail.get("patch").is_none()));
    serde_json::to_value(view).unwrap()["editing"].clone()
}

/// One hook document of a `Write` whose result the hook captured as `after`.
fn wrote(
    j: &mut Journal,
    at: i64,
    cwd: &Path,
    session: &str,
    path: &Path,
    (before, after): (SpoolFile, SpoolFile),
    extra: Value,
) {
    for (phase, name, captured) in [
        ("pre", "PreToolUse", before),
        ("post", "PostToolUse", after),
    ] {
        let mut payload = hook(session, name, cwd, extra.clone());
        payload["tool_name"] = json!("Write");
        payload["tool_input"] = json!({ "file_path": path, "content": "dropped" });
        j.ingest_document(&doc(phase, at, cwd, payload, vec![captured]), None)
            .unwrap();
    }
}

fn read_tool(j: &mut Journal, at: i64, cwd: &Path, session: &str, path: &Path) {
    let input = json!({"tool_name": "Read", "tool_input": {"file_path": path}});
    post(j, at, cwd, session, "PostToolUse", input);
}

#[test]
fn the_window_gets_the_diff_of_the_edit_the_session_works_on() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let (a, b) = (cwd.join("src/a.ts"), cwd.join("src/b.ts"));
    let s = "s-editing";
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        s,
        "UserPromptSubmit",
        json!({"prompt": "Edit both"}),
    );
    assert_eq!(
        shown(&rig, &ws.id, T0 + 1),
        Value::Null,
        "nothing is edited yet"
    );

    let one = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
    let two = "1\n2\nthree\n4\n5\n6\n7\n8\n9\nten\n";
    fs::write(&a, one).unwrap();
    let j = &mut rig.journal;
    write_tool(j, T0 + 10, &cwd, s, &a, Some(one), two);
    let first = shown(&rig, &ws.id, T0 + 12);
    assert_eq!(first["path"], "src/a.ts");
    assert_eq!(first["tree"], "");
    // One line around each change, with its place in the file.
    assert_eq!(
        first["diff"],
        "@@ -2,3 +2,3 @@\n 2\n-3\n+three\n 4\n@@ -9,1 +9,2 @@\n 9\n+ten\n"
    );
    assert_eq!(
        (&first["more"], &first["deleted"]),
        (&json!(0), &json!(false))
    );
    assert_eq!(first["revertable"], true);
    let events = rig.journal.since(&ws.id, 0, 100, T0 + 12).unwrap().events;
    let edit = events.iter().find(|e| e.kind == "edit").unwrap();
    assert_eq!(first["event"], edit.id);
    assert_eq!(first["episode"].as_i64(), edit.episode);
    assert_eq!(first["at"], edit.at);
    assert_eq!(first["version"], edit.detail["version"]);
    assert_eq!((&first["added"], &first["removed"]), (&json!(2), &json!(1)));

    // The same file again within the same millisecond: the newest edit, with its own lines alone.
    let three = "1\n2\nthree\n4\n5\nsix\n7\n8\n9\nten\n";
    let j = &mut rig.journal;
    write_tool(j, T0 + 10, &cwd, s, &a, Some(two), three);
    let second = shown(&rig, &ws.id, T0 + 13);
    assert!(second["event"].as_i64() > first["event"].as_i64());
    assert_eq!(second["diff"], "@@ -5,3 +5,3 @@\n 5\n-6\n+six\n 7\n");

    // Another file: WHERE names it, and so does the row.
    let j = &mut rig.journal;
    write_tool(j, T0 + 20, &cwd, s, &b, None, "b\n");
    let made = shown(&rig, &ws.id, T0 + 22);
    assert_eq!(made["path"], "src/b.ts");
    assert_eq!(made["diff"], "@@ -0,0 +1,1 @@\n+b\n");

    // The first file is read again: WHERE names it, and its newest edit is shown.
    read_tool(&mut rig.journal, T0 + 30, &cwd, s, &a);
    assert_eq!(shown(&rig, &ws.id, T0 + 31)["event"], second["event"]);
    // A file the session never edited is read: the newest edit of the session.
    read_tool(&mut rig.journal, T0 + 40, &cwd, s, &cwd.join("src/c.ts"));
    assert_eq!(shown(&rig, &ws.id, T0 + 41)["event"], made["event"]);
}

#[test]
fn the_edit_is_named_however_few_events_are_read_and_not_with_an_earlier_page() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let a = cwd.join("src/a.ts");
    let s = "s-pages";
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        s,
        "UserPromptSubmit",
        json!({"prompt": "Edit"}),
    );
    write_tool(j, T0 + 10, &cwd, s, &a, None, "a\n");
    for i in 0..5 {
        read_tool(j, T0 + 20 + i, &cwd, s, &a);
    }
    let now = T0 + 30;
    let whole = shown(&rig, &ws.id, now);
    let j = &rig.journal;
    let id = j.sessions(&ws.id, 10, None, None, now).unwrap()[0].id;
    let last = serde_json::to_value(j.session(&ws.id, id, None, Some(1), now).unwrap()).unwrap();
    assert_eq!(last["events"].as_array().unwrap().len(), 1);
    assert_eq!(last["editing"], whole);
    // `Load earlier` pages back through the events: the window keeps the edit it has.
    let before = last["events"][0]["id"].as_i64();
    let page = serde_json::to_value(j.session(&ws.id, id, before, None, now).unwrap()).unwrap();
    assert!(page.get("editing").is_none(), "{page}");
}

#[test]
fn a_deleted_an_unreadable_and_an_unchanged_file_say_what_they_are() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let s = "s-kinds";
    post(
        &mut rig.journal,
        T0,
        &cwd,
        s,
        "UserPromptSubmit",
        json!({"prompt": "Edit"}),
    );

    // Only a patch of Codex takes a file away and says so.
    let gone = cwd.join("src/gone.ts");
    let patch = "*** Begin Patch\n*** Delete File: src/gone.ts\n*** End Patch\n";
    for (phase, name, text) in [
        ("pre", "PreToolUse", Some("x\ny\n")),
        ("post", "PostToolUse", None),
    ] {
        let mut payload = hook("s-codex", name, &cwd, json!({"tool_name": "apply_patch"}));
        payload["tool_input"] = json!({ "command": patch });
        let mut document = doc(phase, T0 + 10, &cwd, payload, vec![file(&gone, text)]);
        document.source = "codex".to_owned();
        rig.journal.ingest_document(&document, None).unwrap();
    }
    let deleted = shown(&rig, &ws.id, T0 + 11);
    assert_eq!(deleted["path"], "src/gone.ts");
    assert_eq!(deleted["diff"], "@@ -1,2 +0,0 @@\n-x\n-y\n");
    assert_eq!(deleted["deleted"], true);
    assert_eq!(deleted["revertable"], true);

    // Binary, or above 2 MiB: only the hash is stored, so there are no lines to show.
    let image = cwd.join("src/logo.png");
    let hashed = |text: &str| SpoolFile {
        text: None,
        ..file(&image, Some(text))
    };
    let files = (hashed("old"), hashed("new"));
    wrote(&mut rig.journal, T0 + 20, &cwd, s, &image, files, json!({}));
    let binary = shown(&rig, &ws.id, T0 + 21);
    assert_eq!(binary["path"], "src/logo.png");
    assert_eq!(
        (&binary["diff"], &binary["more"]),
        (&Value::Null, &json!(0))
    );
    assert_eq!(binary["revertable"]["code"], "changes.revertable.noVersion");

    // It was there and the hook could not read it: nobody knows which lines are new, and a revert
    // of this edit would have nothing to go back to.
    let locked = cwd.join("src/locked.ts");
    let unread = SpoolFile {
        text: None,
        hash: None,
        ..file(&locked, Some("x\n"))
    };
    let files = (unread, file(&locked, Some("x\ny\n")));
    wrote(
        &mut rig.journal,
        T0 + 25,
        &cwd,
        s,
        &locked,
        files,
        json!({}),
    );
    let unknown = shown(&rig, &ws.id, T0 + 26);
    assert_eq!(unknown["path"], "src/locked.ts");
    assert_eq!(unknown["diff"], Value::Null);
    assert_eq!(
        unknown["revertable"]["code"],
        "changes.revertable.noVersion"
    );

    // Line ends alone are no line of a diff, in the Changes tab and here.
    let ends = cwd.join("src/ends.ts");
    let files = (file(&ends, Some("a\nb\n")), file(&ends, Some("a\r\nb\r\n")));
    wrote(&mut rig.journal, T0 + 30, &cwd, s, &ends, files, json!({}));
    let same = shown(&rig, &ws.id, T0 + 31);
    assert_eq!(
        (&same["path"], &same["diff"]),
        (&json!("src/ends.ts"), &json!(""))
    );
}

#[test]
fn a_subagents_edit_is_the_sessions() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let s = "s-sub";
    let a = cwd.join("src/a.ts");
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        s,
        "UserPromptSubmit",
        json!({"prompt": "Edit"}),
    );
    let files = (file(&a, None), file(&a, Some("main\n")));
    wrote(j, T0 + 10, &cwd, s, &a, files, json!({"agent_id": "sub-1"}));
    let sub = shown(&rig, &ws.id, T0 + 11);
    assert_eq!(
        (&sub["path"], &sub["tree"]),
        (&json!("src/a.ts"), &json!(""))
    );
    assert_eq!(sub["diff"], "@@ -0,0 +1,1 @@\n+main\n");
}

#[test]
fn a_large_diff_is_cut_at_64_kib_and_says_how_much_is_missing() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let a = cwd.join("src/big.ts");
    let s = "s-large";
    let text: String = (0..5000)
        .map(|i| format!("const line{i} = {i};\n"))
        .collect();
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        s,
        "UserPromptSubmit",
        json!({"prompt": "Write it"}),
    );
    write_tool(j, T0 + 10, &cwd, s, &a, None, &text);
    let large = shown(&rig, &ws.id, T0 + 12);
    let diff = large["diff"].as_str().unwrap();
    assert!((60_000..=64 * 1024).contains(&diff.len()), "{}", diff.len());
    let (head, body) = diff.split_once('\n').unwrap();
    let sent = body.lines().count();
    // The head counts the lines that are there, so the page names the right place.
    assert_eq!(head, format!("@@ -0,0 +1,{sent} @@"));
    assert_eq!(large["more"], 5000 - sent);
    assert!(
        body.lines()
            .all(|l| l.starts_with("+const line") && l.ends_with(';'))
    );

    // One line longer than that: nothing of it is sent, and the count says so.
    write_tool(
        &mut rig.journal,
        T0 + 20,
        &cwd,
        s,
        &a,
        Some("x\n"),
        &"y".repeat(70_000),
    );
    let long = shown(&rig, &ws.id, T0 + 22);
    assert_eq!(long["diff"], "@@ -1,1 +0,0 @@\n-x\n");
    assert_eq!(long["more"], 1);
}

#[test]
fn the_persons_own_saves_are_no_edit_of_an_agent() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let root = rig.main.to_str().unwrap().to_owned();
    fs::write(rig.main.join("src/a.ts"), "mine\n").unwrap();
    rig.journal
        .record_vscode(&root, "src/a.ts", "mine\n", T0)
        .unwrap();
    assert_eq!(
        rig.journal
            .sessions(&ws.id, 10, None, None, T0 + 1)
            .unwrap()[0]
            .actor,
        "person"
    );
    assert_eq!(shown(&rig, &ws.id, T0 + 1), Value::Null);
}

#[test]
fn what_the_journal_no_longer_has_is_refused_with_a_code_for_the_persons_language() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let j = &rig.journal;
    let said = |error: lemonade_host::api::ApiError| (error.coded.unwrap().code, error.message);
    let code = |code: &str, text: &str| (code.to_owned(), text.to_owned());
    assert_eq!(
        said(j.session(&ws, 99, None, None, T0).unwrap_err()),
        code(
            "session.refused.unknown",
            "This conversation is not in the records."
        )
    );
    assert_eq!(
        said(j.session("none", 1, None, None, T0).unwrap_err()),
        code(
            "changes.refused.unknownWorkspace",
            "This project is not in the records."
        )
    );
    assert_eq!(
        said(j.episode(&ws, 99, T0).unwrap_err()),
        code(
            "changes.refused.unknownEpisode",
            "This work is not in the records."
        )
    );
    assert_eq!(
        said(j.version(&ws, 99).unwrap_err()),
        code("changes.refused.unknownVersion", "Unknown version.")
    );
    // Only a program sends this: no code.
    let limit = j.session(&ws, 99, None, Some(0), T0).unwrap_err();
    assert!(limit.coded.is_none(), "{}", limit.message);
}

/// Section 3.1: `number` is that of the session's newest episode, as `#14` names it everywhere.
#[test]
fn a_session_has_the_number_of_its_newest_episode_and_none_before_the_first() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    let number_of = |j: &Journal, agent: &str| -> Value {
        let since = serde_json::to_value(j.since(&ws, 0, 1000, T0 + 1_000).unwrap()).unwrap();
        let sessions = since["sessions"].as_array().unwrap();
        let session = sessions.iter().find(|s| s["agentSession"] == agent);
        session
            .expect("the session")
            .get("number")
            .cloned()
            .unwrap_or(json!("absent"))
    };
    let prompt = |j: &mut Journal, at: i64, agent: &str, text: &str| {
        post(
            j,
            at,
            &cwd,
            agent,
            "UserPromptSubmit",
            json!({ "prompt": text }),
        );
    };
    for (n, agent) in ["first", "second"].into_iter().enumerate() {
        post(
            j,
            T0 + n as i64,
            &cwd,
            agent,
            "SessionStart",
            json!({"source": "startup"}),
        );
        assert_eq!(number_of(j, agent), Value::Null);
    }
    prompt(j, T0 + 10, "first", "Add a limit");
    prompt(j, T0 + 20, "second", "Write the notes");
    let before = (number_of(j, "first"), number_of(j, "second"));
    prompt(j, T0 + 30, "first", "Now test it");
    let since = j.since(&ws, 0, 1000, T0 + 1_000).unwrap();
    let newest = since.episodes.iter().max_by_key(|e| e.started).unwrap();
    assert_eq!(number_of(j, "first"), json!(newest.number));
    assert_ne!(number_of(j, "first"), before.0);
    // The other session keeps its own: the number is no count of the workspace.
    assert_eq!(number_of(j, "second"), before.1);
}
