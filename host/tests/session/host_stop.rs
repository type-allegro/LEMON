//! `lemonade-host stop` ends the host whatever waits (docs/extension.md section 2.3): its agents
//! first, while it still answers them, then itself, within the 10 s the command waits. Nothing the
//! host acknowledged is lost, and no agent starts a host again.
use super::support::*;
use serde_json::{Value, json};
use std::{fs, thread, time::Duration};

const SECOND: Duration = Duration::from_secs(1);
/// `lemonade-host stop` waits this long for the host to end.
const WITHIN: Duration = Duration::from_secs(10);

fn start_params(workspace: &str, tool: &str, change: &str) -> Value {
    json!({"workspace": workspace, "tool": tool, "mode": "direct", "prompt": "Go on", "change": change})
}

fn started(client: &mut Client, workspace: &str, tool: &str) -> i64 {
    client.ok("session.start", start_params(workspace, tool, "x-start"))["session"]
        .as_i64()
        .unwrap()
}

/// Waits until `method` lists one pending request.
fn pending(client: &mut Client, workspace: &str, method: &str, list: &str) {
    wait_for(15 * SECOND, "the request that waits", || {
        let found = client.ok(method, json!({"workspace": workspace, "state": "pending"}));
        (!found[list].as_array().unwrap().is_empty()).then_some(())
    });
}

/// Stops the host with the command and checks how it ended.
fn stops(rig: &mut Rig) {
    let pids = rig.agent_pids();
    let (code, ended) = rig.stop_command(25 * SECOND);
    let ended = ended.expect("serve ends");
    assert!(ended < WITHIN, "serve ended after {ended:?}");
    assert_eq!(code, 0, "lemonade-host stop says that it stopped");
    for pid in pids {
        assert!(!alive(pid), "the agent {pid} ended with the host");
    }
    // No agent saw its host go: its MCP server starts a new one then (section 10.4).
    let told = rig.log_lines();
    assert!(
        !told
            .iter()
            .any(|l| l["data"].to_string().contains("LEMON is not running")),
        "{told:?}"
    );
    thread::sleep(SECOND / 2);
    let answer = rig.client().try_rpc("hello", json!({}), 2 * SECOND);
    assert!(answer.is_none(), "another host runs: {answer:?}");
}

/// How the stopped host left a session, read by the next one: ended by the stop, no error, nothing
/// that still waits.
fn left_ended(rig: &mut Rig, session: i64) {
    let mut client = rig.serve();
    let shown = client.show(session);
    let process = &shown["session"]["process"];
    assert_eq!(process["state"], "ended", "{shown}");
    assert_eq!(process["error"], Value::Null, "{shown}");
    let workspace = rig.workspace(&mut client);
    let events = client.events(&workspace);
    let stop = events
        .iter()
        .find(|e| e["session"] == json!(session) && e["detail"]["phase"] == "stop")
        .unwrap_or_else(|| panic!("no stop event: {events:?}"));
    assert_eq!(stop["detail"]["reason"], "host-stopped", "{stop}");
    let waiting = client.ok(
        "approval.list",
        json!({"workspace": workspace, "state": "pending"}),
    );
    assert_eq!(waiting["approvals"], json!([]), "{waiting}");
}

#[test]
fn the_host_ends_while_claude_code_waits_for_an_approval() {
    let mut rig = Rig::new();
    // It asks again when the first request ends: with the host gone, that call starts a new one.
    rig.scenario(
        "claude",
        json!([
            {"expect": "user"},
            {"approve": {"tool": "Bash"}}, {"run": "echo one"},
            {"approve": {"tool": "Bash"}}, {"run": "echo two"},
            {"result": "Done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    pending(&mut client, &workspace, "approval.list", "approvals");
    drop(client);
    stops(&mut rig);
    left_ended(&mut rig, session);
}

#[test]
fn the_host_ends_while_codex_waits_for_an_approval() {
    let mut rig = Rig::new();
    rig.scenario(
        "codex",
        json!([
            {"expect": "user"},
            {"approve": {"tool": "Bash"}}, {"run": "echo one"},
            {"result": "Done."}
        ]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "codex");
    pending(&mut client, &workspace, "approval.list", "approvals");
    drop(client);
    stops(&mut rig);
    left_ended(&mut rig, session);
}

#[test]
fn the_host_ends_while_claude_code_waits_for_an_answer() {
    let mut rig = Rig::new();
    let ask = json!({"mcp": {"tool": "ask_decision", "arguments": {"question": "Which store?", "options": [{"label": "SQLite"}, {"label": "Files"}]}}});
    rig.scenario(
        "claude",
        json!([{"expect": "user"}, ask, ask, {"result": "Done."}]),
    );
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    pending(&mut client, &workspace, "question.list", "questions");
    drop(client);
    stops(&mut rig);
    left_ended(&mut rig, session);
}

/// A start in each of its slow parts, asked on a connection of its own.
fn a_start_that_hangs(name: &str, first: &str) {
    let mut rig = Rig::new();
    let tool = if name == "codex" {
        "codex"
    } else {
        "claude-code"
    };
    rig.scenario(name, json!([{"expect": "user"}, {"result": "Done."}]));
    rig.slow(name, first, 40);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let params = start_params(&workspace, tool, "h-start");
    let asked = {
        let mut client = rig.client();
        thread::spawn(move || client.try_rpc("session.start", params, 30 * SECOND))
    };
    thread::sleep(SECOND);
    drop(client);
    stops(&mut rig);
    assert!(!matches!(asked.join().unwrap(), Some(Ok(_))), "no session");
}

#[test]
fn the_host_ends_while_a_login_check_waits() {
    a_start_that_hangs("claude", "auth");
}

#[test]
fn the_host_ends_while_codex_starts() {
    a_start_that_hangs("codex", "app-server");
}

/// How many instructions of an imported session the journal holds, read beside the host.
fn imported(rig: &Rig) -> i64 {
    rusqlite::Connection::open_with_flags(
        rig.root.join("journal.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .and_then(|db| {
        db.query_row(
            "SELECT COUNT(*) FROM events e JOIN sessions s ON s.id=e.session
             WHERE s.origin='import' AND e.kind='prompt'",
            [],
            |r| r.get(0),
        )
    })
    .unwrap_or(0)
}

/// An import stores a long transcript in slices. What the host acknowledged before it ended is there
/// afterwards; the next host reads the rest, and the same import asked again is whole. The transcript
/// is so long that no host is through with it when it stops (a fast computer stores some thousand
/// turns in the second that a stop takes), and the session beside the import is idle, so that the
/// host ends at once. The next one has to read all it finds, so it finds only a part of the rest.
#[test]
fn the_host_ends_while_a_transcript_is_imported() {
    const TURNS: i64 = 40_000;
    let mut rig = Rig::new();
    let folder = rig.home.join(".claude/projects/synthetic");
    fs::create_dir_all(&folder).unwrap();
    let mut lines = String::new();
    for n in 0..TURNS {
        let (at, cwd) = (
            format!(
                "2026-01-02T{:02}:{:02}:{:02}.000Z",
                n / 3600,
                n / 60 % 60,
                n % 60
            ),
            rig.repo.display().to_string(),
        );
        lines.push_str(&json!({"type": "user", "sessionId": "big", "cwd": cwd, "uuid": format!("u{n}"), "timestamp": at, "message": {"role": "user", "content": format!("Prompt {n}")}}).to_string());
        lines.push('\n');
    }
    let path = folder.join("big.jsonl");
    fs::write(&path, &lines).unwrap();
    rig.scenario("claude", json!([{"expect": "user"}, {"result": "Done."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "claude-code");
    client.wait_state(session, "idle", 10 * SECOND);
    let params = json!({"workspace": workspace, "path": path, "change": "i-import"});
    let asked = {
        let mut client = rig.client();
        let params = params.clone();
        thread::spawn(move || client.try_rpc("transcript.import", params, 60 * SECOND))
    };
    // Its first turns are in the journal, and most are not.
    wait_for(20 * SECOND, "the first turns of the import", || {
        assert!(!asked.is_finished(), "the import was refused");
        (imported(&rig) > 0).then_some(())
    });
    assert!(!asked.is_finished(), "the import still runs");
    drop(client);
    stops(&mut rig);
    let _ = asked.join().unwrap();
    let stored = imported(&rig);
    let whole = stored + 200;
    assert!(
        whole < TURNS,
        "the host ended in the middle: it had stored {stored} of {TURNS} turns"
    );
    let part = lines.lines().take(usize::try_from(whole).unwrap());
    fs::write(
        &path,
        part.map(|line| format!("{line}\n")).collect::<String>(),
    )
    .unwrap();
    let mut client = rig.serve();
    let events = client.events(&workspace);
    assert!(
        events
            .iter()
            .any(|e| e["session"] == json!(session) && e["kind"] == "prompt"),
        "the acknowledged start is stored"
    );
    wait_for(60 * SECOND, "the rest of the transcript", || {
        (imported(&rig) == whole).then_some(())
    });
    let again = client.ok("transcript.import", params);
    assert_eq!(again["episodes"], whole);
    let shown = client.show(again["session"].as_i64().unwrap());
    assert_eq!(shown["session"]["state"], "ended", "{shown}");
}

/// A session that is idle ends as `session.stop` ends it, and the host is gone at once.
#[test]
fn the_host_ends_at_once_when_nothing_waits() {
    let mut rig = Rig::new();
    rig.scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = started(&mut client, &workspace, "codex");
    client.wait_state(session, "idle", 10 * SECOND);
    drop(client);
    stops(&mut rig);
    left_ended(&mut rig, session);
}

/// A host whose root folder is gone ends its agents and itself: nobody can reach it any more, not
/// even `lemonade-host stop`. The folder is moved away, so it goes in one step: a folder deleted file
/// by file could meet a write of the host. It is made again at once, as the hook of an agent makes
/// it. Windows moves and deletes no folder whose files are open.
#[cfg(unix)]
#[test]
fn a_host_whose_root_folder_is_gone_ends_its_agents_and_itself() {
    let mut rig = Rig::new();
    rig.scenario("claude", json!([{"expect": "user"}, {"sleep": 600_000}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    started(&mut client, &workspace, "claude-code");
    drop(client);
    let host = rig.host_pid();
    let agents = wait_for(15 * SECOND, "the agent", || {
        Some(rig.agent_pids()).filter(|pids| !pids.is_empty())
    });
    let run = |pid: &u32| alive(*pid);
    // Longer than two looks, and the root is there: the host goes on.
    thread::sleep(12 * SECOND);
    assert!(run(&host) && agents.iter().all(run), "the root was there");
    fs::rename(&rig.root, rig.dir.path().join("moved away")).unwrap();
    fs::create_dir_all(rig.root.join("spool")).unwrap();
    wait_for(60 * SECOND, "the end of the host and its agent", || {
        (!run(&host) && !agents.iter().any(run)).then_some(())
    });
}
