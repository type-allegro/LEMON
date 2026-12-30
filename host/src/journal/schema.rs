//! The journal database: `<root>/journal.sqlite`, WAL, separate from the project store.
//!
//! Schema version 2 is the data model of docs/extension.md section 3 (contract 2): sessions,
//! one episode per instruction under them, events with a stable `id` beside their `seq`, and the
//! tables of section 22.3. Version 3 adds the tables of the app (docs/desktop.md section 9.2), which
//! the modules that own them name. The version is kept in `meta` (key `schema`) and in
//! `user_version`. A journal of an older version is migrated once, in one transaction, when it is
//! opened: one of contract 1 by `migrate.rs` (section 3.4), one of version 2 by the new tables.
use super::migrate::{self, Migration};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OpenFlags, OptionalExtension, config::DbConfig};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

/// The schema version of this host.
pub const VERSION: i64 = 3;

/// Creates every table that is missing. The migration of a contract 1 journal runs it too, after it
/// moved the old tables aside, so the tables it keeps (`versions`, `decisions`, ...) stay as they
/// are.
pub(super) fn create(db: &Connection) -> Result<()> {
    for tables in [
        TABLES,
        crate::app::store::TABLES,
        crate::app::events::TABLES,
        crate::approval::asks::TABLES,
        crate::plan::store::TABLES,
    ] {
        db.execute_batch(tables)?;
    }
    add_columns(db)
}

/// Every table of schema 2.
///
/// The tables a later slice fills (steps, approvals, questions, usage, risks, reverts, controls,
/// transcripts and the code Runs) hold the fields of their records in section 22.2; nested values
/// are JSON text.
const TABLES: &str = "
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value INTEGER NOT NULL) WITHOUT ROWID;
INSERT OR IGNORE INTO meta(key, value) VALUES ('seq', 0);
CREATE TABLE IF NOT EXISTS workspaces(
  id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, name TEXT NOT NULL, seq INTEGER NOT NULL,
  next_episode INTEGER NOT NULL DEFAULT 1, next_decision INTEGER NOT NULL DEFAULT 1,
  next_run INTEGER NOT NULL DEFAULT 1);
-- Latest flow index change per workspace, sequenced with the journal's other mutations.
CREATE TABLE IF NOT EXISTS flow_changes(
  workspace TEXT PRIMARY KEY, revision INTEGER NOT NULL, seq INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS trees(
  workspace TEXT NOT NULL, path TEXT NOT NULL, gitdir TEXT, branch TEXT,
  PRIMARY KEY(workspace, path)) WITHOUT ROWID;

-- `link` of a session is the coded reason its connection to the agent was lost (section 11.6).
-- One agent conversation, or a person's or git's span (section 3.1). `number` is the number
-- the session's first episode takes. `title_set`, `checks`, `last_edit` and `day` are the
-- host's own bookkeeping.
CREATE TABLE IF NOT EXISTS sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, actor TEXT NOT NULL,
  tool TEXT NOT NULL, agent_session TEXT, number INTEGER NOT NULL,
  title TEXT NOT NULL, title_set INTEGER NOT NULL, model TEXT, tree TEXT NOT NULL, branch TEXT,
  state TEXT NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL, ended INTEGER,
  prompts INTEGER NOT NULL, edits INTEGER NOT NULL, commands INTEGER NOT NULL,
  failures INTEGER NOT NULL, checks TEXT NOT NULL, last_edit INTEGER NOT NULL,
  origin TEXT NOT NULL, control TEXT, process TEXT, run TEXT, usage TEXT,
  plan TEXT NOT NULL DEFAULT '[]', now TEXT, risk INTEGER NOT NULL DEFAULT 0,
  hooks_missing INTEGER NOT NULL DEFAULT 0, day INTEGER NOT NULL, seq INTEGER NOT NULL,
  link TEXT);
CREATE INDEX IF NOT EXISTS sessions_seq ON sessions(workspace, seq);
CREATE INDEX IF NOT EXISTS sessions_updated ON sessions(workspace, updated);
CREATE INDEX IF NOT EXISTS sessions_key ON sessions(actor, agent_session, workspace);
-- The channels that reported each session (section 3.3).
CREATE TABLE IF NOT EXISTS session_channels(
  session INTEGER NOT NULL, channel TEXT NOT NULL, first_seq INTEGER NOT NULL,
  PRIMARY KEY(session, channel)) WITHOUT ROWID;
-- The work one instruction started inside a session (section 3.1).
CREATE TABLE IF NOT EXISTS episodes(
  id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER NOT NULL, workspace TEXT NOT NULL,
  session INTEGER NOT NULL, actor TEXT NOT NULL, title TEXT NOT NULL, instruction INTEGER,
  via TEXT, state TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER,
  edits INTEGER NOT NULL, commands INTEGER NOT NULL, failures INTEGER NOT NULL,
  checks TEXT NOT NULL, last_edit INTEGER NOT NULL, seq INTEGER NOT NULL,
  -- When the conversation ended in its turn. A line of the transcript that is read after that says
  -- how the turn really ended (section 11).
  cut INTEGER);
CREATE INDEX IF NOT EXISTS episodes_seq ON episodes(workspace, seq);
CREATE INDEX IF NOT EXISTS episodes_session ON episodes(session, started);
CREATE INDEX IF NOT EXISTS episodes_number ON episodes(workspace, number);
-- The episode before or after another one of its session, and the one that runs: every new event
-- of a long session asks for them.
CREATE INDEX IF NOT EXISTS episodes_order ON episodes(session);
CREATE INDEX IF NOT EXISTS episodes_running ON episodes(session) WHERE state='running';
-- `id` is the `seq` an event got when it was created and never changes; `seq` is the `seq` of
-- its newest change (section 3.1). `episode` is null before the session's first instruction.
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, workspace TEXT NOT NULL,
  session INTEGER NOT NULL, episode INTEGER, at INTEGER NOT NULL, actor TEXT NOT NULL,
  kind TEXT NOT NULL, summary TEXT NOT NULL, summary_code TEXT, files TEXT NOT NULL,
  detail TEXT NOT NULL, call TEXT, confidence TEXT, step INTEGER);
CREATE INDEX IF NOT EXISTS events_seq ON events(workspace, seq);
CREATE INDEX IF NOT EXISTS events_session ON events(session, seq);
CREATE INDEX IF NOT EXISTS events_time ON events(session, at);
CREATE INDEX IF NOT EXISTS events_episode ON events(episode, seq);
CREATE INDEX IF NOT EXISTS events_placed ON events(episode, at);
CREATE INDEX IF NOT EXISTS events_kind ON events(workspace, kind, at);
-- The prompts of a session in their order and by their time, and its models in their order.
CREATE INDEX IF NOT EXISTS events_prompt ON events(session) WHERE kind='prompt';
CREATE INDEX IF NOT EXISTS events_prompts ON events(session, at) WHERE kind='prompt';
CREATE INDEX IF NOT EXISTS events_model ON events(session) WHERE kind='model';
CREATE INDEX IF NOT EXISTS events_subagent ON events(session) WHERE kind='subagent';
-- The events of a tool call: a call that edits several files has one for each.
CREATE INDEX IF NOT EXISTS events_call ON events(call) WHERE call IS NOT NULL;
-- The events of a session in the order they were stored. SQLite takes it only for a statement that
-- says `id>0` itself: with an index on all of `(session, id)` it leaves better ones for others.
CREATE INDEX IF NOT EXISTS events_before ON events(session) WHERE id>0;
-- The events of a project by their time, for a scan alone: it says `id>0` as well.
CREATE INDEX IF NOT EXISTS events_day ON events(workspace, at, seq) WHERE id>0;
-- The event that tells a signal, which is written again when the signal learns its command.
CREATE INDEX IF NOT EXISTS events_risk ON events(json_extract(detail, '$.signal.id'))
  WHERE kind='risk';
-- One tool call, one event, whichever channels report it (section 3.3).
CREATE TABLE IF NOT EXISTS calls(
  session INTEGER NOT NULL, call TEXT NOT NULL, event INTEGER NOT NULL,
  PRIMARY KEY(session, call)) WITHOUT ROWID;
-- The texts LEMON sent to an agent, by hash, each with the prompt event it is stored as (section
-- 3.3); the same words sent twice are two prompts. `closed` is when the turn a prompt was sent in
-- ended, or the session did, and null until then.
CREATE TABLE IF NOT EXISTS sent_texts(
  session INTEGER NOT NULL, text TEXT NOT NULL, event INTEGER NOT NULL, closed INTEGER,
  PRIMARY KEY(session, text, event)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS calls_event ON calls(session, event);

CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID;
-- `missing` of a version: 1 when the path held no file then (its hash is the one of the empty
-- text), 0 when it held one, null when that is not known (a version of an older LEMON).
CREATE TABLE IF NOT EXISTS versions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, tree TEXT NOT NULL,
  path TEXT NOT NULL, seq INTEGER NOT NULL, event INTEGER, hash TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'baseline', missing INTEGER);
CREATE INDEX IF NOT EXISTS versions_path ON versions(workspace, tree, path, id);
-- Which channel (`hook`, `stream`, `transcript`) reported a prompt LEMON sent, and when.
CREATE TABLE IF NOT EXISTS prompt_reports(
  event INTEGER NOT NULL, channel TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(event, channel)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS provenance(version INTEGER PRIMARY KEY, runs TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS line_events(
  workspace TEXT NOT NULL, path TEXT NOT NULL, text TEXT NOT NULL, event INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS line_events_text ON line_events(workspace, path, text, event);
CREATE TABLE IF NOT EXISTS commits(
  workspace TEXT NOT NULL, sha TEXT NOT NULL, event INTEGER NOT NULL,
  PRIMARY KEY(workspace, sha)) WITHOUT ROWID;
-- `session` is the session the decision belongs to, `episode` the episode of its event.
CREATE TABLE IF NOT EXISTS decisions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER NOT NULL, workspace TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, status TEXT NOT NULL, actor TEXT NOT NULL,
  episode INTEGER, event INTEGER, rationale TEXT, paths TEXT NOT NULL,
  supersedes INTEGER, replaced_by INTEGER, created INTEGER NOT NULL, confirmed INTEGER,
  seq INTEGER NOT NULL, session INTEGER);
CREATE INDEX IF NOT EXISTS decisions_seq ON decisions(workspace, seq);
CREATE TABLE IF NOT EXISTS decision_changes(
  change TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL) WITHOUT ROWID;
-- `episode` of a baseline holds the session of the pre-tool hook that stored it (its contract 1
-- name; section 4.8).
CREATE TABLE IF NOT EXISTS baselines(
  version INTEGER PRIMARY KEY, episode INTEGER, at INTEGER NOT NULL);
-- The files of a tree that Connect wrote (section 4.14), as the scan of section 4.8 last saw their
-- records: a Disconnect deletes its record, and the bytes it puts back are LEMON's too.
CREATE TABLE IF NOT EXISTS connect_files(
  workspace TEXT NOT NULL, tree TEXT NOT NULL, path TEXT NOT NULL, existed INTEGER NOT NULL,
  before_sha256 TEXT NOT NULL, after_sha256 TEXT NOT NULL,
  PRIMARY KEY(workspace, tree, path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS spool_files(name TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
-- The end of a command event first reported at its start (a stream's or a transcript's tool call):
-- `at` is when a channel reported its end, null while it runs. The scan of section 4.8 credits a
-- change to the command whose run holds it; a command first reported at its end has no row.
CREATE TABLE IF NOT EXISTS command_ends(event INTEGER PRIMARY KEY, at INTEGER);
-- When a pre-tool hook reported that a command starts. Until a channel reports the call (then
-- `calls` has it) no event names it, and the scan leaves what it writes to its own scan.
CREATE TABLE IF NOT EXISTS command_starts(
  session INTEGER NOT NULL, call TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(session, call)) WITHOUT ROWID;
-- When a call of a called conversation ran, as its transcript says it: not while it waited for an
-- answer. `ended` is null while it runs, and `behind` is 1 once it has a result and its command goes
-- on without it (docs/desktop.md section 6.7).
CREATE TABLE IF NOT EXISTS call_times(
  session INTEGER NOT NULL, call TEXT NOT NULL, began INTEGER NOT NULL, ended INTEGER,
  behind INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(session, call)) WITHOUT ROWID;
-- The calls a transcript told of and has not said to have started, where it says so of each (Claude
-- Code's `call-started`): the agent asks about them where it runs, with or without a request in LEMON.
CREATE TABLE IF NOT EXISTS call_waits(
  session INTEGER NOT NULL, call TEXT NOT NULL, PRIMARY KEY(session, call)) WITHOUT ROWID;

-- Interpretation steps (section 9.1).
CREATE TABLE IF NOT EXISTS steps(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, session INTEGER NOT NULL,
  episode INTEGER, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  text_code TEXT, provenance TEXT NOT NULL, source TEXT NOT NULL, kind_by TEXT NOT NULL,
  status TEXT, items TEXT NOT NULL DEFAULT '[]', events TEXT NOT NULL DEFAULT '[]',
  supersedes INTEGER, seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS steps_seq ON steps(workspace, seq);
CREATE INDEX IF NOT EXISTS steps_session ON steps(session, id);
CREATE INDEX IF NOT EXISTS steps_episode ON steps(episode, session);
CREATE INDEX IF NOT EXISTS steps_placed ON steps(episode, at);
CREATE INDEX IF NOT EXISTS steps_text ON steps(session, text, episode);
-- Tool approvals and LEMON rules (sections 8.1 and 8.4).
CREATE TABLE IF NOT EXISTS approvals(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session INTEGER NOT NULL, episode INTEGER,
  tool TEXT NOT NULL, kind TEXT NOT NULL, tool_name TEXT NOT NULL, call TEXT, link TEXT,
  title TEXT NOT NULL, detail TEXT NOT NULL, risk TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL, decision TEXT, reason TEXT, rule TEXT, requested INTEGER NOT NULL,
  decided INTEGER, decided_by TEXT, seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS approvals_seq ON approvals(workspace, seq);
CREATE INDEX IF NOT EXISTS approvals_state ON approvals(state, requested);
CREATE INDEX IF NOT EXISTS approvals_call ON approvals(session, call);
CREATE TABLE IF NOT EXISTS approval_rules(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, agent TEXT NOT NULL, tool_name TEXT NOT NULL,
  match TEXT NOT NULL, session INTEGER, risk TEXT NOT NULL DEFAULT '[]',
  created INTEGER NOT NULL, removed INTEGER, seq INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0, last INTEGER);
CREATE INDEX IF NOT EXISTS approval_rules_workspace ON approval_rules(workspace, seq);
-- Questions of `ask_decision` (section 10.3).
CREATE TABLE IF NOT EXISTS questions(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session INTEGER NOT NULL, episode INTEGER,
  question TEXT NOT NULL, options TEXT NOT NULL DEFAULT '[]', default_value TEXT, why TEXT,
  key TEXT, state TEXT NOT NULL, answer TEXT, option INTEGER, decision INTEGER,
  asked INTEGER NOT NULL, answered INTEGER, seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS questions_seq ON questions(workspace, seq);
-- Sessions an import still fills (section 11.5): the transcript, the time of its last line, and what
-- the lines stored so far say of the session, which shows as ended meanwhile.
CREATE TABLE IF NOT EXISTS imports(
  session INTEGER PRIMARY KEY, path TEXT NOT NULL, last INTEGER NOT NULL,
  state TEXT, updated INTEGER, ended INTEGER, episode INTEGER);
-- Transcript cursors (section 11.1).
CREATE TABLE IF NOT EXISTS transcripts(
  path TEXT PRIMARY KEY, session INTEGER, tool TEXT NOT NULL, offset INTEGER NOT NULL,
  head TEXT, lines INTEGER NOT NULL, updated INTEGER NOT NULL,
  skipped INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS transcripts_session ON transcripts(session);
-- One model call's usage increment (section 17.1).
CREATE TABLE IF NOT EXISTS usage_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, session INTEGER NOT NULL,
  episode INTEGER, event INTEGER, at INTEGER NOT NULL, model TEXT, source TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0,
  reasoning INTEGER NOT NULL DEFAULT 0, cost_usd REAL, seq INTEGER NOT NULL,
  cache_write_5m INTEGER NOT NULL DEFAULT 0, cache_write_1h INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS usage_events_session ON usage_events(session, at);
CREATE INDEX IF NOT EXISTS usage_events_seq ON usage_events(workspace, seq);
CREATE INDEX IF NOT EXISTS usage_events_metric ON usage_events(session) WHERE source='otlp-metric';
-- The same call told by two channels (section 17.2), by its counts.
CREATE INDEX IF NOT EXISTS usage_events_call
  ON usage_events(session, cache_read, input, cache_write, source);
-- The sums of `usage_events` for each model of a session, so that a new call does not have all of
-- them read again (section 17.1). `first` is the first row of the model. `cost` and `rest` are the
-- cost and what rounding took from it, as SQLite's own `SUM` keeps them. The triggers of
-- `usage_sums` below hold them; a session without a row here is summed by `usage::store` once.
CREATE TABLE IF NOT EXISTS usage_sums(
  session INTEGER NOT NULL, model TEXT NOT NULL, first INTEGER NOT NULL,
  input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL, reasoning INTEGER NOT NULL, cache_write_5m INTEGER NOT NULL,
  cache_write_1h INTEGER NOT NULL, costs INTEGER NOT NULL, cost REAL NOT NULL, rest REAL NOT NULL,
  PRIMARY KEY(session, model)) WITHOUT ROWID;
-- When the agent of a session last told its running totals, and where its process began to count
-- (section 17.2).
CREATE TABLE IF NOT EXISTS usage_marks(
  session INTEGER NOT NULL, mark TEXT NOT NULL, value INTEGER NOT NULL,
  PRIMARY KEY(session, mark)) WITHOUT ROWID;
-- Risk signals (section 16.2).
CREATE TABLE IF NOT EXISTS risks(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session INTEGER, kind TEXT NOT NULL,
  severity TEXT NOT NULL, text TEXT NOT NULL, event INTEGER, approval TEXT, path TEXT,
  command TEXT, at INTEGER NOT NULL, seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS risks_session ON risks(session, at);
CREATE INDEX IF NOT EXISTS risks_seq ON risks(workspace, seq);
-- The signals of an event, which is asked for each risk a command has.
CREATE INDEX IF NOT EXISTS risks_event ON risks(event) WHERE event IS NOT NULL;
-- Applied reverts (section 13.5). A preview is a pure read and is not stored.
CREATE TABLE IF NOT EXISTS reverts(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, change TEXT NOT NULL UNIQUE,
  target TEXT NOT NULL, digest TEXT NOT NULL, files TEXT NOT NULL, session INTEGER,
  episode INTEGER, result TEXT NOT NULL, at INTEGER NOT NULL, seq INTEGER NOT NULL);
-- Pause, stop and messages for observed sessions (section 4.13).
CREATE TABLE IF NOT EXISTS controls(
  id INTEGER PRIMARY KEY AUTOINCREMENT, session INTEGER NOT NULL, action TEXT NOT NULL,
  text TEXT, state TEXT NOT NULL, at INTEGER NOT NULL, delivered INTEGER, seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS controls_session ON controls(session, id);
-- Code Runs (section 14), on the model of docs/runtime.md.
CREATE TABLE IF NOT EXISTS coderuns(
  id TEXT PRIMARY KEY, number INTEGER NOT NULL, workspace TEXT NOT NULL, title TEXT NOT NULL,
  task TEXT NOT NULL, task_sha256 TEXT NOT NULL, base TEXT NOT NULL, verify TEXT,
  state TEXT NOT NULL, stage TEXT NOT NULL, block TEXT, hold INTEGER NOT NULL,
  interrupted INTEGER NOT NULL, merge TEXT NOT NULL, verification TEXT, disposition TEXT,
  applied TEXT, successor TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  last_event INTEGER NOT NULL, seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS coderuns_seq ON coderuns(workspace, seq);
CREATE TABLE IF NOT EXISTS coderun_agents(
  run TEXT NOT NULL, id TEXT NOT NULL, letter TEXT NOT NULL, tool TEXT NOT NULL, model TEXT,
  extra TEXT, worktree TEXT NOT NULL, branch TEXT NOT NULL, state TEXT NOT NULL,
  attempts INTEGER NOT NULL, session INTEGER, result TEXT, verify TEXT,
  PRIMARY KEY(run, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS coderun_attempts(
  run TEXT NOT NULL, agent TEXT NOT NULL, number INTEGER NOT NULL, state TEXT NOT NULL,
  session INTEGER, pid INTEGER, started INTEGER, ended INTEGER, exit TEXT, reason TEXT,
  PRIMARY KEY(run, agent, number)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS coderun_events(
  run TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL,
  data TEXT NOT NULL, PRIMARY KEY(run, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS coderun_commands(
  command TEXT PRIMARY KEY, run TEXT, method TEXT NOT NULL, digest TEXT NOT NULL,
  result TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS coderun_approvals(
  run TEXT NOT NULL, command TEXT NOT NULL, state TEXT NOT NULL, files TEXT NOT NULL,
  result TEXT, at INTEGER NOT NULL, PRIMARY KEY(run, command)) WITHOUT ROWID;
-- Change IDs of contract 2 commands: method, params digest and the stored result.
CREATE TABLE IF NOT EXISTS commands(
  change TEXT PRIMARY KEY, method TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL,
  at INTEGER NOT NULL) WITHOUT ROWID;
";

fn table_exists(db: &Connection, name: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |r| r.get(0),
    )?)
}

/// The schema version a database was written with: `meta.schema`, else `user_version`
/// (contract 1 kept it only there), 0 for a new file.
pub fn version_of(db: &Connection) -> Result<i64> {
    let user: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if !table_exists(db, "meta")? {
        return Ok(user);
    }
    let stored: Option<i64> = db
        .query_row("SELECT value FROM meta WHERE key='schema'", [], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(stored.unwrap_or(user))
}

/// Whether a newer LEMON wrote the store at `path`. One that is not there or cannot be read is none:
/// opening it says what is wrong with it. The store and its WAL stay as they are, also when the newer
/// LEMON was killed and left a WAL that nobody took over yet.
pub(super) fn is_newer(path: &Path) -> bool {
    // Nobody is waited for here: opening the store does that.
    let version = |db: rusqlite::Result<Connection>| -> Result<i64> {
        let db = db?;
        db.busy_timeout(Duration::ZERO)?;
        version_of(&db)
    };
    let newer = |db| version(db).is_ok_and(|version| version > VERSION);
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
        | OpenFlags::SQLITE_OPEN_NOFOLLOW
        | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    // The file alone, for which SQLite makes no other file.
    if as_it_is(path).is_some_and(|uri| {
        newer(Connection::open_with_flags(
            uri,
            flags | OpenFlags::SQLITE_OPEN_URI,
        ))
    }) {
        return true;
    }
    let beside = |end: &str| {
        let mut name = path.as_os_str().to_owned();
        name.push(end);
        PathBuf::from(name)
    };
    if !beside("-wal").metadata().is_ok_and(|wal| wal.len() > 0) {
        return false;
    }
    // What the WAL holds is in the file only later. The connection moves nothing of it when it closes, and
    // has the index of it for itself, so no file is made: the caller holds the lock of the data folder.
    let own =
        OpenFlags::SQLITE_OPEN_READ_WRITE | flags.difference(OpenFlags::SQLITE_OPEN_READ_ONLY);
    let alone = version(Connection::open_with_flags(path, own).and_then(|db| {
        db.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
        db.pragma_update(None, "locking_mode", "EXCLUSIVE")?;
        Ok(db)
    }));
    match alone {
        Ok(version) => version > VERSION,
        // Somebody looks into the store at this moment, with a tool of their own for example, or nobody may
        // write it. The index is theirs, or was left; a connection that only reads takes part in it.
        Err(_) => newer(Connection::open_with_flags(path, flags)),
    }
}

/// The name under which SQLite reads `path` as a file that nobody changes: it looks at no WAL then.
fn as_it_is(path: &Path) -> Option<String> {
    #[cfg(unix)]
    let bytes = std::os::unix::ffi::OsStrExt::as_bytes(path.as_os_str()).to_vec();
    #[cfg(windows)]
    let bytes = {
        let path = path.to_str()?.replace('\\', "/");
        // One on another computer begins with two slashes of its own, which are no host of the address.
        let before = if path.starts_with("//") { "//" } else { "/" };
        format!("{before}{path}").into_bytes()
    };
    let mut uri = "file:".to_owned();
    for byte in bytes {
        match byte {
            b'/' | b':' | b'.' | b'-' | b'_' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' => {
                uri.push(char::from(byte));
            }
            _ => uri.push_str(&format!("%{byte:02X}")),
        }
    }
    uri.push_str("?immutable=1");
    Some(uri)
}

pub(super) fn set_version(db: &Connection) -> Result<()> {
    db.execute(
        "INSERT INTO meta(key, value) VALUES ('schema', ?1)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [VERSION],
    )?;
    db.execute_batch(&format!("PRAGMA user_version={VERSION}"))?;
    Ok(())
}

/// Columns that version 2 got after its first journals were written: `TABLES` makes them in a new
/// file, and a file without them gets them here, with null or 0 in the rows it has. An older
/// LEMON reads such a file as before.
const ADDED: [(&str, &str, &str); 18] = [
    ("versions", "missing", "INTEGER"),
    ("transcripts", "skipped", "INTEGER NOT NULL DEFAULT 0"),
    ("transcripts", "hidden", "INTEGER NOT NULL DEFAULT 0"),
    ("sessions", "link", "TEXT"),
    ("episodes", "cut", "INTEGER"),
    (
        "usage_events",
        "cache_write_5m",
        "INTEGER NOT NULL DEFAULT 0",
    ),
    (
        "usage_events",
        "cache_write_1h",
        "INTEGER NOT NULL DEFAULT 0",
    ),
    ("sessions", "subagent", "INTEGER NOT NULL DEFAULT 0"),
    ("call_times", "behind", "INTEGER NOT NULL DEFAULT 0"),
    ("plan_changes", "task", "TEXT"),
    ("plan_steps", "minutes", "REAL"),
    ("plan_steps", "undone", "INTEGER"),
    ("called", "begun", "INTEGER"),
    ("called", "since", "INTEGER"),
    ("asks", "handed", "INTEGER NOT NULL DEFAULT 1"),
    ("asides", "title", "TEXT"),
    ("approval_rules", "used", "INTEGER NOT NULL DEFAULT 0"),
    ("approval_rules", "last", "INTEGER"),
];

fn add_columns(db: &Connection) -> Result<()> {
    for (table, column, kind) in ADDED {
        let known: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
            [table, column],
            |r| r.get(0),
        )?;
        if known {
            continue;
        }
        db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {kind}"))?;
        // What the rules answered before they were counted (docs/inside.md section 6).
        if (table, column) == ("approval_rules", "last") {
            db.execute_batch(
                "UPDATE approval_rules SET used=known.used, last=known.last
                 FROM (SELECT rule, count(*) AS used, max(decided) AS last FROM approvals
                       WHERE decided_by='rule' GROUP BY rule) AS known
                 WHERE known.rule=approval_rules.id",
            )?;
        }
    }
    // The deletions since a `seq`, for the count of section 16.1.
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS versions_missing ON versions(seq) WHERE missing=1",
    )?;
    // The files a command deleted (docs/desktop.md section 9).
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS versions_gone ON versions(event) WHERE missing=1",
    )?;
    // Whether an edit of the person is one of a revert, which is asked for each of them.
    db.execute_batch("CREATE INDEX IF NOT EXISTS reverts_episode ON reverts(episode)")?;
    // The step a conversation touched last, which is asked for each of them at every report.
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS plan_changes_step ON plan_changes(plan, step, conversation)",
    )?;
    db.execute_batch(&usage_sums())?;
    Ok(())
}

/// The triggers that keep the table `usage_sums`, whoever writes a call, an older LEMON too: a new
/// call and new counts of one are added to the sums of the session that has some. A call that goes or
/// gets another model takes the sums away, and the next reader makes them again.
fn usage_sums() -> String {
    let add = |sign: &str, row: &str| {
        let counts: String = [
            "input",
            "output",
            "cache_read",
            "cache_write",
            "reasoning",
            "cache_write_5m",
            "cache_write_1h",
        ]
        .iter()
        .map(|count| format!("{count}={count}{sign}{row}.{count}, "))
        .collect();
        let more = format!("COALESCE({sign}{row}.cost_usd, 0.0)");
        format!(
            "UPDATE usage_sums SET {counts}first=MIN(first, {row}.id),
               costs=costs{sign}({row}.cost_usd IS NOT NULL), cost=cost+{more},
               rest=rest+CASE WHEN ABS(cost)>ABS({more}) THEN (cost-(cost+{more}))+{more}
                 ELSE ({more}-(cost+{more}))+cost END
             WHERE session={row}.session AND model=COALESCE({row}.model, '')"
        )
    };
    let (new, old) = (add("+", "NEW"), add("-", "OLD"));
    format!(
        "CREATE TRIGGER IF NOT EXISTS usage_sums_new AFTER INSERT ON usage_events
         WHEN EXISTS(SELECT 1 FROM usage_sums WHERE session=NEW.session) BEGIN
           INSERT INTO usage_sums
             SELECT NEW.session, COALESCE(NEW.model, ''), NEW.id, 0, 0, 0, 0, 0, 0, 0, 0, 0.0, 0.0
             WHERE NOT EXISTS(SELECT 1 FROM usage_sums
               WHERE session=NEW.session AND model=COALESCE(NEW.model, ''));
           {new};
         END;
         CREATE TRIGGER IF NOT EXISTS usage_sums_counts AFTER UPDATE OF input, output, cache_read,
           cache_write, reasoning, cost_usd, cache_write_5m, cache_write_1h ON usage_events BEGIN
           {old};
           {new};
         END;
         CREATE TRIGGER IF NOT EXISTS usage_sums_moved AFTER UPDATE OF id, session, model
           ON usage_events BEGIN
           DELETE FROM usage_sums WHERE session IN (OLD.session, NEW.session);
         END;
         CREATE TRIGGER IF NOT EXISTS usage_sums_gone AFTER DELETE ON usage_events BEGIN
           DELETE FROM usage_sums WHERE session=OLD.session;
         END;"
    )
}

/// Creates or migrates the schema. Returns what a migration of a contract 1 journal did, or
/// `None` when there was nothing to migrate.
fn init(db: &mut Connection) -> Result<Option<Migration>> {
    let found = version_of(db)?;
    ensure!(found <= VERSION, "The journal was written by a newer LEMON");
    // IMMEDIATE takes the write lock at BEGIN, so a connection that finds another one writing
    // waits for busy_timeout; a read that is upgraded to a write fails at once instead.
    let write = rusqlite::TransactionBehavior::Immediate;
    if found == 1 {
        let tx = db.transaction_with_behavior(write)?;
        let migration = migrate::contract1(&tx)?;
        tx.commit()?;
        return Ok(Some(migration));
    }
    let tx = db.transaction_with_behavior(write)?;
    create(&tx)?;
    set_version(&tx)?;
    tx.commit()?;
    Ok(None)
}

/// How long a connection waits for a lock another connection holds.
const BUSY: std::time::Duration = std::time::Duration::from_millis(5000);

pub fn open(path: &Path) -> Result<(Connection, Option<Migration>)> {
    // Without SQLite's lock around every call: a `Connection` is used by one thread at a time.
    let mut db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    // Before the first statement: setting the journal mode needs a lock too, and a second
    // connection (another process ingesting, or opening at the same moment) is waited for.
    db.busy_timeout(BUSY)?;
    leave_wal(&db, true)?;
    // Switching a new file to WAL needs a lock the busy handler is not asked about when another
    // connection switches it at the same moment: look again until the other one is done.
    let began = std::time::Instant::now();
    let mode: String = loop {
        match db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0)) {
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::DatabaseBusy && began.elapsed() < BUSY =>
            {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            other => break other?,
        }
    };
    ensure!(mode == "wal", "SQLite WAL unavailable");
    // What a savepoint takes back is kept in memory. In a file it costs two writes for every page that
    // an event touches: a sixth of the time a long transcript takes (docs/desktop.md section 6.2).
    db.execute_batch("PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY;")?;
    keep_statements(&db);
    let migration = init(&mut db)?;
    Ok((db, migration))
}

/// Whether the last connection that closes leaves the WAL as it is. SQLite writes it into the store
/// then and deletes it, also when the store is damaged: neither would be what was there. So it stays
/// until the store has proven whole, and when it turns out later that it is not.
pub(super) fn leave_wal(db: &Connection, leave: bool) -> Result<()> {
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, leave)?;
    Ok(())
}

pub fn memory() -> Result<Connection> {
    let mut db = Connection::open_in_memory()?;
    keep_statements(&db);
    init(&mut db)?;
    Ok(db)
}

/// How many prepared statements a connection keeps: all it has. The code outside the tests has about
/// 450 places that keep one, some with a few forms of their text, and one line of a transcript passes
/// through the journal, `risk::catch_up`, `steps::catch_up` and the usage records. With fewer (rusqlite
/// keeps 16 unless told otherwise) they push each other out and are compiled again on their next use.
pub const STATEMENTS: usize = 512;

fn keep_statements(db: &Connection) {
    db.set_prepared_statement_cache_capacity(STATEMENTS);
    // Without it SQLite compiles a kept statement again whenever a parameter that is compared with a
    // column of a partial index gets another value: most of what a line of a transcript runs.
    let _ = db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_QPSG, true);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[cfg(windows)]
    #[test]
    fn a_store_on_another_computer_has_an_address_too() {
        let address = |path: &str| as_it_is(Path::new(path)).unwrap();
        assert_eq!(
            address(r"\\server\share\a b\journal.sqlite"),
            "file:////server/share/a%20b/journal.sqlite?immutable=1"
        );
        assert_eq!(
            address(r"C:\Users\p\journal.sqlite"),
            "file:/C:/Users/p/journal.sqlite?immutable=1"
        );
    }

    /// Somebody else has the store open, and what it says of its version is in the WAL alone.
    #[test]
    fn a_newer_store_is_known_at_once_while_somebody_else_has_it_open() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("journal.sqlite");
        let other = Connection::open(&path).unwrap();
        other
            .execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
                 CREATE TABLE meta(key TEXT PRIMARY KEY, value) WITHOUT ROWID;",
            )
            .unwrap();
        for version in [VERSION, VERSION + 1] {
            other
                .execute(
                    "INSERT OR REPLACE INTO meta VALUES ('schema', ?1)",
                    [version],
                )
                .unwrap();
            let began = Instant::now();
            assert_eq!(is_newer(&path), version > VERSION, "{version}");
            assert!(
                began.elapsed() < Duration::from_secs(1),
                "{:?}",
                began.elapsed()
            );
        }
        drop(other);
        assert!(is_newer(&path));
    }

    /// A killed LEMON left its WAL and the index, and the store may not be written any more.
    #[cfg(unix)]
    #[test]
    fn a_newer_store_is_known_when_nobody_may_write_it() {
        use std::{fs, os::unix::fs::PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let (path, left) = (dir.path().join("journal.sqlite"), dir.path().join("left"));
        let other = Connection::open(&path).unwrap();
        other
            .execute_batch(&format!(
                "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
                 CREATE TABLE meta(key TEXT PRIMARY KEY, value) WITHOUT ROWID;
                 INSERT INTO meta VALUES ('schema', {});",
                VERSION + 1
            ))
            .unwrap();
        fs::create_dir(&left).unwrap();
        for end in ["", "-wal", "-shm"] {
            let name = format!("journal.sqlite{end}");
            fs::copy(dir.path().join(&name), left.join(&name)).unwrap();
            fs::set_permissions(left.join(&name), fs::Permissions::from_mode(0o444)).unwrap();
        }
        assert!(is_newer(&left.join("journal.sqlite")));
    }

    /// A statement prepared before 200 others is still the same compiled statement: the cache
    /// holds more than one transaction uses.
    fn keeps_statements(db: &Connection) {
        let first = "SELECT value FROM meta WHERE key='seq'";
        db.prepare_cached(first)
            .unwrap()
            .query_row([], |r| r.get::<_, i64>(0))
            .unwrap();
        for i in 0..200 {
            db.prepare_cached(&format!("SELECT {i}")).unwrap();
        }
        let again = db.prepare_cached(first).unwrap();
        assert!(
            again.get_status(rusqlite::StatementStatus::Run) > 0,
            "the statement was compiled again"
        );
    }

    /// Opens the file at the same moment from many threads: whoever is second waits for the
    /// first one's setup instead of failing with "database is locked".
    #[test]
    fn many_connections_opening_a_new_journal_at_once_all_open_it() {
        for round in 0..20 {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("journal.sqlite");
            let gate = std::sync::Arc::new(std::sync::Barrier::new(8));
            let opens: Vec<_> = (0..8)
                .map(|_| {
                    let (path, gate) = (path.clone(), gate.clone());
                    std::thread::spawn(move || {
                        gate.wait();
                        open(&path).map(|_| ()).map_err(|e| format!("{e:#}"))
                    })
                })
                .collect();
            for open in opens {
                open.join()
                    .unwrap()
                    .unwrap_or_else(|e| panic!("round {round}: {e}"));
            }
        }
    }

    /// Another connection holds a write transaction (an ingest of another process): opening an
    /// existing journal, or a file that is still being set up, waits for it.
    #[test]
    fn opening_the_journal_waits_for_a_write_transaction_of_another_connection() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("journal.sqlite");
        drop(open(&path).unwrap());
        for existing in [true, false] {
            let target = if existing {
                path.clone()
            } else {
                dir.path().join("fresh.sqlite")
            };
            let holder = Connection::open(&target).unwrap();
            let mode: String = holder
                .query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))
                .unwrap();
            assert_eq!(mode, "wal");
            holder.execute_batch("BEGIN IMMEDIATE").unwrap();
            let began = std::time::Instant::now();
            let opener = {
                let target = target.clone();
                std::thread::spawn(move || open(&target).map(|_| ()).map_err(|e| format!("{e:#}")))
            };
            std::thread::sleep(Duration::from_millis(400));
            holder.execute_batch("COMMIT").unwrap();
            opener
                .join()
                .unwrap()
                .unwrap_or_else(|e| panic!("existing={existing}: {e}"));
            assert!(began.elapsed() >= Duration::from_millis(390));
        }
    }

    /// A file an older LEMON made has the rows it had, and the columns that came later.
    #[test]
    fn a_file_without_the_later_columns_gets_them_at_its_next_opening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("journal.sqlite");
        let (db, _) = open(&path).unwrap();
        db.execute_batch(
            "INSERT INTO usage_events(workspace, session, at, source, cache_write, seq)
               VALUES ('w', 1, 5, 'stream', 200, 1)",
        )
        .unwrap();
        for (table, column, _) in ADDED {
            db.execute_batch(&format!(
                "DROP INDEX IF EXISTS versions_missing; DROP INDEX IF EXISTS versions_gone;
                 DROP TRIGGER IF EXISTS usage_sums_new; DROP TRIGGER IF EXISTS usage_sums_counts;
                 ALTER TABLE {table} DROP COLUMN {column}"
            ))
            .unwrap();
        }
        drop(db);
        let (db, _) = open(&path).unwrap();
        let kept: (i64, i64, i64) = db
            .query_row(
                "SELECT cache_write, cache_write_5m, cache_write_1h FROM usage_events",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(kept, (200, 0, 0));
        for (table, column, _) in ADDED {
            db.prepare(&format!("SELECT {column} FROM {table}"))
                .unwrap_or_else(|e| panic!("{table}.{column}: {e}"));
        }
    }

    #[test]
    fn a_journal_keeps_more_prepared_statements_than_one_transaction_uses() {
        keeps_statements(&memory().unwrap());
        let dir = tempfile::tempdir().unwrap();
        let (db, _) = open(&dir.path().join("journal.sqlite")).unwrap();
        keeps_statements(&db);
    }
}
