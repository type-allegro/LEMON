//! A message LEMON sent is one instruction however late an agent takes it up (docs/extension.md
//! section 3.3): one sent while a turn runs is reported when that turn ends, minutes later.
use crate::support::*;
use lemonade_host::{
    journal::JournalEvent,
    session::{DrivenSession, Fact, ProcessUpdate},
};
use serde_json::{Value, json};

const AGENT: &str = "aaaa0000-0000-4000-8000-000000000022";
const TEXT: &str = "Also cover the empty list";

struct Sent {
    rig: Rig,
    session: i64,
}

impl Sent {
    fn new() -> Sent {
        let mut rig = Rig::new();
        rig.workspace();
        let session = rig
            .journal
            .driven_create(&DrivenSession {
                cwd: &rig.main,
                actor: "claude-code",
                agent_session: Some(AGENT),
                title: String::new(),
                model: None,
                process: Value::Null,
                run: None,
                at: T0,
            })
            .unwrap();
        Sent { rig, session }
    }

    fn send(&mut self, at: i64) {
        self.rig
            .journal
            .driven_prompt(self.session, TEXT, TEXT, "steer", T0 + at)
            .unwrap();
    }

    fn hook(&mut self, at: i64) {
        let main = self.rig.main.clone();
        let extra = json!({"prompt": TEXT});
        let name = "UserPromptSubmit";
        post(&mut self.rig.journal, T0 + at, &main, AGENT, name, extra);
    }

    fn transcript(&mut self, at: i64) {
        let fact = Fact::Prompt {
            id: None,
            text: TEXT.to_owned(),
        };
        self.rig
            .journal
            .transcript_facts(self.session, T0 + at, &[fact])
            .unwrap();
    }

    fn prompts(&mut self) -> Vec<JournalEvent> {
        let ws = self.rig.workspace().id;
        self.rig
            .journal
            .since(&ws, 0, 1000, T0 + 10_000_000)
            .unwrap()
            .events
            .into_iter()
            .filter(|e| e.kind == "prompt")
            .collect()
    }
}

#[test]
fn a_message_taken_up_after_34_seconds_or_ten_minutes_stands_once() {
    for late in [34_000, 600_000] {
        let mut s = Sent::new();
        s.send(1000);
        s.hook(1000 + late);
        // The transcript tells of the same moment a little later.
        s.transcript(1000 + late + 900);
        let prompts = s.prompts();
        assert_eq!(prompts.len(), 1, "after {late} ms: {prompts:#?}");
        assert_eq!(prompts[0].at, T0 + 1000);
        assert_eq!(prompts[0].detail["via"], "steer");
    }
}

#[test]
fn two_equal_messages_that_wait_are_two_prompts_and_each_is_reported_once() {
    let mut s = Sent::new();
    s.send(1000);
    s.send(20_000);
    s.hook(90_000);
    s.transcript(90_400);
    s.hook(200_000);
    s.transcript(200_400);
    assert_eq!(s.prompts().len(), 2);
    // Both were reported by both: the same words again are a prompt of their own.
    s.hook(300_000);
    s.transcript(300_300);
    let prompts = s.prompts();
    assert_eq!(prompts.len(), 3, "{prompts:#?}");
    assert_eq!(prompts[2].at, T0 + 300_000);
}

#[test]
fn the_same_words_the_person_types_in_the_terminal_afterwards_are_a_new_prompt() {
    let mut s = Sent::new();
    s.send(1000);
    s.hook(40_000);
    s.transcript(40_600);
    s.hook(80_000);
    s.transcript(80_500);
    let prompts = s.prompts();
    assert_eq!(prompts.len(), 2, "{prompts:#?}");
    assert_eq!(prompts[1].at, T0 + 80_000);
    assert_eq!(prompts[1].detail["via"], "agent-ui");
}

#[test]
fn the_hooks_of_connect_and_of_lemon_report_one_prompt_twice_and_it_stands_once() {
    let mut s = Sent::new();
    s.send(1000);
    s.send(2000);
    // Both hooks run for the prompt, the second one seconds later on a busy computer, and must not
    // take the message that still waits.
    s.hook(60_000);
    s.hook(64_500);
    s.transcript(60_300);
    s.hook(120_000);
    s.hook(120_100);
    s.transcript(120_200);
    assert_eq!(s.prompts().len(), 2);
    // The same words typed soon after: the hook's report may be such a copy, the transcript's is
    // not.
    s.hook(130_000);
    s.transcript(130_200);
    let prompts = s.prompts();
    assert_eq!(prompts.len(), 3, "{prompts:#?}");
    assert_eq!(prompts[2].at, T0 + 130_200);
}

/// A session whose hooks came first and whose transcript then names the instruction before them: it
/// takes what has no episode since its time, and nothing of the instruction after it.
#[test]
fn an_instruction_the_transcript_names_late_takes_nothing_of_a_later_one() {
    let mut s = Sent::new();
    let main = s.rig.main.clone();
    let run = |s: &mut Sent, at: i64, command: &str| {
        let extra = json!({"tool_name":"Bash","tool_input":{"command":command},
            "tool_response":{"exit_code":0,"stdout":"","stderr":""}});
        post(
            &mut s.rig.journal,
            T0 + at,
            &main,
            AGENT,
            "PostToolUse",
            extra,
        );
    };
    run(&mut s, 500, "git status");
    run(&mut s, 2000, "ls");
    s.hook(5000);
    run(&mut s, 6000, "npm test");
    let fact = Fact::Prompt {
        id: None,
        text: "First look around".to_owned(),
    };
    s.rig
        .journal
        .transcript_facts(s.session, T0 + 1000, &[fact])
        .unwrap();
    let prompts = s.prompts();
    assert_eq!(prompts.len(), 2, "{prompts:#?}");
    let ws = s.rig.workspace().id;
    let shown = s
        .rig
        .journal
        .session(&ws, s.session, None, None, T0 + 10_000)
        .unwrap();
    let of = |command: &str| {
        let event = shown
            .events
            .iter()
            .find(|e| e.detail["command"] == command)
            .unwrap();
        let episode = shown.episodes.iter().find(|e| Some(e.id) == event.episode);
        episode.map(|e| (e.started - T0, e.counts.commands))
    };
    assert_eq!(of("git status"), None, "it came before the first one");
    assert_eq!(of("ls"), Some((1000, 1)));
    assert_eq!(of("npm test"), Some((5000, 1)));
}

#[test]
fn a_message_the_ended_session_never_took_up_does_not_swallow_a_later_prompt() {
    let mut s = Sent::new();
    s.send(1000);
    // A session LEMON drives ends with its process, not with the hook's SessionEnd.
    s.rig
        .journal
        .driven_process(
            s.session,
            &ProcessUpdate {
                state: "ended",
                process: Value::Null,
                phase: Some(("end", None)),
                agent_session: None,
                model: None,
                episode_end: Some("interrupted"),
                at: T0 + 2000,
            },
        )
        .unwrap();
    s.hook(120_000);
    assert_eq!(s.prompts().len(), 2);
}
