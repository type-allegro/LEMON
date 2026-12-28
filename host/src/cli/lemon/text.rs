//! Small text helpers of the `lemonade` command.
use std::path::{Path, PathBuf};

/// A path without the verbatim prefix Windows adds to canonical paths.
pub fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// A path as the same folder is always spelled, to compare two of them: `/` separators, no
/// verbatim prefix, and a Windows path without regard to case. The path decides, not this
/// computer, because it may be a paired host's.
pub fn key(path: &str) -> String {
    let slashed = path.replace('\\', "/");
    // `\\?\C:\a` is `C:\a`, and `\\?\UNC\pc\share` is `\\pc\share`.
    let bare = match slashed.strip_prefix("//?/") {
        Some(rest) => match rest.strip_prefix("UNC/") {
            Some(share) => format!("//{share}"),
            None => rest.to_owned(),
        },
        None => slashed,
    };
    let trimmed = bare.trim_end_matches('/');
    if of_windows(&bare) {
        trimmed.to_lowercase()
    } else {
        trimmed.to_owned()
    }
}

/// Whether a path is absolute on the computer of some host: `/home/a`, `C:\Users\a`, `\\pc\share`.
pub fn absolute_on_a_host(path: &str) -> bool {
    path.starts_with('/') || of_windows(path)
}

/// Whether a path is an absolute one of Windows: a drive with its slash, or a network share.
fn of_windows(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with(r"\\")
        || path.starts_with("//")
        || (bytes.first().is_some_and(u8::is_ascii_alphabetic)
            && bytes.get(1) == Some(&b':')
            && matches!(bytes.get(2), Some(b'\\' | b'/')))
}

/// A path with forward slashes, as events and files name them.
pub fn slashed(path: &Path) -> String {
    plain(path).to_string_lossy().replace('\\', "/")
}

/// `2026-12-20 14:03:09` in UTC.
pub fn clock(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rest = secs.rem_euclid(86_400);
    let (year, month, day) = civil(days);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

/// `2026-12-20` on the person's clock.
pub fn day(ms: i64) -> String {
    clock(ms + utc_offset(ms) * 1000)[..10].to_owned()
}

/// How far the person's clock is ahead of UTC at `ms`, in seconds.
#[cfg(unix)]
fn utc_offset(ms: i64) -> i64 {
    let at = ms.div_euclid(1000) as libc::time_t;
    // SAFETY: `tm` is plain data, valid when zeroed.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    // SAFETY: both pointers live through the call, and `localtime_r` writes `tm` only.
    if unsafe { libc::localtime_r(&raw const at, &raw mut tm) }.is_null() {
        return 0;
    }
    tm.tm_gmtoff
}

/// As above. Windows applies the daylight saving of today, which is right for the time it is
/// asked about: now.
#[cfg(windows)]
fn utc_offset(ms: i64) -> i64 {
    use windows_sys::Win32::{Foundation::FILETIME, Storage::FileSystem::FileTimeToLocalFileTime};
    // FILETIME counts steps of 100 ns from 1601-01-01.
    const UNIX_EPOCH: i64 = 116_444_736_000_000_000;
    let utc = ms.saturating_mul(10_000).saturating_add(UNIX_EPOCH);
    let from = FILETIME {
        dwLowDateTime: utc as u32,
        dwHighDateTime: (utc >> 32) as u32,
    };
    let mut to = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    // SAFETY: both structures live through the call.
    if unsafe { FileTimeToLocalFileTime(&raw const from, &raw mut to) } == 0 {
        return 0;
    }
    let local = i64::from(to.dwHighDateTime) << 32 | i64::from(to.dwLowDateTime);
    (local - utc) / 10_000_000
}

/// Days since 1970-01-01 to a date of the proleptic Gregorian calendar.
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// A number with its thousands apart: `61,204`.
pub fn grouped(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// The first line of a text, cut to `max` characters.
pub fn one_line(text: &str, max: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        line
    } else {
        let cut: String = line.chars().take(max.saturating_sub(1)).collect();
        format!("{cut}…")
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_dates_and_times() {
        assert_eq!(clock(0), "1970-01-01 00:00:00");
        assert_eq!(clock(1_800_000_000_000), "2027-01-15 08:00:00");
        assert_eq!(clock(1_000_000_000_123), "2001-09-09 01:46:40");
        assert_eq!(clock(951_782_400_000), "2000-02-29 00:00:00");
        assert_eq!(clock(-1000), "1969-12-31 23:59:59");
    }

    #[test]
    fn compares_folders_and_cuts_lines() {
        assert_eq!(key(r"/a\b\"), key("/a/b"));
        assert_eq!(key(r"C:\Users\A\"), key("c:/users/a"));
        assert_eq!(key(r"\\PC\Share"), key("//pc/share"));
        assert_ne!(key("/home/A"), key("/home/a"));
        for verbatim in [r"\\?\C:\Users\A", "//?/C:/Users/A/", r"\\?\c:\users\a"] {
            assert_eq!(key(verbatim), "c:/users/a", "{verbatim}");
        }
        assert_eq!(key(r"\\?\UNC\PC\Share\"), key(r"\\pc\share"));
        assert_eq!(one_line("a  b\n c", 10), "a b c");
        assert_eq!(one_line("abcdef", 4), "abc…");
    }
}
