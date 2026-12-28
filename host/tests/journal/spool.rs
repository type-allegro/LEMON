//! The spool: order, bad files and crash safety.
use super::support::*;
use lemonade_host::journal::{Journal, Shared, ingest_spool, spool_counts};
use serde_json::json;
use std::fs;

fn put(root: &std::path::Path, name: &str, doc: &lemonade_host::journal::SpoolDoc) {
    let spool = root.join("spool");
    fs::create_dir_all(&spool).unwrap();
    fs::write(spool.join(name), serde_json::to_vec(doc).unwrap()).unwrap();
}

fn prompt(cwd: &std::path::Path, at: i64, text: &str) -> lemonade_host::journal::SpoolDoc {
    doc(
        "post",
        at,
        cwd,
        hook("sess-1", "UserPromptSubmit", cwd, json!({"prompt": text})),
        vec![],
    )
}

#[test]
fn files_are_ingested_in_name_order_and_deleted() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let shared = Shared::open(root.path());
    put(
        root.path(),
        "0000000000000002-1-bbbb.json",
        &prompt(&rig.main, T0 + 2, "second prompt"),
    );
    put(
        root.path(),
        "0000000000000001-1-aaaa.json",
        &prompt(&rig.main, T0 + 1, "first prompt"),
    );
    put(
        root.path(),
        "0000000000000003-1-cccc.json.tmp",
        &prompt(&rig.main, T0 + 3, "never"),
    );
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.events, report.bad), (2, 2, 0));
    assert_eq!(spool_counts(root.path()), (0, 0));
    assert!(
        root.path()
            .join("spool/0000000000000003-1-cccc.json.tmp")
            .exists()
    );
    shared
        .with(|j| {
            let ws = j.workspaces()?[0].id.clone();
            let ep = j.sessions(&ws, 5, None, None, T0 + 10)?.remove(0);
            assert_eq!(ep.title, "first prompt", "the first name is ingested first");
            let events = j.since(&ws, 0, 10, T0 + 10)?.events;
            assert_eq!(events.len(), 2);
            assert_eq!(events[0].detail["text"], "first prompt");
            assert_eq!(events[1].detail["text"], "second prompt");
            Ok(())
        })
        .unwrap();
    // A second pass finds nothing.
    assert_eq!(ingest_spool(&shared).files, 0);
}

#[test]
fn a_bad_file_moves_to_spool_bad_and_is_counted() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let shared = Shared::open(root.path());
    let spool = root.path().join("spool");
    fs::create_dir_all(&spool).unwrap();
    fs::write(spool.join("0000000000000001-1-aaaa.json"), b"{not json").unwrap();
    fs::write(
        spool.join("0000000000000002-1-aaaa.json"),
        br#"{"v":2,"source":"claude-code"}"#,
    )
    .unwrap();
    let mut wrong = prompt(&rig.main, T0, "x");
    wrong.cwd = "relative/folder".into();
    put(root.path(), "0000000000000003-1-aaaa.json", &wrong);
    put(
        root.path(),
        "0000000000000004-1-aaaa.json",
        &prompt(&rig.main, T0 + 4, "fine"),
    );
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.bad), (1, 3));
    assert_eq!(spool_counts(root.path()), (0, 3));
    assert!(spool.join("bad/0000000000000001-1-aaaa.json").exists());
    let status = shared.with(|j| j.status(Some(root.path()))).unwrap();
    assert_eq!(
        (status.spool_pending, status.spool_bad, status.workspaces),
        (0, 3, 1)
    );
}

/// Sets the modification time of a spool file to `seconds` ago.
fn aged(root: &std::path::Path, name: &str, seconds: u64) {
    let earlier = std::time::SystemTime::now() - std::time::Duration::from_secs(seconds);
    fs::File::options()
        .write(true)
        .open(root.join("spool").join(name))
        .unwrap()
        .set_modified(earlier)
        .unwrap();
}

/// `record` ends 2 s after it started, whatever it was doing: it can end with its spool file
/// written and not yet renamed. That file is an event `record` accepted. The host renames it
/// once no `record` can still be about to, and ingests it in name order with the others.
#[test]
fn a_whole_temporary_file_its_writer_left_is_ingested_in_name_order() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let shared = Shared::open(root.path());
    let spool = root.path().join("spool");
    put(
        root.path(),
        "0000000000000003-1-cccc.json",
        &prompt(&rig.main, T0 + 3, "third prompt"),
    );
    put(
        root.path(),
        "0000000000000002-1-bbbb.json.tmp",
        &prompt(&rig.main, T0 + 2, "second prompt"),
    );
    put(
        root.path(),
        "0000000000000001-1-aaaa.json",
        &prompt(&rig.main, T0 + 1, "first prompt"),
    );
    // New: its `record` may still rename it. The pass leaves it and ingests the others.
    put(
        root.path(),
        "0000000000000004-1-dddd.json.tmp",
        &prompt(&rig.main, T0 + 4, "fourth prompt"),
    );
    aged(root.path(), "0000000000000002-1-bbbb.json.tmp", 6);
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.events, report.bad), (3, 3, 0));
    assert!(!spool.join("0000000000000002-1-bbbb.json.tmp").exists());
    assert!(spool.join("0000000000000004-1-dddd.json.tmp").exists());
    let texts = || {
        shared
            .with(|j| {
                let ws = j.workspaces()?[0].id.clone();
                let events = j.since(&ws, 0, 10, T0 + 10)?.events;
                Ok(events
                    .iter()
                    .map(|e| e.detail["text"].as_str().unwrap_or("").to_owned())
                    .collect::<Vec<_>>())
            })
            .unwrap()
    };
    assert_eq!(texts(), ["first prompt", "second prompt", "third prompt"]);
    // Five seconds later the fourth has no writer either.
    aged(root.path(), "0000000000000004-1-dddd.json.tmp", 6);
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.events, report.bad), (1, 1, 0));
    assert_eq!(texts().len(), 4);
    assert_eq!(fs::read_dir(&spool).unwrap().count(), 0, "nothing is left");
    assert_eq!(ingest_spool(&shared).files, 0);
}

/// A temporary file that holds no whole document is what a writer that ended in the middle of
/// its write left. There is nothing to ingest, and the event is lost: after a minute the file
/// moves to `spool/bad` and is counted, where it was deleted unseen after ten minutes.
#[test]
fn a_temporary_file_that_is_not_a_document_is_counted_as_bad_after_a_minute() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let shared = Shared::open(root.path());
    let spool = root.path().join("spool");
    let whole = serde_json::to_vec(&prompt(&rig.main, T0 + 1, "cut short")).unwrap();
    fs::create_dir_all(&spool).unwrap();
    let cut = "0000000000000001-1-aaaa.json.tmp";
    fs::write(spool.join(cut), &whole[..whole.len() / 2]).unwrap();
    let empty = "0000000000000002-1-bbbb.json.tmp";
    fs::write(spool.join(empty), b"").unwrap();
    // A whole document that is not a spool document goes the way of a bad `.json` file.
    let other = "0000000000000003-1-cccc.json.tmp";
    fs::write(spool.join(other), br#"{"v":2,"source":"claude-code"}"#).unwrap();
    // Any other temporary name is not a spool file: left alone, deleted after ten minutes.
    fs::write(spool.join("something.tmp"), &whole).unwrap();
    fs::write(spool.join("old.tmp"), &whole).unwrap();
    for name in [cut, empty, other, "something.tmp"] {
        aged(root.path(), name, 30);
    }
    aged(root.path(), "old.tmp", 601);
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.events, report.bad), (0, 0, 1));
    assert!(spool.join("bad/0000000000000003-1-cccc.json").exists());
    assert!(spool.join(cut).exists() && spool.join(empty).exists());
    assert!(spool.join("something.tmp").exists());
    assert!(!spool.join("old.tmp").exists());
    for name in [cut, empty] {
        aged(root.path(), name, 61);
    }
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.events, report.bad), (0, 0, 2));
    assert!(spool.join("bad").join(cut).exists());
    assert!(spool.join("bad").join(empty).exists());
    assert_eq!(spool_counts(root.path()), (0, 3));
}

#[test]
fn a_crash_between_storing_and_deleting_does_not_duplicate() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let name = "0000000000000001-1-aaaa.json";
    let first = prompt(&rig.main, T0, "only once");
    {
        // The host stores the file and its name in one transaction, then dies before it
        // can delete the file.
        let mut journal = Journal::open(root.path()).unwrap();
        assert_eq!(journal.ingest_document(&first, Some(name)).unwrap(), 1);
    }
    put(root.path(), name, &first);
    // After the restart the same name is skipped, and the file is cleaned up.
    let shared = Shared::open(root.path());
    let report = ingest_spool(&shared);
    assert_eq!(report.files, 1);
    assert_eq!(report.events, 0);
    assert!(!root.path().join("spool").join(name).exists());
    shared
        .with(|j| {
            let ws = j.workspaces()?[0].id.clone();
            assert_eq!(j.since(&ws, 0, 10, T0)?.events.len(), 1);
            assert_eq!(j.sessions(&ws, 5, None, None, T0)?[0].counts.prompts, 1);
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_document_sent_without_a_file_goes_the_same_way() {
    let rig = Rig::new();
    let mut j = Journal::memory().unwrap();
    let d = prompt(&rig.main, T0, "through journal.record");
    assert_eq!(j.ingest_document(&d, None).unwrap(), 1);
    let mut bad = d.clone();
    bad.phase = "later".into();
    assert!(j.ingest_document(&bad, None).is_err());
}

/// Holds `path` so that another handle cannot delete it (Windows) or read it (Unix) until the
/// returned guard is dropped. `None` when this system cannot hold it (a Unix root reads anything).
struct Held {
    #[cfg(windows)]
    _file: fs::File,
    #[cfg(unix)]
    path: std::path::PathBuf,
}

#[cfg(windows)]
fn hold(path: &std::path::Path, share_read_only: bool) -> Option<Held> {
    use std::os::windows::fs::OpenOptionsExt;
    // Without FILE_SHARE_DELETE nobody can delete or rename the file; with share mode 0 nobody
    // can even open it.
    let file = fs::OpenOptions::new()
        .read(true)
        .share_mode(u32::from(share_read_only))
        .open(path)
        .unwrap();
    Some(Held { _file: file })
}

#[cfg(unix)]
fn hold(path: &std::path::Path, share_read_only: bool) -> Option<Held> {
    use std::os::unix::fs::PermissionsExt;
    if share_read_only {
        // Unix lets a held file be deleted; the caller simulates the lost delete.
        return Some(Held {
            path: path.to_path_buf(),
        });
    }
    fs::set_permissions(path, fs::Permissions::from_mode(0o000)).unwrap();
    fs::read(path).is_err().then(|| Held {
        path: path.to_path_buf(),
    })
}

#[cfg(unix)]
impl Drop for Held {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(0o600));
    }
}

#[test]
fn files_renamed_into_the_spool_while_the_host_lists_it_are_ingested_exactly_once() {
    use lemonade_host::journal::record_run;
    use std::sync::atomic::{AtomicBool, Ordering};
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let shared = Shared::open(root.path());
    let finished = AtomicBool::new(false);
    let count = 60;
    let (mut files, mut events) = (0, 0);
    std::thread::scope(|scope| {
        // The writer is `lemonade-host record`: a `.tmp` file written, then renamed to `.json`.
        let writer = scope.spawn(|| {
            for n in 0..count {
                let payload = hook(
                    "sess-race",
                    "UserPromptSubmit",
                    &rig.main,
                    json!({"prompt": format!("prompt {n}")}),
                );
                let bytes = serde_json::to_vec(&payload).unwrap();
                let made = record_run(
                    root.path(),
                    "claude-code",
                    "post",
                    &mut bytes.as_slice(),
                    &rig.main,
                    T0 + n,
                    7,
                )
                .unwrap();
                assert!(made.is_some());
            }
            finished.store(true, Ordering::SeqCst);
        });
        // The host lists the folder all the time, as `serve` does every 250 ms.
        let mut after_end = 0;
        while after_end < 2 {
            let report = ingest_spool(&shared);
            assert_eq!(
                report.bad, 0,
                "a file that is being renamed must never be bad"
            );
            files += report.files;
            events += report.events;
            if finished.load(Ordering::SeqCst) {
                after_end += 1;
            }
        }
        writer.join().unwrap();
    });
    assert_eq!((files, events), (60, 60));
    assert_eq!(spool_counts(root.path()), (0, 0));
    shared
        .with(|j| {
            let ws = j.workspaces()?[0].id.clone();
            let all = j.since(&ws, 0, 1000, T0 + 1000)?.events;
            assert_eq!(all.len(), 60);
            let mut texts: Vec<String> = all
                .iter()
                .map(|e| e.detail["text"].as_str().unwrap().to_owned())
                .collect();
            texts.sort();
            texts.dedup();
            assert_eq!(texts.len(), 60, "every prompt exactly once");
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_file_another_program_holds_for_a_moment_is_kept_not_moved_to_bad() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let shared = Shared::open(root.path());
    let first = "0000000000000001-1-aaaa.json";
    let second = "0000000000000002-1-aaaa.json";
    put(root.path(), first, &prompt(&rig.main, T0 + 1, "first"));
    put(root.path(), second, &prompt(&rig.main, T0 + 2, "second"));
    // Windows: a handle with share mode 0, as a virus scanner may hold. Unix: mode 000.
    let Some(held) = hold(&root.path().join("spool").join(first), false) else {
        return; // a Unix root cannot be locked out of a file
    };
    let report = ingest_spool(&shared);
    assert_eq!(
        (report.files, report.events, report.bad),
        (0, 0, 0),
        "the held file stays, and the pass stops so that the order is kept"
    );
    assert_eq!(spool_counts(root.path()), (2, 0));
    drop(held);
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.events, report.bad), (2, 2, 0));
    assert_eq!(spool_counts(root.path()), (0, 0));
    shared
        .with(|j| {
            let ws = j.workspaces()?[0].id.clone();
            let events = j.since(&ws, 0, 10, T0 + 10)?.events;
            assert_eq!(events[0].detail["text"], "first");
            assert_eq!(events[1].detail["text"], "second");
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_file_that_cannot_be_deleted_after_it_was_stored_is_not_stored_twice() {
    // The state a host killed between storing and deleting leaves, reached the way Windows
    // reaches it without a kill: the delete fails because another handle holds the file.
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let name = "0000000000000001-1-aaaa.json";
    put(root.path(), name, &prompt(&rig.main, T0, "only once"));
    let path = root.path().join("spool").join(name);
    let shared = Shared::open(root.path());
    let held = hold(&path, true).unwrap();
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.events), (1, 1));
    if path.exists() {
        // Windows: the delete failed and the file is still there.
        assert_eq!(spool_counts(root.path()), (1, 0));
    } else {
        // Unix: nothing blocks a delete. Put the file back, as if the delete never happened.
        put(root.path(), name, &prompt(&rig.main, T0, "only once"));
    }
    drop(held);
    drop(shared);
    // The host starts again.
    let shared = Shared::open(root.path());
    let report = ingest_spool(&shared);
    assert_eq!((report.files, report.events, report.bad), (1, 0, 0));
    assert!(!path.exists());
    assert_eq!(ingest_spool(&shared).files, 0);
    shared
        .with(|j| {
            let ws = j.workspaces()?[0].id.clone();
            assert_eq!(j.since(&ws, 0, 10, T0)?.events.len(), 1);
            assert_eq!(j.sessions(&ws, 5, None, None, T0)?[0].counts.prompts, 1);
            Ok(())
        })
        .unwrap();
}
