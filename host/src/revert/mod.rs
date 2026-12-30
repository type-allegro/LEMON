//! Revert: preview, recheck, apply once (docs/extension.md section 13.5).
//!
//! `revert.preview` reads files and versions and writes nothing: it plans each file of the target
//! with the three-way merge of `merge.rs`, holds the plan in memory for 30 minutes and answers a
//! `RevertPreview`. `revert.apply` runs under the host's revert lock: it checks the preview and its
//! digest, pauses the target's running session, rechecks every file's SHA-256, writes an intent
//! record, writes the files, stores one journal transaction and deletes the record. The same
//! `change` returns the stored result; an intent record left by a crash is completed at the next
//! start.
mod apply;
pub(crate) mod back;
mod made;
pub(crate) mod merge;
mod plan;
mod preview;
mod record;
mod staged;
mod target;

pub(crate) use apply::{Leaf, leaves};
pub(crate) use plan::text_if_text;
pub use target::Target;
pub(crate) use target::valid_relative;

pub(crate) use crate::changes::data::joined;
use crate::{
    api::{ApiResult, ErrorKind, fail},
    coderun::held::Faults,
    journal::Shared,
    rpc::call,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

/// How long a preview is kept in memory (section 13.5).
pub const PREVIEW_TTL_MS: i64 = 30 * 60 * 1000;
/// How long `revert.apply` waits for a running agent to reach its pause point.
pub const PAUSE_WITHIN: Duration = Duration::from_secs(60);

/// Pauses a running session for a revert (docs/extension.md sections 7.1 and 13.5). The session
/// layer implements it; the host wires it with `Reverts::set_pauser`.
///
/// `pause` must do what the Pause button does (`session.pause { session, change }`) and return
/// `Ok(())` only when the session has reached its pause point (its state is `paused`), or at once
/// when it was not running. It returns `Err(reason)` when the pause point is not reached within
/// `within`, or when the session cannot be paused. `change` is derived from the apply's own
/// change ID, so a repeated apply repeats the same pause command.
pub trait Pauser: Send + Sync {
    fn pause(&self, session: i64, change: &str, within: Duration) -> Result<(), String>;
}

impl<F> Pauser for F
where
    F: Fn(i64, &str, Duration) -> Result<(), String> + Send + Sync,
{
    fn pause(&self, session: i64, change: &str, within: Duration) -> Result<(), String> {
        self(session, change, within)
    }
}

/// What this module keeps while the host runs.
pub struct Reverts {
    pub(crate) root: PathBuf,
    /// The previews of the last 30 minutes, by ID.
    pub(crate) previews: Mutex<HashMap<String, preview::Held>>,
    /// The host's revert lock: one apply at a time.
    pub(crate) lock: Mutex<()>,
    pauser: Mutex<Option<Arc<dyn Pauser>>>,
    recovered: AtomicBool,
    /// A test hook: stop an apply after this many files are written, as a crash would.
    crash_after: AtomicUsize,
    /// The errors a test stands in for writes.
    faults: Faults,
}

impl Reverts {
    pub fn new(root: &Path) -> Reverts {
        Reverts {
            root: root.to_path_buf(),
            previews: Mutex::new(HashMap::new()),
            lock: Mutex::new(()),
            pauser: Mutex::new(None),
            recovered: AtomicBool::new(false),
            crash_after: AtomicUsize::new(usize::MAX),
            faults: Faults::default(),
        }
    }

    /// Wires the session layer's pause (see `Pauser`). Without it, an apply whose target has a
    /// running session writes nothing and says why.
    pub fn set_pauser(&self, pauser: Arc<dyn Pauser>) {
        *self.pauser.lock().unwrap_or_else(PoisonError::into_inner) = Some(pauser);
    }

    pub(crate) fn pauser(&self) -> Option<Arc<dyn Pauser>> {
        self.pauser
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Completes the intent records an earlier host left behind (section 13.5, crash recovery).
    /// The host calls it once at start; the first revert call does too when nobody did.
    pub fn recover(&self, journal: &Shared, now: i64) {
        self.recovered.store(true, Ordering::SeqCst);
        apply::recover(self, journal, now);
    }

    /// For tests: after `files` files are written an apply stops and leaves its intent record,
    /// as a crash does.
    #[doc(hidden)]
    pub fn crash_after_files(&self, files: usize) {
        self.crash_after.store(files, Ordering::SeqCst);
    }

    /// For tests of a file another program holds: the first `times` tries to write `path` end with an
    /// error of `kind`.
    #[doc(hidden)]
    pub fn fail_tries(&self, path: &str, kind: std::io::ErrorKind, times: usize) {
        self.faults.add(path, kind, false, times);
    }

    /// For tests of the last look: `path` is busy for one try, and `act` runs meanwhile.
    #[doc(hidden)]
    pub fn busy_while(&self, path: &str, act: impl Fn() + Send + 'static) {
        self.faults.busy_while(path, act);
    }

    pub(crate) fn crash_limit(&self) -> usize {
        self.crash_after.load(Ordering::SeqCst)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    workspace: String,
    target: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Apply {
    workspace: String,
    preview: String,
    digest: String,
    retire: Vec<i64>,
    change: String,
}

/// Answers one method of this module (docs/extension.md section 22.1).
pub fn call_method(
    revert: &Reverts,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    if !revert.recovered.swap(true, Ordering::SeqCst) {
        apply::recover(revert, journal, now);
    }
    match method {
        "revert.preview" => call(params, |p: Preview| {
            let target = Target::parse(&p.target)?;
            preview::preview(revert, journal, &p.workspace, &target, now)
        }),
        "revert.apply" => call(params, |p: Apply| {
            apply::apply(
                revert,
                journal,
                &p.workspace,
                &p.preview,
                &p.digest,
                &p.retire,
                &p.change,
                now,
            )
        }),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}
