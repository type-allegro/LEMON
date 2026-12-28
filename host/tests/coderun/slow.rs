//! A git of the tests' own on the host's PATH: slow, held or failing as the test says
//! (`wrapper/git.rs`). The rig's own git calls and the clients never use it.
use super::support::{Client, Rig, wait_for};
use serde_json::Value;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
    time::{Duration, Instant},
};

/// How long `lemonade-host client` waits for a reply (host/src/transport.rs, `RPC_TIMEOUT`).
pub const REPLY_LIMIT: Duration = Duration::from_secs(30);

const SOURCE: &str = include_str!("wrapper/git.rs");
const EXE: &str = if cfg!(windows) { "git.exe" } else { "git" };

/// The folder of the wrapper, compiled once with the rustc beside the cargo that runs the tests.
fn wrapper() -> &'static Path {
    static BUILT: OnceLock<PathBuf> = OnceLock::new();
    BUILT.get_or_init(|| {
        let key = lemonade_host::domain::digest(SOURCE.as_bytes());
        let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("git-{}", &key[..16]));
        if dir.join(EXE).exists() {
            return dir;
        }
        fs::create_dir_all(&dir).unwrap();
        let mine = dir.join(format!("build-{}", std::process::id()));
        fs::create_dir_all(&mine).unwrap();
        let source = mine.join("main.rs");
        fs::write(&source, SOURCE).unwrap();
        let beside = Path::new(env!("CARGO")).with_file_name(if cfg!(windows) {
            "rustc.exe"
        } else {
            "rustc"
        });
        let rustc = if beside.exists() {
            beside
        } else {
            PathBuf::from("rustc")
        };
        let out = Command::new(rustc)
            .args(["--edition", "2024", "-C", "debuginfo=0", "-o"])
            .arg(mine.join(EXE))
            .arg(&source)
            .current_dir(&mine)
            .output()
            .expect("rustc runs");
        assert!(
            out.status.success(),
            "the git wrapper did not compile: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        // Another test process may have put its own there meanwhile: the same program.
        if fs::rename(mine.join(EXE), dir.join(EXE)).is_err() {
            assert!(dir.join(EXE).exists(), "the git wrapper is in place");
        }
        let _ = fs::remove_dir_all(&mine);
        dir
    })
}

fn real_git() -> PathBuf {
    let path = env::var_os("PATH").unwrap_or_default();
    env::split_paths(&path)
        .map(|dir| dir.join(EXE))
        .find(|file| file.is_file())
        .expect("git is on PATH")
}

/// The rules and the log of one rig's git.
pub struct SlowGit {
    dir: PathBuf,
}

impl SlowGit {
    /// Puts the wrapper on the PATH of the host `rig` starts next, with no rule yet.
    pub fn on(rig: &mut Rig) -> SlowGit {
        let dir = rig.base.join("git-rules");
        fs::create_dir_all(&dir).unwrap();
        let path = env::var_os("PATH").unwrap_or_default();
        let all = std::iter::once(wrapper().to_path_buf()).chain(env::split_paths(&path));
        rig.more_env = vec![
            (
                "PATH",
                env::join_paths(all).unwrap().to_string_lossy().into_owned(),
            ),
            ("LEMON_TEST_GIT", dir.display().to_string()),
            ("LEMON_TEST_REAL_GIT", real_git().display().to_string()),
        ];
        let git = SlowGit { dir };
        git.rules(&[]);
        git
    }

    /// Sets the rules of `wrapper/git.rs`; none lets every call through.
    pub fn rules(&self, rules: &[&str]) {
        // Replaced in one step: a call never reads half a file.
        let next = self.dir.join("rules.next");
        fs::write(&next, rules.join("\n")).unwrap();
        wait_for(Duration::from_secs(5), "the rules replaced", || {
            fs::rename(&next, self.dir.join("rules")).ok()
        });
    }

    fn log(&self) -> Vec<(String, String, String)> {
        fs::read_to_string(self.dir.join("log"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| {
                let mut parts = l.splitn(4, '\t');
                let _at = parts.next()?;
                Some((
                    parts.next()?.to_owned(),
                    parts.next()?.to_owned(),
                    parts.next()?.to_owned(),
                ))
            })
            .collect()
    }

    /// The git calls of Runs so far, oldest first.
    pub fn calls(&self) -> Vec<String> {
        self.log()
            .into_iter()
            .filter(|(who, kind, _)| who == "run" && kind == "call")
            .map(|(_, _, line)| line)
            .collect()
    }

    /// Waits until `count` calls with `text` in them are held.
    pub fn held(&self, text: &str, count: usize) {
        wait_for(Duration::from_secs(60), &format!("git {text} held"), || {
            let held = self
                .log()
                .iter()
                .filter(|(_, kind, line)| kind == "held" && line.contains(text))
                .count();
            (held >= count).then_some(())
        });
    }

    /// Ends the held calls without running git, as if each had been killed.
    pub fn abandon(&self) {
        let flag = self.dir.join("abandon");
        fs::write(&flag, "").unwrap();
        wait_for(Duration::from_secs(30), "the held calls ended", || {
            let log = self.log();
            let count = |kind: &str| log.iter().filter(|(_, k, _)| k == kind).count();
            (count("held") == count("left")).then_some(())
        });
        self.rules(&[]);
        fs::remove_file(&flag).unwrap();
    }
}

/// Sends one request and returns its answer and how long it took. The client gives a reply up
/// after `REPLY_LIMIT`, and then this panics with the git calls made meanwhile.
pub fn answered(
    client: &mut Client,
    git: &SlowGit,
    method: &str,
    params: Value,
) -> (Result<Value, Value>, Duration) {
    let before = git.calls().len();
    let started = Instant::now();
    let answer = client.try_rpc(method, params, REPLY_LIMIT + Duration::from_secs(5));
    let took = started.elapsed();
    let calls = git.calls().split_off(before);
    let list: Vec<String> = calls
        .iter()
        .map(|c| c.chars().take(90).collect::<String>())
        .collect();
    let Some(answer) = answer else {
        panic!(
            "no answer to {method} within the reply limit; {} git calls after {took:.1?}:\n{}",
            list.len(),
            list.join("\n")
        );
    };
    eprintln!(
        "{method} answered after {took:.1?}; {} git calls started meanwhile:\n  {}",
        list.len(),
        list.join("\n  ")
    );
    (answer, took)
}
