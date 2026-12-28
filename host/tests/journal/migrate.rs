//! Migrating a contract 1 journal to sessions and episodes (docs/extension.md section 3.4).
//!
//! `fixtures/contract1-journal.sqlite` was written by the contract 1 code (base cba65a5) from
//! synthetic payloads in a workspace `/work/shop`: a Claude Code session with an edit before its
//! first prompt and two prompts, a Codex session with two prompts, a person's save and decision,
//! a commit and a Claude Code session without any prompt. The constants below are what the
//! contract 1 code answered for it before the file was written.
use super::support::*;
use lemonade_host::journal::{Journal, Migration, SCHEMA_VERSION};
use rusqlite::{Connection, OpenFlags};
use serde_json::json;
use std::{fs, path::Path};

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/journal/fixtures/contract1-journal.sqlite"
);
const WS: &str = "dbea7844263c6ce6";
const NOW: i64 = T0 + 70_000;
const CLAUDE: &str = "c1a0c1a0-0000-4000-8000-00000000000a";
const CODEX: &str = "019a0000-0000-7000-8000-00000000000b";
const QUIET: &str = "c3c3c3c3-0000-4000-8000-00000000000c";

/// The contract 1 episodes: ID, number, actor, agent session, title, prompts, edits.
const EPISODES: [(i64, i64, &str, &str, &str, i64, i64); 5] = [
    (5, 5, "claude-code", QUIET, "Session c3c3c3c3", 0, 1),
    (4, 4, "git", "", "Commits", 0, 0),
    (3, 3, "person", "", "Your edits", 0, 1),
    (2, 2, "codex", CODEX, "Write the README", 2, 3),
    (1, 1, "claude-code", CLAUDE, "Add a CSV date parser", 2, 4),
];

const CSV: &str = "// Dates: yyyy-mm-dd or dd.mm.yyyy\nexport function parseDate(text: string): Date {\n  if (text.includes(\".\")) {\n    const [d, m, y] = text.split(\".\").map(Number);\n    return new Date(y, m - 1, d);\n  }\n  const [y, m, d] = text.split(\"-\").map(Number);\n  return new Date(Date.UTC(y, m - 1, d));\n}\n";

type Range = (usize, usize, i64, i64, &'static str, bool);

/// Every blame range contract 1 gave for the fixture's files: start, end, event, episode,
/// actor, exact.
fn blame_before() -> Vec<(&'static str, String, Vec<Range>)> {
    vec![
        (
            "src/early.ts",
            "export const early = true;\n".to_owned(),
            vec![(1, 1, 5, 1, "claude-code", true)],
        ),
        (
            "src/csv.ts",
            CSV.to_owned(),
            vec![
                (1, 1, 43, 2, "codex", true),
                (2, 2, 9, 1, "claude-code", true),
                (3, 6, 21, 1, "claude-code", true),
                (7, 7, 13, 1, "claude-code", true),
                (8, 8, 50, 3, "person", true),
                (9, 9, 9, 1, "claude-code", true),
            ],
        ),
        (
            "src/csv.ts",
            CSV.replace(
                "const [y, m, d] = text.split(\"-\")",
                "const [y, m, d] = text.trim().split(\"-\")",
            ),
            vec![
                (1, 1, 43, 2, "codex", true),
                (2, 2, 9, 1, "claude-code", true),
                (3, 6, 21, 1, "claude-code", true),
                (8, 8, 50, 3, "person", true),
                (9, 9, 9, 1, "claude-code", true),
            ],
        ),
        (
            "README.md",
            "# Shop\n\nParses dates in yyyy-mm-dd and dd.mm.yyyy.\n".to_owned(),
            vec![(1, 2, 34, 2, "codex", true), (3, 3, 42, 2, "codex", true)],
        ),
        (
            "src/notes.md",
            "Notes\nnone yet\n".to_owned(),
            vec![(1, 2, 62, 5, "claude-code", true)],
        ),
    ]
}

/// A copy of the fixture as `<root>/journal.sqlite`.
fn copy(root: &Path) {
    fs::copy(FIXTURE, root.join("journal.sqlite")).unwrap();
}

fn read_only(root: &Path) -> Connection {
    Connection::open_with_flags(
        root.join("journal.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap()
}

fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn blame_ranges(j: &Journal, path: &str, text: &str) -> Vec<Range> {
    let actors = ["claude-code", "codex", "person", "git"];
    j.blame(WS, "", path, text)
        .unwrap()
        .ranges
        .iter()
        .map(|r| {
            let actor = actors.into_iter().find(|a| *a == r.actor).unwrap();
            (r.start, r.end, r.event, r.episode, actor, r.exact)
        })
        .collect()
}

#[test]
fn j1_a_contract1_journal_migrates_once_and_blame_names_the_same_events() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    copy(root);
    {
        let db = read_only(root);
        assert_eq!(
            count(&db, "PRAGMA user_version"),
            1,
            "the fixture is contract 1"
        );
        assert_eq!(
            count(
                &db,
                "SELECT COUNT(*) FROM pragma_table_info('episodes') WHERE name='session' AND type='TEXT'"
            ),
            1
        );
    }

    let j = Journal::open(root).unwrap();
    assert_eq!(
        j.migration(),
        Some(Migration {
            sessions: 5,
            episodes: 7,
            events: 29
        })
    );
    // Every blame range names the same event as before, and its session is the old episode.
    for (path, text, before) in blame_before() {
        assert_eq!(blame_ranges(&j, path, &text), before, "{path}");
    }
    // The sessions made from the old episodes keep their fields, and the number of each one's
    // first episode is the old episode's number.
    let records = j.episode_records(WS, NOW).unwrap();
    let sessions = j.sessions(WS, 100, None, None, NOW).unwrap();
    let seen: Vec<_> = sessions
        .iter()
        .map(|s| {
            let first = records.iter().find(|e| Some(&e.id) == s.episodes.first());
            (
                s.id,
                first.map_or(0, |e| e.number),
                s.actor.as_str(),
                s.agent_session.as_deref().unwrap_or(""),
                s.title.as_str(),
                s.counts.prompts,
                s.counts.edits,
            )
        })
        .collect();
    assert_eq!(seen, EPISODES);
    // Every contract 1 number still names the first episode of its session.
    for (id, number, ..) in EPISODES {
        let first = records.iter().find(|e| e.session == id).unwrap();
        assert_eq!(first.number, number, "session {id}");
    }
    // The migration takes no seq: every migrated row keeps its number, and the only rows above
    // the contract 1 seq are the steps opening derives for the migrated events (section 9.4) and
    // the sessions that got one (Sequence, section 3.1).
    let seq = j.status(None).unwrap().seq;
    let db = j.db_for_tests();
    for table in ["events", "episodes", "decisions"] {
        let top: i64 = db
            .query_row(
                &format!("SELECT COALESCE(MAX(seq), 0) FROM {table}"),
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            top <= 63,
            "a migrated row of {table} moved above the contract 1 seq"
        );
    }
    let (steps, risks, told): (i64, i64, i64) = db
        .query_row(
            "SELECT (SELECT COUNT(*) FROM steps WHERE seq>63),
                    (SELECT COUNT(*) FROM risks WHERE seq>63),
                    (SELECT COUNT(DISTINCT session) FROM steps WHERE seq>63)",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        count(
            db,
            "SELECT COUNT(*) FROM sessions s WHERE (s.seq>63) =
             EXISTS(SELECT 1 FROM steps t WHERE t.session=s.id AND t.seq>63)"
        ),
        5,
        "a session is newer exactly when it got a step"
    );
    assert_eq!(seq, 63 + steps + risks + told, "the migration takes no seq");
    let tables = |j: &Journal| {
        let db = j.db_for_tests();
        [
            "SELECT COUNT(*) FROM sessions",
            "SELECT COUNT(*) FROM episodes",
            "SELECT COUNT(*) FROM events",
            "SELECT COUNT(*) FROM decisions",
            "SELECT COUNT(*) FROM versions",
            "SELECT value FROM meta WHERE key='schema'",
            "PRAGMA user_version",
        ]
        .map(|sql| count(db, sql))
    };
    let after = tables(&j);
    assert_eq!(after, [5, 7, 29, 2, 9, SCHEMA_VERSION, SCHEMA_VERSION]);
    drop(j);

    // A second start migrates nothing.
    let again = Journal::open(root).unwrap();
    assert_eq!(again.migration(), None);
    assert_eq!(tables(&again), after);
    assert_eq!(again.status(None).unwrap().seq, seq);
    for (path, text, before) in blame_before() {
        assert_eq!(blame_ranges(&again, path, &text), before, "{path}");
    }
}

#[test]
fn each_prompt_becomes_an_episode_numbered_by_section_3_4() {
    let dir = tempfile::tempdir().unwrap();
    copy(dir.path());
    let j = Journal::open(dir.path()).unwrap();

    // The Claude Code session: the edit before the first prompt has no episode.
    let claude = j.session(WS, 1, None, None, NOW).unwrap();
    assert_eq!(claude.session.agent_session.as_deref(), Some(CLAUDE));
    assert_eq!(
        (
            claude.session.origin.as_str(),
            claude.session.control.as_deref()
        ),
        ("migrated", Some("observed"))
    );
    assert_eq!(claude.session.counts.episodes, 2);
    let eps = &claude.episodes;
    assert_eq!(
        eps.iter()
            .map(|e| (e.number, e.title.as_str(), e.instruction, e.via.as_deref()))
            .collect::<Vec<_>>(),
        [
            (1, "Add a CSV date parser", Some(7), Some("agent-ui")),
            (6, "Also accept dd.mm.yyyy", Some(19), Some("agent-ui")),
        ]
    );
    assert_eq!(claude.session.episodes, [eps[0].id, eps[1].id]);
    assert_eq!(
        (eps[0].state.as_str(), eps[0].started, eps[0].ended),
        ("done", T0 + 1000, Some(T0 + 10_000))
    );
    assert_eq!(
        (
            eps[0].counts.edits,
            eps[0].counts.commands,
            eps[0].counts.failures
        ),
        (2, 2, 1)
    );
    assert_eq!(eps[0].verification.state, "passed");
    assert_eq!(eps[0].verification.checks[0].event, 15);
    assert_eq!((eps[1].counts.edits, eps[1].counts.commands), (1, 1));
    assert_eq!(eps[1].verification.state, "none");
    let episode_of: Vec<(i64, Option<i64>)> =
        claude.events.iter().map(|e| (e.id, e.episode)).collect();
    let (one, two) = (Some(eps[0].id), Some(eps[1].id));
    assert_eq!(
        episode_of,
        [
            (3, None),
            (5, None),
            (7, one),
            (9, one),
            (11, one),
            (13, one),
            (15, one),
            (17, one),
            (19, two),
            (21, two),
            (23, two),
            (25, two),
            (27, two),
            (55, two),
        ]
    );
    assert!(
        claude
            .events
            .iter()
            .all(|e| e.session == 1 && e.id == e.seq)
    );

    // The Codex session's second episode takes the next free number after the Claude Code one.
    let codex = j.session(WS, 2, None, None, NOW).unwrap();
    assert_eq!(
        codex
            .episodes
            .iter()
            .map(|e| (e.number, e.title.as_str()))
            .collect::<Vec<_>>(),
        [(2, "Write the README"), (7, "Mention the date formats")]
    );
    assert_eq!(codex.episodes[1].counts.edits, 2);

    // Person, git and a session without prompts: one episode with the old number.
    for (id, number, actor, events) in [
        (3, 3, "person", vec![50, 52]),
        (4, 4, "git", vec![58]),
        (5, 5, "claude-code", vec![60, 62]),
    ] {
        let s = j.session(WS, id, None, None, NOW).unwrap();
        assert_eq!(s.episodes.len(), 1, "{actor}");
        assert_eq!(s.episodes[0].number, number);
        assert_eq!(s.episodes[0].instruction, None);
        let ids: Vec<i64> = s.events.iter().map(|e| e.id).collect();
        assert_eq!(ids, events);
        assert!(s.events.iter().all(|e| e.episode == Some(s.episodes[0].id)));
        let control = (actor == "claude-code").then_some("observed");
        assert_eq!(s.session.control.as_deref(), control);
    }
    let person = j.session(WS, 3, None, None, NOW).unwrap();
    assert_eq!(person.session.agent_session, None);
    assert_eq!(person.episodes[0].title, "Your edits");

    // Decisions name the old episode as their session and the episode of their event.
    let decisions = j.session(WS, 1, None, None, NOW).unwrap().decisions;
    assert_eq!(decisions.len(), 1);
    assert_eq!(
        (
            decisions[0].key.as_str(),
            decisions[0].session,
            decisions[0].episode
        ),
        ("dates", Some(1), two)
    );
    assert_eq!(
        person
            .decisions
            .iter()
            .map(|d| (d.key.as_str(), d.session, d.episode))
            .collect::<Vec<_>>(),
        [("storage", Some(3), Some(person.episodes[0].id))]
    );
    // The contract 1 view keeps the old episode on decisions.
    let all = j.decisions(WS).unwrap();
    assert_eq!(
        all.iter().map(|d| (d.id, d.episode)).collect::<Vec<_>>(),
        [(2, Some(3)), (1, Some(1))]
    );

    // Versions keep their events; their origin comes from them.
    let version = j.version(WS, 2).unwrap();
    assert_eq!(
        (version.version.event, version.version.origin.as_str()),
        (Some(9), "event")
    );
    // The channels: every agent session came through hooks.
    let db = j.db_for_tests();
    let channels: Vec<(i64, String)> = db
        .prepare("SELECT session, channel FROM session_channels ORDER BY session")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        channels,
        [(1, "hook".into()), (2, "hook".into()), (5, "hook".into())]
    );
    for table in ["episode_channels", "c1_episodes", "c1_events"] {
        assert_eq!(
            count(
                db,
                &format!("SELECT COUNT(*) FROM sqlite_master WHERE name='{table}'")
            ),
            0
        );
    }
    // The Why card: each episode of the old episode's session with its events and decisions.
    // Together with the events before the first prompt they hold the session's 14 events, and
    // they hold its decision.
    let session = j.session(WS, 1, None, None, NOW).unwrap();
    assert_eq!(session.events.len(), 14);
    assert_eq!(session.session.episodes.len(), 2);
    let before = session
        .events
        .iter()
        .filter(|e| e.episode.is_none())
        .count();
    let (mut events, mut decisions) = (before, 0);
    for id in &session.session.episodes {
        let why = j.episode(WS, *id, NOW).unwrap();
        assert_eq!(why.episode.id, *id);
        assert_eq!(why.session.id, 1);
        assert_eq!(why.session.episodes.len(), 2);
        assert!(why.events.iter().all(|e| e.episode == Some(*id)));
        assert!(why.decisions.iter().all(|d| d.episode == Some(*id)));
        events += why.events.len();
        decisions += why.decisions.len();
    }
    assert_eq!((events, decisions), (14, 1));
}

#[test]
fn a_migrated_session_keeps_numbering_its_new_prompts() {
    let dir = tempfile::tempdir().unwrap();
    copy(dir.path());
    // The fixture was written on Linux. Relocate the copied workspace's path and ID to
    // an actual Windows folder before migration, preserving every related record.
    #[cfg(windows)]
    let (cwd, ws) = {
        let cwd = canon(dir.path()).join("shop");
        fs::create_dir_all(cwd.join(".git")).unwrap();
        fs::write(cwd.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let text = cwd.to_str().unwrap();
        let id = sha(&text.replace('\\', "/").to_lowercase())[..16].to_owned();
        let db = Connection::open(dir.path().join("journal.sqlite")).unwrap();
        for table in [
            "trees",
            "episodes",
            "events",
            "versions",
            "line_events",
            "commits",
            "decisions",
        ] {
            db.execute(
                &format!("UPDATE {table} SET workspace=?1 WHERE workspace=?2"),
                [&id, WS],
            )
            .unwrap();
        }
        db.execute(
            "UPDATE workspaces SET id=?1, root=?2 WHERE id=?3",
            [&id, text, WS],
        )
        .unwrap();
        (cwd, id)
    };
    #[cfg(not(windows))]
    let (cwd, ws) = (Path::new("/work/shop").to_path_buf(), WS.to_owned());
    let mut j = Journal::open(dir.path()).unwrap();
    let prompt = doc(
        "post",
        T0 + 80_000,
        &cwd,
        hook(
            CLAUDE,
            "UserPromptSubmit",
            &cwd,
            json!({"prompt": "Now handle time zones"}),
        ),
        vec![],
    );
    assert_eq!(j.ingest_document(&prompt, None).unwrap(), 1);
    let claude = j.session(&ws, 1, None, None, T0 + 81_000).unwrap();
    let last = claude.episodes.last().unwrap();
    assert_eq!(
        (last.number, last.title.as_str(), last.state.as_str()),
        (8, "Now handle time zones", "running")
    );
    assert_eq!(claude.episodes.len(), 3);
    assert_eq!(claude.episodes[1].state, "done");
    assert_eq!(claude.events.last().unwrap().episode, Some(last.id));
    // The contract 1 view still shows one record for the conversation.
    assert_eq!(
        j.sessions(&ws, 100, None, None, T0 + 81_000).unwrap().len(),
        5
    );
}

#[test]
fn a_failed_migration_leaves_the_contract1_journal_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    copy(root);
    {
        // A table in the way makes the migration fail half way.
        let db = Connection::open(root.join("journal.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE sessions(x TEXT)").unwrap();
    }
    assert!(Journal::open(root).is_err());
    let db = read_only(root);
    assert_eq!(count(&db, "PRAGMA user_version"), 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM episodes"), 5);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM events"), 29);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('c1_episodes', 'c1_events', 'episodes_seq')"
        ),
        1,
        "only the contract 1 index remains"
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM pragma_table_info('versions') WHERE name='origin'"
        ),
        0
    );
}

/// The tables of a journal, each with the names of its columns.
fn columns_of(db: &Connection) -> Vec<(String, Vec<String>)> {
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('meta', 'sqlite_sequence')")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(|name| {
            let name: String = name.unwrap();
            let statement = db.prepare(&format!("SELECT * FROM {name}")).unwrap();
            let columns = statement.column_names().map(str::to_owned);
            (name, columns.collect())
        })
        .collect()
}

/// Every row of these tables with the values of these columns, as text.
fn rows_of(db: &Connection, tables: &[(String, Vec<String>)]) -> Vec<(String, Vec<String>)> {
    tables
        .iter()
        .map(|(name, columns)| {
            let columns = columns.join(", ");
            let mut statement = db
                .prepare(&format!("SELECT {columns} FROM {name}"))
                .unwrap();
            let columns = statement.column_count();
            let rows = statement
                .query_map([], |row| {
                    (0..columns)
                        .map(|i| row.get::<_, rusqlite::types::Value>(i))
                        .collect::<rusqlite::Result<Vec<_>>>()
                })
                .unwrap()
                .map(|row| format!("{:?}", row.unwrap()))
                .collect();
            (name.clone(), rows)
        })
        .collect()
}

/// `fixtures/schema2.sql` is the dump of a journal that the host of 1e1ff9cb wrote from synthetic
/// payloads in a workspace `/work/greeting`: a Claude Code session with a prompt, an edit and a
/// check, a decision of the person and a rule for commands.
#[test]
fn a_journal_of_schema_2_gets_the_tables_of_the_app_and_keeps_every_row() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.sqlite");
    let old = Connection::open(&path).unwrap();
    old.execute_batch(include_str!("fixtures/schema2.sql"))
        .unwrap();
    old.execute_batch("PRAGMA user_version=2").unwrap();
    let tables = columns_of(&old);
    let before = rows_of(&old, &tables);
    drop(old);
    let filled = before.iter().filter(|(_, rows)| !rows.is_empty()).count();
    assert!(
        tables.len() > 35 && filled > 12,
        "{} {filled}",
        tables.len()
    );

    let journal = Journal::open(dir.path()).unwrap();
    assert_eq!(journal.migration(), None, "nothing of contract 1 in it");
    assert_eq!(journal.status(None).unwrap().schema, SCHEMA_VERSION);
    let db = journal.db_for_tests();
    assert_eq!(rows_of(db, &tables), before);
    // A turn of that time ended as it says.
    let cut = "SELECT COUNT(*) FROM episodes WHERE cut IS NOT NULL";
    assert_eq!(count(db, cut), 0);
    for table in [
        "called",
        "app_projects",
        "app_settings",
        "plans",
        "plan_steps",
        "plan_changes",
        "call_times",
    ] {
        assert_eq!(
            count(db, &format!("SELECT COUNT(*) FROM {table}")),
            0,
            "{table}"
        );
    }
    assert_eq!(count(db, "PRAGMA user_version"), SCHEMA_VERSION);
}

#[test]
fn a_new_journal_has_schema_2_and_nothing_to_migrate() {
    let dir = tempfile::tempdir().unwrap();
    let j = Journal::open(dir.path()).unwrap();
    assert_eq!(j.migration(), None);
    assert_eq!(j.status(None).unwrap().schema, SCHEMA_VERSION);
    let db = j.db_for_tests();
    for table in [
        "sessions",
        "session_channels",
        "episodes",
        "events",
        "calls",
        "steps",
        "approvals",
        "approval_rules",
        "questions",
        "transcripts",
        "usage_events",
        "risks",
        "reverts",
        "controls",
        "coderuns",
        "coderun_agents",
        "coderun_attempts",
        "coderun_events",
        "coderun_commands",
        "coderun_approvals",
        "commands",
    ] {
        assert_eq!(
            count(
                db,
                &format!(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='{table}'"
                )
            ),
            1,
            "{table}"
        );
    }
    for (table, column) in [
        ("events", "session"),
        ("events", "call"),
        ("events", "confidence"),
        ("events", "step"),
        ("events", "summary_code"),
        ("versions", "origin"),
        ("decisions", "session"),
        ("episodes", "instruction"),
    ] {
        assert_eq!(
            count(
                db,
                &format!("SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name='{column}'")
            ),
            1,
            "{table}.{column}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_host_migrates_a_contract1_journal_when_it_starts() {
    let dir = tempfile::tempdir().unwrap();
    copy(dir.path());
    let state = |root: &Path| {
        let db = read_only(root);
        [
            "PRAGMA user_version",
            "SELECT COUNT(*) FROM sessions",
            "SELECT COUNT(*) FROM episodes",
            "SELECT COUNT(*) FROM events",
            "SELECT value FROM meta WHERE key='seq'",
        ]
        .map(|sql| count(&db, sql))
    };
    let (stop, _stopping) = tokio::sync::watch::channel(false);
    let host = lemonade_host::rpc::Host::open(dir.path(), stop).unwrap();
    let first = state(dir.path());
    // 63 is the contract 1 seq; the 9 above it are the 7 steps the open derives for the migrated
    // events (section 9.4) and the 2 sessions that got them, before the host serves anyone, so no
    // later write changes it. The pass after the edit is one line, its fact `npm test passed`,
    // with no `verified` line beside it.
    assert_eq!(first, [SCHEMA_VERSION, 5, 7, 29, 72]);
    drop(host);
    // A second host start finds schema 2 and migrates nothing.
    let (stop, _stopping) = tokio::sync::watch::channel(false);
    let host = lemonade_host::rpc::Host::open(dir.path(), stop).unwrap();
    assert_eq!(state(dir.path()), first);
    drop(host);
}
