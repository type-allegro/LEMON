//! The day's `git` session (docs/extension.md section 5.3): a day starts at midnight on the clock of
//! the computer the host runs on, not at midnight UTC, and the sessions stored by the UTC day keep
//! their own.
use crate::{
    support::*,
    zone::{LOS_ANGELES, SEOUL, in_zone},
};

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
/// 2026-12-22 00:00 in Seoul: 15:00 UTC of the day before.
const MIDNIGHT: i64 = 1_797_865_200_000;

struct Rep {
    rig: Rig,
    commits: usize,
}

impl Rep {
    fn new() -> Self {
        Self {
            rig: Rig::new(),
            commits: 0,
        }
    }

    /// A commit the extension reported at `at`; answers the session it went to.
    fn commit(&mut self, at: i64) -> i64 {
        self.commits += 1;
        let sha = format!("{:07x}", 0xa00_0000 + self.commits);
        let root = self.rig.main.to_string_lossy().into_owned();
        self.rig
            .journal
            .record_git(&root, &sha, "Release", "HEAD -> main", &[], at)
            .unwrap();
        self.number("SELECT session FROM events WHERE kind='commit' ORDER BY id DESC LIMIT 1")
    }

    fn number(&self, sql: &str) -> i64 {
        self.rig
            .journal
            .db_for_tests()
            .query_row(sql, [], |r| r.get(0))
            .unwrap()
    }

    fn starts_at(&self, session: i64, at: i64) {
        self.rig
            .journal
            .db_for_tests()
            .execute("UPDATE sessions SET started=?2 WHERE id=?1", [session, at])
            .unwrap();
    }
}

#[test]
fn a_days_commits_share_a_session_from_midnight_to_midnight_on_the_hosts_clock() {
    let test = "day::a_days_commits_share_a_session_from_midnight_to_midnight_on_the_hosts_clock";
    if in_zone(SEOUL, test) {
        let mut rep = Rep::new();
        let night = rep.commit(MIDNIGHT - 10 * MIN);
        let first = rep.commit(MIDNIGHT + 10 * MIN);
        assert_ne!(night, first, "23:50 and 00:10 are two days");
        // 09:00 in Seoul is midnight UTC.
        assert_eq!(rep.commit(MIDNIGHT + 8 * HOUR + 50 * MIN), first);
        assert_eq!(rep.commit(MIDNIGHT + 9 * HOUR + 10 * MIN), first);
        assert_eq!(rep.commit(MIDNIGHT + 23 * HOUR + 59 * MIN), first);
        assert_ne!(rep.commit(MIDNIGHT + 24 * HOUR), first);
        // Reported late: the commit goes to its own day.
        assert_eq!(rep.commit(MIDNIGHT - 5 * MIN), night);
    }
    if in_zone(LOS_ANGELES, test) {
        // 00:00 in Los Angeles is 08:00 UTC; its evening is the next day in UTC.
        let midnight = MIDNIGHT + 17 * HOUR;
        let mut rep = Rep::new();
        let day = rep.commit(midnight + 9 * HOUR);
        assert_eq!(rep.commit(midnight + 20 * HOUR), day);
        assert_ne!(rep.commit(midnight - HOUR), day);
    }
}

#[test]
fn a_session_stored_by_the_utc_day_keeps_its_start_and_its_commits() {
    if !in_zone(
        SEOUL,
        "day::a_session_stored_by_the_utc_day_keeps_its_start_and_its_commits",
    ) {
        return;
    }
    let mut rep = Rep::new();
    // The UTC day from 09:00 yesterday to 09:00 today, as a host before this rule kept it.
    let old = rep.commit(MIDNIGHT - 13 * HOUR);
    let row = format!(
        "SELECT started * 1000 + (SELECT COUNT(*) FROM events WHERE session={old}) FROM sessions WHERE id={old}"
    );
    let before = rep.number(&row);
    // This morning's commit is not of that day any more, and changes nothing of it.
    let today = rep.commit(MIDNIGHT + 8 * HOUR);
    assert_ne!(today, old);
    assert_eq!(rep.number(&row), before);

    // Two stored sessions of one day here, 00:30 and 09:30, on either side of midnight UTC: they
    // stay two, and the day goes on in the one that was open.
    let mut rep = Rep::new();
    let early = rep.commit(MIDNIGHT - 20 * HOUR);
    let late = rep.commit(MIDNIGHT + 9 * HOUR + 30 * MIN);
    rep.starts_at(early, MIDNIGHT + 30 * MIN);
    assert_eq!(rep.commit(MIDNIGHT + 11 * HOUR), late);
    assert_eq!(
        rep.number("SELECT COUNT(*) FROM sessions WHERE actor='git'"),
        2
    );
}
