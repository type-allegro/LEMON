//! The desktop app's side of the host (docs/desktop.md chapters 3, 5, 6 and 9): the window's lease,
//! the conversations that called LEMON, their projects, and what the window shows of them.
//!
//! What other modules call:
//! - `callfile`: whether a conversation called LEMON or joined, without a host or a journal;
//! - `known`: what the host knows of a called conversation;
//! - `App::lease`: whether a window is attached and visible;
//! - `settings::read`: what the host needs of the settings;
//! - `events::task::of`: the step and the prompt that something a session did belongs to.
pub mod callfile;
pub mod calls;
pub mod changes;
pub mod checks;
pub mod compare;
pub mod events;
pub mod git;
pub mod joins;
pub mod lease;
pub mod model;
pub mod output;
pub mod pair;
pub mod projects;
pub mod reach;
pub mod requests;
pub mod rules;
pub mod settings;
pub mod state;
pub mod storage;
pub mod store;
pub mod work;
pub mod write;

use crate::{
    api::{ApiResult, ErrorKind, fail},
    domain::{digest, valid_id},
    journal::{Journal, Shared, internal},
    plan::{self, Plan},
    rpc::{call, unsupported_method},
};
use lease::{Lease, Window};
use model::{Call, Project};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};

/// The number of this contract: a window and a host with the same one work together (section 3.3).
pub const CONTRACT: u32 = 1;

pub struct App {
    pub lease: Lease,
    /// The host of a window (`serve --window on`) follows, records and answers only conversations
    /// that called LEMON (section 6.8), and ends when no window needs it (3.2). A host without it
    /// serves every conversation of the workspaces it knows, as docs/extension.md describes.
    pub called_only: bool,
    /// When the folders of the call files changed last, as far as they were taken in.
    folders: Mutex<[Option<SystemTime>; callfile::AGENTS.len()]>,
    followed: Mutex<calls::Followed>,
    /// The journal's sequence number up to which the file of the joins says what the rows do.
    joins: Mutex<Option<i64>>,
    /// The project on screen, as it is stored.
    shown: Mutex<Option<String>>,
    memo: Mutex<state::Memo>,
    /// Held while the events of a project are made that had none (`events`).
    making: Mutex<()>,
    /// Held while a conversation starts or ends. A hook does not always wait for the answer, so the
    /// next one can be heard before the last one is stored.
    told: Mutex<()>,
    looks: AtomicU64,
    /// The map of the host (section 12.2).
    pub flow: std::sync::OnceLock<crate::flow::Flow>,
    /// The previews of an undo, for a branch with what one would leave (section 9.1).
    pub reverts: std::sync::OnceLock<Arc<crate::revert::Reverts>>,
    /// The checks of the person that run (section 12.2).
    pub checks: checks::Checks,
    /// The commits and pushes of the person that run (section 9.1).
    git: git::Working,
    /// The offer to pair that is open, and the joins (docs/remote.md section 11).
    pairing: pair::Pairing,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Attach {
    pid: u32,
    version: String,
    visible: bool,
}

impl Attach {
    fn window(self) -> Window {
        Window {
            pid: self.pid,
            version: self.version,
            visible: self.visible,
            focused: false,
            project: None,
        }
    }
}

#[derive(Serialize)]
struct Attached {
    version: &'static str,
    app: u32,
}

impl Attached {
    fn here() -> Self {
        Self {
            version: env!("CARGO_PKG_VERSION"),
            app: CONTRACT,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Beat {
    visible: bool,
    focused: bool,
    project: Option<String>,
}

#[derive(Serialize)]
struct Nothing {}

impl App {
    pub fn new(called_only: bool) -> Self {
        Self {
            lease: Lease::new(Instant::now()),
            called_only,
            folders: Mutex::default(),
            followed: Mutex::default(),
            joins: Mutex::default(),
            shown: Mutex::default(),
            memo: Mutex::default(),
            making: Mutex::default(),
            told: Mutex::default(),
            looks: AtomicU64::new(0),
            flow: std::sync::OnceLock::new(),
            reverts: std::sync::OnceLock::new(),
            checks: checks::Checks::default(),
            git: git::Working::default(),
            pairing: pair::Pairing::default(),
        }
    }

    /// Whether the host takes anything of this conversation. In the host of a window that is one that
    /// called LEMON, which a `stat` says, or one that was started in the app (section 12.10): LEMON
    /// gives its agent hooks that write what a file was before an edit.
    pub fn follows(&self, root: &Path, agent: &str, conversation: &str) -> bool {
        !self.called_only
            || callfile::is_called(root, agent, conversation)
            || Shared::of_root(root).is_some_and(|journal| {
                if !journal.is_open() {
                    journal.open_existing();
                }
                let found = journal.look(|j| store::started(j.db(), agent, conversation));
                found.is_some_and(|found| found.is_ok_and(|session| session.is_some()))
            })
    }
}

/// The called conversation `conversation` of `agent` as the host knows it, `None` for one that did
/// not call LEMON. One whose call file is there and that this host has not taken in yet, because it
/// started after the call, is taken in first.
pub fn known(
    journal: &Shared,
    agent: &str,
    conversation: &str,
    now: i64,
) -> ApiResult<Option<store::Called>> {
    calls::known(journal, agent, conversation, now)
}

/// Whether LEMON runs an agent in a called conversation now (section 5.9).
pub(crate) fn leads(journal: &Shared, called: &store::Called) -> ApiResult<bool> {
    calls::leads(journal, called)
}

/// How often the host looks after the called conversations.
const TICK: Duration = Duration::from_secs(1);

/// Starts the work the host does by itself for the window, for as long as `app` lives.
pub(crate) fn start(app: &Arc<App>, journal: &Arc<Shared>, handle: &tokio::runtime::Handle) {
    let (app, journal) = (Arc::downgrade(app), Arc::downgrade(journal));
    handle.spawn(async move {
        let mut ticks = tokio::time::interval(TICK);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            let (Some(app), Some(journal)) = (app.upgrade(), journal.upgrade()) else {
                break;
            };
            let _ = tokio::task::spawn_blocking(move || {
                look(&app, &journal, crate::transcript::now_ms());
            })
            .await;
        }
    });
}

/// How many looks pass between two at the processes of the agents (section 5.9).
const PROCESSES_EVERY: u64 = 5;
/// How many looks pass between two for calls that were not used for long.
const OLD_EVERY: u64 = 3600;

/// One look: the calls no host heard (section 5.3), conversations that ended or whose process is
/// gone (5.9), the project on screen (6.7), and what changed without a row that says so.
pub fn look(app: &App, journal: &Shared, now: i64) {
    let count = app.looks.fetch_add(1, Ordering::Relaxed);
    // The processes are asked first after the engine had time to take in the spool: it can hold the
    // agent's own word for an end.
    let processes = count % PROCESSES_EVERY == PROCESSES_EVERY - 1;
    if app.called_only {
        calls::take_in(app, journal, now);
        work::take_in(app, journal);
        if count == 0 {
            calls::catch_up(journal, now);
        }
        calls::follow_lemon(journal, now);
        joins::look(app, journal);
        calls::follow_ends(app, journal, now);
        if processes {
            calls::end_gone(app, journal, now);
        }
        if count.is_multiple_of(OLD_EVERY) {
            calls::forget_old(journal, now);
        }
    }
    journal.write_again();
    projects::shown(app, journal, now);
    let at = Instant::now();
    let own = app.lease.own(at);
    if let Some(project) = own.as_ref().and_then(|window| window.project.as_ref()) {
        crate::journal::person::look(journal, project, now);
    }
    // The window of a paired computer hears of a change as well as the one here.
    if let Some(window) = own.or_else(|| app.lease.window(at)) {
        state::watch(app, journal, window.project.as_deref(), processes, now);
    }
}

/// Whether work runs that was started in the app, so that the host stays without a window
/// (sections 3.2 and 12.10).
pub(crate) fn busy(journal: &Shared) -> bool {
    // A host that never opened its journal started nothing.
    journal.is_open()
        && journal
            .with(|j| work::running(j.db()).map_err(internal))
            .is_ok_and(|running| running > 0)
}

/// Runs a command once per change ID (`docs/protocol.md`): the same ID with the same params returns
/// the stored answer, with other params it is refused. The answer is stored in one commit with what
/// the command changed.
fn once(
    journal: &Shared,
    method: &str,
    change: &str,
    params: &Value,
    now: i64,
    body: impl FnOnce(&mut Journal) -> ApiResult<Value>,
) -> ApiResult<Value> {
    journal.with(|j| once_in(j, method, change, params, now, body))
}

/// The same with the journal at hand.
pub(crate) fn once_in(
    journal: &mut Journal,
    method: &str,
    change: &str,
    params: &Value,
    now: i64,
    body: impl FnOnce(&mut Journal) -> ApiResult<Value>,
) -> ApiResult<Value> {
    journal.batch(|j| {
        if let Some(answer) = answered(j, method, change, params)? {
            return Ok(answer);
        }
        let answer = body(j)?;
        j.command_store(change, method, &fingerprint(params), &answer, now)?;
        Ok(answer)
    })
}

/// The stored answer of a change ID, `None` for one that is not used yet.
fn answered(
    journal: &Journal,
    method: &str,
    change: &str,
    params: &Value,
) -> ApiResult<Option<Value>> {
    if !valid_id(change) {
        return Err(fail(
            ErrorKind::Invalid,
            "change must be 1 to 80 letters, digits, hyphens or underscores.",
        ));
    }
    match journal.command_result(change)? {
        None => Ok(None),
        Some((of, stored, answer)) if of == method && stored == fingerprint(params) => {
            Ok(Some(answer))
        }
        Some(_) => Err(fail(
            ErrorKind::Conflict,
            "The change ID was used with different content.",
        )),
    }
}

fn fingerprint(params: &Value) -> String {
    digest(params.to_string().as_bytes())
}

// ------------------------------------------------------------------------------ the methods

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    project: Option<String>,
    after: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    #[serde(rename = "codexWaitMs")]
    codex_wait_ms: Option<i64>,
    change: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetChecks {
    project: String,
    command: String,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {
    project: String,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stop {
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Storage {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    call: callfile::CallFile,
}

#[derive(Serialize)]
struct Opened {
    project: Project,
    window: bool,
    plan: Option<Plan>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum What {
    Start,
    End,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    agent: String,
    conversation: String,
    event: What,
    /// When the hook began. One of an older LEMON does not say it.
    at: Option<i64>,
    reason: Option<String>,
    next: Option<String>,
}

#[derive(Serialize)]
struct Heard {
    window: bool,
    plan: Option<Plan>,
}

/// A folder the person chose in the system's own window (section 12.10).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Folder {
    root: String,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Joins {
    project: String,
    joins: bool,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    project: Option<String>,
}

#[derive(Serialize)]
struct Listed {
    calls: Vec<Call>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Forget {
    call: Option<String>,
    project: Option<String>,
    change: String,
}

fn plan_of(journal: &Shared, project: &str) -> ApiResult<Option<Plan>> {
    journal.with(|j| plan::store::current(j.db(), project).map_err(internal))
}

/// `app.attach` on the connection `conn` of a paired computer: its window can answer the requests here and
/// is no window of this computer (docs/inside.md section 9.3).
pub fn attach_far(app: &App, conn: u64, params: &Value) -> ApiResult<Value> {
    call(params, |p: Attach| {
        app.lease.attach_far(conn, p.window(), Instant::now());
        Ok(Attached::here())
    })
}

/// Runs an `app.*`, `branch.*`, `call.*`, `check.*`, `file.*`, `git.*`, `pair.*` or `rule.*` method.
/// `conn` is the connection that asks.
pub fn call_method(
    app: &App,
    journal: &Shared,
    conn: u64,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    let answer = answer(app, journal, conn, method, params, now);
    // A hook that runs after the answer reads what the method changed.
    if matches!(
        method,
        "app.empty" | "app.joins" | "app.open" | "call.event" | "call.forget" | "call.open"
    ) {
        joins::keep(app, journal);
    }
    answer
}

fn answer(
    app: &App,
    journal: &Shared,
    conn: u64,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    let attached = || app.lease.own(Instant::now()).is_some();
    match method {
        "app.attach" => call(params, |p: Attach| {
            app.lease.attach(conn, p.window(), Instant::now());
            Ok(Attached::here())
        }),
        "app.beat" => call(params, |p: Beat| {
            let held = app
                .lease
                .beat(conn, p.visible, p.focused, p.project, Instant::now());
            if !held {
                let refused = if attached() {
                    "Another window is attached to this host."
                } else {
                    "No window is attached to this host."
                };
                return Err(fail(ErrorKind::Stale, refused));
            }
            projects::shown(app, journal, now);
            Ok(Nothing {})
        }),
        "app.state" => call(params, |p: State| {
            state::state(app, journal, p.project.as_deref(), p.after, now)
        }),
        "app.settings" => call(params, |p: Settings| {
            if let Some(ms) = p.codex_wait_ms {
                settings::check(ms)?;
                let change = p.change.as_deref().unwrap_or_default();
                once(journal, method, change, params, now, |j| {
                    j.transact(|c| settings::set(c, ms)).map_err(internal)?;
                    serde_json::to_value(settings::read(j.db()).map_err(internal)?)
                        .map_err(internal)
                })
            } else {
                let read = journal.with(|j| settings::read(j.db()).map_err(internal))?;
                serde_json::to_value(read).map_err(internal)
            }
        }),
        "app.checks" => call(params, |p: SetChecks| {
            checks::set(journal, (&p.project, &p.command), &p.change, params, now)
        }),
        "app.empty" => call(params, |p: Empty| {
            storage::empty(app, journal, &p.project, &p.change, params, now)
        }),
        "app.events" => call(params, |p: events::Asked| {
            work::take_in(app, journal);
            events::answer(&app.making, journal, &p)
        }),
        "app.words" => call(params, |p: events::Named| events::words(journal, &p)),
        "app.stop" => call(params, |p: Stop| {
            work::stop(journal, &p.change, params, now)
        }),
        "app.storage" => call(params, |_: Storage| storage::storage(journal.root())),
        "app.joins" => call(params, |p: Joins| {
            once(journal, method, &p.change, params, now, |j| {
                joins::set(j, &p.project, p.joins).map(|()| json!({}))
            })
        }),
        "app.open" => call(params, |p: Folder| {
            once(journal, method, &p.change, params, now, |j| {
                projects::open(j, &p.root, now).map(|project| json!({ "project": project }))
            })
        }),
        "call.open" => call(params, |p: Open| {
            let called = calls::open(journal, &p.call, now)?;
            Ok(Opened {
                project: state::project(journal, &called.workspace, now)?
                    .ok_or_else(|| internal(()))?,
                window: attached(),
                plan: plan_of(journal, &called.workspace)?,
            })
        }),
        "call.event" => call(params, |p: Event| {
            let _in_order = app.told.lock().unwrap_or_else(PoisonError::into_inner);
            // A time ahead of the clock is from before the clock was set back.
            let when = (p.at.unwrap_or(now).min(now), now);
            let plan = match p.event {
                What::Start => {
                    let reason = p.reason.as_deref();
                    let called = calls::started(journal, &p.agent, &p.conversation, reason, when)?;
                    plan_of(journal, &called.workspace)?
                }
                What::End => {
                    let words = (p.reason.as_deref(), p.next.as_deref());
                    calls::ended(journal, &p.agent, &p.conversation, words, when)?;
                    None
                }
            };
            Ok(Heard {
                window: attached(),
                plan,
            })
        }),
        "call.list" => call(params, |p: List| {
            Ok(Listed {
                calls: state::list(app, journal, p.project.as_deref(), now)?,
            })
        }),
        "call.forget" => call(params, |p: Forget| {
            let root = journal.root();
            let answer = match (&p.call, &p.project) {
                (Some(of), None) => once(journal, method, &p.change, params, now, |j| {
                    calls::forget_call(j, root, of, now).map(|()| json!({}))
                }),
                (None, Some(project)) => {
                    // A call nobody took in yet would bring the project back.
                    calls::take_in(app, journal, now);
                    once(journal, method, &p.change, params, now, |j| {
                        calls::forget_all(j, root, project, now)?;
                        let listed = j
                            .transact(|c| {
                                let seq = crate::approval::record::next_seq(c)?;
                                store::unlist(c, project, seq)
                            })
                            .map_err(internal)?;
                        if listed {
                            Ok(json!({}))
                        } else {
                            Err(storage::unknown_project())
                        }
                    })
                }
                _ => Err(fail(ErrorKind::Invalid, "Give either call or project.")),
            }?;
            crate::approval::waits::of(root).changed();
            Ok(answer)
        }),
        "app.changes" => changes::answer(app, journal, params, now),
        "app.compare" => compare::answer(app, journal, params, now),
        "app.output" => call(params, |p: output::Asked| output::answer(journal, &p)),
        "file.write" => call(params, |p: write::Save| {
            write::save(journal, &p, params, now)
        }),
        "rule.add" => call(params, |p: rules::Add| rules::add(journal, &p, params, now)),
        "check.command" | "check.failed" | "check.run" | "check.stop" => {
            checks::call_method(app, journal, method, params, now)
        }
        _ if method.starts_with("git.") || method.starts_with("branch.") => {
            git::call_method(app, journal, method, params, now)
        }
        _ if method.starts_with("pair.") => pair::call_method(app, journal, method, params, now),
        _ => unsupported_method(method, params, &[]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::Journal;
    use std::{sync::mpsc, thread};

    /// A hook does not always wait for the answer (section 17.1), so the next one can be heard while
    /// the journal still keeps the last one waiting.
    #[test]
    fn starts_and_ends_count_in_the_order_in_which_they_were_heard() {
        let dir = tempfile::tempdir().unwrap();
        let journal = Shared::with_journal(dir.path(), Journal::memory().unwrap());
        let app = App::new(true);
        let file = json!({
            "v": 1, "agent": "cursor", "conversation": "c-1", "cwd": dir.path(), "transcript": null,
            "config": null, "process": null, "called": 10, "times": 1, "by": "hook",
        });
        let ask = |method: &str, params: &Value, now: i64| {
            call_method(&app, &journal, 1, method, params, now).unwrap()
        };
        ask("call.open", &json!({ "call": file }), 10);
        let is_over = || {
            let row = journal.with(|j| store::called(j.db(), "cursor", "c-1").map_err(internal));
            row.unwrap().unwrap().ended.is_some()
        };
        for round in 0..20 {
            // It ends and goes on, or goes on and ends.
            let events = if round % 2 == 0 {
                ["end", "start"]
            } else {
                ["start", "end"]
            };
            let (hold, held) = mpsc::channel();
            let (let_go, may) = mpsc::channel::<()>();
            thread::scope(|scope| {
                let journal = &journal;
                scope.spawn(move || {
                    let _ = journal.with(|_| {
                        hold.send(()).unwrap();
                        let _ = may.recv();
                        Ok(())
                    });
                });
                held.recv().unwrap();
                for (i, event) in events.into_iter().enumerate() {
                    let ask = &ask;
                    scope.spawn(move || {
                        let told =
                            json!({ "agent": "cursor", "conversation": "c-1", "event": event });
                        ask("call.event", &told, 100 * (round + 1) + i as i64);
                    });
                    thread::sleep(Duration::from_millis(20));
                }
                let_go.send(()).unwrap();
            });
            assert_eq!(is_over(), events[1] == "end", "round {round}: {events:?}");
        }
    }
}
