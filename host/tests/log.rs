//! The log of the host of a window in a process of its own, whose standard error it takes
//! (docs/desktop.md section 16.4). The test starts itself again for that.
use lemonade_host::log;
use std::{
    env, fs,
    path::Path,
    process::{Command, Stdio},
    thread,
};

const ROOT: &str = "LEMON_TEST_LOG_ROOT";
const PLAY: &str = "LEMON_TEST_LOG_PLAY";

/// What the process of `plays` does. In the other tests there is nothing to play.
#[test]
fn child() {
    let (Ok(root), Ok(play)) = (env::var(ROOT), env::var(PLAY)) else {
        return;
    };
    log::open_for(Path::new(&root));
    let play = play.split(' ').collect::<Vec<_>>();
    match play[..] {
        ["says", who] => {
            let of = |part: usize| {
                let who = who.to_owned();
                thread::spawn(move || {
                    for n in 0..100 {
                        eprintln!("LEMON host: {who} {part} {n}");
                    }
                })
            };
            for part in [of(0), of(1), of(2)] {
                part.join().unwrap();
            }
            for _ in 0..4 {
                eprintln!("LEMON host: {who} waits.");
            }
        }
        ["crashes"] => {
            let words = "the words of a person".to_owned();
            let fixed = thread::spawn(|| panic!("A lock was left"));
            let made = thread::spawn(move || panic!("cannot cut {words}"));
            assert!(fixed.join().is_err() && made.join().is_err());
            eprintln!("LEMON host: goes on.");
        }
        #[cfg(unix)]
        ["sinks"] => {
            fn deeper(n: u64) -> u64 {
                let room = std::hint::black_box([n; 512]);
                if n == u64::MAX {
                    return n;
                }
                deeper(n + 1) + room[(n % 512) as usize]
            }
            println!("{}", deeper(0));
        }
        _ => panic!("no play"),
    }
    log::close();
}

/// Plays `play` beside others and gives whether each ended well.
fn plays(root: &Path, plays: &[&str]) -> Vec<bool> {
    let children: Vec<_> = plays
        .iter()
        .map(|play| {
            Command::new(env::current_exe().unwrap())
                .args(["--exact", "child", "--nocapture"])
                .envs([(ROOT, root.as_os_str()), (PLAY, play.as_ref())])
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap()
        })
        .collect();
    children
        .into_iter()
        .map(|child| {
            let out = child.wait_with_output().unwrap();
            // What was the standard error has nothing: the log took its place.
            assert_eq!(String::from_utf8_lossy(&out.stderr), "");
            out.status.success()
        })
        .collect()
}

/// The sentences of `host.log`. Fails for a line that does not begin with a time.
fn sentences(root: &Path) -> Vec<String> {
    let text = fs::read_to_string(root.join("logs/host.log")).unwrap();
    text.lines()
        .map(|line| {
            let (time, said) = line.split_at_checked(21).expect(line);
            assert!(time.ends_with("Z ") && &time[10..11] == "T", "{line}");
            said.to_owned()
        })
        .collect()
}

#[test]
fn what_two_hosts_say_at_once_stands_there_whole_when_they_are_gone() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(plays(dir.path(), &["says one", "says two"]), [true, true]);
    let said = sentences(dir.path());
    for who in ["one", "two"] {
        for part in 0..3 {
            let start = format!("{who} {part} ");
            let own = said.iter().filter_map(|line| line.strip_prefix(&start));
            let own: Vec<usize> = own.map(|n| n.parse().unwrap()).collect();
            assert_eq!(own, (0..100).collect::<Vec<_>>(), "{start}");
        }
        assert!(said.contains(&format!("{who} waits.")));
        assert!(said.contains(&format!("{who} waits. (3 more times)")));
    }
    assert_eq!(said.len(), 2 * (3 * 100 + 2));
}

#[test]
fn a_crash_is_told_with_its_place_and_without_what_it_worked_on() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(plays(dir.path(), &["crashes"]), [true]);
    let mut said = sentences(dir.path());
    said.sort();
    let place =
        |line: &str| line.contains("host/tests/log.rs:") || line.contains(r"host\tests\log.rs:");
    assert_eq!(said.len(), 3, "{said:?}");
    let crashes: Vec<_> = said
        .iter()
        .filter(|line| line.contains("crashed at"))
        .collect();
    assert_eq!(crashes.len(), 2, "{said:?}");
    assert!(crashes.iter().all(|line| place(line)), "{said:?}");
    assert_eq!(
        crashes
            .iter()
            .filter(|line| line.ends_with(": A lock was left"))
            .count(),
        1
    );
    assert!(said.contains(&"goes on.".to_owned()));
    assert!(!said.iter().any(|line| line.contains("person")), "{said:?}");
}

/// The runtime ends such a process at once. What it says before stands in the log.
#[cfg(unix)]
#[test]
fn the_last_words_of_a_host_without_a_stack_stand_there() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(plays(dir.path(), &["sinks"]), [false]);
    let said = sentences(dir.path());
    assert!(
        said.iter()
            .any(|line| line.contains("has overflowed its stack")),
        "{said:?}"
    );
}

#[test]
fn a_host_that_cannot_write_its_log_goes_on() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("logs"), "no folder").unwrap();
    assert_eq!(plays(dir.path(), &["says one", "crashes"]), [true, true]);
    assert_eq!(
        fs::read_to_string(dir.path().join("logs")).unwrap(),
        "no folder"
    );
}

#[cfg(unix)]
#[test]
fn only_the_person_can_read_the_logs() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(plays(dir.path(), &["says one"]), [true]);
    let rights = |path: &str| {
        fs::metadata(dir.path().join(path))
            .unwrap()
            .permissions()
            .mode()
            & 0o777
    };
    assert_eq!(rights("logs"), 0o700);
    assert_eq!(rights("logs/host.log"), 0o600);
}
