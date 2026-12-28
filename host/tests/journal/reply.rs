//! The `Stop` hook of Claude Code and a reply another channel stored first (docs/extension.md
//! section 3.3): the reply is one message; the hook fills its phase when it has none, keeps a
//! phase that is set, and finds the turn it belongs to by its own time. Codex keeps its own rule.
use super::support::*;
use lemonade_host::{journal::Journal, session::Fact};
use serde_json::{Value, json};
use std::path::Path;

const AGENT: &str = "7f3e1a90-2b4c-4d5e-8f60-718293a4b5c6";

fn session(j: &Journal, agent: &str) -> i64 {
    j.db_for_tests()
        .query_row(
            "SELECT id FROM sessions WHERE agent_session=?1",
            [agent],
            |r| r.get(0),
        )
        .unwrap()
}

/// The session's messages: ID, `seq`, text and phase, in the order they were stored.
fn messages(j: &Journal, session: i64) -> Vec<(i64, i64, String, Option<String>)> {
    j.db_for_tests()
        .prepare(
            "SELECT id, seq, detail FROM events WHERE session=?1 AND kind='message' ORDER BY id",
        )
        .unwrap()
        .query_map([session], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .unwrap()
        .map(|row| {
            let (id, seq, detail) = row.unwrap();
            let detail: Value = serde_json::from_str(&detail).unwrap();
            (
                id,
                seq,
                detail["text"].as_str().unwrap().to_owned(),
                detail["phase"].as_str().map(str::to_owned),
            )
        })
        .collect()
}

/// What a channel other than the hooks stored (a transcript, through the same merge).
fn reported(
    j: &mut Journal,
    session: i64,
    at: i64,
    id: &str,
    text: &str,
    phase: Option<&'static str>,
) {
    j.driven_facts(
        session,
        at,
        &[Fact::Message {
            id: Some(id.to_owned()),
            text: text.to_owned(),
            phase,
            subagent: None,
        }],
    )
    .unwrap();
}

fn claude_turn(j: &mut Journal, cwd: &Path, at: i64, prompt: &str) {
    post(
        j,
        at,
        cwd,
        AGENT,
        "UserPromptSubmit",
        json!({ "prompt": prompt }),
    );
}

fn claude_stop(j: &mut Journal, cwd: &Path, at: i64, reply: &str) {
    post(
        j,
        at,
        cwd,
        AGENT,
        "Stop",
        json!({"stop_hook_active": false, "last_assistant_message": reply}),
    );
}

#[test]
fn a_stop_hook_fills_the_phase_of_a_reply_stored_without_one() {
    let mut rig = Rig::new();
    rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        AGENT,
        "SessionStart",
        json!({"source": "startup"}),
    );
    claude_turn(j, &cwd, T0 + 1000, "Read notes.md.");
    let s = session(j, AGENT);
    reported(j, s, T0 + 3000, "msg_1", "The notes say hi.", None);
    let before = messages(j, s);
    claude_stop(j, &cwd, T0 + 4000, "The notes say hi.");
    let after = messages(j, s);
    assert_eq!(after.len(), 1, "{after:?}");
    // The same event, its phase filled and its seq new.
    assert_eq!(after[0].0, before[0].0);
    assert!(after[0].1 > before[0].1);
    assert_eq!(after[0].3.as_deref(), Some("final"));
    // A second report of the same stop changes nothing.
    claude_stop(j, &cwd, T0 + 4100, "The notes say hi.");
    assert_eq!(messages(j, s), after);
}

#[test]
fn a_stop_hook_keeps_a_phase_that_is_set() {
    let mut rig = Rig::new();
    rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        AGENT,
        "SessionStart",
        json!({"source": "startup"}),
    );
    claude_turn(j, &cwd, T0 + 1000, "Read notes.md.");
    let s = session(j, AGENT);
    reported(
        j,
        s,
        T0 + 3000,
        "msg_1",
        "The notes say hi.",
        Some("commentary"),
    );
    let before = messages(j, s);
    claude_stop(j, &cwd, T0 + 4000, "The notes say hi.");
    // Section 3.3 fills only fields that are still null: the stored reply is not stored again
    // and its phase stays.
    assert_eq!(messages(j, s), before);
}

#[test]
fn a_stop_hook_finds_its_own_turn_when_the_next_prompt_is_stored_already() {
    let mut rig = Rig::new();
    rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        AGENT,
        "SessionStart",
        json!({"source": "startup"}),
    );
    let s = session(j, AGENT);
    // Another channel reported both turns before the hooks of the first turn's end arrived.
    claude_turn(j, &cwd, T0 + 1000, "Read notes.md.");
    reported(j, s, T0 + 3000, "msg_1", "The notes say hi.", None);
    j.driven_facts(
        s,
        T0 + 60_000,
        &[Fact::Prompt {
            id: None,
            text: "Now read todo.md.".to_owned(),
        }],
    )
    .unwrap();
    reported(j, s, T0 + 63_000, "msg_2", "The todo list is empty.", None);
    claude_stop(j, &cwd, T0 + 4000, "The notes say hi.");
    claude_stop(j, &cwd, T0 + 64_000, "The todo list is empty.");
    let shown: Vec<(String, Option<String>)> = messages(j, s)
        .into_iter()
        .map(|(_, _, text, phase)| (text, phase))
        .collect();
    assert_eq!(
        shown,
        [
            ("The notes say hi.".to_owned(), Some("final".to_owned())),
            (
                "The todo list is empty.".to_owned(),
                Some("final".to_owned())
            ),
        ]
    );
}

/// The `Stop` hook of a session LEMON drives is read before the line of the stream it stands for. The
/// stream of Claude Code calls each text a commentary until its `result` names the reply.
#[test]
fn a_reply_the_stop_hook_told_first_is_the_message_of_the_stream() {
    for phase in [None, Some("commentary")] {
        let mut rig = Rig::new();
        rig.workspace();
        let cwd = rig.main.clone();
        let j = &mut rig.journal;
        let start = json!({"source": "startup"});
        post(j, T0, &cwd, AGENT, "SessionStart", start);
        claude_turn(j, &cwd, T0 + 1000, "Read notes.md.");
        let s = session(j, AGENT);
        reported(j, s, T0 + 2000, "msg_1", "I read the notes.", phase);
        claude_stop(j, &cwd, T0 + 3000, "The notes say hi.");
        reported(j, s, T0 + 3004, "msg_2", "The notes say hi.", phase);
        let end = Fact::Final {
            text: "The notes say hi.".to_owned(),
        };
        j.driven_facts(s, T0 + 3005, &[end]).unwrap();
        // The same words under another ID are said once more, and the next turn's are its own.
        reported(j, s, T0 + 3006, "msg_3", "The notes say hi.", phase);
        claude_turn(j, &cwd, T0 + 9000, "And now?");
        reported(j, s, T0 + 9500, "msg_4", "The notes say hi.", phase);
        let told = messages(j, s).into_iter().map(|m| (m.2, m.3));
        let said = |text: &str, phase: Option<&str>| (text.to_owned(), phase.map(str::to_owned));
        assert_eq!(
            told.collect::<Vec<_>>(),
            [
                said("I read the notes.", phase),
                said("The notes say hi.", Some("final")),
                said("The notes say hi.", phase),
                said("The notes say hi.", phase),
            ]
        );
    }
}

/// In a transcript a tool call follows a commentary: such a text is no reply, though the hook that
/// told the reply with the same words was read first.
#[test]
fn a_commentary_of_a_transcript_is_not_the_reply_of_the_stop_hook() {
    let mut rig = Rig::new();
    rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    let start = json!({"source": "startup"});
    post(j, T0, &cwd, AGENT, "SessionStart", start);
    claude_turn(j, &cwd, T0 + 1000, "Read notes.md.");
    let s = session(j, AGENT);
    claude_stop(j, &cwd, T0 + 3000, "Done.");
    let text = Fact::Message {
        id: Some("msg_1".to_owned()),
        text: "Done.".to_owned(),
        phase: Some("commentary"),
        subagent: None,
    };
    j.transcript_facts(s, T0 + 2000, &[text]).unwrap();
    let told = messages(j, s).into_iter().map(|m| (m.2, m.3));
    let mut phases: Vec<_> = told.map(|(_, phase)| phase).collect();
    phases.sort();
    assert_eq!(
        phases,
        [Some("commentary".to_owned()), Some("final".to_owned())]
    );
}

#[test]
fn a_codex_stop_hook_changes_no_stored_message() {
    let mut rig = Rig::new();
    rig.workspace();
    let cwd = rig.main.clone();
    let thread = "01a28600-0000-7000-8000-0000000000aa";
    let codex = |at: i64, name: &str, extra: Value| {
        let mut d = doc("post", at, &cwd, hook(thread, name, &cwd, extra), vec![]);
        d.source = "codex".to_owned();
        d
    };
    let j = &mut rig.journal;
    j.ingest_document(
        &codex(T0, "SessionStart", json!({"source": "startup"})),
        None,
    )
    .unwrap();
    j.ingest_document(
        &codex(
            T0 + 1000,
            "UserPromptSubmit",
            json!({"prompt": "Read notes.md."}),
        ),
        None,
    )
    .unwrap();
    let s = session(j, thread);
    reported(j, s, T0 + 3000, "item_1", "The notes say hi.", None);
    let before = messages(j, s);
    j.ingest_document(
        &codex(
            T0 + 4000,
            "Stop",
            json!({"last_assistant_message": "The notes say hi."}),
        ),
        None,
    )
    .unwrap();
    // Codex's final comes from its own items (section 7.3): the hook stores nothing and fills
    // nothing.
    assert_eq!(messages(j, s), before);
}
