//! Many transactions of the journal in one commit (docs/extension.md section 5.1).
use super::{Journal, internal, records::go_past, rows};
use crate::api::ApiResult;

impl Journal {
    /// Runs `body` with all its transactions in one, which reaches the disk with one write: a
    /// thousand small ones wait for a thousand. Each of them is still stored whole or not at all, and
    /// those before one that failed stay. The usage records of its sessions are summed once, at the
    /// end. Inside another batch it is a part of that one.
    pub(crate) fn batch<R>(
        &mut self,
        body: impl FnOnce(&mut Journal) -> ApiResult<R>,
    ) -> ApiResult<R> {
        /// Takes everything back when the body panics or the commit fails.
        struct Open<'a> {
            journal: &'a mut Journal,
            stored: bool,
        }
        impl Drop for Open<'_> {
            fn drop(&mut self) {
                if self.stored {
                    return;
                }
                // After some errors, a full disk for one, SQLite took it back by itself.
                if !self.journal.db.is_autocommit() {
                    let _ = self.journal.db.execute_batch("ROLLBACK");
                }
                self.journal.whole = false;
                self.journal.scans_from = 0;
                self.journal.forget_unstored();
            }
        }
        if !self.db.is_autocommit() {
            return body(self);
        }
        self.db.execute_batch("BEGIN IMMEDIATE").map_err(internal)?;
        let mut open = Open {
            journal: self,
            stored: false,
        };
        go_past(&open.journal.db, open.journal.told).map_err(internal)?;
        let before = rows::current_seq(&open.journal.db).map_err(internal)?;
        let records = crate::usage::store::Later::begin();
        let out = body(open.journal);
        records.end(&open.journal.db).map_err(internal)?;
        rows::tell(&open.journal.db, before).map_err(internal)?;
        if let Err(error) = open.journal.db.execute_batch("COMMIT") {
            open.journal.keep_reason(&error.into());
            return Err(internal(()));
        }
        open.stored = true;
        out
    }
}

/// Lets the next `times` commits of `c` fail, as on a full disk: what they held is taken back.
#[cfg(test)]
pub(crate) fn fail_commits(c: &rusqlite::Connection, times: usize) {
    use std::{
        ffi::{c_int, c_void},
        sync::atomic::{AtomicUsize, Ordering},
    };
    unsafe extern "C" fn refused(left: *mut c_void) -> c_int {
        // Sound: `left` is the counter leaked below.
        let left = unsafe { &*left.cast::<AtomicUsize>() };
        let one = left.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1));
        c_int::from(one.is_ok())
    }
    let left: &'static AtomicUsize = Box::leak(Box::new(AtomicUsize::new(times)));
    let left = std::ptr::from_ref(left).cast_mut().cast::<c_void>();
    // Sound: the connection is open, and both the function and the counter live as long as it.
    unsafe {
        rusqlite::ffi::sqlite3_commit_hook(c.handle(), Some(refused), left);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::{DrivenSession, Fact};
    use serde_json::Value;
    use std::path::Path;

    struct Rig {
        _dir: tempfile::TempDir,
        journal: Journal,
        session: i64,
    }

    /// A journal in memory with one session.
    fn rig() -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let repo = std::fs::canonicalize(dir.path()).unwrap();
        std::fs::create_dir(repo.join(".git")).unwrap();
        std::fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let mut journal = Journal::memory().unwrap();
        let session = session(&mut journal, &repo);
        Rig {
            _dir: dir,
            journal,
            session,
        }
    }

    fn session(journal: &mut Journal, repo: &Path) -> i64 {
        journal.open_workspace(repo.to_str().unwrap()).unwrap();
        journal
            .driven_create(&DrivenSession {
                cwd: repo,
                actor: "claude-code",
                agent_session: Some("s"),
                title: String::new(),
                model: None,
                process: Value::Null,
                run: None,
                at: 1,
            })
            .unwrap()
    }

    fn prompt(journal: &mut Journal, session: i64, text: &str, at: i64) -> ApiResult<()> {
        let text = text.to_owned();
        journal.transcript_facts(session, at, &[Fact::Prompt { id: None, text }])
    }

    fn prompts(journal: &Journal) -> Vec<String> {
        let mut stmt = journal
            .db()
            .prepare("SELECT title FROM episodes ORDER BY id")
            .unwrap();
        let rows = stmt.query_map([], |r| r.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    }

    #[test]
    fn a_part_that_fails_is_taken_back_alone() {
        let mut rig = rig();
        let s = rig.session;
        let out = rig.journal.batch(|j| {
            prompt(j, s, "One", 1_000)?;
            let failed = j.transact(|c| -> anyhow::Result<()> {
                c.execute("UPDATE episodes SET title='Lost'", [])?;
                anyhow::bail!("not this one")
            });
            assert!(failed.is_err());
            // A batch inside a batch is a part of it.
            j.batch(|j| prompt(j, s, "Two", 5_000))?;
            Err::<(), _>(internal(()))
        });
        assert!(out.is_err(), "the error of the body is returned");
        assert_eq!(
            prompts(&rig.journal),
            ["One", "Two"],
            "what was stored stays"
        );
        assert!(rig.journal.db().is_autocommit());
    }

    #[test]
    fn a_batch_whose_commit_fails_leaves_nothing() {
        let mut rig = rig();
        let s = rig.session;
        prompt(&mut rig.journal, s, "Before", 1_000).unwrap();
        fail_commits(rig.journal.db(), 1);
        let command = |j: &mut Journal, at: i64| {
            let call = format!("call-{at}");
            let run = Fact::Command {
                call: call.clone(),
                command: "npm run build".into(),
                shell: None,
                subagent: None,
            };
            let end = Fact::CommandEnd {
                call,
                exit: Some(0),
                failed: false,
                output: String::new(),
                duration: Some(10),
                declined: false,
            };
            j.driven_facts(s, at, &[run, end])
        };
        let failed = rig.journal.batch(|j| {
            prompt(j, s, "Lost", 5_000)?;
            command(j, 6_000)
        });
        assert!(failed.is_err());
        assert_eq!(prompts(&rig.journal), ["Before"]);
        assert_eq!(rig.journal.scans_waiting(), 0, "nor a look for its changes");
        // The next one is stored.
        rig.journal
            .batch(|j| {
                prompt(j, s, "After", 7_000)?;
                command(j, 8_000)
            })
            .unwrap();
        assert_eq!(prompts(&rig.journal), ["Before", "After"]);
        assert_eq!(rig.journal.scans_waiting(), 1);
    }

    #[test]
    fn every_commit_tells_whoever_shows_the_session() {
        use crate::steps::{Parsed, classify};
        /// Whether `change` made the row of the session newer than all that was stored before it.
        fn told(rig: &mut Rig, change: impl FnOnce(&mut Journal, i64)) -> bool {
            let before = rows::current_seq(rig.journal.db()).unwrap();
            change(&mut rig.journal, rig.session);
            let sql = "SELECT seq FROM sessions WHERE id=?1";
            let row = rig.journal.db().query_row(sql, [rig.session], |r| r.get(0));
            row.unwrap_or(0) > before
        }
        fn last_words(j: &mut Journal, session: i64, text: &str, at: i64) {
            let steps = vec![classify::done(text, at).unwrap()];
            let parsed = Parsed {
                steps,
                ..Parsed::default()
            };
            j.transact(|c| crate::steps::record_parsed(c, session, &parsed))
                .unwrap();
        }
        let mut rig = rig();
        assert!(told(&mut rig, |j, s| prompt(j, s, "Fix it", 1_000).unwrap()));
        // A step that comes after the last event of its turn.
        assert!(told(&mut rig, |j, s| last_words(
            j,
            s,
            "The tests pass now.",
            2_000
        )));
        assert!(told(&mut rig, |j, s| {
            j.batch(|j| {
                last_words(j, s, "It is ready.", 3_000);
                Ok(())
            })
            .unwrap();
        }));
        // A late report that changes an event.
        assert!(told(&mut rig, |j, _| {
            j.transact(|c| {
                let seq = rows::next_seq(c)?;
                Ok(c.execute(
                    "UPDATE events SET detail='{}', seq=?1 WHERE kind='prompt'",
                    [seq],
                )?)
            })
            .unwrap();
        }));
        // A turn before the newest one that turns out to have been stopped.
        assert!(told(&mut rig, |j, s| prompt(j, s, "And that", 4_000).unwrap()));
        assert!(told(&mut rig, |j, _| {
            j.transact(|c| {
                let seq = rows::next_seq(c)?;
                Ok(c.execute(
                    "UPDATE episodes SET state='interrupted', seq=?1
                     WHERE id=(SELECT MIN(id) FROM episodes)",
                    [seq],
                )?)
            })
            .unwrap();
        }));
        // A question, and its end.
        let ask = crate::question::Ask::of(&serde_json::json!({ "question": "Which limit?" }));
        let mut asked = String::new();
        assert!(told(&mut rig, |j, s| {
            let sql = "SELECT workspace FROM sessions WHERE id=?1";
            let workspace: String = j.db().query_row(sql, [s], |r| r.get(0)).unwrap();
            let question =
                j.transact(|c| crate::question::insert(c, &workspace, s, None, &ask, 5_000));
            asked = question.unwrap().id;
        }));
        assert!(told(&mut rig, |j, _| {
            j.transact(|c| crate::question::close(c, &asked, "expired", 6_000))
                .unwrap();
        }));
        // An assumption, and its end by the revert of another episode.
        assert!(told(&mut rig, |j, s| {
            j.transact(|c| {
                let seq = rows::next_seq(c)?;
                Ok(c.execute(
                    "INSERT INTO decisions(number, workspace, key, value, status, actor, paths,
                       created, seq, session)
                     SELECT 1, workspace, 'Reset', 'Monthly', 'assumption', actor, '[]', 7000, ?2, id
                     FROM sessions WHERE id=?1",
                    [s, seq],
                )?)
            })
            .unwrap();
        }));
        assert!(told(&mut rig, |j, _| {
            j.transact(|c| {
                let seq = rows::next_seq(c)?;
                Ok(c.execute("UPDATE decisions SET status='retired', seq=?1", [seq])?)
            })
            .unwrap();
        }));
        // Nothing new: nobody reads it again.
        assert!(!told(&mut rig, |j, _| j.transact(|_| Ok(())).unwrap()));
    }

    #[test]
    fn a_batch_that_panics_leaves_nothing() {
        let mut rig = rig();
        let s = rig.session;
        let journal = &mut rig.journal;
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            journal.batch(|j| -> ApiResult<()> {
                prompt(j, s, "Lost", 1_000)?;
                panic!("in the middle")
            })
        }));
        assert!(panicked.is_err());
        assert!(rig.journal.db().is_autocommit(), "the journal is free");
        prompt(&mut rig.journal, s, "After", 2_000).unwrap();
        assert_eq!(prompts(&rig.journal), ["After"]);
    }
}
