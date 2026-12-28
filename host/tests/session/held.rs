//! Pause and Stop of a session that runs in the person's own terminal (docs/extension.md sections
//! 4.13 and 7.1), for the three tools through the real host and `lemonade-host record`: a pause holds
//! until Continue, Stop or the end of the session and every reader sees it, and a stop holds for the
//! turn it stopped and never for the next one.
use super::support::*;
use lemonade_host::{
    session::control::{ControlFile, read_control, write_control},
    transcript::cursor_slug,
};
use serde_json::{Value, json};
use std::{fs, io::Write as _, path::PathBuf, time::Duration};

const SECOND: Duration = Duration::from_secs(1);
const TOOLS: [&str; 3] = ["claude-code", "codex", "cursor"];
const AGENT: &str = "held-1";
const HOURS: i64 = 60 * 60 * 1000;

/// A session at work in the person's own terminal, as its hooks tell it.
struct Own {
    rig: Rig,
    client: Client,
    workspace: String,
    tool: &'static str,
    id: i64,
    calls: std::cell::Cell<usize>,
}

impl Own {
    fn new(tool: &'static str) -> Own {
        let mut rig = Rig::new();
        let mut client = rig.serve();
        let workspace = rig.workspace(&mut client);
        let mut own = Own {
            rig,
            client,
            workspace,
            tool,
            id: 0,
            calls: std::cell::Cell::new(0),
        };
        own.prompt("Fix the table");
        own.id = own.only()["id"].as_i64().unwrap();
        assert_eq!(own.state(), "running");
        own
    }

    fn hook(&self, phase: &str, names: [&str; 2], more: Value) -> String {
        let name = names[usize::from(self.tool == "cursor")];
        let mut payload = json!({"session_id": AGENT, "conversation_id": AGENT,
            "hook_event_name": name, "cwd": self.rig.repo, "workspace_roots": [self.rig.repo]});
        for (key, value) in more.as_object().unwrap() {
            payload[key] = value.clone();
        }
        let (code, printed) = self.rig.record(self.tool, phase, &payload);
        assert_eq!(code, 0);
        printed.trim().to_owned()
    }

    fn prompt(&self, text: &str) {
        let names = ["UserPromptSubmit", "beforeSubmitPrompt"];
        self.hook("post", names, json!({"prompt": text}));
    }

    /// What the agent is told when it asks to run its next command.
    fn call(&self) -> String {
        self.calls.set(self.calls.get() + 1);
        let shell = if self.tool == "cursor" {
            "Shell"
        } else {
            "Bash"
        };
        let call = json!({"tool_name": shell, "tool_input": {"command": "ls"},
            "tool_use_id": format!("call_{}", self.calls.get())});
        self.hook("pre", ["PreToolUse", "preToolUse"], call)
    }

    #[track_caller]
    fn denied(&self, word: &str) {
        let said = self.call();
        assert!(said.contains("deny"), "{}: {said}", self.tool);
        assert!(said.contains(word), "{}: {said}", self.tool);
    }

    #[track_caller]
    fn allowed(&self) {
        let said = self.call();
        assert!(!said.contains("deny"), "{}: {said}", self.tool);
        assert!(!said.contains("in LEMON"), "{}: {said}", self.tool);
    }

    fn turn_ends(&self) {
        let more = json!({"status": "completed", "last_assistant_message": "Done."});
        self.hook("post", ["Stop", "stop"], more);
    }

    fn session_ends(&self) {
        self.hook(
            "post",
            ["SessionEnd", "sessionEnd"],
            json!({"reason": "exit"}),
        );
    }

    /// The one session of the workspace, once the host has read everything the hooks wrote.
    fn only(&mut self) -> Value {
        let spool = self.rig.root.join("spool");
        wait_for(20 * SECOND, "the hooks to be read", || {
            let left = fs::read_dir(&spool)
                .map(|d| d.flatten().filter(|e| e.path().is_file()).count())
                .unwrap_or(0);
            (left == 0).then_some(())
        });
        let list = self
            .client
            .ok("session.list", json!({"workspace": self.workspace}));
        let sessions = list["sessions"].as_array().unwrap();
        // A revert is an edit of the person's, whose session is not the agent's.
        let mut own = sessions.iter().filter(|s| s["actor"] == self.tool);
        let found = own.next().unwrap_or_else(|| panic!("{list}"));
        assert!(own.next().is_none(), "{list}");
        found.clone()
    }

    /// The state the lists read, which the session's own page reads too.
    fn state(&mut self) -> String {
        let listed = self.only();
        let shown = self
            .client
            .show(self.id.max(listed["id"].as_i64().unwrap()));
        assert_eq!(shown["session"]["state"], listed["state"], "{}", self.tool);
        listed["state"].as_str().unwrap().to_owned()
    }

    fn command(&mut self, method: &str, more: Value) -> Value {
        let mut params = json!({"session": self.id,
            "change": format!("h-{}", uuid::Uuid::new_v4().simple())});
        for (key, value) in more.as_object().unwrap() {
            params[key] = value.clone();
        }
        self.client.ok(method, params)
    }

    fn pause(&mut self) -> Value {
        self.command("session.pause", json!({}))
    }

    fn stop(&mut self) -> Value {
        self.command("session.stop", json!({}))
    }

    fn goes_on(&mut self) -> Value {
        self.command("session.continue", json!({}))
    }

    /// How many `session` events of a phase LEMON wrote into the timeline (Cursor's own hook of the
    /// end of a turn writes a `stop` too).
    fn phases(&mut self, phase: &str) -> usize {
        let events = self.client.events(&self.workspace);
        events
            .iter()
            .filter(|e| e["kind"] == "session" && e["detail"]["phase"] == phase)
            .filter(|e| e["summary"].to_string().contains("in LEMON"))
            .count()
    }

    fn file(&self) -> Option<ControlFile> {
        read_control(&self.rig.root, self.tool, AGENT).unwrap()
    }

    /// The hook that just ran took the file away. On Windows a program that looks at new files can
    /// hold it at that moment; the host takes it away then, in its next pass.
    #[track_caller]
    fn taken_away(&self, what: &str) {
        if cfg!(windows) {
            wait_for(10 * SECOND, what, || self.file().is_none().then_some(()));
        } else {
            assert_eq!(self.file(), None, "{}: {what}", self.tool);
        }
    }

    fn db(&self) -> rusqlite::Connection {
        let db = rusqlite::Connection::open(self.rig.root.join("journal.sqlite")).unwrap();
        db.busy_timeout(5 * SECOND).unwrap();
        db
    }

    /// The pauses and stops that hold now.
    fn holds(&self) -> Vec<String> {
        let db = self.db();
        let mut stmt = db
            .prepare(
                "SELECT action FROM controls
                 WHERE state='active' AND action IN ('pause', 'stop') ORDER BY id",
            )
            .unwrap();
        let rows = stmt.query_map([], |r| r.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    }

    fn nothing_holds(&self) {
        wait_for(10 * SECOND, "every pause and stop to end", || {
            (self.holds().is_empty() && self.file().is_none()).then_some(())
        });
    }
}

#[test]
fn a_pause_holds_until_continue_through_the_end_of_the_turn_and_a_new_instruction() {
    for tool in TOOLS {
        let mut own = Own::new(tool);
        own.allowed();
        let paused = own.pause();
        assert_eq!(paused["state"], "paused", "{tool}: {paused}");
        assert_eq!(paused["now"]["activity"], "paused", "{tool}: {paused}");
        assert_eq!(
            paused["now"]["text"]["code"], "now.paused",
            "{tool}: {paused}"
        );
        own.denied("Paused in LEMON.");
        assert_eq!(own.state(), "paused", "{tool}: after the denied call");
        own.turn_ends();
        assert_eq!(own.state(), "paused", "{tool}: after the end of the turn");
        own.prompt("Now the footer");
        assert_eq!(own.state(), "paused", "{tool}: after a new instruction");
        own.denied("Paused in LEMON.");
        // A second press changes nothing.
        let seq = own.only()["seq"].clone();
        assert_eq!(own.pause()["seq"], seq, "{tool}");
        assert_eq!(own.phases("paused"), 1, "{tool}");

        // What the agent does underneath shows again: its turn runs.
        let on = own.goes_on();
        assert_eq!(on["state"], "running", "{tool}: {on}");
        assert_ne!(on["now"]["activity"], "paused", "{tool}: {on}");
        own.allowed();
        assert_eq!(own.state(), "running", "{tool}");
        own.nothing_holds();
        own.turn_ends();
        assert_eq!(own.state(), "idle", "{tool}");

        // Paused between two turns: Continue shows an idle session, not a running one.
        assert_eq!(own.pause()["state"], "paused", "{tool}");
        assert_eq!(own.goes_on()["state"], "idle", "{tool}");
        own.prompt("And the header");
        own.allowed();
        assert_eq!(own.state(), "running", "{tool}");
        let error = own.client.error(
            "session.continue",
            json!({"session": own.id, "change": "h-not-paused"}),
        );
        assert_eq!(code(&error), "session.refused.notPaused", "{tool}: {error}");
    }
}

#[test]
fn a_stop_holds_for_the_turn_it_stopped_and_not_for_the_next_one() {
    for tool in TOOLS {
        let mut own = Own::new(tool);
        own.stop();
        own.denied("Stopped in LEMON.");
        // Until the agent ends its turn it is told so again; a second press changes nothing.
        own.stop();
        own.denied("Stopped in LEMON.");
        assert_eq!(own.phases("stop"), 1, "{tool}");
        assert_eq!(own.holds(), ["stop"], "{tool}");
        own.turn_ends();
        own.taken_away("the hook of the end of the turn to take the stop away");
        assert_eq!(own.state(), "idle", "{tool}");
        own.nothing_holds();
        own.prompt("Now the footer");
        own.allowed();
        assert_eq!(own.state(), "running", "{tool}");

        // The person pressed Esc in the agent: no hook told the end of the stopped turn. The hook of
        // the next instruction takes the stop away before that turn's first call.
        own.stop();
        own.denied("Stopped in LEMON.");
        own.prompt("Leave the footer, do the header");
        own.allowed();
        own.nothing_holds();
        assert_eq!(own.state(), "running", "{tool}");
    }
}

/// `Stop this reply` and alt+x in the window are `session.interrupt` (section 6.5): in the person's own
/// terminal the agent is told at its next tool call, as `session.stop` tells it.
#[test]
fn stop_this_turn_of_the_window_stops_the_turn_in_the_persons_own_terminal() {
    for tool in TOOLS {
        let mut own = Own::new(tool);
        own.command("session.interrupt", json!({}));
        own.denied("Stopped in LEMON.");
        own.command("session.interrupt", json!({}));
        assert_eq!(own.phases("stop"), 1, "{tool}");
        own.turn_ends();
        own.nothing_holds();
        own.prompt("Now the footer");
        own.allowed();
        own.turn_ends();
        assert_eq!(own.state(), "idle", "{tool}");
        let error = own.client.error(
            "session.interrupt",
            json!({"session": own.id, "change": "h-no-turn"}),
        );
        assert_eq!(code(&error), "session.refused.noTurn", "{tool}: {error}");
        assert_eq!(own.file(), None, "{tool}");
    }
}

#[test]
fn a_stop_with_no_turn_leaves_nothing_behind_that_stops_the_next_one() {
    for tool in TOOLS {
        let mut own = Own::new(tool);
        own.turn_ends();
        assert_eq!(own.state(), "idle", "{tool}");
        for _ in 0..2 {
            assert_eq!(own.stop()["state"], "idle", "{tool}");
            assert_eq!(own.file(), None, "{tool}");
        }
        assert_eq!(own.phases("stop"), 0, "{tool}: nothing was stopped");
        own.prompt("Now the footer");
        own.allowed();
        assert_eq!(own.state(), "running", "{tool}");
        assert!(own.holds().is_empty(), "{tool}");
    }
}

#[test]
fn a_stop_ends_a_pause_and_a_pause_after_a_stop_outlives_the_turn() {
    for tool in TOOLS {
        let mut own = Own::new(tool);
        own.pause();
        assert_eq!(own.stop()["state"], "running", "{tool}: held no more");
        own.denied("Stopped in LEMON.");
        // The person holds the session after all: that is no part of the stopped turn.
        assert_eq!(own.pause()["state"], "paused", "{tool}");
        own.turn_ends();
        own.prompt("Now the footer");
        own.denied("Paused in LEMON.");
        assert_eq!(own.state(), "paused", "{tool}");
        own.turn_ends();
        // Stop between two turns: only the pause ends.
        assert_eq!(own.state(), "paused", "{tool}");
        assert_eq!(own.stop()["state"], "idle", "{tool}");
        own.nothing_holds();
        own.prompt("And the header");
        own.allowed();
    }
}

#[test]
fn the_end_of_the_session_ends_its_pause_and_its_stop() {
    for tool in TOOLS {
        for method in ["session.pause", "session.stop"] {
            let mut own = Own::new(tool);
            own.command(method, json!({}));
            own.session_ends();
            own.taken_away("the hook of the end of the session to take it away");
            assert_eq!(own.state(), "ended", "{tool} {method}");
            own.nothing_holds();
            // The same conversation, resumed in the agent.
            own.prompt("One more thing");
            own.allowed();
            assert_eq!(own.state(), "running", "{tool} {method}");
        }
    }
}

/// The person pressed Esc in the agent, so no hook told the end of the stopped turn: the hook of the
/// next instruction takes the stop away and leaves the message, which that turn's first call gets.
#[test]
fn a_waiting_message_stays_when_the_stop_ends() {
    let mut own = Own::new("codex");
    let sent = own.command("session.send", json!({"text": "Use tabs."}));
    assert_eq!(sent["delivered"], "control", "{sent}");
    own.stop();
    own.denied("Stopped in LEMON.");
    own.prompt("Now the footer");
    let kept = own.file().expect("the message");
    assert_eq!(
        (kept.state, kept.message.as_deref()),
        (None, Some("Use tabs."))
    );
    assert!(own.call().contains("Use tabs."));
}

impl Own {
    /// A Codex session at work whose conversation a stand-in can go on with.
    fn codex() -> Own {
        let own = Own::new("codex");
        own.rig
            .scenario("codex", json!([{"expect": "user"}, {"result": "Done."}]));
        own
    }

    /// The words of the turns the agent of LEMON's own was asked for, on the person's conversation.
    fn asked(&self) -> Vec<String> {
        let sent = self.rig.traffic("in");
        for resumed in sent.iter().filter(|m| m["method"] == "thread/resume") {
            assert_eq!(resumed["params"]["threadId"], AGENT, "{resumed}");
        }
        assert!(!sent.iter().any(|m| m["method"] == "thread/start"));
        sent.iter()
            .filter(|m| m["method"] == "turn/start")
            .map(|m| m["params"]["input"][0]["text"].as_str().unwrap().to_owned())
            .collect()
    }

    /// LEMON goes on with the session, with this message and once.
    #[track_caller]
    fn went_on_with(&mut self, message: &str) {
        let what = format!("LEMON to go on with {message:?}");
        wait_for(20 * SECOND, &what, || {
            (!self.asked().is_empty()).then_some(())
        });
        self.client.wait_state(self.id, "idle", 20 * SECOND);
        assert_eq!(self.asked(), [message]);
        assert_eq!(self.file(), None);
        assert_eq!(self.waiting(), 0);
        let session = self.client.show(self.id)["session"].clone();
        assert_eq!(session["control"], "driven", "{session}");
    }

    /// The messages that still wait for a tool call.
    fn waiting(&self) -> i64 {
        self.db()
            .query_row(
                "SELECT COUNT(*) FROM controls WHERE state='active' AND action='message'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }

    /// Nothing has been heard of the session for so many hours.
    fn silent(&self, hours: i64) {
        self.db()
            .execute(
                "UPDATE sessions SET updated=updated-?2 WHERE id=?1",
                [self.id, hours * HOURS],
            )
            .unwrap();
    }
}

/// The tool call that would take the message may never come: the person has left the agent, or closed
/// it. LEMON goes on with the session, as it does for Claude Code (section 4.13).
#[test]
fn a_message_to_a_codex_session_without_a_turn_goes_on_in_lemon() {
    for ended in [false, true] {
        let mut own = Own::codex();
        if ended {
            own.session_ends();
        } else {
            own.turn_ends();
        }
        assert_eq!(own.state(), if ended { "ended" } else { "idle" });
        let sent = own.command("session.send", json!({"text": "Use tabs."}));
        assert_eq!(sent["delivered"], "resumed", "ended {ended}: {sent}");
        own.went_on_with("Use tabs.");
    }
}

/// The agent was killed, which nothing tells: after six hours the session reads as ended, and
/// `Continue in LEMON` is what the window offers.
#[test]
fn a_session_that_reads_as_ended_goes_on_in_lemon_though_nothing_told_its_end() {
    for (tool, agent) in [("codex", "codex"), ("claude-code", "claude")] {
        for method in ["session.send", "session.resume"] {
            let mut own = Own::new(tool);
            own.rig
                .scenario(agent, json!([{"expect": "user"}, {"result": "Done."}]));
            own.silent(7);
            assert_eq!(own.state(), "ended", "{tool}");
            own.command(
                method,
                match method {
                    "session.send" => json!({"text": "Use tabs."}),
                    _ => json!({}),
                },
            );
            assert_eq!(own.file(), None, "{tool} {method}");
            let session = own.client.show(own.id)["session"].clone();
            assert_eq!(session["control"], "driven", "{tool} {method}: {session}");
        }
    }
}

/// The turn ended without another tool call, by itself or because the person stopped it: the messages
/// that waited for one start the next turn, all of them and once.
#[test]
fn messages_no_tool_call_took_go_on_in_lemon_when_the_turn_ends() {
    for stopped in [false, true] {
        let mut own = Own::codex();
        own.command("session.send", json!({"text": "Use tabs."}));
        own.command("session.send", json!({"text": "And no semicolons."}));
        assert_eq!(own.waiting(), 2);
        if stopped {
            own.stop();
            own.denied("Stopped in LEMON.");
        }
        own.turn_ends();
        own.went_on_with("Use tabs.\n\nAnd no semicolons.");
    }
}

#[test]
fn two_messages_before_one_tool_call_are_both_delivered() {
    let mut own = Own::new("codex");
    own.command("session.send", json!({"text": "Use tabs."}));
    own.command("session.send", json!({"text": "And no semicolons."}));
    let told = own.call();
    assert!(told.contains("Use tabs.\\n\\nAnd no semicolons."), "{told}");
    own.allowed();
    assert_eq!(own.state(), "running");
    assert_eq!(own.waiting(), 0);
}

/// What waits in a paused session waits with it, and goes once the person lets it go on.
#[test]
fn a_message_of_a_paused_codex_session_goes_on_in_lemon_once_it_is_continued() {
    // A message to a paused session whose turn is over continues it at once, with what waited before.
    for method in ["session.send", "session.continue"] {
        let mut own = Own::codex();
        own.command("session.send", json!({"text": "Use tabs."}));
        own.pause();
        own.denied("Paused in LEMON.");
        own.turn_ends();
        assert_eq!(own.state(), "paused", "{method}");
        // Several passes of the host.
        std::thread::sleep(SECOND);
        assert_eq!(own.waiting(), 1, "{method}: it waits with the pause");
        assert!(own.asked().is_empty(), "{method}");
        own.command(method, json!({"text": "And no semicolons."}));
        own.went_on_with("Use tabs.\n\nAnd no semicolons.");
        own.nothing_holds();
    }
    // Continue alone: the message that waited is the next one.
    let mut own = Own::codex();
    own.command("session.send", json!({"text": "Use tabs."}));
    own.pause();
    own.turn_ends();
    own.goes_on();
    own.went_on_with("Use tabs.");
}

/// A message LEMON cannot go on with is not lost: a refused command leaves it in the composer, and one
/// that waited stands in the timeline, where it says so and can be sent again (section 7.1).
#[test]
fn a_message_lemon_cannot_go_on_with_says_so() {
    let mut own = Own::new("codex");
    own.rig
        .scenario("codex", json!({"login": false, "steps": []}));
    own.command("session.send", json!({"text": "Use tabs."}));
    own.turn_ends();
    let told = wait_for(20 * SECOND, "the message in the timeline", || {
        let events = own.client.events(&own.workspace);
        events
            .into_iter()
            .find(|e| e["kind"] == "prompt" && e["detail"]["text"] == "Use tabs.")
    });
    assert_eq!(
        told["summaryCode"]["code"], "summary.prompt.notDelivered",
        "{told}"
    );
    let left = own.only();
    assert_eq!(left["state"], "idle", "{left}");
    assert_eq!(left["control"], "observed", "{left}");
    assert_eq!((own.file(), own.waiting()), (None, 0));
    let shown = own.client.show(own.id);
    let episode = shown["episodes"].as_array().unwrap().last().unwrap();
    assert_eq!(episode["state"], "interrupted", "{shown}");

    let again = json!({"session": own.id, "text": "Use tabs.", "change": "h-signed-out"});
    let error = own.client.error("session.send", again);
    assert_eq!(code(&error), "session.refused.codexSignedOut", "{error}");
    assert_eq!((own.file(), own.waiting()), (None, 0));
    assert_eq!(own.only()["control"], "observed");
}

/// The host was gone when the turn ended: the next one finds the message where it waited.
#[test]
fn a_message_that_waited_while_no_host_ran_goes_on_with_the_next_one() {
    let mut own = Own::codex();
    own.command("session.send", json!({"text": "Use tabs."}));
    own.rig.stop_host();
    own.turn_ends();
    assert_eq!(own.waiting(), 1);
    own.client = own.rig.serve();
    own.went_on_with("Use tabs.");
}

/// Nobody expects an agent to start by itself hours after the message: it says that it did not
/// arrive, and the session stays in its place in the list.
#[test]
fn a_message_that_waited_for_hours_starts_nothing_by_itself() {
    let mut own = Own::codex();
    own.command("session.send", json!({"text": "Use tabs."}));
    own.db()
        .execute("UPDATE controls SET at=at-?1", [7 * HOURS])
        .unwrap();
    own.silent(7);
    let updated = own.only()["updated"].clone();
    let told = wait_for(20 * SECOND, "the message in the timeline", || {
        let events = own.client.events(&own.workspace);
        events
            .into_iter()
            .find(|e| e["kind"] == "prompt" && e["detail"]["text"] == "Use tabs.")
    });
    assert_eq!(
        told["summaryCode"]["code"], "summary.prompt.notDelivered",
        "{told}"
    );
    let left = own.only();
    assert_eq!(left["state"], "ended", "{left}");
    assert_eq!(left["updated"], updated, "{left}");
    assert!(own.asked().is_empty());
    assert_eq!((own.file(), own.waiting()), (None, 0));
}

#[test]
fn a_message_to_a_paused_codex_session_continues_it_with_the_text() {
    let mut own = Own::new("codex");
    own.pause();
    own.denied("Paused in LEMON.");
    let sent = own.command("session.send", json!({"text": "Use tabs."}));
    assert_eq!(sent["delivered"], "continued", "{sent}");
    assert_eq!(own.state(), "running");
    assert_eq!(own.phases("resumed"), 1);
    assert!(own.call().contains("Use tabs."));
    own.allowed();
}

/// Continue in LEMON starts an agent of LEMON's own on the conversation, which runs the same hooks:
/// the pause of the session the person had in the terminal must not hold it.
#[test]
fn a_paused_claude_code_session_that_goes_on_in_lemon_is_not_held() {
    for method in ["session.send", "session.resume"] {
        let mut own = Own::new("claude-code");
        own.rig
            .scenario("claude", json!([{"expect": "user"}, {"result": "Done."}]));
        own.turn_ends();
        own.pause();
        assert_eq!(own.state(), "paused");
        own.command(
            method,
            match method {
                "session.send" => json!({"text": "Now the footer"}),
                _ => json!({}),
            },
        );
        own.nothing_holds();
        let session = own.client.show(own.id)["session"].clone();
        assert_eq!(session["control"], "driven", "{method}: {session}");
        own.client.wait_state(own.id, "idle", 10 * SECOND);
        assert_eq!(own.state(), "idle", "{method}");
        own.allowed();
    }
}

/// While its own turn is held in the terminal, a second agent on the conversation would mix with it.
#[test]
fn a_message_to_claude_code_waits_while_its_own_turn_is_paused() {
    let mut own = Own::new("claude-code");
    own.pause();
    let error = own.client.error(
        "session.send",
        json!({"session": own.id, "text": "Hi", "change": "h-own"}),
    );
    assert_eq!(code(&error), "session.refused.ownWindow", "{error}");
    assert_eq!(own.state(), "paused");
    own.denied("Paused in LEMON.");
}

/// Nothing happens in a paused session, so six hours without events are not its end.
#[test]
fn a_pause_of_a_night_still_shows_and_ends_with_continue() {
    let mut own = Own::new("claude-code");
    own.pause();
    own.db()
        .execute(
            "UPDATE sessions SET updated=updated-?2 WHERE id=?1",
            [own.id, 9 * HOURS],
        )
        .unwrap();
    assert_eq!(own.state(), "paused");
    assert_eq!(own.goes_on()["state"], "running");
    own.allowed();
}

/// cursor-agent runs no hook for an instruction or for the end of a turn: its transcript tells both.
#[test]
fn a_stop_ends_when_only_the_transcript_tells_the_end_of_the_turn() {
    let mut own = Own::new("cursor");
    let dir = own
        .rig
        .home
        .join(".cursor/projects")
        .join(cursor_slug(&own.rig.repo.to_string_lossy()))
        .join("agent-transcripts")
        .join(AGENT);
    fs::create_dir_all(&dir).unwrap();
    let path: PathBuf = dir.join(format!("{AGENT}.jsonl"));
    let tell = |line: Value| {
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .unwrap();
        writeln!(file, "{line}").unwrap();
    };
    let says = |text: &str| {
        json!({"role": "user", "message": {"content": [{"type": "text",
            "text": format!("<user_query>\n{text}\n</user_query>")}]}})
    };
    tell(says("Fix the table"));
    own.stop();
    own.denied("Stopped in LEMON.");
    tell(json!({"type": "turn_ended", "status": "success"}));
    own.nothing_holds();
    assert_eq!(own.state(), "idle");
    tell(says("Now the footer"));
    own.allowed();
}

/// While another program holds the file, nobody can take the stop out of it. It holds that long, and
/// ends with the file: an agent that LEMON calls free is never told to stop.
#[cfg(windows)]
#[test]
fn a_stop_whose_file_is_held_ends_once_the_file_can_go() {
    use std::os::windows::fs::OpenOptionsExt as _;
    let mut own = Own::new("claude-code");
    own.stop();
    own.denied("Stopped in LEMON.");
    let path = lemonade_host::session::control::control_path(&own.rig.root, own.tool, AGENT);
    let held = fs::File::options().read(true).share_mode(0).open(&path);
    let held = held.unwrap();
    own.turn_ends();
    assert_eq!(own.state(), "idle");
    // Some passes of the host.
    std::thread::sleep(2 * SECOND);
    assert_eq!(own.holds(), ["stop"]);
    drop(held);
    own.nothing_holds();
}

/// A hook that takes a stop away reads and writes the file while the host may write a pause: the row
/// in the journal is what holds, and the file follows it.
#[test]
fn the_control_file_follows_the_pause_the_journal_holds() {
    let mut own = Own::new("claude-code");
    own.pause();
    let none = ControlFile {
        v: 1,
        state: None,
        message: None,
        since: 0,
    };
    write_control(&own.rig.root, "claude-code", AGENT, &none).unwrap();
    wait_for(10 * SECOND, "the pause in the file", || {
        let file = own.file()?;
        (file.state.as_deref() == Some("paused")).then_some(())
    });
    own.denied("Paused in LEMON.");
    assert_eq!(own.state(), "paused");
}

/// A paused session changes nothing, so a revert needs no pause of its own, and it stays paused.
#[test]
fn a_revert_in_a_paused_session_writes_at_once_and_leaves_it_paused() {
    let mut own = Own::new("claude-code");
    let path = own.rig.repo.join("notes.txt");
    let write = json!({"tool_name": "Write", "tool_use_id": "toolu_w",
        "tool_input": {"file_path": path, "content": "one\n"}});
    own.hook("pre", ["PreToolUse", ""], write.clone());
    fs::write(&path, "one\n").unwrap();
    let mut done = write;
    done["tool_response"] = json!({"type": "create", "filePath": path, "content": "one\n",
        "structuredPatch": [], "originalFile": null});
    own.hook("post", ["PostToolUse", ""], done);
    let edit = wait_for(10 * SECOND, "the edit", || {
        let events = own.client.events(&own.workspace);
        events.into_iter().find(|e| e["kind"] == "edit")
    });
    let target = json!({"workspace": own.workspace,
        "target": {"kind": "edit", "event": edit["id"]}});
    let running = own.client.ok("revert.preview", target.clone());
    assert_eq!(running["pause"]["session"], own.id, "{running}");
    own.pause();
    let preview = own.client.ok("revert.preview", target);
    assert_eq!(preview["ok"], true, "{preview}");
    assert_eq!(preview["pause"], Value::Null, "{preview}");
    let apply = json!({"workspace": own.workspace, "preview": preview["id"],
        "digest": preview["digest"], "retire": [], "change": "rv-held"});
    own.client.ok("revert.apply", apply);
    assert!(!path.exists(), "the file it made is gone");
    assert_eq!(own.state(), "paused");
    assert_eq!(own.phases("paused"), 1);
}
