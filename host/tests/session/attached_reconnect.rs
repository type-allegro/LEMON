//! A reconnect to the Codex daemon (docs/extension.md sections 8.3, 8.6 and 11.6). When the
//! connection drops, LEMON connects again and subscribes to its attached threads again. The daemon
//! numbers its requests anew on every connection and sends again the requests that still wait: each
//! is stored once, as the approval or question it already is, and its answer goes to the id of the
//! new connection. A request the TUI answered meanwhile is cancelled. A thread that is gone after
//! the reconnect ends its session, and its pending approvals and questions expire.
use super::codex_daemon::{
    SECOND, THREAD, approval_in, attach, pending_approval, pending_questions, question_in,
    wait_state_of,
};
use crate::support::*;
use serde_json::{Value, json};

const COMMAND: &str = "item/commandExecution/requestApproval";
const USER_INPUT: &str = "item/tool/requestUserInput";

fn command(rig: &Rig, turn: &str, item: &str, script: &str) -> Value {
    json!({"threadId": THREAD, "turnId": turn, "itemId": item, "startedAtMs": 1,
           "environmentId": "local", "command": format!("/usr/bin/zsh -lc '{script}'"),
           "cwd": rig.repo, "commandActions": [{"type": "unknown", "command": script}],
           "availableDecisions": ["accept", "cancel"], "reason": null})
}

fn user_input(turn: &str, item: &str) -> Value {
    json!({"threadId": THREAD, "turnId": turn, "itemId": item, "isBlocking": true,
           "questions": [{"id": "db", "header": "Database", "question": "Which database?",
                          "isOther": false, "isSecret": false,
                          "options": [{"label": "SQLite", "description": "A file"}]}]})
}

fn mine(list: &Value, key: &str, session: i64) -> Vec<Value> {
    list[key]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["session"] == json!(session))
        .cloned()
        .collect()
}

/// An attached session running a turn with a pending command approval (request 0) and a pending
/// question (request 1).
fn waiting(rig: &mut Rig, turn: &str) -> (Client, super::codex_daemon::Daemon, String, i64) {
    let (mut client, daemon, workspace, session) = attach(rig);
    daemon.turn_started(turn);
    daemon.request(
        &json!(0),
        COMMAND,
        &command(
            rig,
            turn,
            &format!("{turn}-command"),
            "npm install left-pad",
        ),
    );
    daemon.request(
        &json!(1),
        USER_INPUT,
        &user_input(turn, &format!("{turn}-input")),
    );
    pending_approval(&mut client, session);
    pending_questions(&mut client, session, 1);
    (client, daemon, workspace, session)
}

#[test]
fn r1_a_request_sent_again_after_a_reconnect_is_stored_once_and_answered_on_the_new_connection() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = waiting(&mut rig, "turn-r1");
    let approval = pending_approval(&mut client, session);
    let asked = pending_questions(&mut client, session, 1);
    // The next connection numbers the requests anew and sends the two that wait again, the other
    // way round: the ids the first connection used now name the other request.
    daemon.set_resume_status(
        json!({"type": "active", "activeFlags": ["waitingOnApproval", "waitingOnUserInput"]}),
    );
    daemon.set_after_resume(vec![
        json!({"id": 0, "method": USER_INPUT, "params": user_input("turn-r1", "turn-r1-input")}),
        json!({"id": 1, "method": COMMAND,
               "params": command(&rig, "turn-r1", "turn-r1-command", "npm install left-pad")}),
    ]);
    daemon.drop_connection();
    daemon.wait_resubscribed(2);
    // A new request after them: once it is an approval, the host has read the two before it.
    daemon.request(
        &json!(2),
        COMMAND,
        &command(&rig, "turn-r1", "turn-r1-next", "npm test"),
    );
    let approvals = wait_for(10 * SECOND, "the next approval", || {
        let all = mine(&client.ok("approval.list", json!({})), "approvals", session);
        all.iter()
            .any(|a| a["title"]["text"] == "Run npm test")
            .then_some(all)
    });
    assert_eq!(approvals.len(), 2, "stored once: {approvals:?}");
    let kept = approvals
        .iter()
        .find(|a| a["id"] == approval["id"])
        .expect("the same approval");
    assert_eq!(kept["state"], "pending", "{kept}");
    let questions = mine(&client.ok("question.list", json!({})), "questions", session);
    assert_eq!(questions.len(), 1, "stored once: {questions:?}");
    assert_eq!(questions[0]["id"], asked[0]["id"]);
    assert_eq!(questions[0]["state"], "pending");
    let requested = client
        .events(&workspace)
        .iter()
        .filter(|e| {
            e["kind"] == "approval"
                && e["session"] == json!(session)
                && e["detail"]["phase"] == "requested"
        })
        .count();
    assert_eq!(requested, 2, "one requested event for each request");
    // The answers go to the ids the new connection gave the requests.
    client.ok(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "r1-allow"}),
    );
    assert_eq!(
        daemon.answer_on(2, &json!(1)),
        json!({"decision": "accept"})
    );
    client.ok(
        "question.answer",
        json!({"question": asked[0]["id"], "option": 0, "change": "r1-answer"}),
    );
    assert_eq!(
        daemon.answer_on(2, &json!(0)),
        json!({"answers": {"db": {"answers": ["SQLite"]}}})
    );
    approval_in(&mut client, &approval["id"], "approved");
    question_in(&mut client, &asked[0]["id"], "answered");
    for id in [0, 1] {
        assert!(daemon.answers_on(1, &json!(id)).is_empty());
    }
    assert!(
        daemon.answers_on(2, &json!(2)).is_empty(),
        "npm test still waits"
    );
}

#[test]
fn r2_a_request_the_tui_answered_while_the_connection_was_down_is_cancelled() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = waiting(&mut rig, "turn-r2");
    let approval = pending_approval(&mut client, session);
    let asked = pending_questions(&mut client, session, 1);
    // The turn goes on and waits for nothing: the TUI answered both.
    daemon.set_resume_status(json!({"type": "active", "activeFlags": []}));
    daemon.drop_connection();
    daemon.wait_resubscribed(2);
    let cancelled = approval_in(&mut client, &approval["id"], "cancelled");
    assert!(cancelled["decidedBy"].is_null(), "{cancelled}");
    question_in(&mut client, &asked[0]["id"], "cancelled");
    let (kind, message) = client.refused(
        "approval.decide",
        json!({"approval": approval["id"], "decision": "allow", "change": "r2-late"}),
    );
    assert_eq!(
        (kind.as_str(), message.as_str()),
        (
            "stale",
            "This request was already answered or closed in Codex."
        )
    );
    client.wait_state(session, "running", 10 * SECOND);
    for connection in [1, 2] {
        for id in [0, 1] {
            assert!(daemon.answers_on(connection, &json!(id)).is_empty());
        }
    }
}

#[test]
fn r3_a_request_of_a_turn_that_ended_while_the_connection_was_down_is_cancelled() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = waiting(&mut rig, "turn-r3");
    let approval = pending_approval(&mut client, session);
    daemon.set_resume_status(json!({"type": "idle"}));
    daemon.drop_connection();
    daemon.wait_resubscribed(2);
    approval_in(&mut client, &approval["id"], "cancelled");
    let idle = client.wait_state(session, "idle", 10 * SECOND);
    assert_eq!(idle["session"]["control"], "attached", "{idle}");
}

/// The session ended when its thread was gone, and what it asked expired (section 8.6).
fn gone(client: &mut Client, session: i64, approval: &Value, question: &Value) {
    let shown = client.wait_state(session, "ended", 10 * SECOND);
    assert_eq!(shown["session"]["state"], "ended", "{shown}");
    assert_eq!(shown["session"]["control"], "observed", "{shown}");
    let expired = approval_in(client, &approval["id"], "expired");
    assert!(expired["decidedBy"].is_null(), "{expired}");
    question_in(client, &question["id"], "expired");
}

#[test]
fn r4_a_thread_the_daemon_no_longer_lists_after_a_reconnect_ends_its_session() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = waiting(&mut rig, "turn-r4");
    let approval = pending_approval(&mut client, session);
    let asked = pending_questions(&mut client, session, 1);
    daemon.set_loaded(&[]);
    daemon.drop_connection();
    gone(&mut client, session, &approval, &asked[0]);
    assert!(daemon.connections() >= 2, "the host connected again");
    assert!(daemon.received_on(2, "thread/resume").is_empty());
    for connection in [1, 2] {
        for id in [0, 1] {
            assert!(daemon.answers_on(connection, &json!(id)).is_empty());
        }
    }
}

#[test]
fn r5_a_thread_the_daemon_cannot_resume_after_a_reconnect_ends_its_session() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = waiting(&mut rig, "turn-r5");
    let approval = pending_approval(&mut client, session);
    let asked = pending_questions(&mut client, session, 1);
    daemon.set_gone();
    daemon.drop_connection();
    daemon.wait_resubscribed(2);
    gone(&mut client, session, &approval, &asked[0]);
}

#[test]
fn r6_the_pending_requests_of_a_session_whose_daemon_is_gone_expire() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = waiting(&mut rig, "turn-r6");
    let approval = pending_approval(&mut client, session);
    let asked = pending_questions(&mut client, session, 1);
    daemon.vanish();
    gone(&mut client, session, &approval, &asked[0]);
}

/// A pause waits for the item that runs. The turn ends while the connection is down: nothing is left
/// to wait for, the session is paused, and a message continues it.
#[test]
fn r7_a_pause_whose_turn_ended_while_the_connection_was_down_is_reached() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-r7");
    daemon.command_started("turn-r7", "item-r7", "cargo build");
    wait_for(10 * SECOND, "the host to see the item", || {
        client
            .events(&workspace)
            .iter()
            .any(|e| e["kind"] == "command" && e["session"] == json!(session))
            .then_some(())
    });
    let paused = client.ok(
        "session.pause",
        json!({"session": session, "change": "r7-pause"}),
    );
    assert_eq!(paused["process"]["state"], "pausing", "{paused}");
    daemon.set_resume_status(json!({"type": "idle"}));
    daemon.drop_connection();
    daemon.wait_resubscribed(2);
    wait_state_of(&mut client, session, "paused");
    let sent = client.ok(
        "session.send",
        json!({"session": session, "text": "Go on.", "change": "r7-send"}),
    );
    assert_eq!(sent["delivered"], "continued", "{sent}");
}

#[test]
fn r6_an_answer_the_daemon_has_taken_is_not_kept_for_the_next_connection() {
    let mut rig = Rig::new();
    let (mut client, daemon, _workspace, session) = waiting(&mut rig, "turn-r6");
    let asked = pending_questions(&mut client, session, 1);
    client.ok(
        "question.answer",
        json!({"question": asked[0]["id"], "option": 0, "change": "r6-answer"}),
    );
    daemon.answer_on(1, &json!(1));
    daemon.resolved(&json!(1));
    // Once the host asks this one, it has read what the daemon said before it.
    let next = command(&rig, "turn-r6", "turn-r6-next", "npm test");
    daemon.request(&json!(2), COMMAND, &next);
    wait_for(10 * SECOND, "the next approval", || {
        let all = mine(&client.ok("approval.list", json!({})), "approvals", session);
        (all.len() == 2).then_some(())
    });
    // The daemon sends again only what still waits: what it asks now is a question of its own.
    daemon.set_resume_status(json!({"type": "active", "activeFlags": ["waitingOnUserInput"]}));
    daemon.set_after_resume(vec![
        json!({"id": 0, "method": USER_INPUT, "params": user_input("turn-r6", "turn-r6-input")}),
    ]);
    daemon.drop_connection();
    daemon.wait_resubscribed(2);
    let again = pending_questions(&mut client, session, 1);
    assert_ne!(again[0]["id"], asked[0]["id"]);
    assert!(daemon.answers_on(2, &json!(0)).is_empty());
}
