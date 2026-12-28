//! Tests of the Codex hook trust check (docs/extension.md section 19.4): DF10, and the same rule
//! for sessions whose events came through the daemon or the rollout reader (section 11.6): only a
//! Codex hook document gives a session its hook channel. And `journal.status.hooks`, by which the
//! extension knows that the hooks of an agent run (sections 4.6 and 19.4).
use crate::support::*;
use lemonade_host::{
    journal::{Journal, Shared, SpoolDoc, ingest_spool},
    session::{DrivenSession, Fact},
    transcript::{self, Env, Options, Transcripts},
};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    time::{Duration, UNIX_EPOCH},
};

const THREAD: &str = "thr-rollout-1";
/// Codex was connected before any of the sessions began.
const CONNECTED: Option<i64> = Some(T0 - 24 * 3_600_000);
/// The recorded Codex 0.177.4 rollout and its thread (section 11.6).
const ROLLOUT: &str = include_str!("fixtures/codex-0.177.4-rollout.jsonl");
const ROLLOUT_THREAD: &str = "01a28553-3c3f-7b30-a599-52ef3a1b38fb";

/// A Codex session that LEMON saw through its rollout (`origin`) or the daemon (`control`), with
/// the person's first prompt at its start.
fn plant(j: &Journal, ws: &str, origin: &str, control: &str, thread: &str, at: i64) -> i64 {
    let db = j.db_for_tests();
    db.execute(
        "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title, title_set,
           tree, state, started, updated, prompts, edits, commands, failures, checks, last_edit,
           origin, control, day, seq)
         VALUES (?1, 'codex', 'codex', ?2, 1, 'Rollout', 0, '', 'running', ?3, ?3, 0, 0, 0, 0,
           '[]', 0, ?4, ?5, 0, 1)",
        rusqlite::params![ws, thread, at, origin, control],
    )
    .unwrap();
    let id = db.last_insert_rowid();
    db.execute(
        "INSERT INTO session_channels(session, channel, first_seq) VALUES (?1, ?2, 1)",
        rusqlite::params![
            id,
            if origin == "transcript" {
                "transcript"
            } else {
                "attach"
            }
        ],
    )
    .unwrap();
    db.execute(
        "UPDATE meta SET value=value+1 WHERE key='seq'",
        rusqlite::params![],
    )
    .unwrap();
    db.execute(
        "INSERT INTO events(seq, workspace, session, at, actor, kind, summary, files, detail)
         VALUES ((SELECT value FROM meta WHERE key='seq'), ?1, ?2, ?3, 'codex', 'prompt',
           'Prompt: Go on', '[]', '{\"kind\":\"prompt\",\"text\":\"Go on\",\"via\":\"transcript\"}')",
        rusqlite::params![ws, id, at],
    )
    .unwrap();
    id
}

fn flag(j: &Journal, ws: &str, id: i64) -> bool {
    j.since(ws, 0, 1000, T0 + 1_000_000_000)
        .unwrap()
        .sessions
        .into_iter()
        .find(|s| s.id == id)
        .unwrap()
        .hooks_missing
}

// DF10
#[test]
fn a_codex_rollout_session_without_a_hook_event_for_60_seconds_is_flagged_until_a_hook_event() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let main = rig.main.clone();
    let id = plant(&rig.journal, &ws, "transcript", "observed", THREAD, T0);

    // Not yet: 59.999 s.
    assert_eq!(
        rig.journal
            .check_hooks_missing(T0 + 59_999, CONNECTED)
            .unwrap(),
        0
    );
    assert!(!flag(&rig.journal, &ws, id));
    // At 60 s the flag is set, once.
    assert_eq!(
        rig.journal
            .check_hooks_missing(T0 + 60_000, CONNECTED)
            .unwrap(),
        1
    );
    assert!(flag(&rig.journal, &ws, id));
    assert_eq!(
        rig.journal
            .check_hooks_missing(T0 + 90_000, CONNECTED)
            .unwrap(),
        0
    );
    let flagged_at = rig
        .journal
        .since(&ws, 0, 1000, T0 + 1_000_000)
        .unwrap()
        .sessions
        .into_iter()
        .find(|s| s.id == id)
        .unwrap()
        .seq;

    // A hook event of the same Codex session clears it.
    let mut d = doc(
        "post",
        T0 + 100_000,
        &main,
        hook(
            THREAD,
            "UserPromptSubmit",
            &main,
            json!({"prompt": "Fix the table"}),
        ),
        vec![],
    );
    d.source = "codex".to_owned();
    assert_eq!(rig.journal.ingest_document(&d, None).unwrap(), 1);
    assert!(!flag(&rig.journal, &ws, id));
    let sessions = rig
        .journal
        .since(&ws, 0, 1000, T0 + 1_000_000)
        .unwrap()
        .sessions;
    assert_eq!(
        sessions.len(),
        1,
        "the hook joined the session of the rollout"
    );
    assert!(sessions[0].seq > flagged_at, "the change is a new seq");
    // And it stays clear: a session with a hook channel is never flagged again.
    assert_eq!(
        rig.journal
            .check_hooks_missing(T0 + 10 * 60_000, CONNECTED)
            .unwrap(),
        0
    );
    assert!(!flag(&rig.journal, &ws, id));
}

#[test]
fn driven_sessions_and_sessions_with_hooks_are_never_flagged() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let main = rig.main.clone();
    // Driven sessions do not depend on hooks.
    let driven = plant(&rig.journal, &ws, "driven", "driven", "thr-driven", T0);
    // A session the hooks reported from its start.
    let mut d = doc(
        "post",
        T0,
        &main,
        hook(
            "thr-hooks",
            "UserPromptSubmit",
            &main,
            json!({"prompt": "Hello"}),
        ),
        vec![],
    );
    d.source = "codex".to_owned();
    rig.journal.ingest_document(&d, None).unwrap();
    // A rollout session that is over.
    let old = plant(
        &rig.journal,
        &ws,
        "transcript",
        "observed",
        "thr-old",
        T0 - 24 * 3_600_000,
    );
    assert_eq!(
        rig.journal
            .check_hooks_missing(T0 + 5 * 60_000, CONNECTED)
            .unwrap(),
        0
    );
    for id in [driven, old] {
        assert!(!flag(&rig.journal, &ws, id));
    }
    let sessions = rig
        .journal
        .since(&ws, 0, 1000, T0 + 1_000_000)
        .unwrap()
        .sessions;
    assert!(sessions.iter().all(|s| !s.hooks_missing));
    // A session seen through the daemon is flagged like one seen through its rollout.
    let attached = plant(
        &rig.journal,
        &ws,
        "ingest",
        "attached",
        "thr-daemon",
        T0 + 5 * 60_000,
    );
    assert_eq!(
        rig.journal
            .check_hooks_missing(T0 + 6 * 60_000 + 1, CONNECTED)
            .unwrap(),
        1
    );
    assert!(flag(&rig.journal, &ws, attached));
}

/// A Codex session as the daemon attach creates one for a thread that no channel reported yet
/// (`attach.rs`, section 11.6): origin `transcript`, no process of LEMON's, the channel `daemon`
/// and `control` as given (`attached`, or `observed` once the daemon is gone).
fn seen(j: &mut Journal, cwd: &Path, thread: &str, control: &str, at: i64) -> i64 {
    let id = j
        .driven_create(&DrivenSession {
            cwd,
            actor: "codex",
            agent_session: Some(thread),
            title: String::new(),
            model: None,
            process: Value::Null,
            run: None,
            at,
        })
        .unwrap();
    let db = j.db_for_tests();
    db.execute(
        "UPDATE sessions SET origin='transcript', process=NULL, control=?2 WHERE id=?1",
        rusqlite::params![id, control],
    )
    .unwrap();
    db.execute(
        "DELETE FROM session_channels WHERE session=?1 AND channel='driven'",
        [id],
    )
    .unwrap();
    db.execute(
        "INSERT OR IGNORE INTO session_channels(session, channel, first_seq)
         VALUES (?1, 'daemon', (SELECT value FROM meta WHERE key='seq'))",
        [id],
    )
    .unwrap();
    id
}

/// `hooksMissing` and `seq` of a session, as `journal.session` gives them.
fn state(j: &Journal, ws: &str, id: i64) -> (bool, i64) {
    let s = j.session(ws, id, None, Some(1), T0).unwrap().session;
    (s.hooks_missing, s.seq)
}

fn channels(j: &Journal, id: i64) -> Vec<String> {
    let db = j.db_for_tests();
    let mut stmt = db
        .prepare("SELECT channel FROM session_channels WHERE session=?1 ORDER BY channel")
        .unwrap();
    stmt.query_map([id], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn events_of(j: &Journal, id: i64, kind: &str) -> i64 {
    j.db_for_tests()
        .query_row(
            "SELECT COUNT(*) FROM events WHERE session=?1 AND kind=?2",
            rusqlite::params![id, kind],
            |r| r.get(0),
        )
        .unwrap()
}

/// A `UserPromptSubmit` of Codex for `thread`: what its hook spool document holds.
fn codex_prompt(cwd: &Path, thread: &str, at: i64, prompt: &str) -> SpoolDoc {
    let mut d = doc(
        "post",
        at,
        cwd,
        hook(thread, "UserPromptSubmit", cwd, json!({"prompt": prompt})),
        vec![],
    );
    d.source = "codex".to_owned();
    d
}

// The daemon stream of a terminal Codex whose hooks are not trusted: no hook spool file ever
// arrives, only what the attached daemon reports (a command and a `fileChange` edit).
#[test]
fn an_attached_codex_session_with_daemon_events_and_no_hook_event_is_flagged_after_60_seconds() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let main = rig.main.clone();
    let j = &mut rig.journal;
    let id = seen(j, &main, "thr-daemon-1", "attached", T0);
    let target = main.join("src").join("table.js");
    let facts = [
        Fact::Prompt {
            id: None,
            text: "Fix the table".to_owned(),
        },
        Fact::Command {
            call: "call-1".to_owned(),
            command: "npm test".to_owned(),
            shell: None,
            subagent: None,
        },
        Fact::CommandEnd {
            call: "call-1".to_owned(),
            exit: Some(1),
            failed: true,
            output: "1 failing".to_owned(),
            duration: Some(900),
            declined: false,
        },
        Fact::Edit {
            call: "call-2".to_owned(),
            name: "fileChange".to_owned(),
            path: target.to_string_lossy().into_owned(),
            file: Some(file(&target, Some("export const rows = [];\n"))),
            subagent: None,
        },
    ];
    j.driven_facts(id, T0 + 2_000, &facts).unwrap();
    assert_eq!(events_of(j, id, "command"), 1);
    assert_eq!(events_of(j, id, "edit"), 1);
    assert_eq!(
        channels(j, id),
        ["daemon"],
        "events of the daemon are not hook events"
    );

    // Not before 60 s after the prompt, then once, with a new seq.
    assert_eq!(j.check_hooks_missing(T0 + 61_999, CONNECTED).unwrap(), 0);
    let (missing, before) = state(j, &ws, id);
    assert!(!missing);
    assert_eq!(j.check_hooks_missing(T0 + 62_000, CONNECTED).unwrap(), 1);
    let (missing, flagged_at) = state(j, &ws, id);
    assert!(
        missing,
        "the attached session without a hook event is flagged"
    );
    assert!(flagged_at > before, "setting the flag is a new seq");

    // More of the daemon's stream does not clear it: only a hook event does.
    j.driven_facts(
        id,
        T0 + 70_000,
        &[Fact::Message {
            id: Some("msg-1".to_owned()),
            text: "The table is fixed.".to_owned(),
            phase: None,
            subagent: None,
        }],
    )
    .unwrap();
    assert!(state(j, &ws, id).0, "a daemon event is not a hook event");
    assert_eq!(channels(j, id), ["daemon"]);

    // A Codex hook event of the session clears it, with a new seq, and it stays clear.
    let stored = j
        .ingest_document(
            &codex_prompt(&main, "thr-daemon-1", T0 + 100_000, "Add a header row"),
            None,
        )
        .unwrap();
    assert_eq!(stored, 1);
    let (missing, cleared_at) = state(j, &ws, id);
    assert!(!missing, "a hook event clears the flag");
    assert!(cleared_at > flagged_at, "clearing the flag is a new seq");
    assert_eq!(channels(j, id), ["daemon", "hook"]);
    assert_eq!(
        j.check_hooks_missing(T0 + 10 * 60_000, CONNECTED).unwrap(),
        0
    );
    assert!(!state(j, &ws, id).0);
}

// The rollout reader of a Codex session that the daemon no longer reports: its events come only
// from the rollout file, through the transcript module (section 11.6).
#[test]
fn a_codex_session_fed_only_through_its_rollout_is_flagged_after_60_seconds_until_a_hook_event() {
    let dir = tempfile::Builder::new()
        .prefix("lemon-trust-")
        .tempdir()
        .unwrap();
    let base = canon(dir.path());
    let root = base.join("root");
    let home = base.join("home");
    let repo = base.join("repo");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    let env = Env {
        codex_home: home.join(".codex"),
        claude_dir: home.join(".claude"),
        home,
    };
    // The recorded rollout, its folder rewritten to the checkout, where Codex keeps it.
    let quoted = serde_json::to_string(&repo.to_string_lossy()).unwrap();
    let text = ROLLOUT.replace("/work/repo", &quoted[1..quoted.len() - 1]);
    let day = env.codex_home.join("sessions/2026/12/17");
    fs::create_dir_all(&day).unwrap();
    fs::write(
        day.join(format!(
            "rollout-2026-12-17T18-45-55-{ROLLOUT_THREAD}.jsonl"
        )),
        text,
    )
    .unwrap();

    let shared = Shared::open(&root);
    // The reader follows sessions seen recently, by the host clock.
    let start = transcript::now_ms();
    let (ws, id) = shared
        .with(|j| {
            let ws = j.open_workspace(repo.to_str().unwrap())?.id;
            let id = seen(j, &repo, ROLLOUT_THREAD, "observed", start);
            Ok((ws, id))
        })
        .unwrap();
    let reader = Transcripts::with_env(
        &root,
        Options {
            probe_billing: false,
            attach: false,
        },
        env,
    );
    reader.pass(&shared, true);
    reader.pass(&shared, true);

    shared
        .with(|j| {
            assert!(
                events_of(j, id, "prompt") > 0 && events_of(j, id, "command") > 0,
                "the rollout's prompts and commands are stored"
            );
            assert!(
                !channels(j, id).iter().any(|c| c == "hook"),
                "events of the rollout are not hook events: {:?}",
                channels(j, id)
            );
            // The rollout is judged by its own times, although LEMON reads it days later.
            let asked: i64 = j
                .db_for_tests()
                .query_row(
                    "SELECT MIN(at) FROM events WHERE session=?1 AND kind='prompt'",
                    [id],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(asked < start - 60_000);
            assert_eq!(
                j.check_hooks_missing(asked + 59_999, Some(asked)).unwrap(),
                0
            );
            let (missing, before) = state(j, &ws, id);
            assert!(!missing);
            assert_eq!(
                j.check_hooks_missing(asked + 60_000, Some(asked)).unwrap(),
                1
            );
            let (missing, flagged_at) = state(j, &ws, id);
            assert!(
                missing,
                "the rollout session without a hook event is flagged"
            );
            assert!(flagged_at > before, "setting the flag is a new seq");

            let stored = j
                .ingest_document(
                    &codex_prompt(&repo, ROLLOUT_THREAD, start + 100_000, "Now document it"),
                    None,
                )
                .unwrap();
            assert_eq!(stored, 1);
            let (missing, cleared_at) = state(j, &ws, id);
            assert!(!missing, "a hook event clears the flag");
            assert!(cleared_at > flagged_at, "clearing the flag is a new seq");
            assert!(channels(j, id).iter().any(|c| c == "hook"));
            assert_eq!(
                j.check_hooks_missing(start + 10 * 60_000, Some(asked))
                    .unwrap(),
                0
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_session_misses_no_hooks_while_codex_is_not_connected() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let j = &mut rig.journal;
    let id = plant(j, &ws, "transcript", "observed", THREAD, T0);
    assert_eq!(j.check_hooks_missing(T0 + 60_000, None).unwrap(), 0);
    assert!(!state(j, &ws, id).0, "there is no hook to trust");

    // Connected and flagged; then Disconnect took the hooks out, and the flag goes with them, once.
    assert_eq!(j.check_hooks_missing(T0 + 60_000, CONNECTED).unwrap(), 1);
    let (missing, flagged_at) = state(j, &ws, id);
    assert!(missing);
    assert_eq!(j.check_hooks_missing(T0 + 61_000, None).unwrap(), 0);
    let (missing, cleared_at) = state(j, &ws, id);
    assert!(!missing);
    assert!(cleared_at > flagged_at, "clearing the flag is a new seq");
    j.check_hooks_missing(T0 + 62_000, None).unwrap();
    assert_eq!(state(j, &ws, id).1, cleared_at, "nothing changes again");
}

// Codex 0.177.4 reads its hooks when a session begins: in one that was open before Connect, /hooks
// lists none of LEMON's.
#[test]
fn a_session_that_began_before_connect_misses_no_hooks() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let j = &mut rig.journal;
    let old = plant(j, &ws, "ingest", "attached", "thr-old", T0 - 1);
    let new = plant(j, &ws, "ingest", "attached", "thr-new", T0);
    assert_eq!(j.check_hooks_missing(T0 + 60_000, Some(T0)).unwrap(), 1);
    assert!(!state(j, &ws, old).0);
    assert!(state(j, &ws, new).0);
    // Connect ran again and wrote other hooks: what the open session read are not those.
    assert_eq!(
        j.check_hooks_missing(T0 + 90_000, Some(T0 + 80_000))
            .unwrap(),
        0
    );
    assert!(!state(j, &ws, new).0);
}

// Codex 0.177.4 runs no hook before the first prompt, not even SessionStart, and the daemon shows a
// thread as soon as its terminal opens.
#[test]
fn a_session_without_a_prompt_misses_no_hooks_yet() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let main = rig.main.clone();
    let j = &mut rig.journal;
    let id = seen(j, &main, "thr-daemon-4", "attached", T0);
    let asked = T0 + 10 * 60_000;
    assert_eq!(j.check_hooks_missing(asked, CONNECTED).unwrap(), 0);
    assert!(!state(j, &ws, id).0, "the person has asked nothing yet");
    let text = "Fix the table".to_owned();
    j.driven_facts(id, asked, &[Fact::Prompt { id: None, text }])
        .unwrap();
    assert_eq!(j.check_hooks_missing(asked + 59_999, CONNECTED).unwrap(), 0);
    assert_eq!(j.check_hooks_missing(asked + 60_000, CONNECTED).unwrap(), 1);
    assert!(state(j, &ws, id).0);
}

// The pass over the spool, as the host runs it: whether Codex is connected is what Connect's
// records in the host root say.
#[test]
fn the_pass_flags_a_session_only_while_a_record_of_connect_codex_stands() {
    let dir = tempfile::Builder::new()
        .prefix("lemon-trust-")
        .tempdir()
        .unwrap();
    let base = canon(dir.path());
    let (root, repo) = (base.join("root"), base.join("repo"));
    let records = root.join("connect/codex");
    fs::create_dir_all(&records).unwrap();
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    let write = |name: &str, file: &str| {
        let record = json!({"path": base.join("home/.codex").join(file), "existed": false,
            "before": "", "beforeSha256": "", "afterSha256": "", "members": []});
        fs::write(records.join(name), record.to_string()).unwrap();
    };
    // Connect's record of another file of Codex is no record of its hooks.
    write("0000000000000001.json", "config.toml");
    let shared = Shared::open(&root);
    let begun = transcript::now_ms() - 120_000;
    let (ws, id) = shared
        .with(|j| {
            let ws = j.open_workspace(repo.to_str().unwrap())?.id;
            let id = seen(j, &repo, "thr-daemon-3", "attached", begun);
            let text = "Fix the table".to_owned();
            j.driven_facts(id, begun, &[Fact::Prompt { id: None, text }])?;
            Ok((ws, id))
        })
        .unwrap();
    let missing = || shared.with(|j| Ok(state(j, &ws, id).0)).unwrap();
    ingest_spool(&shared);
    assert!(!missing(), "not connected");

    let hooks = records.join("0000000000000002.json");
    write("0000000000000002.json", "hooks.json");
    ingest_spool(&shared);
    assert!(!missing(), "the session began before Connect");
    fs::File::options()
        .write(true)
        .open(&hooks)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_millis(begun as u64 - 1000))
        .unwrap();
    ingest_spool(&shared);
    assert!(missing(), "connected before the session began");

    fs::remove_file(&hooks).unwrap();
    ingest_spool(&shared);
    assert!(!missing(), "disconnected");
}

/// `journal.status.hooks`: Claude Code, Codex, Cursor.
fn heard(j: &Journal) -> [Option<i64>; 3] {
    let status = serde_json::to_value(j.status(None).unwrap()).unwrap();
    ["claude-code", "codex", "cursor"].map(|agent| status["hooks"][agent].as_i64())
}

#[test]
fn the_status_says_when_the_hooks_of_each_agent_were_heard_last() {
    let mut rig = Rig::new();
    let main = rig.main.clone();
    let j = &mut rig.journal;
    assert_eq!(heard(j), [None; 3]);
    let tell = |j: &mut Journal, source: &str, at: i64, payload: Value| {
        let mut d = doc("post", at, &main, payload, vec![]);
        d.source = source.to_owned();
        j.ingest_document(&d, None).unwrap();
    };
    let claude = |session: &str| {
        hook(
            session,
            "UserPromptSubmit",
            &rig.main,
            json!({"prompt": "Hello"}),
        )
    };
    let cursor = json!({"hook_event_name": "beforeSubmitPrompt", "conversation_id": "c-1",
        "generation_id": "g-1", "prompt": "Hello", "cursor_version": "3.35.4",
        "workspace_roots": [rig.main]});

    // Codex: the time moves forward only.
    tell(j, "codex", T0 + 5_000, claude("x-1"));
    tell(j, "codex", T0 + 4_000, claude("x-1"));
    assert_eq!(heard(j), [None, Some(T0 + 5_000), None]);

    // The Claude Code hooks that Cursor runs say nothing of Claude Code, and nothing of Cursor's own.
    let mut through = claude("c-1");
    through["cursor_version"] = json!("3.35.4");
    tell(j, "claude-code", T0 + 6_000, through);
    assert_eq!(heard(j), [None, Some(T0 + 5_000), None]);
    tell(j, "cursor", T0 + 7_000, cursor);
    tell(j, "claude-code", T0 + 8_000, claude("s-1"));
    assert_eq!(
        heard(j),
        [Some(T0 + 8_000), Some(T0 + 5_000), Some(T0 + 7_000)]
    );

    // What is no hook moves nothing: the facts of a daemon or a transcript, and a document that is
    // refused.
    let id = seen(j, &rig.main, "thr-daemon-2", "attached", T0 + 9_000);
    j.driven_facts(
        id,
        T0 + 9_000,
        &[Fact::Prompt {
            id: None,
            text: "Fix the table".to_owned(),
        }],
    )
    .unwrap();
    let mut refused = codex_prompt(&rig.main, "x-1", T0 + 10_000, "Hello");
    refused.v = 99;
    assert!(j.ingest_document(&refused, None).is_err());
    assert_eq!(
        heard(j),
        [Some(T0 + 8_000), Some(T0 + 5_000), Some(T0 + 7_000)]
    );
}

#[test]
fn a_journal_from_before_has_heard_no_hook_until_the_next_one() {
    let dir = tempfile::Builder::new()
        .prefix("lemon-heard-")
        .tempdir()
        .unwrap();
    let base = canon(dir.path());
    let (root, repo) = (base.join("root"), base.join("repo"));
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    Shared::open(&root)
        .with(|j| {
            j.ingest_document(&codex_prompt(&repo, "x-1", T0, "Hello"), None)
                .unwrap();
            // What a host without the field left: the session and its hook channel, no time.
            j.db_for_tests()
                .execute("DELETE FROM meta WHERE key LIKE 'hook_heard:%'", [])
                .unwrap();
            Ok(())
        })
        .unwrap();
    Shared::open(&root)
        .with(|j| {
            assert_eq!(heard(j), [None; 3]);
            j.ingest_document(&codex_prompt(&repo, "x-1", T0 + 1_000, "Go on"), None)
                .unwrap();
            assert_eq!(heard(j), [None, Some(T0 + 1_000), None]);
            Ok(())
        })
        .unwrap();
}

/// The host runs the check four times a second for as long as it lives (docs/desktop.md chapter 17:
/// an idle hour).
#[test]
fn a_check_without_news_does_not_ask_to_write() {
    let mut rig = Rig::new();
    let root = rig.dir.path().join("data");
    fs::create_dir(&root).unwrap();
    rig.journal = Journal::open(&root).unwrap();
    let ws = rig.workspace().id;
    let id = plant(&rig.journal, &ws, "transcript", "observed", THREAD, T0);
    let check = |j: &mut Journal, after: i64| j.check_hooks_missing(T0 + after, CONNECTED);
    // What was stored last has its records after a pass or two.
    for _ in 0..3 {
        assert_eq!(check(&mut rig.journal, 1_000).unwrap(), 0);
    }

    // While another connection writes, a transaction that wants to write as well is refused.
    let db = rig.journal.db_for_tests();
    db.busy_timeout(Duration::ZERO).unwrap();
    let other = rusqlite::Connection::open(db.path().unwrap()).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    assert_eq!(check(&mut rig.journal, 2_000).unwrap(), 0);
    // With a session to flag it does write.
    assert!(check(&mut rig.journal, 60_000).is_err());
    other.execute_batch("COMMIT").unwrap();
    assert_eq!(check(&mut rig.journal, 60_000).unwrap(), 1);
    assert!(flag(&rig.journal, &ws, id));
}

/// More events than one transaction looks at, and then nobody writes any more: the checks go on.
#[test]
fn the_checks_make_the_records_of_stored_events_that_are_left() {
    let mut rig = Rig::new();
    let ws = rig.workspace().id;
    let main = rig.main.clone();
    for (n, (name, more)) in [
        ("UserPromptSubmit", json!({"prompt": "Send it"})),
        (
            "PostToolUse",
            json!({"tool_name": "Bash", "tool_use_id": "one", "tool_response": {},
                   "tool_input": {"command": "npm test && git push --force"}}),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let d = doc(
            "post",
            T0 + n as i64,
            &main,
            hook("s1", name, &main, more),
            vec![],
        );
        rig.journal.ingest_document(&d, None).unwrap();
    }
    let counts = |j: &Journal| -> (i64, i64) {
        let sql = "SELECT (SELECT COUNT(*) FROM risks), (SELECT COUNT(*) FROM steps)";
        j.db_for_tests()
            .query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
    };
    let whole = counts(&rig.journal);
    assert!(whole.0 > 0 && whole.1 > 0, "{whole:?}");

    // The same command at the end of a batch that stored 1,500 others: nobody looked at them yet.
    rig.journal
        .db_for_tests()
        .execute_batch(&format!(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1500)
             INSERT INTO events(seq, workspace, session, at, actor, kind, summary, files, detail)
             SELECT (SELECT value FROM meta WHERE key='seq')+i, '{ws}', (SELECT id FROM sessions),
               {T0}, 'claude-code', 'command', 'ls', '[]',
               '{{\"kind\":\"command\",\"command\":\"ls\"}}' FROM n;
             UPDATE meta SET value=value+1501 WHERE key='seq';
             UPDATE events SET seq=(SELECT value FROM meta WHERE key='seq')
               WHERE json_extract(detail, '$.command') LIKE 'npm test%';
             DELETE FROM risks;
             DELETE FROM steps;
             UPDATE meta SET value=0 WHERE key IN ('risk_mark', 'steps_mark');"
        ))
        .unwrap();
    for _ in 0..4 {
        rig.journal.check_hooks_missing(T0 + 3, None).unwrap();
    }
    assert_eq!(counts(&rig.journal), whole);
}
