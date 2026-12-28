//! A refused write is never applied later, a damaged run row does not stop the
//! host, a cancelled verification stays cancelled and a second cancel is
//! accepted (docs/runtime.md sections 3, 4 and 8; docs/protocol.md Rules).
//! Every host here has a scripted launcher, so no process and no model runs.
use lemonade_host::{
    api::{Api, ConfirmParams, EditParams, ErrorKind, OpenParams, PreviewParams, ProposeParams},
    domain::*,
    runtime::{
        ApproveResult, Assignment, CancelParams, CommandParams, EventsParams, Expect, LaunchEvent,
        LaunchRequest, Launcher, ListParams, PacketParams, Refusal, RefusalKind, RetryParams,
        RunState, RunView, Runtime, ShowParams, StartParams, TaskRole, TaskState, WorkerExit,
    },
    samples,
    store::Step,
    worker::stand_in_reply,
};
use rusqlite::Connection;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tempfile::TempDir;
use tokio::sync::mpsc;

const BUDGET: usize = 256 * 1024;

const STEPS: [Step; 6] = [
    Step::Verify,
    Step::Intent,
    Step::Journal,
    Step::Install,
    Step::Replaced,
    Step::Visible,
];

/// Records what it is asked to start. The test answers for it.
#[derive(Default)]
struct Script {
    asked: Mutex<Vec<(String, String)>>,
}

impl Launcher for Script {
    fn launch(&self, batch: Vec<LaunchRequest>, _events: mpsc::UnboundedSender<LaunchEvent>) {
        let mut asked = self.asked.lock().unwrap();
        for request in batch {
            asked.push((request.attempt, request.packet.body));
        }
    }
}

struct Lab {
    dir: TempDir,
    api: Api,
    rt: Runtime,
    _events: mpsc::UnboundedReceiver<LaunchEvent>,
    script: Arc<Script>,
    project: String,
    /// How many attempts of `script` already got their answer.
    answered: usize,
    commands: u32,
}

fn local() -> Assignment {
    Assignment {
        provider: Provider::Local,
        model: None,
    }
}

impl Lab {
    fn new() -> Self {
        let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
        let mut api = Api::open(dir.path()).unwrap();
        let mut b = samples::frame_lab();
        b.id = id("project");
        api.store().create(&b).unwrap();
        let script = Arc::new(Script::default());
        let (rt, events) = Runtime::open(api.store(), dir.path(), script.clone()).unwrap();
        Self {
            dir,
            api,
            rt,
            _events: events,
            script,
            project: b.id,
            answered: 0,
            commands: 0,
        }
    }

    /// The host process ends and starts again on the same folder.
    fn restart(&mut self) {
        let api = Api::open(self.dir.path()).unwrap();
        drop(std::mem::replace(&mut self.api, api));
        self.script = Arc::new(Script::default());
        let (rt, events) =
            Runtime::open(self.api.store(), self.dir.path(), self.script.clone()).unwrap();
        self.rt = rt;
        self._events = events;
        self.answered = 0;
    }

    fn store_dir(&self) -> PathBuf {
        self.dir.path().join("store")
    }

    fn command(&mut self) -> String {
        self.commands += 1;
        format!("cmd-{}", self.commands)
    }

    fn blueprint(&mut self) -> Blueprint {
        self.api.store().load(&self.project).unwrap()
    }

    fn resolver(&mut self) -> String {
        self.blueprint()
            .nodes
            .iter()
            .find(|n| n.kind == NodeKind::Resolver)
            .unwrap()
            .id
            .clone()
    }

    fn proposal(&mut self) -> Proposal {
        let b = self.blueprint();
        let focus = self.resolver();
        proposal_for(&b, &focus).unwrap()
    }

    fn preview(&mut self, role: Role, proposal: &Proposal) -> String {
        self.api
            .preview(PreviewParams {
                project: self.project.clone(),
                focus: proposal.node.clone(),
                role,
                provider: Provider::Local,
                proposal: Some(proposal.clone()),
                excluded: Vec::new(),
                budget: BUDGET,
            })
            .unwrap()
            .sha256
    }

    fn start_params(&mut self, hold: bool) -> StartParams {
        let proposal = self.proposal();
        let expect = Expect {
            implementation: self.preview(Role::Implementation, &proposal),
            regression: self.preview(Role::Regression, &proposal),
        };
        StartParams {
            project: self.project.clone(),
            command: self.command(),
            base: self.blueprint().revision,
            proposal,
            implementation: local(),
            regression: local(),
            excluded: Vec::new(),
            budget: BUDGET,
            expect,
            hold,
        }
    }

    fn start(&mut self, hold: bool) -> RunView {
        let params = self.start_params(hold);
        self.rt.start(self.api.store(), params).unwrap()
    }

    /// Starts every attempt that the launcher was asked for and answers it as
    /// the stand-in would, except those in `keep`, which are only started.
    fn answer(&mut self, keep: &[&str]) {
        loop {
            let asked = self.script.asked.lock().unwrap().clone();
            let Some((attempt, body)) = asked.get(self.answered).cloned() else {
                return;
            };
            self.answered += 1;
            self.rt
                .apply(
                    self.api.store(),
                    LaunchEvent::Started {
                        attempt: attempt.clone(),
                        pid: Some(4000),
                        started_at: 1_000,
                    },
                )
                .unwrap();
            if keep.contains(&attempt.as_str()) {
                continue;
            }
            self.reply(&attempt, &body);
        }
    }

    fn reply(&mut self, attempt: &str, body: &str) {
        let text = stand_in_reply(body).unwrap();
        self.rt
            .apply(
                self.api.store(),
                LaunchEvent::Ended {
                    attempt: attempt.to_owned(),
                    ended_at: 2_000,
                    exit_code: Some(0),
                    exit: WorkerExit::Replied(text),
                },
            )
            .unwrap();
    }

    fn show(&mut self, run: &str) -> Result<RunView, Refusal> {
        self.rt.show(
            self.api.store(),
            ShowParams {
                project: self.project.clone(),
                run: run.to_owned(),
            },
        )
    }

    fn verified(&mut self) -> String {
        let run = self.start(false).run.id;
        self.answer(&[]);
        assert_eq!(self.show(&run).unwrap().run.state, RunState::Verified);
        run
    }

    fn approve(&mut self, run: &str) -> Result<ApproveResult, Refusal> {
        let params = self.params(run);
        self.rt.approve(self.api.store(), params)
    }

    fn params(&mut self, run: &str) -> CommandParams {
        CommandParams {
            project: self.project.clone(),
            run: run.to_owned(),
            command: self.command(),
        }
    }

    fn cancel(&mut self, run: &str, task: Option<TaskRole>) -> Result<RunView, Refusal> {
        let command = self.command();
        self.rt.cancel(
            self.api.store(),
            CancelParams {
                project: self.project.clone(),
                run: run.to_owned(),
                command,
                task,
            },
        )
    }

    fn event_kinds(&mut self, run: &str) -> Vec<String> {
        self.rt
            .events(
                self.api.store(),
                EventsParams {
                    project: self.project.clone(),
                    run: run.to_owned(),
                    after: 0,
                    limit: Some(1000),
                },
            )
            .unwrap()
            .events
            .iter()
            .map(|e| {
                serde_json::to_value(&e.event).unwrap()["kind"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    }

    fn file(&mut self) -> Vec<u8> {
        std::fs::read(self.api.store().project_file(&self.project).unwrap()).unwrap()
    }

    /// Every row of the ledger tables that a write touches, as one text each.
    fn rows(&self) -> Vec<String> {
        rows(&self.store_dir())
    }
}

fn id(prefix: &str) -> String {
    lemonade_host::domain::id(prefix)
}

fn ledger(store: &Path) -> Connection {
    Connection::open(store.join("ledger.sqlite3")).unwrap()
}

/// Every row of the store and of the receipts, with the blobs in hex.
fn rows(store: &Path) -> Vec<String> {
    let db = ledger(store);
    let mut all = Vec::new();
    for (table, columns) in [
        (
            "store_versions",
            "seq,project,name,parent,change_id,details,details_hash,snapshot,hash,pending",
        ),
        ("api_receipts", "change_id,project,request"),
    ] {
        let mut stmt = db
            .prepare(&format!("SELECT {columns} FROM {table} ORDER BY 1"))
            .unwrap();
        let width = stmt.column_count();
        let lines: Vec<String> = stmt
            .query_map([], |row| {
                let mut parts = vec![table.to_owned()];
                for i in 0..width {
                    parts.push(match row.get_ref(i).unwrap() {
                        rusqlite::types::ValueRef::Null => "null".to_owned(),
                        rusqlite::types::ValueRef::Integer(n) => n.to_string(),
                        rusqlite::types::ValueRef::Real(n) => n.to_string(),
                        rusqlite::types::ValueRef::Text(t) => String::from_utf8_lossy(t).into(),
                        rusqlite::types::ValueRef::Blob(b) => hex::encode(b),
                    });
                }
                Ok(parts.join("|"))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        all.extend(lines);
    }
    all
}

fn count(store: &Path, sql: &str) -> i64 {
    ledger(store).query_row(sql, [], |r| r.get(0)).unwrap()
}

// ------------------------------------------------------------------ F1

#[test]
fn a_refused_approval_leaves_the_rows_and_the_file_as_they_were_at_every_step() {
    for step in STEPS {
        let mut lab = Lab::new();
        let run = lab.verified();
        let blueprint = lab.blueprint();
        let (rows_before, file_before) = (lab.rows(), lab.file());
        let (approvals_before, run_rows_before) = (
            count(&lab.store_dir(), "SELECT count(*) FROM run_approvals"),
            count(&lab.store_dir(), "SELECT count(*) FROM runs"),
        );

        lab.api.store().fail_at(Some(step));
        let refused = lab.approve(&run).expect_err(&format!("{step:?}"));
        lab.api.store().fail_at(None);
        assert_eq!(refused.kind, RefusalKind::Internal, "{step:?}");

        let check = |lab: &mut Lab, when: &str| {
            assert_eq!(lab.rows(), rows_before, "{step:?} {when}: the rows");
            assert_eq!(lab.file(), file_before, "{step:?} {when}: the file");
            assert_eq!(lab.blueprint(), blueprint, "{step:?} {when}: the project");
            let view = lab.show(&run).unwrap();
            assert_eq!(view.run.state, RunState::Verified, "{step:?} {when}");
            assert!(view.approval.is_none(), "{step:?} {when}");
            let store = lab.store_dir();
            assert_eq!(
                count(&store, "SELECT count(*) FROM run_approvals"),
                approvals_before,
                "{step:?} {when}"
            );
            assert_eq!(
                count(&store, "SELECT count(*) FROM runs"),
                run_rows_before,
                "{step:?} {when}"
            );
            assert_eq!(
                count(
                    &store,
                    "SELECT count(*) FROM store_versions WHERE pending=1"
                ),
                0,
                "{step:?} {when}"
            );
        };
        // Neither the next read nor a restart applies it.
        check(&mut lab, "after the refusal");
        let listed = lab.api.list().unwrap().projects;
        assert!(listed.iter().all(|p| p.problem.is_none()), "{step:?}");
        lab.restart();
        check(&mut lab, "after a restart");

        // The cause is gone: the run can be approved, exactly once.
        let first = lab
            .approve(&run)
            .unwrap_or_else(|e| panic!("{step:?}: {e:?}"));
        let again = lab.approve(&run).unwrap();
        assert_eq!(first, again, "{step:?}");
        assert_eq!(lab.show(&run).unwrap().run.state, RunState::Approved);
        assert_eq!(lab.blueprint().revision, blueprint.revision + 1, "{step:?}");
        assert_eq!(
            lab.api.history(history(&lab, 10)).unwrap().changes.len(),
            1,
            "{step:?}"
        );
        assert_eq!(
            lab.rows().len(),
            rows_before.len() + 1,
            "{step:?}: one new version"
        );
    }
}

fn history(lab: &Lab, limit: u64) -> lemonade_host::api::HistoryParams {
    lemonade_host::api::HistoryParams {
        project: lab.project.clone(),
        limit,
        before: None,
    }
}

// ------------------------------------------------------------------ F2

#[test]
fn a_refused_edit_or_confirmation_leaves_nothing_and_the_last_state_stays_readable() {
    for step in STEPS {
        for confirm in [false, true] {
            let mut lab = Lab::new();
            let blueprint = lab.blueprint();
            let (rows_before, file_before) = (lab.rows(), lab.file());
            let node = lab.resolver();
            let proposal = lab
                .api
                .propose(ProposeParams {
                    project: lab.project.clone(),
                    focus: node.clone(),
                })
                .unwrap()
                .proposal;
            let write = |lab: &mut Lab, change: &str| {
                if confirm {
                    lab.api
                        .confirm(ConfirmParams {
                            project: lab.project.clone(),
                            base: blueprint.revision,
                            change: change.into(),
                            proposal: proposal.clone(),
                            focus: None,
                        })
                        .map(|w| w.change.id)
                } else {
                    lab.api
                        .edit(EditParams {
                            project: lab.project.clone(),
                            base: blueprint.revision,
                            change: change.into(),
                            edit: Edit::Move {
                                positions: vec![Position {
                                    id: node.clone(),
                                    x: 9.5,
                                    y: 2.5,
                                }],
                            },
                            instruction: false,
                            focus: None,
                        })
                        .map(|w| w.change.id)
                }
            };

            lab.api.store().fail_at(Some(step));
            let refused = write(&mut lab, "refused-1").expect_err(&format!("{step:?}"));
            lab.api.store().fail_at(None);
            assert_eq!(refused.kind, ErrorKind::Internal, "{step:?} {confirm}");

            let check = |lab: &mut Lab, when: &str| {
                let label = format!("{step:?} confirm={confirm} {when}");
                assert_eq!(lab.rows(), rows_before, "{label}: the rows and receipts");
                assert_eq!(lab.file(), file_before, "{label}: the file");
                let open = lab
                    .api
                    .open_project(OpenParams {
                        project: lab.project.clone(),
                        focus: None,
                    })
                    .unwrap_or_else(|e| panic!("{label}: project.open answers {e:?}"));
                assert_eq!(open.blueprint, blueprint, "{label}");
                let listed = lab.api.list().unwrap().projects;
                assert!(listed.iter().all(|p| p.problem.is_none()), "{label}");
            };
            check(&mut lab, "after the refusal");
            lab.restart();
            check(&mut lab, "after a restart");

            // The same change goes through once, and repeating it adds nothing.
            assert_eq!(write(&mut lab, "refused-1").unwrap(), "refused-1");
            assert_eq!(write(&mut lab, "refused-1").unwrap(), "refused-1");
            assert_eq!(lab.blueprint().revision, blueprint.revision + 1);
            assert_eq!(
                lab.api.history(history(&lab, 10)).unwrap().changes.len(),
                1,
                "{step:?} confirm={confirm}"
            );
        }
    }
}

#[test]
fn a_refused_project_create_leaves_nothing() {
    // A create has no ledger to verify, so `Verify` is not a step of it.
    for step in STEPS.into_iter().filter(|step| *step != Step::Verify) {
        let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
        let mut api = Api::open(dir.path()).unwrap();
        let rows_before = rows(&dir.path().join("store"));
        api.store().fail_at(Some(step));
        let refused = api.create(lemonade_host::api::CreateParams {
            template: "frame-lab".into(),
            name: String::new(),
            goal: String::new(),
        });
        api.store().fail_at(None);
        assert!(refused.is_err(), "{step:?}");
        assert_eq!(rows(&dir.path().join("store")), rows_before, "{step:?}");
        assert!(api.list().unwrap().projects.is_empty(), "{step:?}");
        let files = std::fs::read_dir(dir.path().join("store").join("projects"))
            .unwrap()
            .count();
        assert_eq!(files, 0, "{step:?}: no project file");
    }
}

// ------------------------------------------------------------------ F3 and F4

/// What a torn page could leave in one row of an unfinished, held run.
const DAMAGES: [(&str, &str); 5] = [
    (
        "runs.base_snapshot",
        "UPDATE runs SET base_snapshot='{' WHERE id=?1",
    ),
    ("runs.state", "UPDATE runs SET state='exploded' WHERE id=?1"),
    (
        "run_tasks.state",
        "UPDATE run_tasks SET state='exploded' WHERE run_id=?1 AND role='regression'",
    ),
    (
        "run_attempts.state",
        "UPDATE run_attempts SET state='exploded' WHERE run_id=?1",
    ),
    (
        "run_approvals.history",
        "INSERT INTO run_approvals (run_id, change_id, command, requested_at, history, state)
         VALUES (?1, 'approve-x', 'approve-x', 0, '{', 'pending')",
    ),
];

fn dump(store: &Path, run: &str) -> Vec<String> {
    let db = ledger(store);
    let mut all = Vec::new();
    for table in ["runs", "run_tasks", "run_attempts", "run_approvals"] {
        let key = if table == "runs" { "id" } else { "run_id" };
        let mut stmt = db
            .prepare(&format!(
                "SELECT * FROM {table} WHERE {key}=?1 ORDER BY 1, 2"
            ))
            .unwrap();
        let width = stmt.column_count();
        let lines: Vec<String> = stmt
            .query_map([run], |row| {
                let mut parts = vec![table.to_owned()];
                for i in 0..width {
                    parts.push(format!("{:?}", row.get_ref(i).unwrap()));
                }
                Ok(parts.join("|"))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        all.extend(lines);
    }
    all
}

#[test]
fn a_damaged_run_row_does_not_stop_the_host_and_is_kept() {
    for (what, sql) in DAMAGES {
        let mut lab = Lab::new();
        // A second project with a healthy run, and a healthy held run beside the damaged one.
        let held = lab.start(true).run.id;
        let healthy = lab.start(true).run.id;
        let other = {
            let mut b = samples::inventory();
            b.id = id("project");
            lab.api.store().create(&b).unwrap();
            b.id
        };
        let project = lab.project.clone();
        let exported = serde_json::to_string(&lab.blueprint()).unwrap();
        let store = lab.store_dir();
        drop(lab.api);
        drop(lab.rt);
        ledger(&store).execute(sql, [&held]).unwrap();
        let evidence = dump(&store, &held);

        let mut api = Api::open(lab.dir.path()).unwrap();
        let script = Arc::new(Script::default());
        let (mut rt, _events) = Runtime::open(api.store(), lab.dir.path(), script.clone())
            .unwrap_or_else(|e| panic!("{what}: the host does not start: {e}"));

        // Nothing started, resumed or applied, and nothing of it changed.
        assert!(script.asked.lock().unwrap().is_empty(), "{what}");
        assert_eq!(dump(&store, &held), evidence, "{what}: the rows are kept");

        // Every project is served.
        assert_eq!(
            serde_json::to_string(&api.store().load(&project).unwrap()).unwrap(),
            exported,
            "{what}"
        );
        assert!(api.store().load(&other).is_ok(), "{what}");

        // Every method that names the damaged run says so.
        let named = |kind: RefusalKind, result: Result<(), Refusal>, method: &str| {
            let refusal = result.expect_err(&format!("{what}: {method}"));
            assert_eq!(refusal.kind, kind, "{what}: {method}: {}", refusal.message);
        };
        let show = rt
            .show(
                api.store(),
                ShowParams {
                    project: project.clone(),
                    run: held.clone(),
                },
            )
            .map(|_| ());
        named(RefusalKind::Damaged, show, "run.show");
        let events = rt
            .events(
                api.store(),
                EventsParams {
                    project: project.clone(),
                    run: held.clone(),
                    after: 0,
                    limit: None,
                },
            )
            .map(|_| ());
        named(RefusalKind::Damaged, events, "run.events");
        let resume = rt
            .resume(
                api.store(),
                CommandParams {
                    project: project.clone(),
                    run: held.clone(),
                    command: "resume-1".into(),
                },
            )
            .map(|_| ());
        named(RefusalKind::Damaged, resume, "run.resume");
        let approve = rt
            .approve(
                api.store(),
                CommandParams {
                    project: project.clone(),
                    run: held.clone(),
                    command: "approve-1".into(),
                },
            )
            .map(|_| ());
        named(RefusalKind::Damaged, approve, "run.approve");
        let cancel = rt
            .cancel(
                api.store(),
                CancelParams {
                    project: project.clone(),
                    run: held.clone(),
                    command: "cancel-1".into(),
                    task: None,
                },
            )
            .map(|_| ());
        named(RefusalKind::Damaged, cancel, "run.cancel");

        // The list names it and keeps listing the others.
        let list = rt
            .list(
                api.store(),
                ListParams {
                    project: project.clone(),
                    limit: None,
                },
            )
            .unwrap();
        assert_eq!(
            list.problems
                .iter()
                .map(|p| p.run.as_str())
                .collect::<Vec<_>>(),
            [held.as_str()],
            "{what}"
        );
        assert_eq!(
            list.runs.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            [healthy.as_str()],
            "{what}"
        );
        assert!(list.problems[0].message.len() < 200, "{what}");
        // The healthy run is served, and a damaged run is not counted as active.
        assert_eq!(
            rt.show(
                api.store(),
                ShowParams {
                    project: project.clone(),
                    run: healthy.clone(),
                },
            )
            .unwrap()
            .run
            .state,
            RunState::Paused,
            "{what}"
        );
        assert_eq!(rt.active_runs(api.store().db()).unwrap(), 0, "{what}");
        assert_eq!(dump(&store, &held), evidence, "{what}: still kept");
        drop(rt);
        drop(api);

        // And the same after one more start.
        let mut api = Api::open(lab.dir.path()).unwrap();
        Runtime::open(api.store(), lab.dir.path(), script.clone()).unwrap();
        assert!(script.asked.lock().unwrap().is_empty(), "{what}");
        assert_eq!(
            dump(&store, &held),
            evidence,
            "{what}: kept after a restart"
        );
    }
}

#[test]
fn a_damaged_observation_is_damaged_wherever_it_is_read() {
    let mut lab = Lab::new();
    let proposal = lab.proposal();
    let params = lab.start_params(false);
    let store = lab.store_dir();
    {
        let db = ledger(&store);
        db.execute_batch("DROP TRIGGER IF EXISTS run_observations_no_update")
            .unwrap();
        db.execute(
            "INSERT INTO run_observations (id, project, fingerprint, run_id, attempt_id, observation)
             VALUES ('obs-torn', ?1, 'x', 'run-torn', NULL, '{')",
            [&lab.project],
        )
        .unwrap();
    }
    let preview = lab.api.preview(PreviewParams {
        project: lab.project.clone(),
        focus: proposal.node.clone(),
        role: Role::Implementation,
        provider: Provider::Local,
        proposal: Some(proposal.clone()),
        excluded: Vec::new(),
        budget: BUDGET,
    });
    assert_eq!(preview.unwrap_err().kind, ErrorKind::Damaged);
    let started = lab.rt.start(lab.api.store(), params).unwrap_err();
    assert_eq!(started.kind, RefusalKind::Damaged);
    assert!(lab.script.asked.lock().unwrap().is_empty());
    let packet = lab.rt.packet(
        lab.api.store(),
        PacketParams {
            project: lab.project.clone(),
            run: "run-torn".into(),
            task: TaskRole::Implementation,
            attempt: None,
            provider: None,
        },
    );
    assert!(packet.is_err());
    // The project itself is fine, and the row is kept.
    assert!(lab.api.store().load(&lab.project).is_ok());
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM run_observations WHERE id='obs-torn'"
        ),
        1
    );
}

// ------------------------------------------------------------------ F5 and F6

fn state_of(view: &RunView, role: TaskRole) -> TaskState {
    view.tasks.iter().find(|t| t.role == role).unwrap().state
}

/// Starts a run and lets both workers start, without an answer.
fn running(lab: &mut Lab) -> (String, Vec<String>) {
    let run = lab.start(false).run.id;
    let attempts: Vec<String> = lab
        .script
        .asked
        .lock()
        .unwrap()
        .iter()
        .map(|(attempt, _)| attempt.clone())
        .collect();
    assert_eq!(attempts.len(), 2);
    let keep: Vec<&str> = attempts.iter().map(String::as_str).collect();
    lab.answer(&keep);
    (run, attempts)
}

#[test]
fn a_cancelled_verification_stays_cancelled_until_it_is_retried() {
    let mut lab = Lab::new();
    let (run, _) = running(&mut lab);
    // Both workers run. The user cancels the verification task alone.
    let cancelled = lab.cancel(&run, Some(TaskRole::Verification)).unwrap();
    assert_eq!(
        state_of(&cancelled, TaskRole::Verification),
        TaskState::Cancelled
    );
    assert_eq!(cancelled.run.state, RunState::Blocked);

    let asked = lab.script.asked.lock().unwrap().clone();
    for (attempt, body) in asked {
        lab.reply(&attempt, &body);
    }
    let view = lab.show(&run).unwrap();
    assert_eq!(
        state_of(&view, TaskRole::Verification),
        TaskState::Cancelled
    );
    assert_eq!(view.run.state, RunState::Blocked);
    assert!(view.verification.is_none());
    assert!(view.join.as_ref().is_some_and(|j| j.accepted));
    let kinds = lab.event_kinds(&run);
    let at = kinds
        .iter()
        .position(|k| k == "run.cancelRequested")
        .unwrap();
    let queued = kinds[at..]
        .iter()
        .filter(|k| *k == "attempt.queued")
        .count();
    assert_eq!(queued, 0, "no verification is queued after the cancel");
    assert!(lab.approve(&run).is_err());

    // Only a retry starts it again.
    let command = lab.command();
    let retried = lab
        .rt
        .retry(
            lab.api.store(),
            RetryParams {
                project: lab.project.clone(),
                run: run.clone(),
                command,
                task: TaskRole::Verification,
                expect: None,
            },
        )
        .unwrap();
    assert_eq!(retried.run.state, RunState::Running);
    assert_eq!(lab.show(&run).unwrap().run.state, RunState::Verified);
}

#[test]
fn a_second_cancel_of_a_cancelling_run_is_accepted_and_cancels_nothing_twice() {
    let mut lab = Lab::new();
    let (run, attempts) = running(&mut lab);
    let first = lab.cancel(&run, None).unwrap();
    assert_eq!(first.run.state, RunState::Cancelling);
    let events_after_first = lab.event_kinds(&run);

    let second = lab.cancel(&run, None).expect("accepted");
    assert_eq!(second.run.state, RunState::Cancelling);
    assert_eq!(second.cancel, first.cancel);
    assert_eq!(lab.event_kinds(&run), events_after_first, "nothing twice");

    // A cancel of one task of a run that is already being cancelled is still refused.
    let task = lab
        .cancel(&run, Some(TaskRole::Implementation))
        .unwrap_err();
    assert_eq!(task.kind, RefusalKind::Invalid);

    for attempt in attempts {
        lab.rt
            .apply(
                lab.api.store(),
                LaunchEvent::Ended {
                    attempt,
                    ended_at: 3_000,
                    exit_code: None,
                    exit: WorkerExit::Stopped,
                },
            )
            .unwrap();
    }
    let done = lab.show(&run).unwrap();
    assert_eq!(done.run.state, RunState::Cancelled);
    assert!(
        done.cancel
            .as_ref()
            .is_some_and(|c| c.confirmed_at.is_some())
    );
    // Once it is cancelled, a cancel is refused as before.
    assert_eq!(
        lab.cancel(&run, None).unwrap_err().kind,
        RefusalKind::Invalid
    );
}
