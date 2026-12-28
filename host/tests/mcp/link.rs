//! M13 to M15: the five link rules of section 10.5.
use crate::zone::{SEOUL, in_zone};
use lemonade_host::{
    journal::{Journal, SpoolDoc},
    mcp::link::{ClientInfo, Link, Linked, Proc, note_ancestry, resolve_now},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tempfile::TempDir;

const T0: i64 = 1_800_000_000_000;

struct Rig {
    _dir: TempDir,
    root: PathBuf,
    main: PathBuf,
    journal: Journal,
}

fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

impl Rig {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let root = base.join("root");
        let main = base.join("main");
        fs::create_dir_all(root.join("spool")).unwrap();
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let journal = Journal::open(&root).unwrap();
        Self {
            _dir: dir,
            root,
            main,
            journal,
        }
    }

    /// A Claude Code session with one prompt, as the hook ingest writes it.
    fn session(&mut self, agent: &str, at: i64) -> i64 {
        let payload = json!({"session_id": agent, "hook_event_name": "UserPromptSubmit",
            "cwd": self.main, "prompt": "hello"});
        let doc = SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: "post".to_owned(),
            at,
            cwd: self.main.to_string_lossy().into_owned(),
            pid: 1,
            payload,
            files: vec![],
        };
        self.journal.ingest_document(&doc, None).unwrap();
        self.query(
            "SELECT id FROM sessions WHERE agent_session=?1",
            &[&agent as &dyn rusqlite::ToSql],
        )
    }

    fn query(&self, sql: &str, params: &[&dyn rusqlite::ToSql]) -> i64 {
        let c = Connection::open(self.root.join("journal.sqlite")).unwrap();
        c.query_row(sql, params, |r| r.get(0)).unwrap()
    }

    fn link(&self) -> Link {
        Link {
            conversation: None,
            session: None,
            tool_use_id: None,
            ancestry: vec![],
            cwd: self.main.to_string_lossy().into_owned(),
            client: ClientInfo {
                name: "claude-code".to_owned(),
                version: "2".to_owned(),
            },
        }
    }

    fn resolve(&mut self, link: &Link, at: i64) -> Linked {
        resolve_now(&mut self.journal, &self.root.clone(), link, at).unwrap()
    }

    fn spool(&self, name: &str, doc: &Value) {
        fs::write(
            self.root.join("spool").join(name),
            serde_json::to_vec(doc).unwrap(),
        )
        .unwrap();
    }
}

#[test]
fn m13_the_session_option_wins_and_names_its_episode() {
    let mut rig = Rig::new();
    let a = rig.session("A", T0);
    let b = rig.session("B", T0 + 10);
    let mut link = rig.link();
    link.session = Some(a);
    let linked = rig.resolve(&link, T0 + 1000);
    assert_eq!((linked.session, linked.how), (a, "session"));
    assert!(
        linked.episode.is_some(),
        "the session's episode at that time"
    );
    link.session = Some(b);
    assert_eq!(rig.resolve(&link, T0 + 1000).session, b);
}

#[test]
fn m13_a_tool_use_id_finds_the_session_of_its_call() {
    let mut rig = Rig::new();
    let a = rig.session("A", T0);
    let b = rig.session("B", T0 + 10);
    let c = Connection::open(rig.root.join("journal.sqlite")).unwrap();
    c.execute(
        "INSERT INTO calls(session, call, event) VALUES (?1, 'toolu_01', 7)",
        [b],
    )
    .unwrap();
    let mut link = rig.link();
    link.tool_use_id = Some("toolu_01".to_owned());
    let linked = rig.resolve(&link, T0 + 1000);
    assert_eq!((linked.session, linked.how), (b, "tool-use-id"));
    assert_ne!(linked.session, a);
}

#[test]
fn m13_the_only_running_session_of_the_client_is_linked_and_marked() {
    let mut rig = Rig::new();
    let a = rig.session("A", T0);
    let linked = rig.resolve(&rig.link(), T0 + 1000);
    assert_eq!((linked.session, linked.how), (a, "only-running"));
    assert_eq!(linked.actor, "claude-code");
}

#[test]
fn m13_two_running_sessions_and_no_other_clue_fall_to_the_unlinked_session() {
    let mut rig = Rig::new();
    rig.session("A", T0);
    rig.session("B", T0 + 10);
    let first = rig.resolve(&rig.link(), T0 + 1000);
    assert_eq!(first.how, "unlinked");
    assert_eq!(first.actor, "other");
    let title: String = {
        let c = Connection::open(rig.root.join("journal.sqlite")).unwrap();
        c.query_row(
            "SELECT title FROM sessions WHERE id=?1",
            [first.session],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert_eq!(title, "Unlinked MCP calls");
    // The same day's calls share the session.
    let second = rig.resolve(&rig.link(), T0 + 2000);
    assert_eq!(second.session, first.session);
}

/// The day of the unlinked calls is the host's own (section 10.5), and a session stored by the UTC
/// day keeps its start.
#[test]
fn m13_the_unlinked_calls_of_a_day_share_a_session_from_midnight_on_the_hosts_clock() {
    if !in_zone(
        SEOUL,
        "link::m13_the_unlinked_calls_of_a_day_share_a_session_from_midnight_on_the_hosts_clock",
    ) {
        return;
    }
    const HOUR: i64 = 3_600_000;
    // 2026-12-22 00:00 in Seoul, 15:00 UTC of the day before.
    const MIDNIGHT: i64 = 1_797_865_200_000;
    let mut rig = Rig::new();
    let link = rig.link();
    let mut at = |time: i64| {
        let linked = rig.resolve(&link, time);
        assert_eq!(linked.how, "unlinked");
        linked.session
    };
    let old = at(MIDNIGHT - 13 * HOUR);
    let first = at(MIDNIGHT + HOUR);
    assert_ne!(first, old, "one UTC day, two days here");
    assert_eq!(at(MIDNIGHT + 8 * HOUR), first);
    assert_eq!(at(MIDNIGHT + 10 * HOUR), first, "past midnight UTC");
    assert_ne!(at(MIDNIGHT + 24 * HOUR), first);
    assert_eq!(at(MIDNIGHT - 2 * HOUR), old, "a call heard of late");
    let started = |id: i64| {
        rig.query(
            "SELECT started FROM sessions WHERE id=?1",
            &[&id as &dyn rusqlite::ToSql],
        )
    };
    assert_eq!(started(old), MIDNIGHT - 13 * HOUR);
    assert_eq!(started(first), MIDNIGHT + HOUR);
}

#[test]
fn m13_a_client_that_is_no_known_agent_goes_to_the_unlinked_session() {
    let mut rig = Rig::new();
    rig.session("A", T0);
    let mut link = rig.link();
    link.client.name = "some-other-client".to_owned();
    assert_eq!(rig.resolve(&link, T0 + 1000).how, "unlinked");
}

#[test]
fn m14_the_ancestry_of_a_hook_spool_file_links_an_mcp_process_with_the_same_parent() {
    let mut rig = Rig::new();
    let a = rig.session("A", T0);
    rig.session("B", T0 + 10);
    // The hook's `record` ran under the agent process 4242 (started at 99 000), and its spool
    // file is not ingested yet.
    rig.spool(
        "0000001800000000010-77-ab12.json",
        &json!({"v": 1, "source": "claude-code", "phase": "post", "at": T0, "cwd": rig.main,
                "pid": 77,
                "ancestry": [{"pid": 4242, "start": 99_000}, {"pid": 4000, "start": 90_000}],
                "payload": {"session_id": "A", "hook_event_name": "PostToolUse"}, "files": []}),
    );
    let mut link = rig.link();
    link.ancestry = vec![Proc {
        pid: 4242,
        start: 99_000,
    }];
    let linked = rig.resolve(&link, T0 + 1000);
    assert_eq!((linked.session, linked.how), (a, "ancestry"));
}

#[test]
fn m14_an_ingested_session_remembers_its_ancestry() {
    let mut rig = Rig::new();
    let a = rig.session("A", T0);
    rig.session("B", T0 + 10);
    let agent = Proc {
        pid: 4242,
        start: 99_000,
    };
    note_ancestry(&mut rig.journal, a, T0, &[agent]).unwrap();
    let mut link = rig.link();
    link.ancestry = vec![agent];
    let linked = rig.resolve(&link, T0 + 1000);
    assert_eq!((linked.session, linked.how), (a, "ancestry"));
}

#[test]
fn m15_a_reused_pid_with_another_start_time_does_not_match() {
    let mut rig = Rig::new();
    let a = rig.session("A", T0);
    rig.session("B", T0 + 10);
    note_ancestry(
        &mut rig.journal,
        a,
        T0,
        &[Proc {
            pid: 4242,
            start: 99_000,
        }],
    )
    .unwrap();
    rig.spool(
        "0000001800000000010-77-ab12.json",
        &json!({"v": 1, "source": "claude-code", "phase": "post", "at": T0, "cwd": rig.main,
                "pid": 77, "ancestry": [{"pid": 4242, "start": 99_000}],
                "payload": {"session_id": "A"}, "files": []}),
    );
    let mut link = rig.link();
    link.ancestry = vec![Proc {
        pid: 4242,
        start: 99_001,
    }];
    let linked = rig.resolve(&link, T0 + 1000);
    assert_eq!(
        linked.how, "unlinked",
        "two running sessions, no other clue"
    );
    assert_eq!(linked.actor, "other");
}
