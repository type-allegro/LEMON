//! Tests of the session a commit belongs to (docs/extension.md sections 4.3 and 4.10): GR1 to
//! GR4, GR7 to GR15 and GR17 to GR19.
use crate::support::*;
use lemonade_host::{
    approval::record,
    journal::{JournalEvent, Shared, call_method},
    session::{DrivenSession, Fact},
};
use serde_json::{Value, json};

const A: &str = "sess-a";
const B: &str = "sess-b";

/// A checkout with one journal; the commits and commands of the tests go into it.
struct Rep {
    rig: Rig,
    ws: String,
}

impl Rep {
    fn new() -> Self {
        let mut rig = Rig::new();
        let ws = rig.workspace().id;
        Self { rig, ws }
    }

    fn root(&self) -> String {
        self.rig.main.to_string_lossy().into_owned()
    }

    /// A prompt, so that the session has an episode.
    fn prompt(&mut self, session: &str, at: i64) {
        let main = self.rig.main.clone();
        post(
            &mut self.rig.journal,
            at,
            &main,
            session,
            "UserPromptSubmit",
            json!({"prompt": "Cut a release"}),
        );
    }

    /// A commit made at `at`, as it is told some 3 s later.
    fn commit(&mut self, sha: &str, at: i64) {
        let root = self.root();
        self.rig
            .journal
            .record_git(&root, sha, "Release 1.2.3", "HEAD -> main", &[], at)
            .unwrap();
    }

    /// A `Bash` command that ended at `at`, after `duration` ms when it is known.
    fn command(&mut self, session: &str, at: i64, duration: Option<i64>, command: &str) {
        let main = self.rig.main.clone();
        let mut extra = json!({"tool_name":"Bash","tool_input":{"command":command},
                               "tool_response":{"stdout":"","stderr":"","interrupted":false}});
        if let Some(duration) = duration {
            extra["duration_ms"] = json!(duration);
        }
        post(
            &mut self.rig.journal,
            at,
            &main,
            session,
            "PostToolUse",
            extra,
        );
    }

    /// A driven session with one prompt: its stream reports each command when it starts and again
    /// when it ends.
    fn driven(&mut self, agent: &str, at: i64) -> i64 {
        let cwd = self.rig.main.clone();
        let id = self
            .rig
            .journal
            .driven_create(&DrivenSession {
                cwd: &cwd,
                actor: "claude-code",
                agent_session: Some(agent),
                title: String::new(),
                model: None,
                process: Value::Null,
                run: None,
                at,
            })
            .unwrap();
        let text = "Cut a release".to_owned();
        self.facts(id, at + 10, Fact::Prompt { id: None, text });
        id
    }

    fn facts(&mut self, session: i64, at: i64, fact: Fact) {
        self.rig.journal.driven_facts(session, at, &[fact]).unwrap();
    }

    fn starts(&mut self, session: i64, at: i64, call: &str, command: &str) {
        let fact = Fact::Command {
            call: call.to_owned(),
            command: command.to_owned(),
            shell: None,
            subagent: None,
        };
        self.facts(session, at, fact);
    }

    fn ends(&mut self, session: i64, at: i64, call: &str) {
        let fact = Fact::CommandEnd {
            call: call.to_owned(),
            exit: Some(0),
            failed: false,
            output: String::new(),
            duration: None,
            declined: false,
        };
        self.facts(session, at, fact);
    }

    /// The host asks the person about the call, and the person has not answered yet.
    fn asks(&self, session: i64, at: i64, call: &str) {
        let title =
            lemonade_host::coded::Coded::new("approval.title.run", json!({}), "Run a command");
        record::insert(
            self.rig.journal.db_for_tests(),
            &record::new_id(),
            &record::New {
                workspace: &self.ws,
                session,
                episode: None,
                tool: "claude-code",
                kind: "command",
                tool_name: "Bash",
                call: Some(call),
                link: &Value::Null,
                title: &title,
                detail: &json!({}),
                at,
            },
        )
        .unwrap();
    }

    /// Runs what is due, as the host does after the spool files present were ingested.
    fn settle(&mut self) {
        self.rig.journal.scan_pending_now(T0 + 1_000_000_000);
    }

    fn events(&self) -> Vec<JournalEvent> {
        self.rig
            .journal
            .since(&self.ws, 0, 1000, T0 + 2_000_000_000)
            .unwrap()
            .events
    }

    fn commit_event(&self, sha: &str) -> JournalEvent {
        self.events()
            .into_iter()
            .find(|e| e.kind == "commit" && e.detail["sha"] == sha)
            .unwrap()
    }

    fn session_id(&self, agent: &str) -> i64 {
        self.rig
            .journal
            .since(&self.ws, 0, 1000, T0 + 2_000_000_000)
            .unwrap()
            .sessions
            .into_iter()
            .find(|s| s.agent_session.as_deref() == Some(agent))
            .unwrap()
            .id
    }

    fn session_seq(&self, id: i64) -> i64 {
        self.rig
            .journal
            .since(&self.ws, 0, 1000, T0 + 2_000_000_000)
            .unwrap()
            .sessions
            .into_iter()
            .find(|s| s.id == id)
            .unwrap()
            .seq
    }
}

const SHA: &str = "abc1234def5678abc1234def5678abc1234def56";
const SHA2: &str = "1111111222222233333334444444555555566666";

// GR1
#[test]
fn a_git_commit_inside_an_agent_commands_window_moves_to_its_session_and_episode() {
    let mut r = Rep::new();
    r.prompt(A, T0);
    // The commit was made 100 s after the session started, by a command nobody has reported yet.
    r.commit(SHA, T0 + 100_000);
    let before = r.commit_event(SHA);
    let git_session = before.session;
    assert_eq!(before.actor, "git");
    assert!(before.detail.get("relinked").is_none());
    let git_seq = r.session_seq(git_session);
    r.command(A, T0 + 400_000, Some(300_000), "npm version patch");
    r.settle();

    let a = r.session_id(A);
    let after = r.commit_event(SHA);
    assert_eq!(after.id, before.id, "the event keeps its ID");
    assert!(after.seq > before.seq, "and gets a new seq");
    assert_eq!(after.session, a);
    assert_eq!(after.actor, "claude-code");
    assert_eq!(after.detail["relinked"], true);
    assert!(after.detail.get("candidates").is_none());
    assert_eq!(after.detail["sha"], SHA);
    // The command does not say that it commits, so the event says no more than that it ran then.
    assert_eq!(before.summary, "Committed abc1234: Release 1.2.3");
    assert_eq!(after.detail["during"], "npm version patch");
    assert_eq!(
        after.summary,
        "Commit abc1234 while npm version patch ran: Release 1.2.3"
    );
    // The episode of the command (the instruction of the session).
    let command = r
        .events()
        .into_iter()
        .find(|e| e.kind == "command")
        .unwrap();
    let view = r
        .rig
        .journal
        .session(&r.ws, a, None, None, T0 + 2_000_000_000)
        .unwrap();
    let episode_of = |id: i64| view.events.iter().find(|e| e.id == id).unwrap().episode;
    assert!(episode_of(after.id).is_some());
    assert_eq!(episode_of(after.id), episode_of(command.id));
    // Both sessions are stored again.
    assert!(r.session_seq(git_session) > git_seq);
    assert!(r.session_seq(a) > git_seq);
    // And the commit is not moved again by the next command.
    r.command(A, T0 + 401_000, Some(500_000), "echo again");
    r.settle();
    assert_eq!(r.commit_event(SHA).seq, after.seq);
}

// GR2
#[test]
fn two_overlapping_agent_commands_leave_the_commit_with_its_candidates() {
    let mut r = Rep::new();
    r.prompt(A, T0);
    r.prompt(B, T0 + 1);
    r.commit(SHA, T0 + 100_000);
    r.command(A, T0 + 400_000, Some(300_000), "npm version patch");
    r.command(B, T0 + 410_000, Some(320_000), "./release.sh");
    r.settle();
    let a = r.session_id(A);
    let b = r.session_id(B);
    let commit = r.commit_event(SHA);
    assert_eq!(commit.actor, "git");
    assert_ne!(commit.session, a);
    assert_ne!(commit.session, b);
    let mut expected = vec![a, b];
    expected.sort_unstable();
    assert_eq!(commit.detail["candidates"], json!(expected));
    assert!(commit.detail.get("relinked").is_none());
    // Blame keeps the git actor for it, and a settled commit stays as it is.
    let seq = commit.seq;
    r.settle();
    assert_eq!(r.commit_event(SHA).seq, seq);
}

// GR3
#[test]
fn a_commit_already_in_an_agent_session_is_never_moved() {
    let mut r = Rep::new();
    r.prompt(A, T0);
    r.prompt(B, T0 + 1);
    // The agent ran `git commit` as a command of its own, so the commit joined its session.
    r.command(A, T0 + 50_000, Some(1000), "git commit -m 'Release 1.2.3'");
    r.commit(SHA, T0 + 49_000);
    let a = r.session_id(A);
    let first = r.commit_event(SHA);
    assert_eq!(first.session, a);
    assert_eq!(first.actor, "claude-code");
    // A second agent's long command that covers the commit's time.
    r.command(B, T0 + 400_000, Some(380_000), "npm version patch");
    r.settle();
    let after = r.commit_event(SHA);
    assert_eq!(after.session, a);
    assert_eq!(after.seq, first.seq);
    assert!(after.detail.get("relinked").is_none());
    assert!(after.detail.get("candidates").is_none());
}

// GR4
#[test]
fn without_a_duration_the_window_starts_at_the_previous_event_at_most_30_minutes_back() {
    const MIN: i64 = 60_000;
    let moved =
        |r: &Rep, sha: &str| r.commit_event(sha).detail.get("relinked") == Some(&Value::Bool(true));
    // The previous event is a prompt 10 minutes before the command.
    let mut r = Rep::new();
    r.prompt(A, T0);
    let end = T0 + 10 * MIN;
    // Exact boundaries: the previous event at T0, the command's event at `end`, and the second git
    // rounds a time to on both sides.
    r.commit("aaaaaaa1", T0 - 1001);
    r.commit("aaaaaaa2", T0 - 1000);
    r.commit("aaaaaaa3", end + 1000);
    r.commit("aaaaaaa4", end + 1001);
    r.command(A, end, None, "make release");
    r.settle();
    assert!(!moved(&r, "aaaaaaa1"), "1 ms before the window");
    assert!(moved(&r, "aaaaaaa2"), "a second before the previous event");
    assert!(moved(&r, "aaaaaaa3"), "a second after the command's event");
    assert!(!moved(&r, "aaaaaaa4"), "1 ms after");
    // It was not made before its command.
    assert_eq!(r.commit_event("aaaaaaa2").at, T0);

    // The previous event is 45 minutes back: the window is capped at 30 minutes.
    let mut r = Rep::new();
    r.prompt(A, T0);
    let end = T0 + 45 * MIN;
    r.commit("bbbbbbb1", end - 30 * MIN - 1001);
    r.commit("bbbbbbb2", end - 30 * MIN - 1000);
    r.command(A, end, None, "make release");
    r.settle();
    assert!(!moved(&r, "bbbbbbb1"), "31 minutes back");
    assert!(moved(&r, "bbbbbbb2"), "exactly 30 minutes back");

    // A duration of 0 is a duration: the window is the command's own moment.
    let mut r = Rep::new();
    r.prompt(A, T0);
    r.commit(SHA2, T0 + 60 * MIN - 1001);
    r.command(A, T0 + 60 * MIN, Some(0), "true");
    r.settle();
    assert!(!moved(&r, SHA2));
}

// GR7
#[test]
fn a_commit_late_in_a_long_command_joins_its_session_while_it_runs() {
    let mut r = Rep::new();
    let a = r.driven(A, T0);
    // The stream reports the script at its start; it commits after 125 s and goes on for 10 s.
    r.starts(a, T0 + 1_000, "c1", "./release.sh");
    r.settle();
    r.commit(SHA, T0 + 126_000);
    let commit = r.commit_event(SHA);
    assert_eq!(
        (commit.session, commit.actor.as_str()),
        (a, "claude-code"),
        "{commit:?}"
    );
    assert!(commit.detail.get("relinked").is_none(), "{commit:?}");
    r.ends(a, T0 + 136_000, "c1");
    // The commit after it was made by nobody LEMON watches.
    r.commit(SHA2, T0 + 137_001);
    r.settle();
    assert_eq!(r.commit_event(SHA).seq, commit.seq);
    assert_eq!(r.commit_event(SHA2).actor, "git");
}

// GR8
#[test]
fn a_git_commit_takes_its_commit_at_once_however_long_it_runs() {
    let mut r = Rep::new();
    let a = r.driven(A, T0);
    let b = r.driven(B, T0 + 1);
    r.starts(
        a,
        T0 + 1_000,
        "c1",
        "npm run e2e && git commit -qam Release",
    );
    r.commit(SHA, T0 + 400_000);
    let commit = r.commit_event(SHA);
    assert_eq!((commit.session, commit.actor.as_str()), (a, "claude-code"));
    assert!(commit.detail.get("relinked").is_none(), "{commit:?}");
    // Another session's short one made the next commit, though the long one still runs.
    r.starts(b, T0 + 500_000, "c2", "git commit -qm Notes");
    r.ends(b, T0 + 500_200, "c2");
    r.commit(SHA2, T0 + 500_100);
    assert_eq!(r.commit_event(SHA2).session, b);
}

// GR9
#[test]
fn a_commit_that_joins_a_session_after_its_last_message_gives_it_a_new_seq() {
    let mut r = Rep::new();
    let a = r.driven(A, T0);
    r.starts(a, T0 + 1_000, "c1", "npm test && git commit -qam Release");
    r.ends(a, T0 + 3_000, "c1");
    r.settle();
    let read = r
        .rig
        .journal
        .since(&r.ws, 0, 1000, T0 + 4_000)
        .unwrap()
        .last;
    r.commit(SHA, T0 + 2_000);
    // A window reads a session again when this list holds it with a newer `seq`.
    let news = r.rig.journal.since(&r.ws, read, 1000, T0 + 7_000).unwrap();
    assert!(news.events.iter().any(|e| e.kind == "commit"));
    assert!(
        news.sessions.iter().any(|s| s.id == a && s.seq > read),
        "the session of the commit is among the news"
    );
    let episode = r.commit_event(SHA).episode;
    assert!(news.episodes.iter().any(|e| Some(e.id) == episode));
}

// GR10
#[test]
fn commands_of_one_session_that_ran_at_once_are_no_two_candidates() {
    let mut r = Rep::new();
    r.prompt(A, T0);
    r.commit(SHA, T0 + 60_000);
    // Hooks report both at their end only.
    r.command(A, T0 + 70_000, Some(69_000), "./release.sh");
    r.command(A, T0 + 80_000, Some(78_900), "npm run watch");
    r.settle();
    let a = r.session_id(A);
    let commit = r.commit_event(SHA);
    assert_eq!((commit.session, commit.actor.as_str()), (a, "claude-code"));
    assert_eq!(commit.detail["relinked"], true);
}

// GR11
#[test]
fn a_git_commit_that_waits_for_the_person_takes_no_commit_of_theirs() {
    let mut r = Rep::new();
    let a = r.driven(A, T0);
    r.starts(a, T0 + 1_000, "c1", "git commit -qam Release");
    r.asks(a, T0 + 1_100, "c1");
    // The person commits in a terminal instead of answering.
    r.commit(SHA, T0 + 30_000);
    r.settle();
    assert_eq!(r.commit_event(SHA).actor, "git");
}

// GR12
#[test]
fn a_commit_made_before_a_command_began_is_no_commit_of_it() {
    let mut r = Rep::new();
    let a = r.driven(A, T0);
    r.starts(a, T0 + 1_000, "c1", "git commit -qam Release && npm test");
    // Made an hour ago, told now.
    r.commit(SHA, T0 - 3_600_000);
    r.settle();
    r.ends(a, T0 + 30_000, "c1");
    r.settle();
    let commit = r.commit_event(SHA);
    assert_eq!(
        (commit.actor.as_str(), commit.at),
        ("git", T0 - 3_600_000),
        "{commit:?}"
    );
}

// GR13
#[test]
fn a_script_that_is_over_before_its_commit_is_told_takes_it() {
    let mut r = Rep::new();
    let a = r.driven(A, T0);
    r.starts(a, T0 + 10_400, "c1", "npm version patch");
    r.ends(a, T0 + 11_300, "c1");
    // The look after its end comes before the commit, which waits until HEAD has rested.
    r.settle();
    // git cuts the time of a commit down to the second.
    r.commit(SHA, T0 + 10_000);
    let commit = r.commit_event(SHA);
    assert_eq!((commit.session, commit.actor.as_str()), (a, "claude-code"));
    assert_eq!(
        commit.at,
        T0 + 10_400,
        "not before the command that made it"
    );
    assert!(commit.detail.get("relinked").is_none());
}

// GR14
#[test]
fn a_commit_the_person_typed_while_an_agent_works_stays_theirs() {
    let mut r = Rep::new();
    let a = r.driven(A, T0);
    r.starts(a, T0 + 1_000, "c1", "npm run e2e");
    // Words the person gave an agent are no command of theirs.
    let root = r.root();
    let Rep { rig, ws } = r;
    let Rig { dir, main, journal } = rig;
    let host = tempfile::tempdir().unwrap();
    let shared = Shared::with_journal(host.path(), journal);
    let record = |source: &str, payload: Value, now: i64| {
        let params = json!({"source": source, "payload": payload});
        call_method(&shared, "journal.record", &params, now).unwrap()
    };
    let typed = |command: &str, start: i64, end: i64| {
        let payload = json!({
            "root": root, "cwd": root, "command": command, "confidence": "high",
            "exitCode": 0, "startedAt": start, "endedAt": end, "terminal": "zsh",
        });
        record("terminal", payload, end + 50);
    };
    let told = |sha: &str, at: i64| {
        let payload = json!({"root": root, "sha": sha, "subject": "Notes", "refs": "HEAD -> main",
                             "files": [], "at": at});
        record("git", payload, at + 4_000);
        let events = shared
            .with(|j| j.since(&ws, 0, 1000, T0 + 2_000_000_000))
            .unwrap()
            .events;
        let commit = events
            .into_iter()
            .find(|e| e.kind == "commit" && e.detail["sha"] == sha)
            .unwrap();
        (commit.session, commit.actor)
    };
    typed(
        "git add -A && git commit -m Notes",
        T0 + 60_400,
        T0 + 60_700,
    );
    assert_eq!(told(SHA, T0 + 60_000).1, "git");
    typed("claude -p 'git commit this'", T0 + 90_000, T0 + 120_000);
    assert_eq!(told(SHA2, T0 + 100_000), (a, "claude-code".to_owned()));
    // However the person writes it, and whatever of git makes the commit.
    let ways = [
        "git -C . commit -qm Notes",
        "GIT_AUTHOR_NAME=Kim git commit -m Notes",
        "git -c core.editor=true rebase main",
        "git pull --no-rebase",
    ];
    for (n, command) in ways.into_iter().enumerate() {
        let at = T0 + 200_000 + 60_000 * n as i64;
        typed(command, at - 400, at + 700);
        let sha = format!("{n}{}", &SHA[1..]);
        assert_eq!(told(&sha, at).1, "git", "{command}");
    }
    // The agent commits 2.4 s after them.
    typed("git commit -m Notes", T0 + 600_400, T0 + 600_600);
    let commits = Fact::Command {
        call: "c2".to_owned(),
        command: "git commit -m Release".to_owned(),
        subagent: None,
        shell: None,
    };
    shared
        .with(|j| j.driven_facts(a, T0 + 602_800, &[commits]))
        .unwrap();
    let sha = format!("e{}", &SHA[1..]);
    assert_eq!(told(&sha, T0 + 600_000).1, "git");
    drop((dir, main));
}

// GR19
#[test]
fn of_two_commits_close_together_each_goes_to_the_agent_that_made_it() {
    for claude_first in [true, false] {
        let mut r = Rep::new();
        let (a, b) = (r.driven(A, T0), r.driven(B, T0));
        let (first, second) = if claude_first { (a, b) } else { (b, a) };
        // Both ran within the 3 s that a report can be late, and both are known when the commits are
        // told. git keeps their times in whole seconds.
        for (session, start) in [(first, T0 + 100_300), (second, T0 + 102_700)] {
            r.starts(session, start, "c1", "git commit -m Notes");
            r.ends(session, start + 200, "c1");
        }
        r.commit(SHA, T0 + 100_000);
        r.commit(SHA2, T0 + 102_000);
        assert_eq!(r.commit_event(SHA).session, first);
        assert_eq!(r.commit_event(SHA2).session, second);
    }
}

// GR19
#[test]
fn a_commit_whose_command_is_reported_late_takes_the_nearest_one() {
    let mut r = Rep::new();
    let (a, b) = (r.driven(A, T0), r.driven(B, T0));
    r.starts(a, T0 + 102_900, "c1", "git commit -m Notes");
    r.ends(a, T0 + 103_000, "c1");
    r.commit(SHA, T0 + 100_000);
    assert_eq!(r.commit_event(SHA).session, a);
    // Neither ran then: the one that was over a second before the commit, not the later one.
    r.starts(a, T0 + 198_500, "c2", "git commit -m Notes");
    r.ends(a, T0 + 199_000, "c2");
    r.starts(b, T0 + 202_900, "c1", "git commit -m Notes");
    r.ends(b, T0 + 203_000, "c1");
    r.commit(SHA2, T0 + 200_000);
    assert_eq!(r.commit_event(SHA2).session, a);
}

// GR17
#[test]
fn a_command_that_only_speaks_of_a_commit_takes_none_from_another_agent() {
    let mut r = Rep::new();
    r.prompt(A, T0);
    r.prompt(B, T0 + 1);
    r.commit(SHA, T0 + 100_000);
    r.command(A, T0 + 400_000, Some(300_000), "./release.sh");
    let search = "rg -n 'git commit' docs && npm test";
    r.command(B, T0 + 410_000, Some(320_000), search);
    r.settle();
    let commit = r.commit_event(SHA);
    assert_eq!(commit.actor, "git", "{commit:?}");
    let mut both = vec![r.session_id(A), r.session_id(B)];
    both.sort_unstable();
    assert_eq!(commit.detail["candidates"], json!(both));
}

// GR18
#[test]
fn a_commit_is_a_fact_of_a_command_that_makes_commits_alone() {
    let mut r = Rep::new();
    let a = r.driven(A, T0);
    // The person commits where no terminal of VS Code tells, while the agent's tests run.
    r.starts(a, T0 + 1_000, "c1", "cd app && CI=1 npm test");
    r.commit(SHA, T0 + 30_000);
    r.ends(a, T0 + 60_000, "c1");
    // The agent's own, told at the end of its command only: it waits in the day's `git` session.
    r.commit(SHA2, T0 + 101_000);
    r.command(
        A,
        T0 + 200_000,
        Some(100_000),
        "git commit -qam Notes && npm test",
    );
    r.settle();
    let (meanwhile, own) = (r.commit_event(SHA), r.commit_event(SHA2));
    assert_eq!((meanwhile.session, own.session), (a, a));
    assert_eq!(meanwhile.detail["during"], "npm test");
    assert_eq!(
        meanwhile.summary,
        "Commit abc1234 while npm test ran: Release 1.2.3"
    );
    assert_eq!(own.detail["relinked"], true);
    assert!(own.detail.get("during").is_none(), "{own:?}");
    assert_eq!(own.summary, "Committed 1111111: Release 1.2.3");
    let view = r
        .rig
        .journal
        .session(&r.ws, a, None, None, T0 + 2_000_000_000)
        .unwrap();
    let said: Vec<(&str, &str)> = view
        .steps
        .iter()
        .filter(|step| step["text"].as_str().unwrap().contains("Release 1.2.3"))
        .map(|step| {
            let word = |key: &str| step[key].as_str().unwrap();
            (word("text"), word("provenance"))
        })
        .collect();
    assert_eq!(
        said,
        [
            ("Commit made while npm test ran: Release 1.2.3", "inference"),
            ("Committed Release 1.2.3", "fact"),
        ]
    );
}

// GR15
#[test]
fn a_commit_of_a_second_worktree_belongs_to_a_command_there() {
    let mut r = Rep::new();
    let wt = r.rig.worktree();
    // The day's `git` session begins with a commit of the main checkout.
    r.commit(SHA, T0);
    r.prompt(B, T0 + 1_000);
    let prompt = json!({"prompt": "Cut a release"});
    post(
        &mut r.rig.journal,
        T0 + 1_000,
        &wt,
        A,
        "UserPromptSubmit",
        prompt,
    );
    let root = wt.to_string_lossy().into_owned();
    r.rig
        .journal
        .record_git(&root, SHA2, "Release", "HEAD -> feature", &[], T0 + 100_000)
        .unwrap();
    // A command of the main checkout at the same time has no part in it.
    r.command(B, T0 + 200_000, Some(190_000), "npm run e2e");
    r.settle();
    let commit = r.commit_event(SHA2);
    assert_eq!(commit.actor, "git", "{commit:?}");
    assert!(commit.detail.get("candidates").is_none(), "{commit:?}");
    let script = json!({"tool_name": "Bash", "tool_input": {"command": "npm version patch"},
                        "tool_response": {"stdout": "", "stderr": "", "interrupted": false},
                        "duration_ms": 300_000});
    post(
        &mut r.rig.journal,
        T0 + 400_000,
        &wt,
        A,
        "PostToolUse",
        script,
    );
    r.settle();
    let commit = r.commit_event(SHA2);
    assert_eq!(commit.session, r.session_id(A), "{commit:?}");
    assert_eq!(commit.detail["relinked"], true);
}
