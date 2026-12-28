//! A prompt LEMON sent is one instruction, however late the agent reports it (docs/extension.md
//! section 3.3): the times are those of the reports, so no test waits.
use super::support::*;
use lemonade_host::session::{DrivenSession, Fact, ProcessUpdate};
use serde_json::{Value, json};
use std::path::PathBuf;

const AGENT: &str = "5b0c7a1e-3f2d-4e8a-9c61-0d4e5f6a7b8c";
const ASK: &str = "Add a note to the readme";

struct Sent {
    rig: Rig,
    cwd: PathBuf,
    session: i64,
}

impl Sent {
    /// A driven Claude Code session with `text` sent at `T0`; the agent gets the decisions of the
    /// project before it.
    fn new(text: &str) -> Sent {
        let mut rig = Rig::new();
        let cwd = rig.main.clone();
        let session = rig
            .journal
            .driven_create(&DrivenSession {
                cwd: &cwd,
                actor: "claude-code",
                agent_session: Some(AGENT),
                title: String::new(),
                model: None,
                process: Value::Null,
                run: None,
                at: T0,
            })
            .unwrap();
        let mut sent = Sent { rig, cwd, session };
        sent.send(text, "lemon", T0);
        sent
    }

    fn send(&mut self, text: &str, via: &str, at: i64) {
        let told = format!("Decisions of this project: none.\n\n{text}");
        self.rig
            .journal
            .driven_prompt(self.session, text, &told, via, at)
            .unwrap();
    }

    /// The agent's `UserPromptSubmit` hook, with the text the agent got.
    fn hook(&mut self, text: &str, at: i64) {
        let cwd = self.cwd.clone();
        let told = format!("Decisions of this project: none.\n\n{text}");
        post(
            &mut self.rig.journal,
            at,
            &cwd,
            AGENT,
            "UserPromptSubmit",
            json!({ "prompt": told }),
        );
    }

    /// The same words typed in the agent's own interface.
    fn typed(&mut self, text: &str, at: i64) {
        let cwd = self.cwd.clone();
        post(
            &mut self.rig.journal,
            at,
            &cwd,
            AGENT,
            "UserPromptSubmit",
            json!({ "prompt": text }),
        );
    }

    /// The agent's stream names the prompt.
    fn stream(&mut self, text: &str, at: i64) {
        let text = text.to_owned();
        self.rig
            .journal
            .driven_facts(self.session, at, &[Fact::Prompt { id: None, text }])
            .unwrap();
    }

    /// Its transcript does.
    fn transcript(&mut self, text: &str, at: i64) {
        let text = text.to_owned();
        self.rig
            .journal
            .transcript_facts(self.session, at, &[Fact::Prompt { id: None, text }])
            .unwrap();
    }

    /// One of the two readers of an attached Codex session names the item `id` of the message: the
    /// daemon's stream, or the rollout.
    fn item(&mut self, id: &str, text: &str, at: i64) {
        let prompt = Fact::Prompt {
            id: Some(id.to_owned()),
            text: text.to_owned(),
        };
        self.rig
            .journal
            .transcript_facts(self.session, at, &[prompt])
            .unwrap();
    }

    fn turn(&mut self, at: i64, state: &'static str, end: &'static str) {
        self.rig
            .journal
            .driven_process(
                self.session,
                &ProcessUpdate {
                    at,
                    process: json!({"state": state}),
                    state,
                    phase: None,
                    agent_session: None,
                    model: None,
                    episode_end: Some(end),
                },
            )
            .unwrap();
    }

    /// The instructions of the session: the title and the way of each episode, and as many prompts.
    fn told(&self) -> Vec<(String, String)> {
        let c = self.rig.journal.db_for_tests();
        let mut stmt = c
            .prepare("SELECT title, via FROM episodes WHERE session=?1 ORDER BY id")
            .unwrap();
        let episodes: Vec<(String, String)> = stmt
            .query_map([self.session], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        let prompts: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM events WHERE session=?1 AND kind='prompt'",
                [self.session],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(prompts, episodes.len() as i64, "{episodes:?}");
        episodes
    }
}

fn told(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(title, via)| ((*title).to_owned(), (*via).to_owned()))
        .collect()
}

#[test]
fn a_prompt_of_an_agent_that_needs_long_to_start_is_one_instruction() {
    // As on a loaded computer: the agent's hook tells the prompt 77 s after LEMON sent it, its
    // stream a moment after the hook, its transcript 20 s later.
    let mut s = Sent::new(ASK);
    s.hook(ASK, T0 + 77_000);
    s.stream(ASK, T0 + 78_500);
    s.transcript(ASK, T0 + 97_000);
    assert_eq!(s.told(), told(&[(ASK, "lemon")]));
    // The work after it is of the instruction LEMON stored.
    s.rig
        .journal
        .driven_facts(
            s.session,
            T0 + 98_000,
            &[Fact::Message {
                id: None,
                text: "The note is in the readme.".to_owned(),
                phase: Some("final"),
                subagent: None,
            }],
        )
        .unwrap();
    let c = s.rig.journal.db_for_tests();
    let episodes: i64 = c
        .query_row(
            "SELECT COUNT(DISTINCT episode) FROM events WHERE session=?1 AND kind IN ('prompt','message')",
            [s.session],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(episodes, 1);
}

#[test]
fn two_prompts_sent_while_the_agent_starts_are_two_instructions() {
    let mut s = Sent::new(ASK);
    s.send("Keep it short", "steer", T0 + 10_000);
    s.hook(ASK, T0 + 77_000);
    s.hook("Keep it short", T0 + 95_000);
    s.stream(ASK, T0 + 77_200);
    s.stream("Keep it short", T0 + 95_300);
    assert_eq!(
        s.told(),
        told(&[(ASK, "lemon"), ("Keep it short", "steer")])
    );
}

#[test]
fn an_interrupted_agent_that_starts_late_still_reports_the_prompt_lemon_sent() {
    let mut s = Sent::new(ASK);
    s.turn(T0 + 5_000, "idle", "interrupted");
    s.hook(ASK, T0 + 77_000);
    assert_eq!(s.told(), told(&[(ASK, "lemon")]));
}

#[test]
fn the_same_words_told_later_are_an_instruction_of_their_own() {
    // Reported once: 30 s after that report the words are the person's again.
    let mut s = Sent::new(ASK);
    s.hook(ASK, T0 + 77_000);
    s.typed(ASK, T0 + 108_000);
    assert_eq!(s.told(), told(&[(ASK, "lemon"), (ASK, "agent-ui")]));

    // Never reported: the agent's turn has ended without it, or its session has.
    for (state, end) in [("idle", "done"), ("ended", "interrupted")] {
        let mut s = Sent::new(ASK);
        s.turn(T0 + 40_000, state, end);
        s.typed(ASK, T0 + 71_000);
        assert_eq!(
            s.told(),
            told(&[(ASK, "lemon"), (ASK, "agent-ui")]),
            "{state}"
        );
    }
}

#[test]
fn the_same_words_typed_right_after_the_turn_are_an_instruction_of_their_own() {
    // A short answer such as "continue", typed again 5 s after the turn that took it. The hook of a
    // fast turn may be read after the stream told its end.
    for late in [false, true] {
        let mut s = Sent::new(ASK);
        if !late {
            s.hook(ASK, T0 + 1_000);
        }
        s.turn(T0 + 5_000, "idle", "done");
        if late {
            s.hook(ASK, T0 + 1_000);
        }
        s.stream(ASK, T0 + 1_200);
        assert_eq!(s.told(), told(&[(ASK, "lemon")]), "late: {late}");
        s.typed(ASK, T0 + 10_000);
        assert_eq!(
            s.told(),
            told(&[(ASK, "lemon"), (ASK, "agent-ui")]),
            "late: {late}"
        );
    }
}

#[test]
fn a_message_the_agent_takes_up_after_the_turn_it_was_sent_in_is_one_instruction() {
    let mut s = Sent::new(ASK);
    s.hook(ASK, T0 + 1_000);
    s.send("Keep it short", "steer", T0 + 10_000);
    s.turn(T0 + 20_000, "idle", "done");
    s.hook("Keep it short", T0 + 21_000);
    s.stream("Keep it short", T0 + 21_300);
    let both = [(ASK, "lemon"), ("Keep it short", "steer")];
    assert_eq!(s.told(), told(&both));
    // The turn it started ends: typed after that, the words are new.
    s.turn(T0 + 30_000, "idle", "done");
    s.typed("Keep it short", T0 + 34_000);
    assert_eq!(
        s.told(),
        told(&[both[0], both[1], ("Keep it short", "agent-ui")])
    );
}

/// Codex takes a message up once its command has ended. The daemon's stream and the rollout both tell
/// of it then, and both are read as the session's transcript: the ID of the item says that it is one
/// message, however long after the sending they tell of it.
#[test]
fn a_message_two_readers_tell_of_is_one_instruction_by_the_id_of_its_item() {
    let mut s = Sent::new(ASK);
    s.item("um-1", ASK, T0 + 1_000);
    s.item("um-1", ASK, T0 + 1_100);
    s.send("Keep it short", "steer", T0 + 10_000);
    s.item("um-2", "Keep it short", T0 + 13_700);
    s.item("um-2", "Keep it short", T0 + 13_900);
    let both = [(ASK, "lemon"), ("Keep it short", "steer")];
    assert_eq!(s.told(), told(&both));
    // Typed in the terminal, and read in the rollout long after the daemon told of it.
    s.turn(T0 + 20_000, "idle", "done");
    s.item("um-3", "Keep it short", T0 + 40_000);
    s.item("um-3", "Keep it short", T0 + 46_000);
    let typed = ("Keep it short", "agent-ui");
    assert_eq!(s.told(), told(&[both[0], both[1], typed]));
    // The same words once more are another item.
    s.item("um-4", "Keep it short", T0 + 60_000);
    s.item("um-4", "Keep it short", T0 + 60_300);
    assert_eq!(s.told(), told(&[both[0], both[1], typed, typed]));
}

/// The agent takes its queue in order, a message a turn: the second one waits for two ends.
#[test]
fn messages_the_agent_takes_up_one_after_the_other_are_one_instruction_each() {
    let mut s = Sent::new(ASK);
    s.hook(ASK, T0 + 1_000);
    s.send("Keep it short", "steer", T0 + 10_000);
    s.send("And add a test", "steer", T0 + 11_000);
    s.turn(T0 + 20_000, "idle", "done");
    s.hook("Keep it short", T0 + 21_000);
    s.turn(T0 + 80_000, "idle", "done");
    s.hook("And add a test", T0 + 81_000);
    assert_eq!(
        s.told(),
        told(&[
            (ASK, "lemon"),
            ("Keep it short", "steer"),
            ("And add a test", "steer")
        ])
    );
}

/// A message the agent lost waits in no queue once it took a later one: the person types the same
/// short words after another turn, and they are an instruction.
#[test]
fn words_the_agent_never_took_are_the_persons_again_after_a_later_message() {
    let mut s = Sent::new("continue");
    s.turn(T0 + 5_000, "idle", "done");
    s.send("Now the tests", "lemon", T0 + 60_000);
    s.hook("Now the tests", T0 + 61_000);
    s.turn(T0 + 90_000, "idle", "done");
    s.typed("continue", T0 + 100_000);
    assert_eq!(
        s.told(),
        told(&[
            ("continue", "lemon"),
            ("Now the tests", "lemon"),
            ("continue", "agent-ui")
        ])
    );
}

#[test]
fn words_lemon_sends_twice_are_two_instructions_each_with_its_late_report() {
    let mut s = Sent::new(ASK);
    s.hook(ASK, T0 + 77_000);
    s.turn(T0 + 80_000, "idle", "done");
    s.send(ASK, "lemon", T0 + 200_000);
    s.hook(ASK, T0 + 260_000);
    s.stream(ASK, T0 + 261_000);
    assert_eq!(s.told(), told(&[(ASK, "lemon"), (ASK, "lemon")]));
}

/// Errors ended two turns LEMON led, and then the person goes on in the terminal and calls the app: the
/// lines of the transcript tell the same two errors, and then one that LEMON was not told.
#[test]
fn an_error_lemon_was_told_is_the_one_its_line_tells() {
    const LIMIT: &str = "You have reached your limit.";
    let mut sent = Sent::new(ASK);
    let errors = |sent: &Sent| -> i64 {
        let c = sent.rig.journal.db_for_tests();
        let all =
            "SELECT COUNT(*) FROM events WHERE kind='session' AND summary LIKE 'Agent stopped: %'";
        c.query_row(all, [], |r| r.get(0)).unwrap()
    };
    let session = sent.session;
    let fails = |sent: &mut Sent, at: i64| {
        let update = ProcessUpdate {
            at,
            process: json!({"state": "idle"}),
            state: "idle",
            phase: Some(("failed", Some(LIMIT.to_owned()))),
            agent_session: None,
            model: None,
            episode_end: Some("interrupted"),
        };
        sent.rig.journal.driven_process(session, &update).unwrap();
    };
    fails(&mut sent, T0 + 1_000);
    sent.send("Go on", "lemon", T0 + 5_000);
    fails(&mut sent, T0 + 6_000);
    assert_eq!(errors(&sent), 2);

    let line = |sent: &mut Sent, key: &str, at: i64| {
        let journal = &mut sent.rig.journal;
        journal.agent_error(session, at, key, LIMIT).unwrap();
    };
    for _ in 0..2 {
        line(&mut sent, "line-1", T0 + 990);
        line(&mut sent, "line-2", T0 + 5_980);
        assert_eq!(errors(&sent), 2);
    }
    line(&mut sent, "line-3", T0 + 20_000);
    assert_eq!(errors(&sent), 3);
}
