//! What the host needs of the settings (docs/desktop.md section 9, `app.settings`).
use super::store;
use crate::api::{ApiResult, ErrorKind, fail};
use anyhow::Result;
use rusqlite::Connection;
use serde::Serialize;

const CODEX_WAIT: &str = "codexWaitMs";
/// How long a permission of Codex can wait in the window before its own question comes.
const CODEX_WAITS: [i64; 4] = [30_000, 60_000, 120_000, 300_000];
const CODEX_WAIT_FIRST: i64 = 60_000;

/// `HostSettings` of `shared/app.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct HostSettings {
    #[serde(rename = "codexWaitMs")]
    pub codex_wait_ms: i64,
}

/// The settings as they are stored. A value that is none of the four counts as not set.
pub fn read(db: &Connection) -> Result<HostSettings> {
    let stored = store::setting::<i64>(db, CODEX_WAIT)?;
    Ok(HostSettings {
        codex_wait_ms: stored
            .filter(|ms| CODEX_WAITS.contains(ms))
            .unwrap_or(CODEX_WAIT_FIRST),
    })
}

pub fn check(codex_wait_ms: i64) -> ApiResult<()> {
    if CODEX_WAITS.contains(&codex_wait_ms) {
        return Ok(());
    }
    Err(fail(
        ErrorKind::Invalid,
        "codexWaitMs must be 30000, 60000, 120000 or 300000.",
    ))
}

pub fn set(db: &Connection, codex_wait_ms: i64) -> Result<()> {
    store::set_setting(db, CODEX_WAIT, &codex_wait_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wait_is_one_of_the_four_and_a_strange_one_is_not_used() {
        let journal = crate::journal::Journal::memory().unwrap();
        let db = journal.db();
        assert_eq!(read(db).unwrap().codex_wait_ms, 60_000);
        for ms in CODEX_WAITS {
            check(ms).unwrap();
            set(db, ms).unwrap();
            assert_eq!(read(db).unwrap().codex_wait_ms, ms);
        }
        for ms in [0, -1, 45_000, 300_001] {
            assert_eq!(check(ms).unwrap_err().kind, ErrorKind::Invalid, "{ms}");
        }
        set(db, 1).unwrap();
        assert_eq!(read(db).unwrap().codex_wait_ms, 60_000);
    }
}
