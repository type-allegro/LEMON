//! The time a file system keeps of a file, and how exact it is.
use std::{
    fs::Metadata,
    time::{SystemTime, UNIX_EPOCH},
};

/// A file time. The times are in the order of `at`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct FileTime {
    /// Milliseconds since the Unix epoch, negative before it.
    pub at: i64,
    /// The file system keeps whole seconds: the time has no part of a second at all. One in a
    /// thousand times of a disk that keeps them has no milliseconds either, but the rest of its
    /// second is there.
    pub whole: bool,
}

impl FileTime {
    pub fn of(time: SystemTime) -> Self {
        let (since, sign) = match time.duration_since(UNIX_EPOCH) {
            Ok(after) => (after, 1),
            Err(before) => (before.duration(), -1),
        };
        Self {
            at: sign * i64::try_from(since.as_millis()).unwrap_or(i64::MAX),
            whole: since.subsec_nanos() == 0,
        }
    }

    /// When the bytes of a file, its name or its rights changed last, where the system says it.
    #[cfg(unix)]
    pub fn changed(meta: &Metadata) -> Option<Self> {
        use std::os::unix::fs::MetadataExt;
        Some(Self {
            at: meta.ctime().saturating_mul(1000) + meta.ctime_nsec() / 1_000_000,
            whole: meta.ctime_nsec() == 0,
        })
    }

    #[cfg(not(unix))]
    pub fn changed(_: &Metadata) -> Option<Self> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn only_a_time_without_any_part_of_a_second_is_one_of_a_disk_that_keeps_whole_seconds() {
        let at = |nanos: u64| FileTime::of(UNIX_EPOCH + Duration::from_nanos(nanos));
        let whole = at(5_000_000_000);
        assert_eq!((whole.at, whole.whole), (5_000, true));
        // Its milliseconds are 000, and the write was in the middle of a second all the same.
        let chance = at(5_000_123_456);
        assert_eq!((chance.at, chance.whole), (5_000, false));
        let usual = at(5_432_000_000);
        assert_eq!((usual.at, usual.whole), (5_432, false));
        let before = FileTime::of(UNIX_EPOCH - Duration::from_millis(1_500));
        assert_eq!((before.at, before.whole), (-1_500, false));
        assert!(usual > whole);
    }
}
