//! D4–D16 of docs/extension.md section 7.10.
use super::support::*;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

const SECOND: Duration = Duration::from_secs(1);

fn start(
    client: &mut Client,
    workspace: &str,
    tool: &str,
    prompt: &str,
    change: &str,
) -> (i64, i64) {
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": prompt, "change": change}),
    );
    (
        started["session"].as_i64().unwrap(),
        started["episode"].as_i64().unwrap(),
    )
}

fn of_session(events: &[Value], session: i64) -> Vec<Value> {
    events
        .iter()
        .filter(|e| e["session"] == json!(session))
        .cloned()
        .collect()
}

fn kinds(events: &[Value], kind: &str) -> Vec<Value> {
    events
        .iter()
        .filter(|e| e["kind"] == kind)
        .cloned()
        .collect()
}

fn name(tool: &str) -> &'static str {
    if tool == "codex" { "codex" } else { "claude" }
}

#[test]
fn a_claude_write_of_a_tracked_file_is_an_edit_that_reverts_to_the_old_text() {
    let mut rig = Rig::new();
    let old = "first\nold line\nlast\n";
    let new = "first\nnew line\nanother line\nlast\n";
    fs::write(rig.repo.join("README.md"), old).unwrap();
    for args in [
        vec!["add", "README.md"],
        vec![
            "-c",
            "user.name=LEMON",
            "-c",
            "user.email=person@example.invalid",
            "commit",
            "-qm",
            "Synthetic baseline",
        ],
    ] {
        let mut git = Command::new("git");
        git.current_dir(&rig.repo).args(args);
        for (key, value) in rig.env() {
            git.env(key, value);
        }
        assert!(git.status().unwrap().success());
    }
    rig.scenario(
        "claude",
        json!({"hooks": true, "steps": [
            {"expect": "user"},
            {"write": {"path": "README.md", "text": new}},
            {"write": {"path": "created.txt", "text": "new file\n"}},
            {"result": "Updated README."}
        ]}),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, episode) = start(
        &mut client,
        &workspace,
        "claude-code",
        "Update README",
        "tracked-write",
    );
    client.wait_state(session, "idle", 15 * SECOND);
    let written = rig
        .traffic("out")
        .into_iter()
        .find(|line| line["tool_use_result"]["type"] == "update")
        .expect("the Write update result");
    assert_eq!(written["tool_use_result"]["originalFile"], old);
    assert_eq!(written["tool_use_result"]["content"], new);
    assert_eq!(
        written["tool_use_result"]["structuredPatch"],
        json!([{
            "oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 4,
            "lines": [" first", "-old line", "+new line", "+another line", " last"]
        }])
    );
    let edits = kinds(&of_session(&client.events(&workspace), session), "edit");
    assert_eq!(edits.len(), 2, "{edits:?}");
    let updated = edits
        .iter()
        .find(|e| e["detail"]["path"] == "README.md")
        .unwrap();
    assert_eq!(updated["detail"]["added"], 2, "{edits:?}");
    assert_eq!(updated["detail"]["removed"], 1, "{edits:?}");
    let created = edits
        .iter()
        .find(|e| e["detail"]["path"] == "created.txt")
        .unwrap();
    assert_eq!(created["detail"]["added"], 1, "{edits:?}");
    assert_eq!(created["detail"]["removed"], 0, "{edits:?}");
    let preview = client.ok(
        "revert.preview",
        json!({"workspace": workspace, "target": {"kind": "episode", "episode": episode}}),
    );
    assert_eq!(preview["ok"], true, "{preview}");
    client.ok("revert.apply", json!({"workspace": workspace, "preview": preview["id"], "digest": preview["digest"], "retire": [], "change": "tracked-write-revert"}));
    assert_eq!(fs::read_to_string(rig.repo.join("README.md")).unwrap(), old);
    assert!(!rig.repo.join("created.txt").exists());
}

#[test]
fn a_claude_edit_result_uses_its_original_text_without_a_hook_capture() {
    let mut rig = Rig::new();
    let path = rig.repo.join("README.md");
    let before = "first\nold line\nlast\n";
    let after = "first\nnew line\nlast\n";
    fs::write(&path, before).unwrap();
    rig.scenario("claude", json!([
        {"expect": "user"},
        {"emit": {"type": "assistant", "session_id": "{{session}}", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "id": "synthetic-edit", "name": "Edit", "input": {"file_path": path, "old_string": "old line", "new_string": "new line"}}
        ]}}},
        {"expect": "steer"},
        {"emit": {"type": "user", "session_id": "{{session}}", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "synthetic-edit", "content": "The file has been updated successfully."}
        ]}, "tool_use_result": {"filePath": path, "originalFile": before, "oldString": "old line", "newString": "new line", "structuredPatch": [{"oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 3, "lines": [" first", "-old line", "+new line", " last"]}], "userModified": false, "replaceAll": false}}},
        {"result": "Edited README."}
    ]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, episode) = start(
        &mut client,
        &workspace,
        "claude-code",
        "Edit README",
        "edit-write",
    );
    wait_for(15 * SECOND, "Edit tool use", || {
        rig.position("out", |line| {
            line["message"]["content"][0]["id"] == "synthetic-edit"
        })
    });
    // The scenario waits for the steer before emitting the tool's result. Write the same
    // text that the simulated Edit tool has just written to disk.
    fs::write(&path, after).unwrap();
    client.ok(
        "session.send",
        json!({"session": session, "text": "Continue", "change": "edit-steer"}),
    );
    client.wait_state(session, "idle", 15 * SECOND);
    let edits = kinds(&of_session(&client.events(&workspace), session), "edit");
    assert_eq!(edits.len(), 1, "{edits:?}");
    assert_eq!(edits[0]["detail"]["added"], 1, "{edits:?}");
    assert_eq!(edits[0]["detail"]["removed"], 1, "{edits:?}");
    let preview = client.ok(
        "revert.preview",
        json!({"workspace": workspace, "target": {"kind": "edit", "event": edits[0]["id"]}}),
    );
    assert_eq!(preview["ok"], true, "{preview}, episode {episode}");
    client.ok("revert.apply", json!({"workspace": workspace, "preview": preview["id"], "digest": preview["digest"], "retire": [], "change": "edit-revert"}));
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
}

/// D4 and D5: start, a steer during the first turn, a second turn.
fn two_turns_and_a_steer(tool: &str) {
    let mut rig = Rig::new();
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"},
            {"text": "Starting."},
            {"expect": "steer"},
            {"write": {"path": "a.txt", "text": "one\n"}},
            {"result": "First done."},
            {"expect": "user"},
            {"write": {"path": "b.txt", "text": "two\n"}},
            {"result": "Second done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(&mut client, &workspace, tool, "Write a.txt", "d-start");
    // The stand-in waits for the steer, so the turn runs until it comes.
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Also mind the second line.", "change": "d-steer"}),
    );
    assert_eq!(sent["delivered"], "steer", "{sent}");
    client.wait_state(session, "idle", 15 * SECOND);
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Now write b.txt", "change": "d-second"}),
    );
    assert_eq!(sent["delivered"], "turn", "{sent}");
    client.wait_state(session, "idle", 15 * SECOND);

    let list = client.ok("session.list", json!({"workspace": workspace}));
    assert_eq!(list["sessions"].as_array().unwrap().len(), 1, "{list}");
    let shown = client.show(session);
    let episodes = shown["episodes"].as_array().unwrap();
    let mut vias: Vec<&str> = episodes
        .iter()
        .map(|e| e["via"].as_str().unwrap_or(""))
        .collect();
    assert_eq!(episodes.len(), 3, "{shown}");
    vias.sort_unstable();
    assert_eq!(vias, ["lemon", "lemon", "steer"], "{shown}");
    let events = of_session(&client.events(&workspace), session);
    let prompts = kinds(&events, "prompt");
    let prompt_vias: Vec<&str> = prompts
        .iter()
        .map(|p| p["detail"]["via"].as_str().unwrap_or(""))
        .collect();
    assert_eq!(prompt_vias, ["lemon", "steer", "lemon"], "{prompts:?}");
    assert!(
        prompts[0]["detail"]["text"]
            .as_str()
            .unwrap()
            .ends_with("Write a.txt"),
        "{prompts:?}"
    );
    assert_eq!(prompts[1]["detail"]["text"], "Also mind the second line.");
    assert_eq!(fs::read_to_string(rig.repo.join("a.txt")).unwrap(), "one\n");
    assert_eq!(fs::read_to_string(rig.repo.join("b.txt")).unwrap(), "two\n");
    let edits = kinds(&events, "edit");
    assert_eq!(edits.len(), 2, "{edits:?}");
    let finals: Vec<Value> = kinds(&events, "message")
        .into_iter()
        .filter(|m| m["detail"]["phase"] == "final")
        .collect();
    assert_eq!(finals.len(), 2, "{events:?}");
    assert_eq!(rig.agent_pids().len(), 1, "one process");
    if tool == "codex" {
        let steer = rig
            .traffic("in")
            .into_iter()
            .find(|m| m["method"] == "turn/steer")
            .expect("turn/steer");
        let started = rig
            .traffic("out")
            .into_iter()
            .find(|m| m["method"] == "turn/started")
            .expect("turn/started");
        assert_eq!(
            steer["params"]["expectedTurnId"],
            started["params"]["turn"]["id"]
        );
    }
    client.ok(
        "session.stop",
        json!({"session": session, "change": "d-stop"}),
    );
}

#[test]
fn d4_claude_code_start_two_turns_and_a_steer_are_one_session_with_three_episodes() {
    two_turns_and_a_steer("claude-code");
}

#[test]
fn d5_codex_start_two_turns_and_a_steer_are_one_session_with_three_episodes() {
    two_turns_and_a_steer("codex");
}

/// D6: a turn that holds 30 s is interrupted, then the session goes on.
fn interrupt_a_long_turn(tool: &str) {
    let mut rig = Rig::new();
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"},
            {"sleep": 30_000},
            {"result": "Too late."},
            {"expect": "user"},
            {"result": "Second."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(&mut client, &workspace, tool, "Hold on", "i-start");
    client.wait_state(session, "running", 10 * SECOND);
    wait_for(10 * SECOND, "the turn to start", || {
        (tool != "codex"
            || rig
                .position("out", |m| m["method"] == "turn/started")
                .is_some())
        .then_some(())
    });
    let asked = Instant::now();
    client.ok(
        "session.interrupt",
        json!({"session": session, "change": "i-int"}),
    );
    client.wait_state(session, "idle", 3 * SECOND);
    assert!(asked.elapsed() < 3 * SECOND);
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Go on", "change": "i-next"}),
    );
    assert_eq!(sent["delivered"], "turn", "{sent}");
    client.wait_state(session, "idle", 10 * SECOND);
    let events = of_session(&client.events(&workspace), session);
    let finals: Vec<Value> = kinds(&events, "message")
        .into_iter()
        .filter(|m| m["detail"]["phase"] == "final")
        .collect();
    assert_eq!(
        finals.last().unwrap()["detail"]["text"],
        "Second.",
        "{events:?}"
    );
    assert_eq!(rig.agent_pids().len(), 1, "the same process goes on");
    let shown = client.show(session);
    assert_eq!(shown["episodes"][0]["state"], "interrupted", "{shown}");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "i-stop"}),
    );
}

#[test]
fn d6_claude_code_interrupt_ends_a_long_turn_within_3_seconds_and_the_session_goes_on() {
    interrupt_a_long_turn("claude-code");
}

#[test]
fn d6_codex_interrupt_ends_a_long_turn_within_3_seconds_and_the_session_goes_on() {
    interrupt_a_long_turn("codex");
}

/// D7: stop ends the session and its process group.
fn stop_a_running_turn(tool: &str) {
    let mut rig = Rig::new();
    rig.scenario(name(tool), json!([{"expect": "user"}, {"run": "sleep 30"}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(&mut client, &workspace, tool, "Run long", "s-start");
    let shown = client.wait_state(session, "running", 10 * SECOND);
    let pid = u32::try_from(shown["session"]["process"]["pid"].as_i64().unwrap()).unwrap();
    wait_for(10 * SECOND, "the command to start", || {
        rig.position("out", |m| {
            m["method"] == "item/started" || m["message"]["content"][0]["type"] == "tool_use"
        })
        .map(|_| ())
    });
    let asked = Instant::now();
    let stopped = client.ok(
        "session.stop",
        json!({"session": session, "change": "s-stop"}),
    );
    assert_eq!(stopped["id"], json!(session), "{stopped}");
    client.wait_state(session, "ended", 12 * SECOND);
    wait_for(12 * SECOND, "the process group to end", || {
        (!group_alive(&rig, pid)).then_some(())
    });
    assert!(asked.elapsed() < 12 * SECOND);
    let shown = client.show(session);
    assert_eq!(shown["session"]["state"], "ended", "{shown}");
}

#[test]
fn d7_claude_code_stop_ends_the_session_and_its_process_group() {
    stop_a_running_turn("claude-code");
}

#[test]
fn d7_codex_stop_ends_the_session_and_its_process_group() {
    stop_a_running_turn("codex");
}

/// The model of the session itself, which its process names too.
fn shown_model(shown: &Value) -> Value {
    shown["session"]["model"].clone()
}

/// D8: an ended session resumes in the same session, with LEMON's tools, the model, the effort
/// and the mode it had.
fn resume_an_ended_session(tool: &str) {
    let mut rig = Rig::new();
    rig.scenario(name(tool), json!([{"expect": "user"}, {"result": "One."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let model = "synthetic-model";
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "First", "change": "r-start", "model": model, "effort": "high"}),
    );
    let session = started["session"].as_i64().unwrap();
    let shown = client.wait_state(session, "idle", 10 * SECOND);
    assert_eq!(shown["session"]["process"]["effort"], "high", "{shown}");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "r-stop"}),
    );
    let shown = client.wait_state(session, "ended", 12 * SECOND);
    let agent = shown["session"]["agentSession"]
        .as_str()
        .unwrap()
        .to_owned();
    let resumed = client.ok(
        "session.resume",
        json!({"session": session, "change": "r-resume"}),
    );
    assert_eq!(resumed["id"], json!(session), "{resumed}");
    let shown = client.wait_state(session, "idle", 10 * SECOND);
    let process = &shown["session"]["process"];
    assert_eq!(process["mode"], "direct", "{shown}");
    assert_eq!(process["effort"], "high", "{shown}");
    assert_eq!(process["model"], shown_model(&shown), "{shown}");
    assert_eq!(process.get("notice"), None, "LEMON's tools are there");
    let argvs = rig.agent_argvs();
    assert_eq!(argvs.len(), 2, "{argvs:?}");
    // LEMON's MCP server of the resumed session names this session, as in the new one.
    let lemon = |config: &Value| {
        let args = config["args"].as_array().unwrap();
        let at = args.iter().position(|a| a == "--session").unwrap();
        assert_eq!(args[at + 1], json!(session.to_string()), "{config}");
    };
    if tool == "codex" {
        let resume = rig
            .traffic("in")
            .into_iter()
            .find(|m| m["method"] == "thread/resume")
            .expect("thread/resume");
        assert_eq!(resume["params"]["threadId"], json!(agent));
        lemon(&resume["params"]["config"]["mcp_servers"]["lemonade"]);
        let start = rig
            .traffic("in")
            .into_iter()
            .find(|m| m["method"] == "thread/start")
            .expect("thread/start");
        for same in [
            "config",
            "cwd",
            "approvalPolicy",
            "sandbox",
            "approvalsReviewer",
        ] {
            assert_eq!(resume["params"][same], start["params"][same], "{same}");
        }
        let turns: Vec<Value> = rig
            .traffic("in")
            .into_iter()
            .filter(|m| m["method"] == "turn/start")
            .collect();
        assert_eq!(turns.len(), 2, "{turns:?}");
        for turn in turns {
            assert_eq!(turn["params"]["effort"], "high", "{turn}");
            assert_eq!(turn["params"]["model"], model, "{turn}");
        }
        let ready = rig
            .traffic("out")
            .iter()
            .filter(|m| {
                m["method"] == "mcpServer/startupStatus/updated"
                    && m["params"]["name"] == "lemonade"
                    && m["params"]["status"] == "ready"
            })
            .count();
        assert_eq!(ready, 2, "the server of each process");
    } else {
        let second = &argvs[1];
        let at = second
            .iter()
            .position(|a| a == "--resume")
            .expect("--resume");
        assert_eq!(second[at + 1], agent);
        for argv in &argvs {
            let of = |flag: &str| {
                let at = argv.iter().position(|a| a == flag);
                argv[at.unwrap_or_else(|| panic!("no {flag} in {argv:?}")) + 1].clone()
            };
            let config: Value = serde_json::from_str(&of("--mcp-config")).unwrap();
            lemon(&config["mcpServers"]["lemonade"]);
            assert_eq!(of("--effort"), "high");
            assert_eq!(of("--permission-mode"), "default");
        }
        assert!(!second.iter().any(|a| a == "--session-id"), "{second:?}");
    }
    let list = client.ok("session.list", json!({"workspace": workspace}));
    assert_eq!(list["sessions"].as_array().unwrap().len(), 1, "{list}");
    let shown = client.show(session);
    assert_eq!(shown["session"]["agentSession"], json!(agent));
    client.ok(
        "session.stop",
        json!({"session": session, "change": "r-stop-2"}),
    );
}

#[test]
fn d8_claude_code_resume_passes_resume_and_keeps_the_session() {
    resume_an_ended_session("claude-code");
}

#[test]
fn d8_codex_resume_sends_thread_resume_and_keeps_the_session() {
    resume_an_ended_session("codex");
}

#[test]
fn d9_the_same_change_twice_returns_the_stored_result_and_acts_once() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, {"result": "A."}, {"expect": "user"}, {"result": "B."}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let params = json!({"workspace": workspace, "tool": "claude-code", "mode": "direct", "prompt": "Once", "change": "same-start"});
    let first = client.ok("session.start", params.clone());
    let again = client.ok("session.start", params);
    assert_eq!(first, again);
    let session = first["session"].as_i64().unwrap();
    client.wait_state(session, "idle", 10 * SECOND);
    let send = json!({"session": session, "text": "Once more", "change": "same-send"});
    let first = client.ok("session.send", send.clone());
    let again = client.ok("session.send", send);
    assert_eq!(first, again);
    client.wait_state(session, "idle", 10 * SECOND);
    let stop = json!({"session": session, "change": "same-stop"});
    let first = client.ok("session.stop", stop.clone());
    let again = client.ok("session.stop", stop);
    assert_eq!(first, again);
    // A different request with a used change is a conflict.
    let (kind, _) = client.refused(
        "session.send",
        json!({"session": session, "text": "Other", "change": "same-send"}),
    );
    assert_eq!(kind, "conflict");
    assert_eq!(rig.agent_pids().len(), 1);
    let sent: Vec<Value> = rig
        .traffic("in")
        .into_iter()
        .filter(|m| m["message"]["content"] == "Once more")
        .collect();
    assert_eq!(sent.len(), 1, "{sent:?}");
    let events = of_session(&client.events(&workspace), session);
    let prompts: Vec<Value> = kinds(&events, "prompt")
        .into_iter()
        .filter(|p| p["detail"]["text"] == "Once more")
        .collect();
    assert_eq!(prompts.len(), 1, "{prompts:?}");
}

#[test]
fn d10_connected_hooks_and_the_stream_make_one_session_with_one_event_per_call() {
    let mut rig = Rig::new();
    rig.scenario(
        "claude",
        json!({"hooks": true, "steps": [
            {"expect": "user"},
            {"write": {"path": "c.txt", "text": "x\n"}},
            {"run": "echo ok"},
            {"result": "Done."}
        ]}),
    );
    // Connect Claude Code: the same hooks in the workspace file, so each runs twice.
    let hooks = lemonade_host::session::claude::hooks(BIN, &rig.root.display().to_string());
    fs::create_dir_all(rig.repo.join(".claude")).unwrap();
    fs::write(
        rig.repo.join(".claude/settings.local.json"),
        json!({"hooks": hooks}).to_string(),
    )
    .unwrap();
    old(&rig.repo.join(".claude/settings.local.json"));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(
        &mut client,
        &workspace,
        "claude-code",
        "Write c.txt and run echo",
        "h-start",
    );
    client.wait_state(session, "idle", 20 * SECOND);
    let hook_runs = rig
        .log_lines()
        .iter()
        .filter(|l| l["kind"] == "hook")
        .count();
    assert!(
        hook_runs >= 12,
        "the hooks ran from both files: {hook_runs}"
    );
    // The spool is ingested every 250 ms; wait until it is empty and settled.
    let spool = rig.root.join("spool");
    wait_for(10 * SECOND, "the spool to drain", || {
        let empty = fs::read_dir(&spool).map_or(true, |d| {
            d.flatten()
                .all(|e| !e.file_name().to_string_lossy().ends_with(".json"))
        });
        empty.then_some(())
    });
    std::thread::sleep(SECOND);
    let list = client.ok("session.list", json!({"workspace": workspace}));
    assert_eq!(list["sessions"].as_array().unwrap().len(), 1, "{list}");
    let events = client.events(&workspace);
    assert!(
        events.iter().all(|e| e["session"] == json!(session)),
        "{events:?}"
    );
    assert_eq!(kinds(&events, "edit").len(), 1, "{events:?}");
    assert_eq!(kinds(&events, "command").len(), 1, "{events:?}");
    assert_eq!(kinds(&events, "prompt").len(), 1, "{events:?}");
    let finals: Vec<Value> = kinds(&events, "message")
        .into_iter()
        .filter(|m| m["detail"]["phase"] == "final")
        .collect();
    assert_eq!(finals.len(), 1, "{events:?}");
    let command = &kinds(&events, "command")[0];
    assert_eq!(command["detail"]["exitCode"], 0, "{command}");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "h-stop"}),
    );
}

#[test]
fn d11_a_killed_host_leaves_the_session_interrupted_its_approvals_expired_and_no_process() {
    let mut rig = Rig::new();
    rig.scenario("claude", json!([{"expect": "user"}, {"sleep": 30_000}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(&mut client, &workspace, "claude-code", "Hold", "k-start");
    let shown = client.wait_state(session, "running", 10 * SECOND);
    let pid = u32::try_from(shown["session"]["process"]["pid"].as_i64().unwrap()).unwrap();
    drop(client);
    rig.kill_host();
    wait_for(10 * SECOND, "the agent to end with the host", || {
        (!group_alive(&rig, pid)).then_some(())
    });
    {
        let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
        db.busy_timeout(Duration::from_secs(5)).unwrap();
        let seq: i64 = db
            .query_row("SELECT COALESCE(MAX(seq), 0) + 1 FROM sessions", [], |r| {
                r.get(0)
            })
            .unwrap();
        db.execute(
            "INSERT INTO approvals(id, workspace, session, episode, tool, kind, tool_name, call, link, title, detail, risk, state, requested, seq)
             VALUES ('apr-1', ?1, ?2, NULL, 'claude-code', 'tool', 'Bash', NULL, NULL, 'Run ls', '{}', '[]', 'pending', 1, ?3)",
            rusqlite::params![workspace, session, seq + 1000],
        )
        .unwrap();
    }
    let mut client = rig.serve();
    let shown = client.show(session);
    assert_eq!(
        shown["session"]["process"]["state"], "interrupted",
        "{shown}"
    );
    assert_eq!(shown["session"]["state"], "ended", "{shown}");
    let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    let state: String = db
        .query_row("SELECT state FROM approvals WHERE id='apr-1'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(state, "expired");
    let events = of_session(&client.events(&workspace), session);
    assert!(
        kinds(&events, "session")
            .iter()
            .any(|e| e["detail"]["phase"] == "interrupted"),
        "{events:?}"
    );
    assert!(!group_alive(&rig, pid));
}

/// Every character a launcher of the person's own (a `.cmd` shim on Windows) could mangle.
const AWKWARD: &str = "say \"hi\" 100% %PATH% %%x%% ^caret & amp | pipe < in > out ! (a) 'b'";

fn typed(m: &Value) -> Option<String> {
    m["message"]["content"]
        .as_str()
        .or_else(|| m["params"]["input"][0]["text"].as_str())
        .map(str::to_owned)
}

/// D4 with the characters of `AWKWARD` and line breaks in the prompt.
fn prompt_with_awkward_characters(tool: &str) {
    let mut rig = Rig::new();
    rig.scenario(name(tool), json!([{"expect": "user"}, {"result": "Done."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let prompt = format!("{AWKWARD}\nsecond line\r\nthird line\n\n\"{AWKWARD}\"");
    let (session, _) = start(&mut client, &workspace, tool, &prompt, "w-start");
    client.wait_state(session, "idle", 20 * SECOND);
    let sent = rig.traffic("in");
    assert!(
        sent.iter()
            .filter_map(typed)
            .any(|text| text.contains(&prompt)),
        "the agent did not read the prompt unchanged: {sent:?}"
    );
    let shown = client.show(session);
    assert_eq!(shown["session"]["state"], "idle", "{shown}");
    let events = of_session(&client.events(&workspace), session);
    let stored = kinds(&events, "prompt");
    assert_eq!(stored[0]["detail"]["text"], json!(prompt), "{stored:?}");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "w-stop"}),
    );
}

#[test]
fn w1_claude_code_a_prompt_with_quotes_percent_caret_ampersand_pipe_and_line_breaks_reaches_the_agent_unchanged()
 {
    prompt_with_awkward_characters("claude-code");
}

#[test]
fn w1_codex_a_prompt_with_quotes_percent_caret_ampersand_pipe_and_line_breaks_reaches_the_agent_unchanged()
 {
    prompt_with_awkward_characters("codex");
}

/// The argv of Claude Code carries the model and the effort the person typed. They go through
/// the launcher on the command line, where a `.cmd` shim would break an argument that Rust
/// does not quote for `cmd.exe`.
#[test]
fn w2_the_arguments_of_claude_code_with_quotes_percent_caret_ampersand_and_pipe_reach_it_unchanged()
{
    // `|` cannot be in a Windows file name; the root has the other characters and a space.
    let mut rig = Rig::named("r %USERPROFILE% ^ & x");
    rig.scenario("claude", json!([{"expect": "user"}, {"result": "Done."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let model = format!(r"{AWKWARD} \ trailing\");
    let effort = "%USERPROFILE% & echo pwned | x ^ y";
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct", "prompt": "Hi", "change": "w2-start", "model": model, "effort": effort}),
    );
    let session = started["session"].as_i64().unwrap();
    client.wait_state(session, "idle", 20 * SECOND);
    let argvs = rig.agent_argvs();
    assert_eq!(argvs.len(), 1, "{argvs:?}");
    for (flag, value) in [("--model", model.as_str()), ("--effort", effort)] {
        let at = argvs[0]
            .iter()
            .position(|a| a == flag)
            .unwrap_or_else(|| panic!("no {flag} in {:?}", argvs[0]));
        assert_eq!(argvs[0][at + 1], value);
    }
    // The JSON arguments (hooks, MCP server) arrive whole, with their quotes.
    for flag in ["--mcp-config", "--settings"] {
        let at = argvs[0].iter().position(|a| a == flag).unwrap();
        let parsed: Value = serde_json::from_str(&argvs[0][at + 1])
            .unwrap_or_else(|e| panic!("{flag} is not JSON any more: {e}: {}", argvs[0][at + 1]));
        assert!(parsed.is_object(), "{parsed}");
        if flag == "--mcp-config" {
            let args = parsed["mcpServers"]["lemonade"]["args"].as_array().unwrap();
            let root = rig.root.display().to_string().replace('\\', "/");
            assert!(
                args.iter().any(|a| a == &json!(root)),
                "{args:?} lacks {root}"
            );
        }
    }
    assert!(
        !rig.repo.join("pwned").exists() && !rig.dir.path().join("pwned").exists(),
        "an argument ran as a command"
    );
    client.ok(
        "session.stop",
        json!({"session": session, "change": "w2-stop"}),
    );
}

#[test]
fn d12_providers_off_without_a_bin_dir_is_unsupported_and_spawns_nothing() {
    let mut rig = Rig::new();
    rig.no_bin_dir = true;
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    for tool in ["claude-code", "codex"] {
        let (kind, message) = client.refused(
            "session.start",
            json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Hi", "change": format!("off-{tool}")}),
        );
        assert_eq!(kind, "unsupported", "{message}");
        assert_eq!(message, "LEMON starts no agents on this computer.");
    }
    assert!(rig.log_lines().is_empty(), "nothing ran");
}

#[test]
fn d13_a_failing_login_check_is_invalid_with_the_sentence_and_spawns_no_agent() {
    let mut rig = Rig::new();
    rig.scenario("claude", json!({"login": false, "steps": []}));
    rig.scenario("codex", json!({"login": false, "steps": []}));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let cases = [
        (
            "claude-code",
            "Claude Code is not signed in. Run claude in a terminal and sign in, then start again.",
        ),
        (
            "codex",
            "Codex is not signed in. Run codex login in a terminal, then start again.",
        ),
    ];
    for (tool, sentence) in cases {
        let (kind, message) = client.refused(
            "session.start",
            json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Hi", "change": format!("login-{tool}")}),
        );
        assert_eq!(kind, "invalid");
        assert_eq!(message, sentence);
    }
    assert!(rig.agent_pids().is_empty(), "{:?}", rig.log_lines());
    let list = client.ok("session.list", json!({"workspace": workspace}));
    assert!(list["sessions"].as_array().unwrap().is_empty(), "{list}");
}

/// D14: pause waits for the running call, then interrupts; continue sends "Continue.".
fn pause_at_the_safe_point(tool: &str) {
    let mut rig = Rig::new();
    rig.scenario(
        name(tool),
        json!([
            {"expect": "user"},
            {"run": "sleep 1; echo done > p.txt"},
            {"sleep": 2000},
            {"result": "Should not come."},
            {"expect": "user"},
            {"result": "Continued."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let (session, _) = start(&mut client, &workspace, tool, "Make p.txt", "p-start");
    let running_call = |m: &Value| {
        (m["method"] == "item/started" && m["params"]["item"]["type"] == "commandExecution")
            || m["message"]["content"][0]["type"] == "tool_use"
    };
    wait_for(10 * SECOND, "the call to run", || {
        rig.position("out", running_call).map(|_| ())
    });
    // The stand-in's log shows the line before the host has read it, and a pause the host has
    // not seen a call for interrupts at once: wait for the call in the journal, which the reader
    // stores while it holds the driver (so the pause waits for it).
    wait_for(10 * SECOND, "the host to see the call", || {
        let events = of_session(&client.events(&workspace), session);
        (!kinds(&events, "command").is_empty()).then_some(())
    });
    let paused = client.ok(
        "session.pause",
        json!({"session": session, "change": "p-pause"}),
    );
    assert_eq!(paused["process"]["state"], "pausing", "{paused}");
    client.wait_state(session, "paused", 10 * SECOND);
    assert_eq!(
        fs::read_to_string(rig.repo.join("p.txt")).unwrap(),
        "done\n",
        "the call's effect is complete"
    );
    let call_done = rig
        .position("out", |m| {
            (m["method"] == "item/completed" && m["params"]["item"]["type"] == "commandExecution")
                || m["message"]["content"][0]["type"] == "tool_result"
        })
        .expect("the call completed");
    let interrupt = rig
        .position("in", |m| {
            m["method"] == "turn/interrupt" || m["type"] == "control_request"
        })
        .expect("the interrupt");
    assert!(
        interrupt > call_done,
        "the interrupt came after the call ended"
    );
    let events = of_session(&client.events(&workspace), session);
    assert!(
        kinds(&events, "session")
            .iter()
            .any(|e| e["detail"]["phase"] == "paused"),
        "{events:?}"
    );
    let continued = client.ok(
        "session.continue",
        json!({"session": session, "change": "p-continue"}),
    );
    assert_eq!(continued["id"], json!(session), "{continued}");
    client.wait_state(session, "idle", 10 * SECOND);
    let sent = rig.traffic("in");
    let text_of = |m: &Value| {
        m["message"]["content"]
            .as_str()
            .or_else(|| m["params"]["input"][0]["text"].as_str())
            .map(str::to_owned)
    };
    assert!(
        sent.iter().filter_map(text_of).any(|t| t == "Continue."),
        "{sent:?}"
    );
    let shown = client.show(session);
    let episodes = shown["episodes"].as_array().unwrap();
    let newest = episodes
        .iter()
        .max_by_key(|e| e["number"].as_i64())
        .unwrap();
    assert_eq!(newest["via"], "resume", "{shown}");
    let events = of_session(&client.events(&workspace), session);
    let continue_prompt = kinds(&events, "prompt").into_iter().last().unwrap();
    assert_eq!(continue_prompt["detail"]["text"], "Continue.");
    assert_eq!(continue_prompt["detail"]["via"], "resume");
    client.ok(
        "session.stop",
        json!({"session": session, "change": "p-stop"}),
    );
}

#[test]
fn d14_claude_code_pause_interrupts_after_the_running_tool_result_and_continue_sends_continue() {
    pause_at_the_safe_point("claude-code");
}

#[test]
fn d14_codex_pause_interrupts_after_the_running_item_and_continue_sends_continue() {
    pause_at_the_safe_point("codex");
}

/// An observed session made by a `SessionStart` hook.
fn observed(rig: &Rig, client: &mut Client, workspace: &str, source: &str, agent: &str) -> i64 {
    let payload = json!({"session_id": agent, "hook_event_name": "SessionStart", "cwd": rig.repo, "source": "startup", "model": "synthetic-model"});
    let (code, _) = rig.record(source, "post", &payload);
    assert_eq!(code, 0);
    wait_for(10 * SECOND, "the observed session", || {
        let list = client.ok("session.list", json!({"workspace": workspace}));
        list["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["agentSession"] == agent)
            .and_then(|s| s["id"].as_i64())
    })
}

fn pre_tool(rig: &Rig, agent: &str, call: &str) -> Value {
    json!({"session_id": agent, "hook_event_name": "PreToolUse", "cwd": rig.repo, "tool_name": "Bash", "tool_input": {"command": "ls"}, "tool_use_id": call})
}

#[test]
fn d15_pause_of_an_observed_session_denies_its_next_tool_call() {
    let mut rig = Rig::new();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = observed(&rig, &mut client, &workspace, "claude-code", "obs-claude-1");
    let (_, before) = rig.record(
        "claude-code",
        "pre",
        &pre_tool(&rig, "obs-claude-1", "toolu_a"),
    );
    assert_eq!(before.trim(), "", "no control file: nothing printed");
    let paused = client.ok(
        "session.pause",
        json!({"session": session, "change": "o-pause"}),
    );
    assert_eq!(paused["state"], "paused", "{paused}");
    let (code, printed) = rig.record(
        "claude-code",
        "pre",
        &pre_tool(&rig, "obs-claude-1", "toolu_b"),
    );
    assert_eq!(code, 0);
    assert_eq!(
        printed.trim(),
        r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Paused in LEMON. Wait: the person will resume this session."}}"#
    );
    // What the window reads, before and after the denied call is stored (sections 6.4 and 7.1).
    assert_eq!(client.show(session)["session"]["state"], "paused");
    wait_for(10 * SECOND, "the denied call to be stored", || {
        let spool = fs::read_dir(rig.root.join("spool")).unwrap();
        (spool.flatten().filter(|e| e.path().is_file()).count() == 0).then_some(())
    });
    let shown = client.show(session)["session"].clone();
    assert_eq!(shown["state"], "paused", "{shown}");
    assert_eq!(shown["now"]["activity"], "paused", "{shown}");
    let on = client.ok(
        "session.continue",
        json!({"session": session, "change": "o-continue"}),
    );
    assert_eq!(on["state"], "running", "{on}");
    let (_, after) = rig.record(
        "claude-code",
        "pre",
        &pre_tool(&rig, "obs-claude-1", "toolu_c"),
    );
    assert_eq!(after.trim(), "", "after continue: nothing printed");
}

fn control_files(root: &Path) -> Vec<PathBuf> {
    fs::read_dir(root.join("control"))
        .map(|d| d.flatten().map(|e| e.path()).collect())
        .unwrap_or_default()
}

#[test]
fn d16_a_message_to_an_observed_codex_session_is_delivered_once_at_its_next_tool_call() {
    let mut rig = Rig::new();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = observed(&rig, &mut client, &workspace, "codex", "thread-obs-1");
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Please also update the docs.", "change": "m-send"}),
    );
    assert_eq!(sent["delivered"], "control", "{sent}");
    assert_eq!(control_files(&rig.root).len(), 1);
    let (code, printed) = rig.record("codex", "pre", &pre_tool(&rig, "thread-obs-1", "call_1"));
    assert_eq!(code, 0);
    assert_eq!(
        printed.trim(),
        r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"Message from the person in LEMON: Please also update the docs."}}"#
    );
    let (_, again) = rig.record("codex", "pre", &pre_tool(&rig, "thread-obs-1", "call_2"));
    assert_eq!(again.trim(), "", "printed once");
    // The ingest of the delivery starts an episode with the message.
    let prompts = wait_for(10 * SECOND, "the delivered message in the timeline", || {
        let events = of_session(&client.events(&workspace), session);
        let prompts = kinds(&events, "prompt");
        (!prompts.is_empty()).then_some(prompts)
    });
    assert_eq!(prompts.len(), 1, "{prompts:?}");
    assert_eq!(prompts[0]["detail"]["text"], "Please also update the docs.");
    assert_eq!(prompts[0]["detail"]["via"], "lemon");
    assert!(
        control_files(&rig.root).is_empty(),
        "the message is gone after the ingest"
    );
    let shown = client.show(session);
    assert_eq!(shown["episodes"].as_array().unwrap().len(), 1, "{shown}");
}

const D16_CHILD: &str = "LEMON_D16_CHILD_ROOT";

/// D16, second half: a paused driven session with a pending approval. The approval is answered
/// through the library (the approval methods come with slices S4 and S5), so this runs in a child
/// process of this test binary that has the stand-in environment of its own.
#[test]
fn d16_a_paused_driven_session_runs_the_approved_tool_and_then_interrupts() {
    let rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"},
            {"approve": {"tool": "Bash"}},
            {"run": "echo ran > q.txt"},
            {"sleep": 2000},
            {"result": "Should not come."},
            {"expect": "user"},
            {"result": "Continued."}
        ]),
    );
    let mut child = Command::new(std::env::current_exe().unwrap());
    child
        .args([
            "--exact",
            "drive::d16_child",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(D16_CHILD, &rig.root)
        .env("LEMON_D16_REPO", &rig.repo)
        .env("LEMON_D16_LOG", &rig.log);
    for (key, value) in rig.env() {
        child.env(key, value);
    }
    let out = child.output().unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success() && text.contains("D16 CHILD OK"),
        "{text}\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(fs::read_to_string(rig.repo.join("q.txt")).unwrap(), "ran\n");
    let call_done = rig
        .position("out", |m| {
            m["method"] == "item/completed" && m["params"]["item"]["type"] == "commandExecution"
        })
        .expect("the command completed");
    let interrupt = rig
        .position("in", |m| m["method"] == "turn/interrupt")
        .expect("turn/interrupt");
    let answer = rig
        .position("in", |m| m["result"]["decision"] == "accept")
        .expect("the approval answer");
    assert!(
        answer < call_done && call_done < interrupt,
        "approve, then the tool, then the interrupt"
    );
}

#[test]
fn d16_child() {
    let Some(root) = std::env::var_os(D16_CHILD) else {
        return;
    };
    let root = PathBuf::from(root);
    let repo = PathBuf::from(std::env::var_os("LEMON_D16_REPO").unwrap());
    let log = PathBuf::from(std::env::var_os("LEMON_D16_LOG").unwrap());
    let shared = lemonade_host::journal::Shared::open(&root);
    let sessions = lemonade_host::session::Sessions::new(&root);
    let call = |method: &str, params: Value| {
        lemonade_host::session::call_method(
            &sessions,
            &shared,
            method,
            &params,
            lemonade_host::standin::now_ms(),
        )
        .unwrap_or_else(|e| panic!("{method}: {e:?}"))
    };
    let workspace = shared
        .with(|j| j.open_workspace(&repo.display().to_string()))
        .unwrap()
        .id;
    let started = call(
        "session.start",
        json!({"workspace": workspace, "tool": "codex", "mode": "direct", "prompt": "Make q.txt", "change": "a-start"}),
    );
    let session = started["session"].as_i64().unwrap();
    let state = |call: &dyn Fn(&str, Value) -> Value| {
        call("session.show", json!({"session": session}))["session"]["process"]["state"]
            .as_str()
            .unwrap_or("")
            .to_owned()
    };
    let pending = wait_for(10 * SECOND, "the approval request", || {
        sessions.pending_requests(session).into_iter().next()
    });
    assert_eq!(pending.method, "item/commandExecution/requestApproval");
    wait_for(10 * SECOND, "waiting", || {
        (state(&call) == "waiting").then_some(())
    });
    let paused = call(
        "session.pause",
        json!({"session": session, "change": "a-pause"}),
    );
    assert_eq!(paused["process"]["state"], "pausing", "{paused}");
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(state(&call), "pausing", "the approval stays pending");
    assert!(!repo.join("q.txt").exists());
    let interrupts = |log: &Path| {
        fs::read_to_string(log)
            .unwrap_or_default()
            .matches("turn/interrupt")
            .count()
    };
    assert_eq!(interrupts(&log), 0, "no interrupt while the item waits");
    assert!(sessions.answer_request(session, &pending.id, r#"{"decision":"accept"}"#));
    wait_for(10 * SECOND, "paused", || {
        (state(&call) == "paused").then_some(())
    });
    assert!(repo.join("q.txt").exists());
    call(
        "session.stop",
        json!({"session": session, "change": "a-stop"}),
    );
    wait_for(12 * SECOND, "ended", || {
        (state(&call) == "ended").then_some(())
    });
    println!("D16 CHILD OK");
}
