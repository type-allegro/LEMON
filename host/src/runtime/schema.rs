//! The tables of the run ledger (docs/runtime.md, section 7).
use rusqlite::Connection;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS runtime_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    base_revision INTEGER NOT NULL,
    base_fingerprint TEXT NOT NULL,
    base_snapshot TEXT NOT NULL,
    proposal TEXT NOT NULL,
    spec TEXT NOT NULL,
    writes TEXT NOT NULL,
    state TEXT NOT NULL,
    hold INTEGER NOT NULL,
    interrupted INTEGER NOT NULL,
    cancel TEXT,
    rejection TEXT,
    disposition TEXT,
    rechecks TEXT,
    superseded_by TEXT,
    last_seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_by_project ON runs(project, created_at);
CREATE TABLE IF NOT EXISTS run_tasks (
    run_id TEXT NOT NULL,
    role TEXT NOT NULL,
    state TEXT NOT NULL,
    assignment TEXT,
    attempt TEXT,
    attempts INTEGER NOT NULL,
    PRIMARY KEY (run_id, role)
);
CREATE TABLE IF NOT EXISTS run_attempts (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    role TEXT NOT NULL,
    number INTEGER NOT NULL,
    provider TEXT,
    model TEXT,
    state TEXT NOT NULL,
    packet_sha256 TEXT,
    queued_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    pid INTEGER,
    exit_code INTEGER,
    failure TEXT,
    UNIQUE (run_id, role, number)
);
CREATE INDEX IF NOT EXISTS run_attempts_by_run ON run_attempts(run_id);
CREATE TABLE IF NOT EXISTS run_packets (
    attempt_id TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    packet TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_results (
    attempt_id TEXT PRIMARY KEY,
    digest TEXT NOT NULL,
    result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_artifacts (
    attempt_id TEXT NOT NULL,
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (attempt_id, path)
);
CREATE TABLE IF NOT EXISTS run_joins (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    \"join\" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_joins_by_run ON run_joins(run_id);
CREATE TABLE IF NOT EXISTS run_verifications (
    attempt_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    verification TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_verifications_by_run ON run_verifications(run_id);
CREATE TABLE IF NOT EXISTS run_events (
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS run_observations (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    run_id TEXT NOT NULL,
    attempt_id TEXT,
    observation TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_observations_by_project ON run_observations(project, seq);
CREATE TABLE IF NOT EXISTS run_commands (
    command TEXT PRIMARY KEY,
    method TEXT NOT NULL,
    digest TEXT NOT NULL,
    run_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_approvals (
    run_id TEXT PRIMARY KEY,
    change_id TEXT NOT NULL UNIQUE,
    command TEXT NOT NULL,
    requested_at INTEGER NOT NULL,
    history TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending','applied')),
    result TEXT
);
";

/// Rows of these tables are never updated or deleted.
const IMMUTABLE: [&str; 8] = [
    "run_packets",
    "run_results",
    "run_artifacts",
    "run_joins",
    "run_verifications",
    "run_events",
    "run_observations",
    "run_commands",
];

/// Creates every table and the guards that keep immutable rows immutable.
/// Safe to call again and again.
pub fn ensure_schema(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(SCHEMA)?;
    for table in IMMUTABLE {
        for action in ["UPDATE", "DELETE"] {
            db.execute_batch(&format!(
                "CREATE TRIGGER IF NOT EXISTS {table}_no_{lower} BEFORE {action} ON {table}
                 BEGIN SELECT RAISE(ABORT, 'immutable'); END;",
                lower = action.to_lowercase()
            ))?;
        }
    }
    db.execute(
        "INSERT OR IGNORE INTO runtime_meta (key, value) VALUES ('schema', '1')",
        [],
    )?;
    Ok(())
}
