//! The checks the person runs (docs/desktop.md section 12.2). One runs at a time in a project, for ten
//! minutes at most. It is stored as a command of the person from its start on, and ended by `check.stop`,
//! with the host, and when its project is emptied.
//!
//! The journal is locked before the list of what runs, never after it: a project is emptied under the
//! journal's lock and waits there for the processes to be gone.
use super::{App, command};
use crate::{
    api::{ApiResult, ErrorKind, refuse},
    app::once,
    coded,
    coderun::{CHECK_LIMIT, end_tree, run_while},
    journal::{Shared, internal},
    mcp::{link::Proc, process},
};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};

/// How long is waited for processes that were ended. `check.stop` promises 2 s.
const GONE_WITHIN: Duration = Duration::from_millis(1_800);

/// A check that has no end in the journal yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OpenCheck {
    pub event: i64,
    pub began: i64,
    /// The ID and the start time of its process, once there is one.
    pub process: Option<(u32, i64)>,
}

/// How a check ended.
#[derive(Debug, Clone, Copy)]
pub struct CheckEnd<'a> {
    pub at: i64,
    pub exit: Option<i64>,
    /// Without an exit code: whether that is a failure. A check that somebody stopped says nothing of
    /// the files it was for, so it is no result (`CheckResult::Untold`).
    pub failed: bool,
    /// Who stopped it before it was done: `person`, `time` or `host`.
    pub stopped: Option<&'a str>,
    pub output: &'a str,
}

struct Running {
    project: String,
    command: String,
    check: OpenCheck,
    /// Who wants it stopped.
    stop: Option<&'static str>,
    /// Its processes are gone; its end may not be stored yet.
    gone: bool,
}

#[derive(Default)]
struct List {
    running: Vec<Running>,
    /// The host ends: what starts now is stopped at once.
    closed: bool,
}

#[derive(Default)]
struct Held {
    list: Mutex<List>,
    changed: Condvar,
}

/// The checks of the person that run in this host.
#[derive(Clone, Default)]
pub struct Checks(Arc<Held>);

impl Checks {
    fn list(&self) -> MutexGuard<'_, List> {
        self.0.list.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes the check `event`, and wakes who waits for one.
    fn change(&self, event: i64, change: impl FnOnce(&mut Running)) {
        let mut list = self.list();
        if let Some(found) = list.running.iter_mut().find(|r| r.check.event == event) {
            change(found);
        }
        self.0.changed.notify_all();
    }

    fn remove(&self, event: i64) {
        self.list().running.retain(|r| r.check.event != event);
        self.0.changed.notify_all();
    }

    fn wanted(&self, event: i64) -> Option<&'static str> {
        let list = self.list();
        let found = list.running.iter().find(|r| r.check.event == event);
        found.and_then(|r| r.stop)
    }

    /// Has the checks stopped that `which` names, all at once, and waits until each is `done`.
    fn stop(
        &self,
        by: &'static str,
        which: impl Fn(&Running) -> bool,
        done: impl Fn(&Running) -> bool,
    ) {
        let mut list = self.list();
        for running in list.running.iter_mut().filter(|r| which(r)) {
            running.stop.get_or_insert(by);
        }
        let left = |list: &mut List| list.running.iter().any(|r| which(r) && !done(r));
        drop(
            self.0
                .changed
                .wait_timeout_while(list, GONE_WITHIN, left)
                .unwrap_or_else(PoisonError::into_inner),
        );
    }
}

/// How long a check may run. A test makes it shorter.
fn limit() -> Duration {
    let off = std::env::var_os("LEMON_EXTERNAL_PROVIDERS").is_some_and(|v| v == "off");
    let told = std::env::var("LEMON_TEST_CHECK_LIMIT_MS").ok();
    let told = told.filter(|_| off).and_then(|ms| ms.parse().ok());
    told.map_or(CHECK_LIMIT, Duration::from_millis)
}

/// `check.run`: starts what `check.command` answers, and answers with its event.
pub fn start(
    app: &App,
    journal: &Shared,
    (project, path): (&str, Option<&str>),
    change: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    // The map takes the journal for itself, so what runs is known before the turn below. A repeated
    // change gets its first answer whatever is found now.
    let line = command::of(app, journal, project, path, now);
    let checks = &app.checks;
    let mut new: Option<(OpenCheck, String, PathBuf)> = None;
    let answer = once(journal, "check.run", change, params, now, |j| {
        let line = line?.ok_or_else(nothing)?;
        let root = {
            let found = j.db().query_row(
                "SELECT root FROM workspaces WHERE id=?1",
                [project],
                |row| row.get::<_, String>(0),
            );
            // It was emptied since.
            PathBuf::from(found.map_err(|_| crate::app::storage::unknown_project())?)
        };
        let mut list = checks.list();
        if let Some(first) = list.running.iter().find(|r| r.project == project) {
            return Err(refuse(
                ErrorKind::Conflict,
                coded!(
                    "check.refused.running",
                    json!({ "command": first.command }),
                    format!("{} is still running. Stop it first.", first.command)
                ),
            ));
        }
        let event = j
            .begin_check(project, &root, &line.command, now)
            .map_err(internal)?;
        let check = OpenCheck {
            event,
            began: now,
            process: None,
        };
        let stop = list.closed.then_some("host");
        list.running.push(Running {
            project: project.to_owned(),
            command: line.command.clone(),
            check,
            stop,
            gone: false,
        });
        new = Some((check, line.command, root));
        Ok(json!({ "event": event }))
    });
    let Some((check, command, root)) = new else {
        return answer;
    };
    let kept = Shared::of_root(journal.root());
    let (Ok(_), Some(kept)) = (&answer, kept) else {
        // Nobody was told of it, so it does not run.
        checks.remove(check.event);
        let end = CheckEnd {
            at: now,
            exit: None,
            failed: false,
            stopped: Some("host"),
            output: "",
        };
        let _ = journal.with(|j| j.end_check(&check, &end).map_err(internal));
        return answer.and_then(|_| Err(internal(())));
    };
    let checks = checks.clone();
    thread::spawn(move || {
        go(&checks, &Arc::new(kept), check, &command, &root);
        checks.remove(check.event);
    });
    answer
}

fn nothing() -> crate::api::ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "check.refused.none",
            json!({}),
            "LEMON found no checks in this project."
        ),
    )
}

/// Runs a check to its end and stores that.
fn go(checks: &Checks, journal: &Arc<Shared>, check: OpenCheck, command: &str, root: &Path) {
    let started = Instant::now();
    let limit = limit();
    let mut told = false;
    // Who ended it. What it exits with after that is no answer of the tests.
    let mut cut = None;
    let mut goes_on = |pid: u32| {
        if !told {
            told = true;
            let journal = Arc::clone(journal);
            // Not in this thread: who empties the project holds the journal and waits for it.
            thread::spawn(move || {
                if let Some((_, start, _)) = process::info(pid) {
                    let _ = journal.with(|j| j.check_runs_as(&check, pid, start).map_err(internal));
                }
            });
        }
        if cut.is_none() {
            let late = started.elapsed() >= limit;
            cut = checks.wanted(check.event).or(late.then_some("time"));
            if cut.is_some() {
                end_apart(pid);
            }
        }
        matches!(cut, None | Some("time"))
    };
    let outcome = match checks.wanted(check.event) {
        Some(_) => None,
        None => Some(run_while(command, root, limit, &mut goes_on)),
    };
    checks.change(check.event, |r| r.gone = true);
    let stopped = match outcome {
        Some(_) => cut,
        None => checks.wanted(check.event),
    };
    let exit = outcome.as_ref().and_then(|o| o.exit_code);
    let took = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
    let end = CheckEnd {
        at: check.began.saturating_add(took),
        exit: exit.filter(|_| stopped.is_none()).map(i64::from),
        failed: matches!(stopped, None | Some("time")),
        stopped,
        output: outcome.as_ref().map_or("", |o| o.output.as_str()),
    };
    if let Err(error) = journal.with(|j| j.end_check(&check, &end).map_err(internal)) {
        eprintln!(
            "LEMON host: the end of a check was not stored: {}",
            error.message
        );
    }
}

/// `check.stop`: ends a check with everything it started, and waits until its end is stored. One that
/// is over stays as it is.
pub fn stop(
    app: &App,
    journal: &Shared,
    event: i64,
    change: &str,
    params: &Value,
    now: i64,
) -> ApiResult<()> {
    once(journal, "check.stop", change, params, now, |j| {
        let open = j.open_checks().map_err(internal)?;
        if open.iter().any(|check| check.event == event) {
            return Ok(json!({}));
        }
        let over: Option<bool> = j.is_over(event).map_err(internal)?;
        match over {
            Some(true) => Ok(json!({})),
            Some(false) => Err(refuse(
                ErrorKind::Conflict,
                coded!(
                    "check.refused.notStarted",
                    json!({}),
                    "LEMON can stop only a check that was started here."
                ),
            )),
            None => Err(refuse(
                ErrorKind::NotFound,
                coded!(
                    "check.refused.unknown",
                    json!({}),
                    "This check is not in LEMON any more."
                ),
            )),
        }
    })?;
    app.checks
        .stop("person", |r| r.check.event == event, |_| false);
    Ok(())
}

/// Ends the checks of a project that is emptied. The caller holds the journal, so only their processes
/// are waited for: the rows of the checks go with the others, and an end finds none to be written to.
pub fn stop_in(app: &App, project: &str) {
    app.checks
        .stop("person", |r| r.project == project, |r| r.gone);
}

/// The host ends, and with it every check.
pub fn close(app: &App, _journal: &Shared) {
    app.checks.list().closed = true;
    app.checks.stop("host", |_| true, |_| false);
}

/// Ends what a host left running that was killed: its checks have no end in the journal.
pub fn recover(journal: &Shared, now: i64) {
    if !journal.is_open() {
        return;
    }
    let Ok(open) = journal.with(|j| j.open_checks().map_err(internal)) else {
        return;
    };
    let most = i64::try_from(CHECK_LIMIT.as_millis()).unwrap_or(i64::MAX);
    for check in open {
        // The ID may be that of another process by now.
        if let Some((pid, start)) = check.process
            && pid > 1
            && process::alive(Proc {
                pid: i64::from(pid),
                start,
            })
        {
            end_apart(pid);
            end_tree(pid);
        }
        let end = CheckEnd {
            // Nobody knows when that host went. No check runs longer than this.
            at: now.min(check.began.saturating_add(most)),
            exit: None,
            failed: false,
            stopped: Some("host"),
            output: "",
        };
        let _ = journal.with(|j| j.end_check(&check, &end).map_err(internal));
    }
}

/// Ends what the process `pid` started and what left its group since: `end_tree` reaches the groups by
/// the process that leads each. On Windows a job holds them all.
fn end_apart(pid: u32) {
    #[cfg(unix)]
    for child in below(pid) {
        end_tree(child);
    }
    #[cfg(not(unix))]
    let _ = pid;
}

/// The processes below `pid`, by the list of the system.
#[cfg(unix)]
fn below(pid: u32) -> Vec<u32> {
    use std::process::Stdio;
    let listed = crate::background::command("ps")
        .args(["-A", "-o", "pid=", "-o", "ppid="])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();
    let listed = listed.map(|l| String::from_utf8_lossy(&l.stdout).into_owned());
    let pairs: Vec<(u32, u32)> = listed
        .unwrap_or_default()
        .lines()
        .filter_map(|line| {
            let mut ids = line.split_whitespace().map(str::parse);
            Some((ids.next()?.ok()?, ids.next()?.ok()?))
        })
        .collect();
    let mut found = vec![pid];
    let mut at = 0;
    while let Some(parent) = found.get(at).copied() {
        let children = pairs
            .iter()
            .filter(|(child, of)| *of == parent && *child > 1);
        for (child, _) in children {
            if !found.contains(child) {
                found.push(*child);
            }
        }
        at += 1;
    }
    found.split_off(1)
}
