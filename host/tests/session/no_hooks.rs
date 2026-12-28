//! A session that LEMON does not drive is paused, stopped and messaged at its pre-tool hook
//! (docs/extension.md section 4.13), so one that no hook has reported refuses those commands and
//! LEMON writes nothing for it, until its first hook runs.
use super::support::*;
use lemonade_host::{
    session::control::{ControlFile, control_path, read_control, write_control},
    standin::iso,
    transcript::{claude_slug, cursor_slug},
};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const SECOND: Duration = Duration::from_secs(1);
const MINUTE: i64 = 60_000;
const THREAD: &str = "01a29000-0000-7000-8000-00000000000a";
/// What the header of the session says too (section 19.4).
const UNTRUSTED: &str = "LEMON's hooks have not run in this conversation with Codex. Type /hooks in Codex and trust them.";
const NOT_RUN: &str = "LEMON's hooks have not run in this conversation.";

fn now() -> i64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    i64::try_from(since.as_millis()).unwrap()
}

/// What Connect Codex leaves in the host root, written ten minutes ago.
fn connect(rig: &Rig) {
    let dir = rig.root.join("connect/codex");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("0123456789abcdef.json");
    let record = json!({"path": rig.home.join(".codex/hooks.json"), "existed": false,
        "before": "", "beforeSha256": "", "afterSha256": "", "members": []});
    fs::write(&path, record.to_string()).unwrap();
    let at = SystemTime::now() - Duration::from_secs(600);
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(at).unwrap();
}

/// The rollout of a Codex session outside the daemon that was asked something at `asked`.
fn rollout(rig: &Rig, asked: i64) {
    let dir = rig.home.join(".codex/sessions/2026/12/22");
    fs::create_dir_all(&dir).unwrap();
    let lines = [
        json!({"timestamp": iso(asked - 1000), "type": "session_meta", "payload": {
            "session_id": THREAD, "id": THREAD, "timestamp": iso(asked - 1000), "cwd": rig.repo,
            "originator": "codex-tui", "cli_version": "0.177.4", "source": "cli",
            "model_provider": "openai"}}),
        json!({"timestamp": iso(asked), "type": "event_msg", "payload": {
            "type": "item_completed", "thread_id": THREAD, "turn_id": "turn-1",
            "item": {"type": "UserMessage", "id": "item-1",
                     "content": [{"type": "text", "text": "Fix the table"}]}}}),
    ];
    let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
    let path = dir.join(format!("rollout-2026-12-22T09-00-00-{THREAD}.jsonl"));
    fs::write(path, text).unwrap();
}

/// Forgets the hooks that opened a session.
fn unhook(rig: &Rig, session: i64) {
    let taken = journal(rig)
        .execute(
            "DELETE FROM session_channels WHERE session=?1 AND channel='hook'",
            [session],
        )
        .unwrap();
    assert_eq!(taken, 1);
}

/// The one session of the workspace, once `ready` says so.
fn session(client: &mut Client, workspace: &str, ready: impl Fn(&Value) -> bool) -> Value {
    wait_for(20 * SECOND, "the session", || {
        let list = client.ok("session.list", json!({"workspace": workspace}));
        let sessions = list["sessions"].as_array().unwrap().clone();
        assert!(sessions.len() < 2, "{list}");
        sessions.into_iter().find(&ready)
    })
}

fn control_files(rig: &Rig) -> Vec<PathBuf> {
    fs::read_dir(rig.root.join("control"))
        .map(|d| d.flatten().map(|e| e.path()).collect())
        .unwrap_or_default()
}

fn journal(rig: &Rig) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    db.busy_timeout(5 * SECOND).unwrap();
    db
}

fn stored_controls(rig: &Rig) -> i64 {
    journal(rig)
        .query_row("SELECT COUNT(*) FROM controls", [], |r| r.get(0))
        .unwrap()
}

/// Each command that would need a hook is refused with `code` and `sentence`.
fn refused(client: &mut Client, id: i64, methods: &[&str], code: &str, sentence: &str) {
    for method in methods {
        let mut params =
            json!({"session": id, "change": format!("r-{}", uuid::Uuid::new_v4().simple())});
        if matches!(*method, "session.send" | "session.continue") {
            params["text"] = json!("Also update the docs.");
        }
        let error = client.error(method, params);
        assert_eq!(error["data"]["coded"]["code"], code, "{method}: {error}");
        assert_eq!(error["message"], sentence, "{method}: {error}");
    }
}

const ALL: [&str; 5] = [
    "session.pause",
    "session.stop",
    "session.interrupt",
    "session.send",
    "session.continue",
];

fn codex_hook(rig: &Rig, phase: &str, payload: Value) -> String {
    let mut payload = payload;
    payload["session_id"] = json!(THREAD);
    payload["cwd"] = json!(rig.repo);
    let (code, printed) = rig.record("codex", phase, &payload);
    assert_eq!(code, 0);
    printed
}

fn tool_call(call: &str) -> Value {
    json!({"hook_event_name": "PreToolUse", "tool_name": "Bash",
           "tool_input": {"command": "ls"}, "tool_use_id": call})
}

#[test]
fn a_codex_session_only_its_rollout_told_refuses_until_its_first_hook() {
    let mut rig = Rig::new();
    connect(&rig);
    rollout(&rig, now() - 2 * MINUTE);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let before = session(&mut client, &workspace, |s| s["hooksMissing"] == true);
    assert_eq!(before["hooked"], false, "{before}");
    assert_eq!(before["control"], "observed", "{before}");
    assert_eq!(before["state"], "running", "{before}");
    let id = before["id"].as_i64().unwrap();
    refused(
        &mut client,
        id,
        &ALL,
        "session.refused.hooksMissing",
        UNTRUSTED,
    );
    assert_eq!(control_files(&rig), Vec::<PathBuf>::new());
    assert_eq!(stored_controls(&rig), 0);
    let after = client.show(id)["session"].clone();
    assert_eq!(after["state"], "running", "{after}");
    assert_eq!(after["seq"], before["seq"], "nothing changed: {after}");

    // The person trusts the hooks: from the first one on every command works.
    let prompt = json!({"hook_event_name": "UserPromptSubmit", "prompt": "Now document it"});
    codex_hook(&rig, "post", prompt);
    let heard = session(&mut client, &workspace, |s| s["hooked"] == true);
    assert_eq!(heard["hooksMissing"], false, "{heard}");
    let paused = client.ok("session.pause", json!({"session": id, "change": "h-pause"}));
    assert_eq!(paused["state"], "paused", "{paused}");
    let denied = codex_hook(&rig, "pre", tool_call("call_1"));
    assert!(denied.contains("Paused in LEMON."), "{denied}");
    client.ok(
        "session.continue",
        json!({"session": id, "text": "Go on with the docs.", "change": "h-continue"}),
    );
    let told = codex_hook(&rig, "pre", tool_call("call_2"));
    assert!(told.contains("Go on with the docs."), "{told}");
    let sent = client.ok(
        "session.send",
        json!({"session": id, "text": "Then the changelog.", "change": "h-send"}),
    );
    assert_eq!(sent["delivered"], "control", "{sent}");
    let told = codex_hook(&rig, "pre", tool_call("call_3"));
    assert!(told.contains("Then the changelog."), "{told}");
    client.ok("session.stop", json!({"session": id, "change": "h-stop"}));
    let denied = codex_hook(&rig, "pre", tool_call("call_4"));
    assert!(denied.contains("Stopped in LEMON."), "{denied}");
}

/// `/hooks` in Codex lists nothing of LEMON's in a session from before Connect, and in the first
/// minute nobody knows yet that the hooks wait for trust: the sentence does not send the person there.
#[test]
fn a_codex_session_that_is_not_known_to_wait_for_trust_refuses_with_the_plain_sentence() {
    let mut rig = Rig::new();
    connect(&rig);
    rollout(&rig, now());
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let found = session(&mut client, &workspace, |s| s["hooked"] == false);
    assert_eq!(found["hooksMissing"], false, "{found}");
    let id = found["id"].as_i64().unwrap();
    refused(&mut client, id, &ALL, "session.refused.noHooks", NOT_RUN);
    assert_eq!(control_files(&rig), Vec::<PathBuf>::new());
}

/// A pause or a message from before this rule must not act on the day the hooks run.
#[test]
fn a_refusal_takes_an_old_control_file_away_and_a_paused_session_can_still_continue() {
    let mut rig = Rig::new();
    connect(&rig);
    rollout(&rig, now() - 2 * MINUTE);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let found = session(&mut client, &workspace, |s| s["hooksMissing"] == true);
    let id = found["id"].as_i64().unwrap();
    let old = || {
        let file = ControlFile {
            v: 1,
            state: Some("paused".to_owned()),
            message: Some("An old message".to_owned()),
            since: now(),
        };
        write_control(&rig.root, "codex", THREAD, &file).unwrap();
    };
    for method in ALL {
        old();
        refused(
            &mut client,
            id,
            &[method],
            "session.refused.hooksMissing",
            UNTRUSTED,
        );
        assert!(
            !control_path(&rig.root, "codex", THREAD).exists(),
            "{method}"
        );
        assert_eq!(client.show(id)["session"]["state"], "running", "{method}");
    }
    // Continue comes first: the pause and the message go with it.
    old();
    client.ok(
        "session.continue",
        json!({"session": id, "change": "c-first"}),
    );
    assert_eq!(read_control(&rig.root, "codex", THREAD).unwrap(), None);
    assert_eq!(client.show(id)["session"]["state"], "running");
    // Nothing is paused now.
    let error = client.error(
        "session.continue",
        json!({"session": id, "change": "c-again"}),
    );
    assert_eq!(
        error["data"]["coded"]["code"], "session.refused.notPaused",
        "{error}"
    );
}

/// A Claude Code session as an import leaves it: no hook reported it. Its messages need none,
/// because LEMON resumes it (section 4.13, Continue in LEMON).
#[test]
fn a_claude_code_session_without_hooks_refuses_pause_and_stop_and_still_continues_in_lemon() {
    let mut rig = Rig::new();
    rig.scenario("claude", json!([{"expect": "user"}, {"result": "Done."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let hook = |name: &str| {
        let payload = json!({"session_id": "own-1", "hook_event_name": name, "cwd": rig.repo,
            "prompt": "Mine", "last_assistant_message": "Done."});
        assert_eq!(rig.record("claude-code", "post", &payload).0, 0);
    };
    hook("UserPromptSubmit");
    let found = session(&mut client, &workspace, |s| s["state"] == "running");
    assert_eq!(found["hooked"], true, "{found}");
    let id = found["id"].as_i64().unwrap();
    unhook(&rig, id);
    let methods = ["session.pause", "session.stop", "session.continue"];
    refused(
        &mut client,
        id,
        &methods,
        "session.refused.noHooks",
        NOT_RUN,
    );
    let own = json!({"session": id, "text": "Hi", "change": "own-1"});
    let error = client.error("session.send", own);
    assert_eq!(
        error["data"]["coded"]["code"], "session.refused.ownWindow",
        "{error}"
    );
    assert_eq!(control_files(&rig), Vec::<PathBuf>::new());

    hook("Stop");
    client.wait_for_state(id, "idle", 10 * SECOND);
    unhook(&rig, id);
    let sent = client.ok(
        "session.send",
        json!({"session": id, "text": "Also update the docs.", "change": "own-2"}),
    );
    assert_eq!(sent["delivered"], "resumed", "{sent}");
    assert_eq!(client.show(id)["session"]["control"], "driven");
}

/// The transcript of a session at work, and the lines each tool writes into it.
struct Told {
    tool: &'static str,
    repo: PathBuf,
    path: PathBuf,
    turn: std::cell::Cell<usize>,
}

impl Told {
    fn new(rig: &Rig, tool: &'static str) -> Told {
        let projects = |tool: &str| rig.home.join(tool).join("projects");
        let repo = rig.repo.to_string_lossy();
        let path = match tool {
            "codex" => {
                connect(rig);
                rollout(rig, now() - 2 * MINUTE);
                rig.home
                    .join(".codex/sessions/2026/12/22")
                    .join(format!("rollout-2026-12-22T09-00-00-{THREAD}.jsonl"))
            }
            "cursor" => projects(".cursor")
                .join(cursor_slug(&repo))
                .join("agent-transcripts")
                .join(THREAD)
                .join(format!("{THREAD}.jsonl")),
            _ => projects(".claude")
                .join(claude_slug(&repo))
                .join(format!("{THREAD}.jsonl")),
        };
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let told = Told {
            tool,
            repo: rig.repo.clone(),
            path,
            turn: std::cell::Cell::new(1),
        };
        if tool != "codex" {
            told.prompt("Fix the table");
        }
        told
    }

    fn write(&self, mut line: Value) {
        use std::io::Write as _;
        let id = uuid::Uuid::new_v4().to_string();
        match self.tool {
            "claude-code" => {
                line["uuid"] = json!(id);
                line["sessionId"] = json!(THREAD);
                line["cwd"] = json!(self.repo);
                line["timestamp"] = json!(iso(now()));
            }
            "codex" => {
                line["timestamp"] = json!(iso(now()));
                line["payload"]["turn_id"] = json!(format!("turn-{}", self.turn.get()));
                if line["payload"]["item"].is_object() {
                    line["payload"]["item"]["id"] = json!(id);
                }
            }
            _ => {}
        }
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
            .unwrap();
        writeln!(file, "{line}").unwrap();
    }

    fn prompt(&self, text: &str) {
        self.turn.set(self.turn.get() + 1);
        self.write(match self.tool {
            "claude-code" => json!({"type": "user", "message": {"role": "user", "content": text}}),
            "codex" => json!({"type": "event_msg", "payload": {"type": "item_completed",
                "item": {"type": "UserMessage", "content": [{"type": "text", "text": text}]}}}),
            _ => json!({"role": "user", "message": {"content": [{"type": "text",
                "text": format!("<user_query>\n{text}\n</user_query>")}]}}),
        });
    }

    /// The agent makes the file `path`.
    fn makes(&self, path: &std::path::Path, text: &str) {
        fs::write(path, text).unwrap();
        match self.tool {
            "claude-code" => {
                let call = "toolu_w";
                self.write(json!({"type": "assistant", "message": {"id": "msg_1",
                    "role": "assistant", "model": "claude-opus-5-6", "stop_reason": "tool_use",
                    "content": [{"type": "tool_use", "id": call, "name": "Write",
                        "input": {"file_path": path, "content": text}}]}}));
                self.write(
                    json!({"type": "user", "message": {"role": "user", "content": [
                        {"type": "tool_result", "tool_use_id": call, "content": "ok"}]},
                    "toolUseResult": {"type": "create", "filePath": path, "content": text,
                        "structuredPatch": [], "originalFile": null}}),
                );
            }
            "codex" => {
                let path = path.to_string_lossy();
                self.write(
                    json!({"type": "event_msg", "payload": {"type": "item_completed",
                    "item": {"type": "FileChange", "status": "completed",
                        "changes": {path: {"type": "add", "content": text}}}}}),
                );
            }
            _ => self.write(json!({"role": "assistant", "message": {"content": [
                {"type": "tool_use", "name": "Write",
                 "input": {"path": path, "contents": text}}]}})),
        }
    }

    fn ends(&self) {
        self.write(match self.tool {
            "claude-code" => json!({"type": "assistant", "message": {"id": "msg_2",
                "role": "assistant", "model": "claude-opus-5-6", "stop_reason": "end_turn",
                "content": [{"type": "text", "text": "The table is right."}]}}),
            "codex" => json!({"type": "event_msg", "payload": {"type": "task_complete"}}),
            _ => json!({"type": "turn_ended", "status": "success"}),
        });
    }

    fn stopped(&self) {
        self.write(match self.tool {
            "claude-code" => json!({"type": "user", "message": {"role": "user",
                "content": [{"type": "text", "text": "[Request interrupted by user]"}]}}),
            "codex" => json!({"type": "event_msg", "payload": {"type": "turn_aborted",
                "reason": "interrupted"}}),
            _ => json!({"type": "turn_ended", "status": "aborted"}),
        });
    }
}

const WHO: [(&str, &str); 3] = [
    ("claude-code", "Claude Code"),
    ("codex", "Codex"),
    ("cursor", "Cursor"),
];

/// A session that only its transcript tells, at work on `notes.txt`.
struct AtWork {
    rig: Rig,
    client: Client,
    workspace: String,
    told: Told,
    file: PathBuf,
    session: i64,
    target: Value,
}

impl AtWork {
    fn new(tool: &'static str) -> AtWork {
        let mut rig = Rig::new();
        let told = Told::new(&rig, tool);
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        if tool != "codex" {
            // The hook that opened the session is forgotten: from here on only the transcript tells.
            let name = match tool {
                "cursor" => "beforeSubmitPrompt",
                _ => "UserPromptSubmit",
            };
            let payload = json!({"session_id": THREAD, "conversation_id": THREAD,
                "hook_event_name": name, "cwd": rig.repo, "workspace_roots": [rig.repo],
                "prompt": "Fix the table"});
            assert_eq!(rig.record(tool, "post", &payload).0, 0);
            let opened = session(&mut client, &workspace, |s| s["hooked"] == true);
            unhook(&rig, opened["id"].as_i64().unwrap());
        }
        let found = session(&mut client, &workspace, |s| s["state"] == "running");
        assert_eq!(found["hooked"], false, "{found}");
        let id = found["id"].as_i64().unwrap();
        let file = rig.repo.join("notes.txt");
        told.makes(&file, "one\n");
        let edit = wait_for(10 * SECOND, "the edit", || {
            client
                .events(&workspace)
                .into_iter()
                .find(|e| e["kind"] == "edit")
        });
        AtWork {
            target: json!({"kind": "edit", "event": edit["id"]}),
            session: id,
            rig,
            client,
            workspace,
            told,
            file,
        }
    }

    fn preview(&mut self) -> Value {
        let params = json!({"workspace": self.workspace, "target": self.target});
        self.client.ok("revert.preview", params)
    }

    fn apply(&self, preview: &Value) -> Value {
        json!({"workspace": self.workspace, "preview": preview["id"], "digest": preview["digest"],
            "retire": [], "change": format!("rv-{}", uuid::Uuid::new_v4().simple())})
    }

    /// The revert is refused with its reason and the way on, and nothing is written.
    fn is_refused(&mut self, who: &str) {
        let preview = self.preview();
        assert_eq!(preview["ok"], false, "{who}: {preview}");
        assert_eq!(
            preview["refusal"]["code"], "revert.refused.noHooks",
            "{who}"
        );
        assert_eq!(
            preview["refusal"]["text"],
            format!(
                "LEMON cannot pause this conversation with {who}, because LEMON's hooks have not \
                 run in it. Undo when its reply has ended, or stop it in {who} first. Nothing was \
                 changed."
            )
        );
        assert!(preview["pause"].is_null(), "{who}: {preview}");
        let error = self.client.error("revert.apply", self.apply(&preview));
        assert_eq!(
            error["data"]["coded"]["code"], "revert.refused.previewAgain",
            "{who}: {error}"
        );
        assert_eq!(fs::read_to_string(&self.file).unwrap(), "one\n", "{who}");
        assert_eq!(
            self.client.show(self.session)["session"]["state"],
            "running"
        );
        assert_eq!(control_files(&self.rig), Vec::<PathBuf>::new());
    }

    fn goes_through(&mut self, who: &str) {
        let preview = self.preview();
        assert_eq!(preview["ok"], true, "{who}: {preview}");
        assert!(preview["pause"].is_null(), "{who}: {preview}");
        self.client.ok("revert.apply", self.apply(&preview));
        assert!(!self.file.exists(), "{who}: the file it made is gone");
    }
}

/// LEMON goes on with a Codex session whose turn is over, for which no hook is needed (section 4.13).
#[test]
fn a_message_to_a_codex_session_without_hooks_goes_on_in_lemon_once_its_turn_is_over() {
    let mut work = AtWork::new("codex");
    work.rig
        .scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
    session(&mut work.client, &work.workspace, |s| {
        s["hooksMissing"] == true
    });
    let send =
        |change: &str| json!({"session": work.session, "text": "Use tabs.", "change": change});
    let error = work.client.error("session.send", send("n-running"));
    assert_eq!(
        error["data"]["coded"]["code"], "session.refused.hooksMissing",
        "{error}"
    );
    work.told.ends();
    work.client
        .wait_for_state(work.session, "idle", 10 * SECOND);
    let sent = work.client.ok("session.send", send("n-idle"));
    assert_eq!(sent["delivered"], "resumed", "{sent}");
    let shown = work.client.show(work.session)["session"].clone();
    assert_eq!(shown["control"], "driven", "{shown}");
    assert_eq!(control_files(&work.rig), Vec::<PathBuf>::new());
}

/// `revert.apply` pauses a running session first (section 13.5), and this one it cannot pause. The
/// way on that the refusal names is true for each tool: the transcript tells the end of the turn.
#[test]
fn a_revert_in_a_running_session_without_hooks_waits_for_the_end_of_its_turn() {
    for (tool, who) in WHO {
        for stopped in [false, true] {
            let mut work = AtWork::new(tool);
            work.is_refused(who);
            if stopped {
                work.told.stopped();
            } else {
                work.told.ends();
            }
            work.client
                .wait_for_state(work.session, "idle", 10 * SECOND);
            work.goes_through(who);
        }
    }
}

/// The agent's process was killed, so no line ends the turn. The person opens the session in the
/// agent again and its next turn ends, or six hours pass without an event (section 3.1).
#[test]
fn a_revert_after_the_agent_was_killed_waits_for_its_next_turn_or_six_hours() {
    for (tool, who) in WHO {
        let mut work = AtWork::new(tool);
        work.is_refused(who);
        work.told.prompt("Go on");
        work.told.ends();
        work.client
            .wait_for_state(work.session, "idle", 10 * SECOND);
        work.goes_through(who);

        let mut work = AtWork::new(tool);
        work.is_refused(who);
        journal(&work.rig)
            .execute(
                "UPDATE sessions SET updated=updated-?2 WHERE id=?1",
                [work.session, 6 * 60 * MINUTE],
            )
            .unwrap();
        assert_eq!(work.client.show(work.session)["session"]["state"], "ended");
        work.goes_through(who);
    }
}

/// The session was within reach when the person saw the preview, and is not when they press Revert.
#[test]
fn an_apply_that_finds_the_session_out_of_reach_writes_nothing_and_says_why() {
    let mut work = AtWork::new("claude-code");
    let channel = |sql: &str| journal(&work.rig).execute(sql, [work.session]).unwrap();
    channel("INSERT INTO session_channels(session, channel, first_seq) VALUES (?1, 'hook', 1)");
    // One that LEMON can pause: the preview says so.
    let preview = {
        let params = json!({"workspace": work.workspace, "target": work.target});
        work.client.ok("revert.preview", params)
    };
    assert_eq!(preview["ok"], true, "{preview}");
    channel("DELETE FROM session_channels WHERE session=?1 AND channel='hook'");
    let error = work.client.error("revert.apply", work.apply(&preview));
    assert_eq!(
        error["data"]["coded"]["code"], "revert.refused.noHooks",
        "{error}"
    );
    assert_eq!(fs::read_to_string(&work.file).unwrap(), "one\n");
    assert_eq!(control_files(&work.rig), Vec::<PathBuf>::new());
}
