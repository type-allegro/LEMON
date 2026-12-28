//! Owner 2 tests of docs/runtime.md, section 11. A scripted `Launcher` records
//! what it is asked to start. The tests then emit the `LaunchEvent`s they
//! choose, so every ordering is under their control. Projects are built from
//! `samples.rs` constructors, and nodes are found by kind, never by sample ID.
use super::{rows::R, *};
use crate::{
    api::{Api, EditParams, PreviewParams},
    domain::{
        self, Blueprint, Edit, Kind, Node, NodeKind, Origin, Packet, Position, Proposal, Provider,
        Role, proposal_for,
    },
    edit, samples,
};
use proptest::prelude::*;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tempfile::TempDir;

const BUDGET: usize = 256 * 1024;

#[derive(Debug)]
struct Seen {
    attempt: String,
    provider: Provider,
    model: Option<String>,
    packet: Packet,
    workdir: PathBuf,
    cancel: watch::Receiver<bool>,
}

#[derive(Default)]
struct Script {
    seen: Mutex<Vec<Seen>>,
    batches: Mutex<Vec<Vec<String>>>,
}

impl Launcher for Script {
    fn launch(&self, batch: Vec<LaunchRequest>, _events: mpsc::UnboundedSender<LaunchEvent>) {
        self.batches
            .lock()
            .unwrap()
            .push(batch.iter().map(|r| r.attempt.clone()).collect());
        let mut seen = self.seen.lock().unwrap();
        for request in batch {
            seen.push(Seen {
                attempt: request.attempt,
                provider: request.provider,
                model: request.model,
                packet: request.packet,
                workdir: request.workdir,
                cancel: request.cancel,
            });
        }
    }
}

impl Script {
    fn packet(&self, attempt: &str) -> Packet {
        let seen = self.seen.lock().unwrap();
        seen.iter()
            .find(|s| s.attempt == attempt)
            .unwrap_or_else(|| panic!("attempt {attempt} was never launched"))
            .packet
            .clone()
    }

    fn launched(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .map(|s| s.attempt.clone())
            .collect()
    }

    fn cancelled(&self, attempt: &str) -> bool {
        let seen = self.seen.lock().unwrap();
        seen.iter()
            .find(|s| s.attempt == attempt)
            .is_some_and(|s| *s.cancel.borrow())
    }
}

fn local() -> Assignment {
    Assignment {
        provider: Provider::Local,
        model: None,
    }
}

fn kind_of<T: std::fmt::Debug>(result: R<T>) -> RefusalKind {
    result.expect_err("a refusal").kind
}

fn event_kind(event: &RunEvent) -> String {
    serde_json::to_value(&event.event).unwrap()["kind"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// A valid reply for a packet. `value` overrides the proposed value and
/// `rotate` reorders every list, which must not matter.
fn reply_for(packet: &Packet, value: Option<&str>, rotate: usize) -> String {
    let body: Value = serde_json::from_str(&packet.body).unwrap();
    let ids = |v: &Value| -> Vec<String> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap().to_owned())
            .collect()
    };
    let rot = |mut v: Vec<String>| {
        if !v.is_empty() {
            let k = rotate % v.len();
            v.rotate_left(k);
        }
        v
    };
    let mut failures: Vec<String> = Vec::new();
    for list in ["current", "historical"] {
        for o in body["observations"][list].as_array().unwrap() {
            if let Some(case) = o["caseId"].as_str()
                && !failures.iter().any(|f| f == case)
            {
                failures.push(case.to_owned());
            }
        }
    }
    serde_json::to_string(&WorkerReply {
        value: value.map_or_else(
            || body["proposal"]["value"].as_str().unwrap_or("").to_owned(),
            str::to_owned,
        ),
        decisions: rot(ids(&body["current"]["decisions"])),
        assumptions: rot(ids(&body["current"]["assumptions"])),
        guards: rot(ids(&body["current"]["guards"])),
        cases: rot(ids(&body["cases"])),
        failures,
    })
    .unwrap()
}

struct H {
    dir: TempDir,
    api: Api,
    rt: Runtime,
    _rx: mpsc::UnboundedReceiver<LaunchEvent>,
    script: Arc<Script>,
    project: String,
    commands: u32,
}

impl H {
    fn new() -> Self {
        Self::with(samples::frame_lab())
    }

    fn with(mut b: Blueprint) -> Self {
        let dir = tempfile::tempdir().expect("temporary folder");
        let mut api = Api::open(dir.path()).expect("api");
        b.id = domain::id("project");
        edit::validate(&b).expect("a valid sample");
        api.store().create(&b).expect("created");
        let script = Arc::new(Script::default());
        let (rt, rx) = Runtime::open(api.store(), dir.path(), script.clone()).expect("runtime");
        Self {
            dir,
            api,
            rt,
            _rx: rx,
            script,
            project: b.id,
            commands: 0,
        }
    }

    /// Drops the runtime without stopping anything and opens it again on the same root.
    fn restart(&mut self) {
        let fresh = Api::open(self.dir.path()).expect("api");
        drop(std::mem::replace(&mut self.api, fresh));
        self.script = Arc::new(Script::default());
        let (rt, rx) =
            Runtime::open(self.api.store(), self.dir.path(), self.script.clone()).expect("runtime");
        self.rt = rt;
        self._rx = rx;
    }

    fn blueprint(&mut self) -> Blueprint {
        self.api.store().load(&self.project).expect("project")
    }

    fn resolvers(&mut self) -> Vec<String> {
        self.blueprint()
            .nodes
            .iter()
            .filter(|n| n.kind == NodeKind::Resolver)
            .map(|n| n.id.clone())
            .collect()
    }

    fn proposal(&mut self) -> Proposal {
        let b = self.blueprint();
        let resolver = self.resolvers().remove(0);
        proposal_for(&b, &resolver).expect("a proposal")
    }

    fn command(&mut self) -> String {
        self.commands += 1;
        format!("cmd-{}", self.commands)
    }

    fn preview(&mut self, role: Role, provider: Provider, proposal: &Proposal) -> Packet {
        self.api
            .preview(PreviewParams {
                project: self.project.clone(),
                focus: proposal.node.clone(),
                role,
                provider,
                proposal: Some(proposal.clone()),
                excluded: Vec::new(),
                budget: BUDGET,
            })
            .expect("preview")
    }

    fn start_params(&mut self, proposal: &Proposal, hold: bool) -> StartParams {
        let base = self.blueprint().revision;
        let expect = Expect {
            implementation: self
                .preview(Role::Implementation, Provider::Local, proposal)
                .sha256,
            regression: self
                .preview(Role::Regression, Provider::Local, proposal)
                .sha256,
        };
        StartParams {
            project: self.project.clone(),
            command: self.command(),
            base,
            proposal: proposal.clone(),
            implementation: local(),
            regression: local(),
            excluded: Vec::new(),
            budget: BUDGET,
            expect,
            hold,
        }
    }

    fn try_start(&mut self, hold: bool) -> R<RunView> {
        let proposal = self.proposal();
        let params = self.start_params(&proposal, hold);
        self.rt.start(self.api.store(), params)
    }

    fn start(&mut self) -> RunView {
        self.try_start(false).expect("started")
    }

    fn show(&mut self, run: &str) -> RunView {
        self.rt
            .show(
                self.api.store(),
                ShowParams {
                    project: self.project.clone(),
                    run: run.to_owned(),
                },
            )
            .expect("show")
    }

    fn events(&mut self, run: &str) -> Vec<RunEvent> {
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
            .expect("events")
            .events
    }

    fn kinds(&mut self, run: &str) -> Vec<String> {
        self.events(run).iter().map(event_kind).collect()
    }

    fn emit(&mut self, event: LaunchEvent) {
        self.rt.apply(self.api.store(), event).expect("applied");
    }

    fn started(&mut self, attempt: &str, pid: u32, at: u64) {
        self.emit(LaunchEvent::Started {
            attempt: attempt.to_owned(),
            pid: Some(pid),
            started_at: at,
        });
    }

    fn ended(&mut self, attempt: &str, at: u64, exit: WorkerExit) {
        self.emit(LaunchEvent::Ended {
            attempt: attempt.to_owned(),
            ended_at: at,
            exit_code: Some(0),
            exit,
        });
    }

    fn replied_with(&mut self, attempt: &str, at: u64, value: Option<&str>, rotate: usize) {
        let text = reply_for(&self.script.packet(attempt), value, rotate);
        self.ended(attempt, at, WorkerExit::Replied(text));
    }

    fn replied(&mut self, attempt: &str, at: u64) {
        self.replied_with(attempt, at, None, 0);
    }

    fn failed(&mut self, attempt: &str, at: u64, kind: FailureKind) {
        self.ended(
            attempt,
            at,
            WorkerExit::Failed(Failure {
                kind,
                message: "The worker failed.".to_owned(),
            }),
        );
    }

    /// Both attempts of a fresh run started, in the order implementation, regression.
    fn running(&mut self) -> (RunView, String, String) {
        let view = self.start();
        let (i, r) = attempts(&view);
        self.started(&i, 4001, 1_000);
        self.started(&r, 4002, 1_010);
        (self.show(&view.run.id), i, r)
    }

    fn verified(&mut self) -> RunView {
        let (view, i, r) = self.running();
        self.replied(&i, 2_000);
        self.replied(&r, 2_010);
        let done = self.show(&view.run.id);
        assert_eq!(done.run.state, RunState::Verified);
        done
    }

    fn command_params(&mut self, run: &str) -> CommandParams {
        CommandParams {
            project: self.project.clone(),
            run: run.to_owned(),
            command: self.command(),
        }
    }

    fn pause(&mut self, run: &str) -> R<RunView> {
        let p = self.command_params(run);
        self.rt.pause(self.api.store(), p)
    }

    fn resume(&mut self, run: &str) -> R<RunView> {
        let p = self.command_params(run);
        self.rt.resume(self.api.store(), p)
    }

    fn approve(&mut self, run: &str) -> R<ApproveResult> {
        let p = self.command_params(run);
        self.rt.approve(self.api.store(), p)
    }

    fn cancel(&mut self, run: &str, task: Option<TaskRole>) -> R<RunView> {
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

    fn reject(&mut self, run: &str, reason: &str) -> R<RunView> {
        let command = self.command();
        self.rt.reject(
            self.api.store(),
            RejectParams {
                project: self.project.clone(),
                run: run.to_owned(),
                command,
                reason: reason.to_owned(),
            },
        )
    }

    /// The digest of the packet a new attempt of this task would get now.
    fn fresh(&mut self, run: &str, task: TaskRole, provider: Option<Provider>) -> String {
        self.rt
            .packet(
                self.api.store(),
                PacketParams {
                    project: self.project.clone(),
                    run: run.to_owned(),
                    task,
                    attempt: None,
                    provider,
                },
            )
            .expect("packet")
            .packet
            .sha256
    }

    fn retry(&mut self, run: &str, task: TaskRole) -> R<RunView> {
        let expect = (task != TaskRole::Verification).then(|| self.fresh(run, task, None));
        let command = self.command();
        self.rt.retry(
            self.api.store(),
            RetryParams {
                project: self.project.clone(),
                run: run.to_owned(),
                command,
                task,
                expect,
            },
        )
    }

    fn assign(&mut self, run: &str, task: TaskRole, assignment: Assignment) -> R<RunView> {
        let expect = self.fresh(run, task, Some(assignment.provider));
        let command = self.command();
        self.rt.assign(
            self.api.store(),
            AssignParams {
                project: self.project.clone(),
                run: run.to_owned(),
                command,
                task,
                assignment,
                expect,
            },
        )
    }

    fn recheck(&mut self, run: &str) -> R<RunView> {
        let proposal = self.show(run).run.proposal;
        let p = self.start_params(&proposal, false);
        let command = self.command();
        self.rt.recheck(
            self.api.store(),
            RecheckParams {
                project: self.project.clone(),
                run: run.to_owned(),
                command,
                base: p.base,
                expect: p.expect,
                hold: false,
            },
        )
    }

    fn edit(&mut self, edit: Edit) -> Blueprint {
        let base = self.blueprint().revision;
        let change = self.command();
        self.api
            .edit(EditParams {
                project: self.project.clone(),
                base,
                change,
                edit,
                instruction: false,
                focus: None,
            })
            .expect("edited")
            .state
            .blueprint
    }

    fn active(&mut self) -> u64 {
        self.rt.active_runs(self.api.store().db()).expect("count")
    }

    fn artifact(&mut self, run: &str, attempt: &str, path: &str) -> R<ArtifactResult> {
        self.rt.artifact(
            self.api.store(),
            ArtifactParams {
                project: self.project.clone(),
                run: run.to_owned(),
                attempt: attempt.to_owned(),
                path: path.to_owned(),
            },
        )
    }

    fn history_len(&mut self) -> usize {
        self.api
            .store()
            .history(&self.project, 100)
            .expect("history")
            .len()
    }
}

fn attempts(view: &RunView) -> (String, String) {
    let find = |role| {
        view.attempts
            .iter()
            .filter(|a| a.role == role)
            .max_by_key(|a| a.number)
            .map(|a| a.id.clone())
            .expect("an attempt")
    };
    (find(TaskRole::Implementation), find(TaskRole::Regression))
}

fn gapless(h: &mut H, run: &str) {
    let events = h.events(run);
    for (i, event) in events.iter().enumerate() {
        assert_eq!(event.seq, i as u64 + 1, "seq of {event:?}");
    }
    assert_eq!(h.show(run).run.last_seq, events.len() as u64);
}

// T2

#[test]
fn attempt_events_prove_overlap() {
    let mut h = H::new();
    let view = h.start();
    let (i, r) = attempts(&view);
    assert_eq!(h.script.batches.lock().unwrap().len(), 1, "one batch");
    assert_eq!(h.script.batches.lock().unwrap()[0].len(), 2);
    // Each attempt gets its own work directory below the host root.
    let dirs: Vec<PathBuf> = h
        .script
        .seen
        .lock()
        .unwrap()
        .iter()
        .map(|s| s.workdir.clone())
        .collect();
    assert_ne!(dirs[0], dirs[1]);
    for (dir, attempt) in dirs.iter().zip([&i, &r]) {
        assert_eq!(
            dir,
            &h.dir.path().join("runs").join(&view.run.id).join(attempt)
        );
    }
    h.started(&i, 111, 100);
    h.started(&r, 222, 110);
    h.replied(&i, 200);
    h.replied(&r, 210);
    let events = h.events(&view.run.id);
    let mut spans = Vec::new();
    for role in [&i, &r] {
        let mut started = None;
        let mut ended = None;
        for e in &events {
            match &e.event {
                EventBody::AttemptStarted {
                    attempt,
                    pid,
                    started_at,
                    ..
                } if attempt == role => started = Some((*pid, *started_at)),
                EventBody::AttemptEnded {
                    attempt,
                    pid,
                    started_at,
                    ended_at,
                    ..
                } if attempt == role => {
                    assert_eq!(*started_at, started.map(|s| s.1));
                    assert_eq!(*pid, started.and_then(|s| s.0));
                    ended = Some(*ended_at);
                }
                _ => {}
            }
        }
        let (pid, start) = started.expect("attempt.started");
        assert!(pid.is_some());
        spans.push((start, ended.expect("attempt.ended")));
    }
    assert_ne!(spans[0].0, spans[1].0);
    assert!(spans[0].0.max(spans[1].0) < spans[0].1.min(spans[1].1));
}

// T3

fn comparable(view: &RunView) -> Value {
    json!({
        "state": view.run.state,
        "block": view.run.block,
        "accepted": view.join.as_ref().map(|j| j.accepted),
        "problems": view.join.as_ref().map(|j| &j.problems),
        "digest": view.join.as_ref().map(|j| &j.digest),
        "failures": view.attempts.iter().map(|a| a.failure.as_ref().map(|f| f.kind)).collect::<Vec<_>>(),
        "checks": view.verification.as_ref().map(|v| (&v.checks, v.passed)),
    })
}

#[test]
fn join_ignores_arrival_order() {
    let mut h = H::new();
    let a = h.start();
    let b = h.start();
    let (ai, ar) = attempts(&a);
    let (bi, br) = attempts(&b);
    for (i, r) in [(&ai, &ar), (&bi, &br)] {
        h.started(i, 1, 1);
        h.started(r, 2, 2);
    }
    h.replied(&ai, 10);
    h.replied(&ar, 11);
    h.replied(&br, 10);
    h.replied(&bi, 11);
    let (first, second) = (h.show(&a.run.id), h.show(&b.run.id));
    assert_eq!(first.run.state, RunState::Verified);
    assert!(first.join.as_ref().unwrap().accepted);
    assert!(first.join.as_ref().unwrap().digest.is_some());
    assert_eq!(comparable(&first), comparable(&second));
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 10, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn join_outcome_is_independent_of_arrival_order(
        implementation in prop_oneof![Just(None), Just(Some("key")), Just(Some("other"))],
        regression in prop_oneof![Just(None), Just(Some("key")), Just(Some("bucket+key"))],
        rotate in 0usize..5,
        spare in 0usize..5,
    ) {
        let cell = RefCell::new(H::new());
        let mut guard = cell.borrow_mut();
        let h = &mut *guard;
        let a = h.start();
        let b = h.start();
        let (ai, ar) = attempts(&a);
        let (bi, br) = attempts(&b);
        for (i, r) in [(&ai, &ar), (&bi, &br)] {
            h.started(i, 1, 1);
            h.started(r, 2, 2);
        }
        h.replied_with(&ai, 10, implementation, rotate);
        h.replied_with(&ar, 11, regression, spare);
        h.replied_with(&br, 10, regression, spare);
        h.replied_with(&bi, 11, implementation, rotate);
        let (first, second) = (h.show(&a.run.id), h.show(&b.run.id));
        prop_assert_eq!(comparable(&first), comparable(&second));
        let wanted = a.run.proposal.value.as_str();
        let agree = implementation.unwrap_or(wanted) == wanted && regression.unwrap_or(wanted) == wanted;
        prop_assert_eq!(first.join.as_ref().is_some_and(|j| j.accepted), agree);
        prop_assert_eq!(first.run.state, if agree { RunState::Verified } else { RunState::Blocked });
        // A value the policy cannot evaluate is a failed attempt, not a join.
        let broken = implementation == Some("other");
        prop_assert_eq!(first.join.is_none(), broken);
        if broken {
            prop_assert_eq!(first.run.block, Some(BlockKind::PartialFailure));
            prop_assert_eq!(
                first.attempts[0].failure.as_ref().map(|f| f.kind),
                Some(FailureKind::MaterializeFailed)
            );
        }
    }
}

// T4

fn result(role: TaskRole, writes: &[&str], value: &str, digest: &str) -> TaskResult {
    TaskResult {
        attempt: format!("att-{digest}"),
        role,
        fingerprint: "base".into(),
        proposal_digest: "proposal".into(),
        reply: WorkerReply {
            value: value.into(),
            decisions: vec![],
            assumptions: vec![],
            guards: vec![],
            cases: vec![],
            failures: vec![],
        },
        writes: writes.iter().map(|w| (*w).to_owned()).collect(),
        artifacts: vec![],
        digest: digest.into(),
    }
}

fn fixed_parts() -> (Proposal, Writes) {
    (
        Proposal {
            node: "n".into(),
            field: "f".into(),
            value: "v".into(),
            reason: "r".into(),
        },
        Writes {
            implementation: vec!["blueprint.mjs".into(), "record:n/f".into()],
            regression: vec!["regression.mjs".into()],
        },
    )
}

#[test]
fn join_refuses_overlapping_writes() {
    let (proposal, writes) = fixed_parts();
    let fixed = pure::Fixed {
        fingerprint: "base",
        proposal_digest: "proposal",
        proposal: &proposal,
        writes: &writes,
    };
    let implementation = result(TaskRole::Implementation, &["blueprint.mjs"], "v", "a");
    let regression = result(TaskRole::Regression, &["blueprint.mjs"], "v", "b");
    let (problems, digest) = pure::join(&fixed, &implementation, &regression);
    assert!(digest.is_none());
    let kinds: Vec<_> = problems.iter().map(|p| p.kind).collect();
    assert_eq!(
        kinds,
        [BlockKind::WriteOutsideAllowed, BlockKind::WriteOverlap]
    );
    assert!(problems.iter().all(|p| !p.message.is_empty()));
    // Every kind, in the documented order.
    let mut other = result(
        TaskRole::Implementation,
        &["x.mjs", "regression.mjs"],
        "w",
        "a",
    );
    other.fingerprint = "else".into();
    let (problems, _) = pure::join(
        &fixed,
        &other,
        &result(TaskRole::Regression, &["regression.mjs"], "v", "b"),
    );
    let kinds: Vec<_> = problems.iter().map(|p| p.kind).collect();
    assert_eq!(
        kinds,
        [
            BlockKind::BaseMismatch,
            BlockKind::WriteOutsideAllowed,
            BlockKind::WriteOverlap,
            BlockKind::ValueContradiction
        ]
    );
    // A clean pair is accepted with the documented digest, in either role order of arrival.
    let good_i = result(TaskRole::Implementation, &["blueprint.mjs"], "v", "a");
    let good_r = result(TaskRole::Regression, &["regression.mjs"], "v", "b");
    let (problems, digest) = pure::join(&fixed, &good_i, &good_r);
    assert!(problems.is_empty());
    assert_eq!(digest, Some(domain::digest(b"a:b")));
}

// T5

#[test]
fn contradicting_values_block_with_both_sides() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let revision = h.blueprint().revision;
    h.replied(&i, 20);
    h.replied_with(&r, 21, Some("key"), 0);
    let done = h.show(&view.run.id);
    assert_eq!(done.run.state, RunState::Blocked);
    assert_eq!(done.run.block, Some(BlockKind::ValueContradiction));
    let block = done.block.expect("a block");
    assert_eq!(block.kind, BlockKind::ValueContradiction);
    assert_eq!(block.problems[0].kind, BlockKind::ValueContradiction);
    assert_eq!(block.sides.len(), 2);
    assert!(block.sides.iter().all(|s| s.result.is_some()));
    assert_eq!(block.sides[0].role, TaskRole::Implementation);
    assert_eq!(block.sides[1].result.as_ref().unwrap().reply.value, "key");
    assert!(!done.join.unwrap().accepted);
    assert!(done.verification.is_none());
    assert_eq!(done.attempts.len(), 2);
    assert_eq!(h.blueprint().revision, revision);
    assert_eq!(h.history_len(), 0);
    assert!(kind_of(h.approve(&view.run.id)) == RefusalKind::Invalid);
}

// T6

#[test]
fn partial_failure_blocks_without_join() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    h.replied(&i, 20);
    h.failed(&r, 21, FailureKind::ExitStatus);
    let done = h.show(&view.run.id);
    assert_eq!(done.run.state, RunState::Blocked);
    assert_eq!(done.run.block, Some(BlockKind::PartialFailure));
    let block = done.block.expect("a block");
    assert!(block.sides[0].result.is_some() && block.sides[0].failure.is_none());
    assert!(block.sides[1].result.is_none());
    assert_eq!(
        block.sides[1].failure.as_ref().unwrap().kind,
        FailureKind::ExitStatus
    );
    assert!(done.join.is_none());
    let events = h.events(&view.run.id);
    let observation = events
        .iter()
        .find_map(|e| match &e.event {
            EventBody::ObservationRecorded { observation } => Some(observation.clone()),
            _ => None,
        })
        .expect("a runtime observation");
    assert_eq!(observation.author, "runtime");
    assert_eq!(
        observation.message,
        "Regression attempt 1 with local failed: exitStatus."
    );
    assert_eq!(observation.fingerprint, done.run.base_fingerprint);
    let count: i64 = h
        .api
        .store()
        .db()
        .query_row("SELECT COUNT(*) FROM run_joins", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

// T7

#[test]
fn rejected_run_never_applies() {
    let mut h = H::new();
    let view = h.verified();
    let run = view.run.id.clone();
    assert_eq!(view.run.passed, Some(true));
    assert_eq!(
        kind_of(h.reject(&run, &"x".repeat(501))),
        RefusalKind::Invalid
    );
    assert_eq!(kind_of(h.reject(&run, "")), RefusalKind::Invalid);
    assert_eq!(
        kind_of(h.reject(&run, "Bearer secret-token-value")),
        RefusalKind::Invalid
    );
    let rejected = h.reject(&run, "The grouping is wrong.").expect("rejected");
    assert_eq!(rejected.run.state, RunState::Rejected);
    assert_eq!(rejected.rejection.unwrap().reason, "The grouping is wrong.");
    assert_eq!(kind_of(h.approve(&run)), RefusalKind::Invalid);
    assert_eq!(kind_of(h.recheck(&run)), RefusalKind::Invalid);
    assert_eq!(kind_of(h.cancel(&run, None)), RefusalKind::Invalid);
    assert_eq!(h.history_len(), 0);
    assert_eq!(h.blueprint().revision, 1);
    assert!(h.kinds(&run).contains(&"run.rejected".to_owned()));
}

// T8

#[test]
fn duplicate_approval_applies_once() {
    let mut h = H::new();
    let view = h.verified();
    let run = view.run.id.clone();
    let before = h.blueprint();
    let p1 = h.command_params(&run);
    let first = h.rt.approve(h.api.store(), p1.clone()).expect("approved");
    let second = h.approve(&run).expect("again");
    let third = h.rt.approve(h.api.store(), p1).expect("replayed");
    assert_eq!(first, second);
    assert_eq!(first, third);
    assert_eq!(first.change.id, format!("approve-{run}"));
    assert_eq!(first.change.via, "run");
    assert_eq!(first.run.state, RunState::Approved);
    assert_eq!(h.history_len(), 1);
    let after = h.blueprint();
    assert_eq!(after.revision, before.revision + 1);
    assert_eq!(after.records.len(), before.records.len() + 1);
    let added = after.records.last().unwrap();
    assert_eq!(added.kind, Kind::Decision);
    assert_eq!(added.origin, Origin::Confirmed);
    assert_eq!(
        (added.node.as_str(), added.field.as_str()),
        (
            view.run.proposal.node.as_str(),
            view.run.proposal.field.as_str()
        )
    );
    // Other assumptions keep their source.
    for record in &before.records {
        assert_eq!(
            after.records.iter().find(|r| r.id == record.id),
            Some(record)
        );
    }
    let shown = h.show(&run);
    assert_eq!(shown.run.state, RunState::Approved);
    let approval = shown.approval.expect("approval");
    assert_eq!(approval.change, format!("approve-{run}"));
    assert_eq!(approval.revision, Some(after.revision));
    let kinds = h.kinds(&run);
    assert_eq!(kinds.iter().filter(|k| *k == "run.approving").count(), 1);
    assert_eq!(kinds.iter().filter(|k| *k == "run.approved").count(), 1);
    gapless(&mut h, &run);
}

#[test]
fn a_resolver_without_a_partition_record_is_dispatched_verified_and_approved_once() {
    let mut h = H::with(crate::policy::shelf());
    let before = h.blueprint();
    assert!(before.current("tidy", "partition").is_none());
    let proposal = h.proposal();
    assert_eq!(
        (
            proposal.node.as_str(),
            proposal.field.as_str(),
            proposal.value.as_str()
        ),
        ("tidy", "partition", "bucket+key")
    );
    // The default is no proposal, and a field without a record is not one either.
    let same = Proposal {
        value: "key".into(),
        ..proposal.clone()
    };
    let params = h.start_params(&same, false);
    assert_eq!(
        kind_of(h.rt.start(h.api.store(), params)),
        RefusalKind::Invalid
    );
    assert_eq!(h.active(), 0);

    // Both local tasks work from the packets that a preview gives, and the run verifies.
    let started = h.start();
    let (implementation, regression) = attempts(&started);
    h.started(&implementation, 4001, 1_000);
    h.started(&regression, 4002, 1_010);
    for (attempt, at) in [(&implementation, 2_000), (&regression, 2_010)] {
        let reply = crate::worker::stand_in_reply(&h.script.packet(attempt).body).unwrap();
        h.ended(attempt, at, WorkerExit::Replied(reply));
    }
    let view = h.show(&started.run.id);
    assert_eq!(view.run.state, RunState::Verified);
    let run = view.run.id.clone();
    assert_eq!(view.run.proposal, proposal);
    assert_eq!(view.run.passed, Some(true), "{:?}", view.verification);
    assert_eq!(h.blueprint(), before, "a run never writes the project");
    for role in [Role::Implementation, Role::Regression] {
        let packet = h.preview(role, Provider::Local, &proposal);
        assert!(packet.body.contains("bucket+key"));
    }

    // Approval appends the one record, once.
    let first = h.approve(&run).expect("approved");
    let second = h.approve(&run).expect("again");
    assert_eq!(first, second);
    assert_eq!(first.run.state, RunState::Approved);
    assert_eq!(h.history_len(), 1);
    let after = h.blueprint();
    assert_eq!(after.revision, before.revision + 1);
    assert_eq!(
        &after.records[..before.records.len()],
        before.records.as_slice()
    );
    assert_eq!(after.records.len(), before.records.len() + 1);
    let added = after.records.last().unwrap();
    assert_eq!(
        (
            added.id.as_str(),
            added.kind,
            added.origin,
            added.value.as_str()
        ),
        ("D01", Kind::Decision, Origin::Confirmed, "bucket+key")
    );
    assert_eq!(added.supersedes, None);
    assert_eq!(first.change.touched, ["D01"]);
    gapless(&mut h, &run);
}

#[test]
fn a_changed_blueprint_still_makes_such_an_approval_stale() {
    let mut h = H::with(crate::policy::shelf());
    let view = h.verified();
    let run = view.run.id.clone();
    h.edit(Edit::PutItem {
        item: domain::Item {
            id: "p4".into(),
            source: "shelf".into(),
            bucket: "bag".into(),
            key: "salt".into(),
            variant: "JPG".into(),
        },
    });
    assert_eq!(kind_of(h.approve(&run)), RefusalKind::Stale);
    assert!(h.blueprint().current("tidy", "partition").is_none());
    assert_eq!(h.history_len(), 1, "only the user's edit");
}

// T9

#[test]
fn semantic_change_makes_approval_stale() {
    let mut h = H::new();
    let view = h.verified();
    let run = view.run.id.clone();
    let resolver = h.resolvers().remove(0);
    h.edit(Edit::SetValue {
        node: resolver,
        field: "preview".into(),
        value: "RAW".into(),
        kind: Kind::Decision,
        reason: "The user prefers RAW.".into(),
    });
    assert_eq!(kind_of(h.approve(&run)), RefusalKind::Stale);
    let shown = h.show(&run);
    assert!(shown.run.stale);
    assert_eq!(shown.run.state, RunState::Verified);
    assert_eq!(h.history_len(), 1, "only the user's edit");
    let successor = h.recheck(&run).expect("rechecked");
    assert_ne!(successor.run.id, run);
    assert_eq!(successor.run.rechecks.as_deref(), Some(run.as_str()));
    assert!(!successor.run.stale);
    let old = h.show(&run);
    assert_eq!(old.run.state, RunState::Superseded);
    assert_eq!(
        old.run.superseded_by.as_deref(),
        Some(successor.run.id.as_str())
    );
    assert!(h.kinds(&run).contains(&"run.superseded".to_owned()));
    // The successor's packets are exactly what the preview gives now.
    let proposal = successor.run.proposal.clone();
    for (role, task, attempt) in [
        (
            Role::Implementation,
            TaskRole::Implementation,
            attempts(&successor).0,
        ),
        (
            Role::Regression,
            TaskRole::Regression,
            attempts(&successor).1,
        ),
    ] {
        let frozen =
            h.rt.packet(
                h.api.store(),
                PacketParams {
                    project: h.project.clone(),
                    run: successor.run.id.clone(),
                    task,
                    attempt: Some(attempt),
                    provider: None,
                },
            )
            .unwrap();
        assert!(frozen.frozen);
        assert_eq!(frozen.packet, h.preview(role, Provider::Local, &proposal));
    }
    let (i, r) = attempts(&successor);
    h.started(&i, 1, 1);
    h.started(&r, 2, 2);
    h.replied(&i, 3);
    h.replied(&r, 4);
    let done = h.show(&successor.run.id);
    assert_eq!(done.run.state, RunState::Verified);
    assert_eq!(done.run.passed, Some(true), "{:?}", done.verification);
    let approved = h.approve(&successor.run.id).expect("approved");
    assert_eq!(approved.run.state, RunState::Approved);
    assert_eq!(h.blueprint().revision, 3);
    // A run that did not change in meaning cannot be rechecked.
    assert_eq!(kind_of(h.recheck(&successor.run.id)), RefusalKind::Invalid);
}

// T10

#[test]
fn move_only_keeps_approval_valid() {
    let mut h = H::new();
    let view = h.verified();
    let run = view.run.id.clone();
    let node = h.blueprint().nodes[0].id.clone();
    h.edit(Edit::Move {
        positions: vec![Position {
            id: node.clone(),
            x: 123.5,
            y: -7.25,
        }],
    });
    h.edit(Edit::Fold {
        ids: vec![node.clone()],
        folded: true,
    });
    assert!(!h.show(&run).run.stale);
    let approved = h.approve(&run).expect("approved");
    assert_eq!(approved.run.state, RunState::Approved);
    let b = h.blueprint();
    let moved = b.node(&node).unwrap();
    assert_eq!((moved.x, moved.y, moved.folded), (123.5, -7.25, true));
    assert_eq!(b.revision, 4);
}

// T11

#[test]
fn cancel_then_late_success_is_dropped() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let run = view.run.id.clone();
    let cancelling = h.cancel(&run, None).expect("cancel requested");
    assert_eq!(cancelling.run.state, RunState::Cancelling);
    assert!(cancelling.cancel.as_ref().unwrap().confirmed_at.is_none());
    assert!(cancelling.run.active);
    assert!(h.script.cancelled(&i) && h.script.cancelled(&r));
    assert!(
        cancelling
            .attempts
            .iter()
            .all(|a| a.state == AttemptState::Stopping)
    );
    h.replied(&i, 30);
    assert_eq!(h.show(&run).run.state, RunState::Cancelling);
    h.ended(&r, 31, WorkerExit::Stopped);
    let done = h.show(&run);
    assert_eq!(done.run.state, RunState::Cancelled);
    assert!(done.cancel.as_ref().unwrap().confirmed_at.is_some());
    assert!(!done.run.active);
    assert!(
        done.attempts
            .iter()
            .all(|a| a.state == AttemptState::Cancelled)
    );
    let events = h.events(&run);
    assert!(events.iter().any(|e| matches!(
        &e.event,
        EventBody::AttemptDropped {
            reason: DropReason::Late,
            ..
        }
    )));
    assert!(
        !events
            .iter()
            .any(|e| matches!(&e.event, EventBody::ResultStored { .. }))
    );
    assert_eq!(kind_of(h.approve(&run)), RefusalKind::Invalid);
    assert_eq!(h.history_len(), 0);
    assert_eq!(h.blueprint().revision, 1);
    gapless(&mut h, &run);
    // A queued attempt of a held run is cancelled at once, and confirmed at once.
    let held = h.try_start(true).expect("held");
    assert_eq!(held.run.state, RunState::Paused);
    let gone = h.cancel(&held.run.id, None).expect("cancelled");
    assert_eq!(gone.run.state, RunState::Cancelled);
    assert!(gone.cancel.unwrap().confirmed_at.is_some());
    assert!(
        gone.attempts
            .iter()
            .all(|a| a.state == AttemptState::Cancelled)
    );
}

#[test]
fn a_task_cancel_needs_the_confirmed_stop_before_blocking() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let run = view.run.id.clone();
    let after = h.cancel(&run, Some(TaskRole::Implementation)).unwrap();
    assert_eq!(after.run.state, RunState::Running, "stop not confirmed yet");
    assert_eq!(after.tasks[0].state, TaskState::Stopping);
    assert!(h.script.cancelled(&i) && !h.script.cancelled(&r));
    h.ended(&i, 40, WorkerExit::Stopped);
    let blocked = h.show(&run);
    assert_eq!(blocked.run.state, RunState::Blocked);
    assert_eq!(blocked.tasks[0].state, TaskState::Cancelled);
    // The other side finishes. One side was cancelled: the counterpart is missing.
    h.replied(&r, 41);
    let blocked = h.show(&run);
    assert_eq!(blocked.run.block, Some(BlockKind::MissingCounterpart));
    // A cancelled task can be retried, and then the run goes on.
    let retried = h.retry(&run, TaskRole::Implementation).expect("retried");
    assert_eq!(retried.run.state, RunState::Running);
    let (again, _) = attempts(&retried);
    assert_ne!(again, i);
    h.started(&again, 9, 50);
    h.replied(&again, 51);
    assert_eq!(h.show(&run).run.state, RunState::Verified);
}

#[test]
fn a_result_is_accepted_only_for_a_running_attempt() {
    let mut h = H::new();
    let view = h.start();
    let run = view.run.id.clone();
    let (i, r) = attempts(&view);
    // A reply for an attempt that never started is dropped, by attempt ID.
    h.replied(&i, 5);
    let shown = h.show(&run);
    assert_eq!(
        shown.attempts.iter().find(|a| a.id == i).unwrap().state,
        AttemptState::Queued
    );
    let events = h.events(&run);
    assert!(events.iter().any(|e| matches!(
        &e.event,
        EventBody::AttemptDropped { attempt, reason: DropReason::Late, .. } if *attempt == i
    )));
    assert!(
        !events
            .iter()
            .any(|e| matches!(&e.event, EventBody::ResultStored { .. }))
    );
    // A spawn failure is the one thing a queued attempt may end with.
    h.failed(&i, 6, FailureKind::SpawnFailed);
    assert_eq!(h.show(&run).attempts[0].state, AttemptState::Failed);
    // After it ended in failure, a late reply changes nothing either.
    h.replied(&i, 7);
    assert_eq!(h.show(&run).attempts[0].state, AttemptState::Failed);
    assert!(h.events(&run).iter().any(|e| matches!(
        &e.event,
        EventBody::AttemptDropped {
            reason: DropReason::Duplicate,
            ..
        }
    )));
    // A lost attempt drops what arrives later as late.
    h.started(&r, 3, 8);
    h.restart();
    let before = h.events(&run).len();
    let text = reply_for(&stored_packet(&mut h, &r), None, 0);
    h.ended(&r, 9, WorkerExit::Replied(text));
    let events = h.events(&run);
    assert_eq!(events.len(), before + 1);
    assert!(matches!(
        &events.last().unwrap().event,
        EventBody::AttemptDropped {
            reason: DropReason::Late,
            ..
        }
    ));
    assert_eq!(h.show(&run).attempts[1].state, AttemptState::Lost);
}

/// The frozen packet of an attempt, read from the ledger.
fn stored_packet(h: &mut H, attempt: &str) -> Packet {
    rows::packet_of(h.api.store().db(), attempt)
        .unwrap()
        .unwrap()
}

// T13

#[test]
fn pause_holds_next_task_only() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let run = view.run.id.clone();
    let pausing = h.pause(&run).expect("paused");
    assert_eq!(pausing.run.state, RunState::Pausing);
    assert!(pausing.run.hold && pausing.run.active);
    assert!(
        !h.script.cancelled(&i) && !h.script.cancelled(&r),
        "never stopped"
    );
    assert_eq!(kind_of(h.pause(&run)), RefusalKind::Invalid);
    h.replied(&i, 20);
    assert_eq!(h.show(&run).run.state, RunState::Pausing);
    h.replied(&r, 21);
    let paused = h.show(&run);
    assert_eq!(paused.run.state, RunState::Paused);
    assert!(!paused.run.active);
    let join = paused.join.as_ref().expect("join");
    assert!(join.accepted);
    let verification = paused
        .attempts
        .iter()
        .find(|a| a.role == TaskRole::Verification);
    assert_eq!(verification.unwrap().state, AttemptState::Queued);
    assert!(verification.unwrap().pid.is_none() && verification.unwrap().provider.is_none());
    assert!(!h.events(&run).iter().any(|e| matches!(
        &e.event,
        EventBody::AttemptStarted {
            task: TaskRole::Verification,
            ..
        }
    )));
    assert_eq!(paused.tasks[2].state, TaskState::Ready);
    let resumed = h.resume(&run).expect("resumed");
    assert!(!resumed.run.hold);
    // The verification starts once the resume is durable, so a poll sees its outcome.
    let verified = h.show(&run);
    assert_eq!(verified.run.state, RunState::Verified);
    let started = h
        .events(&run)
        .into_iter()
        .find_map(|e| match e.event {
            EventBody::AttemptStarted {
                task: TaskRole::Verification,
                pid,
                ..
            } => Some(pid),
            _ => None,
        })
        .expect("verification started");
    assert_eq!(started, Some(std::process::id()));
    assert_eq!(kind_of(h.resume(&run)), RefusalKind::Invalid);
    // A run started on hold launches nothing until it is resumed.
    let held = h.try_start(true).expect("held");
    assert_eq!(held.run.state, RunState::Paused);
    assert!(
        h.script
            .launched()
            .iter()
            .all(|a| !held.attempts.iter().any(|x| &x.id == a))
    );
    h.resume(&held.run.id).expect("resumed");
    assert!(
        h.script
            .launched()
            .iter()
            .any(|a| held.attempts.iter().any(|x| &x.id == a))
    );
}

#[test]
fn a_failed_verification_blocks_and_can_be_retried() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let run = view.run.id.clone();
    // Hold the run so that the verification waits, then damage its input.
    h.pause(&run).unwrap();
    h.replied(&i, 10);
    h.replied(&r, 11);
    assert_eq!(h.show(&run).run.state, RunState::Paused);
    {
        let db = h.api.store().db();
        db.execute_batch("DROP TRIGGER run_artifacts_no_update")
            .unwrap();
        let changed = db
            .execute(
                "UPDATE run_artifacts SET bytes=X'7B' WHERE attempt_id=?1 AND path='candidate.json'",
                [&i],
            )
            .unwrap();
        assert_eq!(changed, 1);
    }
    h.resume(&run).unwrap();
    let blocked = h.show(&run);
    assert_eq!(blocked.run.state, RunState::Blocked);
    assert_eq!(blocked.run.block, Some(BlockKind::TaskFailed));
    assert_eq!(blocked.tasks[2].state, TaskState::Failed);
    let attempt = blocked
        .attempts
        .iter()
        .find(|a| a.role == TaskRole::Verification)
        .unwrap();
    assert_eq!(
        attempt.failure.as_ref().unwrap().kind,
        FailureKind::EvaluationFailed
    );
    assert_eq!(attempt.provider, None);
    assert_eq!(attempt.pid, Some(std::process::id()));
    assert!(blocked.verification.is_none());
    let side = blocked
        .block
        .unwrap()
        .sides
        .into_iter()
        .find(|s| s.role == TaskRole::Verification);
    assert_eq!(
        side.unwrap().failure.unwrap().kind,
        FailureKind::EvaluationFailed
    );
    // Nothing was applied, and a verification that needs no digest runs again.
    assert_eq!(kind_of(h.approve(&run)), RefusalKind::Invalid);
    let retried = h
        .retry(&run, TaskRole::Verification)
        .expect("retry of the verification");
    let numbers: Vec<_> = retried
        .attempts
        .iter()
        .filter(|a| a.role == TaskRole::Verification)
        .map(|a| (a.number, a.state))
        .collect();
    assert_eq!(numbers[0], (1, AttemptState::Failed));
    assert_eq!(numbers.len(), 2, "{numbers:?}");
    assert_eq!(
        h.show(&run).run.state,
        RunState::Blocked,
        "the input is still damaged"
    );
    // A worker retry makes the verification wait for a new join.
    let again = h.retry(&run, TaskRole::Regression);
    assert_eq!(
        kind_of(again),
        RefusalKind::Invalid,
        "a succeeded worker is retried only after a refused join"
    );
    gapless(&mut h, &run);
}

// T14

#[test]
fn restart_marks_running_attempts_lost() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let run = view.run.id.clone();
    assert_eq!(h.active(), 1);
    std::fs::create_dir_all(h.dir.path().join("runs").join(&run).join(&i)).unwrap();
    h.restart();
    assert!(
        h.script.launched().is_empty(),
        "the launcher is never called"
    );
    assert!(
        !h.dir.path().join("runs").join(&run).exists(),
        "work directories are removed"
    );
    let lost = h.show(&run);
    assert_eq!(lost.run.state, RunState::Interrupted);
    assert!(lost.attempts.iter().all(|a| a.state == AttemptState::Lost));
    assert!(
        lost.tasks
            .iter()
            .take(2)
            .all(|t| t.state == TaskState::Lost)
    );
    assert_eq!(h.active(), 0);
    let events = h.events(&run);
    let interrupted = events
        .iter()
        .find_map(|e| match &e.event {
            EventBody::RunInterrupted { lost } => Some(lost.clone()),
            _ => None,
        })
        .expect("run.interrupted");
    let mut expected = vec![i.clone(), r.clone()];
    expected.sort();
    let mut got = interrupted.clone();
    got.sort();
    assert_eq!(got, expected);
    assert_eq!(
        events
            .iter()
            .filter(|e| matches!(&e.event, EventBody::AttemptLost { .. }))
            .count(),
        2
    );
    let observations: Vec<_> = events
        .iter()
        .filter_map(|e| match &e.event {
            EventBody::ObservationRecorded { observation } => Some(observation.message.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(observations.len(), 2);
    assert!(
        observations
            .iter()
            .all(|m| m.ends_with("was lost when the host stopped."))
    );
    assert!(h.script.launched().is_empty());
    // Nothing restarts until a user command. A retry queues attempt 2 and starts it.
    let first = h.retry(&run, TaskRole::Implementation).expect("retry");
    assert_eq!(
        first.run.state,
        RunState::Blocked,
        "the other task is still lost"
    );
    assert_eq!(first.tasks[0].attempts, 2);
    assert_eq!(h.script.launched().len(), 1);
    let second = h.retry(&run, TaskRole::Regression).expect("retry");
    assert_eq!(second.run.state, RunState::Running);
    assert_eq!(second.tasks[1].attempts, 2);
    assert_eq!(h.script.launched().len(), 2);
    let new_packet = h.script.packet(&attempts(&second).0);
    assert!(new_packet.body.contains("was lost when the host stopped."));
    assert_eq!(
        second
            .attempts
            .iter()
            .filter(|a| a.state == AttemptState::Lost)
            .count(),
        2
    );
    gapless(&mut h, &run);
}

#[test]
fn a_restart_with_only_queued_attempts_interrupts_the_run() {
    let mut h = H::new();
    let held = h.try_start(true).expect("held");
    let run = held.run.id.clone();
    let running = h.start();
    // The second run never started its attempts either.
    h.restart();
    assert_eq!(
        h.show(&run).run.state,
        RunState::Paused,
        "held runs stay held"
    );
    let other = h.show(&running.run.id);
    assert_eq!(other.run.state, RunState::Interrupted);
    assert!(
        h.kinds(&running.run.id)
            .contains(&"run.interrupted".to_owned())
    );
    assert!(h.script.launched().is_empty());
    let resumed = h.resume(&running.run.id).expect("resumed");
    assert_eq!(resumed.run.state, RunState::Running);
    assert_eq!(h.script.launched().len(), 2);
}

#[test]
fn a_restart_while_cancelling_ends_cancelled_without_confirmation() {
    let mut h = H::new();
    let (view, _, _) = h.running();
    let run = view.run.id.clone();
    h.cancel(&run, None).unwrap();
    assert_eq!(h.show(&run).run.state, RunState::Cancelling);
    h.restart();
    let done = h.show(&run);
    assert_eq!(done.run.state, RunState::Cancelled);
    assert_eq!(done.cancel.unwrap().confirmed_at, None);
    assert!(done.attempts.iter().all(|a| a.state == AttemptState::Lost));
}

// T16

#[test]
fn duplicate_result_dropped_and_poll_repeatable() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let run = view.run.id.clone();
    let text = reply_for(&h.script.packet(&i), None, 0);
    h.ended(&i, 20, WorkerExit::Replied(text.clone()));
    h.ended(&i, 21, WorkerExit::Replied(text));
    h.failed(&i, 22, FailureKind::ExitStatus);
    h.replied(&r, 23);
    let kinds = h.kinds(&run);
    assert_eq!(
        kinds.iter().filter(|k| *k == "result.stored").count(),
        2,
        "one per task"
    );
    assert_eq!(
        h.events(&run)
            .iter()
            .filter(|e| matches!(&e.event, EventBody::AttemptDropped { attempt, reason: DropReason::Duplicate, .. } if *attempt == i))
            .count(),
        2
    );
    let poll = |h: &mut H| {
        h.rt.events(
            h.api.store(),
            EventsParams {
                project: h.project.clone(),
                run: run.clone(),
                after: 0,
                limit: None,
            },
        )
        .unwrap()
    };
    let before = h.api.store().db().total_changes();
    let (a, b) = (poll(&mut h), poll(&mut h));
    assert_eq!(a, b);
    assert_eq!(
        h.api.store().db().total_changes(),
        before,
        "reads never write"
    );
    assert!(!a.more);
    assert_eq!(a.last, a.events.len() as u64);
    for (n, e) in a.events.iter().enumerate() {
        assert_eq!(e.seq, n as u64 + 1);
    }
    // An unknown attempt is ignored without an event.
    let count = a.events.len();
    h.failed("att-unknown", 30, FailureKind::NoReply);
    assert_eq!(h.events(&run).len(), count);
    // Paging.
    let page =
        h.rt.events(
            h.api.store(),
            EventsParams {
                project: h.project.clone(),
                run: run.clone(),
                after: 2,
                limit: Some(3),
            },
        )
        .unwrap();
    assert_eq!(
        page.events.iter().map(|e| e.seq).collect::<Vec<_>>(),
        [3, 4, 5]
    );
    assert!(page.more);
    assert_eq!(page.last, count as u64);
    let rest =
        h.rt.events(
            h.api.store(),
            EventsParams {
                project: h.project.clone(),
                run: run.clone(),
                after: count as u64 - 1,
                limit: Some(10),
            },
        )
        .unwrap();
    assert_eq!(rest.events.len(), 1);
    assert!(!rest.more);
    for limit in [0, 1001] {
        let error = h.rt.events(
            h.api.store(),
            EventsParams {
                project: h.project.clone(),
                run: run.clone(),
                after: 0,
                limit: Some(limit),
            },
        );
        assert_eq!(kind_of(error), RefusalKind::Invalid);
    }
}

// T17

#[test]
fn lost_reply_returns_stored_outcome() {
    let mut h = H::new();
    let proposal = h.proposal();
    let params = h.start_params(&proposal, false);
    let first = h.rt.start(h.api.store(), params.clone()).expect("started");
    let events = h.events(&first.run.id).len();
    h.restart();
    let again = h.rt.start(h.api.store(), params.clone()).expect("replayed");
    assert_eq!(
        serde_json::to_value(&first).unwrap(),
        serde_json::to_value(&again).unwrap()
    );
    let listed =
        h.rt.list(
            h.api.store(),
            ListParams {
                project: h.project.clone(),
                limit: None,
            },
        )
        .unwrap();
    assert_eq!(listed.runs.len(), 1);
    // The restart marked the run interrupted (run.interrupted and run.state); a replay adds nothing.
    assert_eq!(
        h.events(&first.run.id).len(),
        events + 2,
        "only the restart's own events"
    );
    let before = h.events(&first.run.id).len();
    let _ = h.rt.start(h.api.store(), params.clone()).unwrap();
    assert_eq!(
        h.events(&first.run.id).len(),
        before,
        "a replay appends nothing"
    );
    let changed = StartParams {
        hold: true,
        ..params.clone()
    };
    assert_eq!(
        kind_of(h.rt.start(h.api.store(), changed)),
        RefusalKind::Conflict
    );
    // The same ID for another method is a conflict too.
    let wrong = CommandParams {
        project: h.project.clone(),
        run: first.run.id.clone(),
        command: params.command.clone(),
    };
    assert_eq!(
        kind_of(h.rt.pause(h.api.store(), wrong)),
        RefusalKind::Conflict
    );
    assert_eq!(
        h.rt.list(
            h.api.store(),
            ListParams {
                project: h.project.clone(),
                limit: None
            }
        )
        .unwrap()
        .runs
        .len(),
        1
    );
}

#[test]
fn accepted_commands_replay_after_a_restart() {
    let mut h = H::new();
    let held = h.try_start(true).unwrap();
    let run = held.run.id.clone();
    let resume = h.command_params(&run);
    let first = h.rt.resume(h.api.store(), resume.clone()).unwrap();
    h.restart();
    let again = h.rt.resume(h.api.store(), resume.clone()).unwrap();
    assert_eq!(first, again);
    assert!(h.script.launched().is_empty(), "a replay launches nothing");
    // Refused commands are not stored: the ID is free afterwards.
    let cancel = |run: &str| CancelParams {
        project: h.project.clone(),
        run: run.into(),
        command: "reuse-me".into(),
        task: None,
    };
    let missing = cancel("run-missing");
    assert_eq!(
        kind_of(h.rt.cancel(h.api.store(), missing)),
        RefusalKind::NotFound
    );
    let real = cancel(&run);
    let done =
        h.rt.cancel(h.api.store(), real)
            .expect("the ID is still free");
    assert_eq!(done.run.state, RunState::Cancelled);
}

// T18

#[test]
fn assignee_swap_keeps_decisions_and_failures() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let run = view.run.id.clone();
    let original = h.script.packet(&i);
    h.ended(&i, 20, WorkerExit::Replied("this is not json".into()));
    let failed = h.show(&run);
    assert_eq!(failed.tasks[0].state, TaskState::Failed);
    assert_eq!(
        failed.attempts[0].failure.as_ref().unwrap().kind,
        FailureKind::InvalidReply
    );
    assert_eq!(failed.run.block, Some(BlockKind::PartialFailure));
    let claude = Assignment {
        provider: Provider::Claude,
        model: Some("claude-test_1.5".into()),
    };
    // A running task cannot be swapped; a stale digest is refused; a bad model is refused.
    assert_eq!(
        kind_of(h.assign(&run, TaskRole::Regression, claude.clone())),
        RefusalKind::Invalid
    );
    let preview =
        h.rt.packet(
            h.api.store(),
            PacketParams {
                project: h.project.clone(),
                run: run.clone(),
                task: TaskRole::Implementation,
                attempt: None,
                provider: Some(Provider::Claude),
            },
        )
        .unwrap();
    assert!(!preview.frozen && preview.attempt.is_none());
    let command = h.command();
    let wrong = AssignParams {
        project: h.project.clone(),
        run: run.clone(),
        command: command.clone(),
        task: TaskRole::Implementation,
        assignment: claude.clone(),
        expect: "0".repeat(64),
    };
    assert_eq!(
        kind_of(h.rt.assign(h.api.store(), wrong.clone())),
        RefusalKind::Stale
    );
    let model = |model: &str, provider| Assignment {
        provider,
        model: Some(model.into()),
    };
    for bad in ["", "has space", "--flag=1", "a;b", &"x".repeat(65)] {
        let result = h.assign(&run, TaskRole::Implementation, model(bad, Provider::Claude));
        let kind = kind_of(result);
        assert!(
            kind == RefusalKind::Invalid || kind == RefusalKind::Stale,
            "{bad:?} {kind:?}"
        );
    }
    assert_eq!(
        kind_of(h.assign(
            &run,
            TaskRole::Implementation,
            model("fine", Provider::Local)
        )),
        RefusalKind::Unsupported
    );
    let assigned =
        h.rt.assign(
            h.api.store(),
            AssignParams {
                expect: preview.packet.sha256.clone(),
                ..wrong
            },
        )
        .expect("assigned");
    assert_eq!(
        assigned.tasks[0].assignment.as_ref().unwrap().provider,
        Provider::Claude
    );
    assert_eq!(assigned.tasks[0].attempts, 2);
    let fresh = attempts(&assigned).0;
    assert_ne!(fresh, i);
    let frozen =
        h.rt.packet(
            h.api.store(),
            PacketParams {
                project: h.project.clone(),
                run: run.clone(),
                task: TaskRole::Implementation,
                attempt: Some(fresh.clone()),
                provider: None,
            },
        )
        .unwrap();
    assert!(frozen.frozen);
    assert_eq!(frozen.packet, preview.packet);
    let (old, new): (Value, Value) = (
        serde_json::from_str(&original.body).unwrap(),
        serde_json::from_str(&frozen.packet.body).unwrap(),
    );
    for key in ["decisions", "assumptions", "guards"] {
        assert_eq!(old["current"][key], new["current"][key], "{key}");
    }
    assert_eq!(new["provider"], "claude");
    assert_eq!(old["observations"]["current"], json!([]));
    assert_eq!(new["observations"]["current"].as_array().unwrap().len(), 1);
    assert!(
        new["observations"]["current"][0]["message"]
            .as_str()
            .unwrap()
            .contains("Implementation attempt 1 with local failed: invalidReply.")
    );
    assert!(h.kinds(&run).contains(&"task.assigned".to_owned()));
    // Creation values never change, an assignment excepted.
    let after = h.show(&run);
    assert_eq!(after.spec, failed.spec);
    assert_eq!(after.writes, failed.writes);
    assert_eq!(after.run.proposal, failed.run.proposal);
    assert_eq!(after.run.base_revision, failed.run.base_revision);
    assert_eq!(after.run.base_fingerprint, failed.run.base_fingerprint);
    assert_eq!(after.tasks[1].assignment, failed.tasks[1].assignment);
    // The model reached the launcher, together with the packet.
    let seen = h.script.seen.lock().unwrap();
    let launched = seen.iter().find(|s| s.attempt == fresh).expect("launched");
    assert_eq!(launched.provider, Provider::Claude);
    assert_eq!(launched.model.as_deref(), Some("claude-test_1.5"));
    assert_eq!(launched.packet, preview.packet);
    drop(seen);
    // The run goes on: the swapped attempt and the other task finish.
    h.started(&fresh, 5, 30);
    h.replied(&fresh, 31);
    h.replied(&r, 32);
    assert_eq!(h.show(&run).run.state, RunState::Verified);
    gapless(&mut h, &run);
}

#[test]
fn a_queued_attempt_is_replaced_by_an_assignment() {
    let mut h = H::new();
    let held = h.try_start(true).unwrap();
    let run = held.run.id.clone();
    let first = attempts(&held).0;
    let swapped = h
        .assign(
            &run,
            TaskRole::Implementation,
            Assignment {
                provider: Provider::Codex,
                model: None,
            },
        )
        .expect("assigned while queued");
    let old = swapped.attempts.iter().find(|a| a.id == first).unwrap();
    assert_eq!(old.state, AttemptState::Cancelled);
    assert_eq!(swapped.tasks[0].attempts, 2);
    assert_eq!(swapped.run.state, RunState::Paused);
    h.resume(&run).unwrap();
    let seen = h.script.seen.lock().unwrap();
    assert!(seen.iter().all(|s| s.attempt != first));
    assert!(seen.iter().any(|s| s.provider == Provider::Codex));
}

// T19

#[test]
fn packet_keeps_shared_checker_cases() {
    let mut b = samples::frame_lab();
    let first = b
        .nodes
        .iter()
        .find(|n| n.kind == NodeKind::Resolver)
        .unwrap()
        .clone();
    let source = b
        .nodes
        .iter()
        .find(|n| n.kind == NodeKind::Source)
        .unwrap()
        .clone();
    let second = Node {
        id: "second-resolver".into(),
        title: "Second grouping".into(),
        ..first.clone()
    };
    b.edges.push(domain::Edge {
        id: "feed-second".into(),
        from: source.id.clone(),
        out: "items".into(),
        to: second.id.clone(),
        inlet: "in0".into(),
    });
    b.records.push(domain::Record {
        id: "second-partition".into(),
        node: second.id.clone(),
        field: "partition".into(),
        value: "key".into(),
        kind: Kind::Assumption,
        origin: Origin::Agent,
        reason: "Group by name.".into(),
        supersedes: None,
    });
    b.cases.push(domain::Case {
        id: "second-case".into(),
        node: second.id.clone(),
        title: "Second grouping keeps one group".into(),
        inputs: vec![],
        assertion: domain::Assertion::Groups,
        field: String::new(),
        expected: "1".into(),
    });
    b.nodes.push(second.clone());
    let mut h = H::with(b);
    let resolvers = h.resolvers();
    assert_eq!(resolvers.len(), 2);
    let own_case = h
        .blueprint()
        .cases
        .iter()
        .find(|c| c.node == resolvers[0])
        .unwrap()
        .id
        .clone();
    let view = h.start();
    assert_eq!(view.run.proposal.node, resolvers[0]);
    let (i, r) = attempts(&view);
    for attempt in [&i, &r] {
        let packet = h.script.packet(attempt);
        let facts = pure::facts(&packet.body).unwrap();
        assert!(facts.cases.contains(&"second-case".to_owned()));
        assert!(facts.cases.contains(&own_case));
        assert_eq!(facts.cases.len(), h.blueprint().cases.len());
    }
    h.started(&i, 1, 1);
    h.started(&r, 2, 2);
    // A reply that leaves out the other resolver's case is not a valid reply.
    let text = reply_for(&h.script.packet(&i), None, 0);
    let mut reply: WorkerReply = serde_json::from_str(&text).unwrap();
    reply.cases.retain(|c| c != "second-case");
    h.ended(
        &i,
        5,
        WorkerExit::Replied(serde_json::to_string(&reply).unwrap()),
    );
    let failed = h.show(&view.run.id);
    assert_eq!(failed.attempts[0].state, AttemptState::Failed);
    assert_eq!(
        failed.attempts[0].failure.as_ref().unwrap().kind,
        FailureKind::InvalidReply
    );
    h.replied(&r, 6);
    assert_eq!(
        h.show(&view.run.id).run.block,
        Some(BlockKind::PartialFailure)
    );
}

// T21

#[test]
fn verification_records_without_promotion() {
    let mut b = samples::frame_lab();
    // The base already groups by bucket and key, so the proposed `key` loses a check.
    let resolver = b
        .nodes
        .iter()
        .find(|n| n.kind == NodeKind::Resolver)
        .unwrap()
        .id
        .clone();
    let partition = b
        .records
        .iter_mut()
        .find(|r| r.node == resolver && r.field == "partition")
        .unwrap();
    partition.value = "bucket+key".into();
    let mut h = H::with(b);
    let base = h.blueprint();
    let (view, i, r) = h.running();
    assert_eq!(view.run.proposal.value, "key");
    h.replied(&i, 20);
    h.replied(&r, 21);
    let done = h.show(&view.run.id);
    assert_eq!(done.run.state, RunState::Verified);
    assert_eq!(done.run.passed, Some(false));
    let verification = done.verification.clone().expect("verification");
    assert!(!verification.passed);
    assert_eq!(verification.checks.len(), base.cases.len());
    for check in &verification.checks {
        assert!(!check.expected.is_empty() && !check.observed.is_empty());
    }
    let failed: Vec<_> = verification.checks.iter().filter(|c| !c.passed).collect();
    assert_eq!(failed.len(), 1);
    assert_eq!(verification.observations.len(), 1);
    let observation = h
        .events(&view.run.id)
        .into_iter()
        .find_map(|e| match e.event {
            EventBody::ObservationRecorded { observation }
                if observation.author == "verification" =>
            {
                Some(observation)
            }
            _ => None,
        })
        .expect("a verification observation");
    assert_eq!(observation.id, verification.observations[0]);
    assert_eq!(observation.fingerprint, base.fingerprint());
    assert_eq!(observation.case_id.as_deref(), Some(failed[0].id.as_str()));
    assert_eq!(
        observation.expected.as_deref(),
        Some(failed[0].expected.as_str())
    );
    assert_eq!(
        observation.observed.as_deref(),
        Some(failed[0].observed.as_str())
    );
    assert_eq!(
        observation.message,
        format!(
            "Candidate value key for partition failed case {}.",
            failed[0].id
        )
    );
    // The candidate is the base plus one appended assumption. Nothing was promoted.
    let candidate = h.artifact(&view.run.id, &i, "candidate.json").unwrap();
    let candidate: Blueprint = serde_json::from_str(&candidate.text).unwrap();
    assert_eq!(candidate.revision, base.revision);
    assert_eq!(candidate.records[..base.records.len()], base.records[..]);
    assert_eq!(candidate.records.len(), base.records.len() + 1);
    let appended = candidate.records.last().unwrap();
    assert_eq!(
        (appended.kind, appended.origin),
        (Kind::Assumption, Origin::Agent)
    );
    assert_eq!(appended.value, "key");
    assert!(appended.id.starts_with("A-") && appended.id.len() == 34);
    assert_eq!(
        appended.supersedes.as_deref(),
        base.current(&view.run.proposal.node, "partition")
            .map(|r| r.id.as_str())
    );
    assert_eq!(h.blueprint(), base, "the project is untouched");
    assert_eq!(kind_of(h.approve(&view.run.id)), RefusalKind::Invalid);
    // The failed check is now evidence in every later packet of the project.
    let later = h.fresh(&view.run.id, TaskRole::Implementation, None);
    assert_ne!(later, h.script.packet(&i).sha256);
    let packet =
        h.rt.packet(
            h.api.store(),
            PacketParams {
                project: h.project.clone(),
                run: view.run.id.clone(),
                task: TaskRole::Implementation,
                attempt: None,
                provider: None,
            },
        )
        .unwrap()
        .packet;
    assert!(packet.body.contains("failed case"));
    // A passed verification can be retried after a worker retry: decision 3.
    let retried = h
        .retry(&view.run.id, TaskRole::Regression)
        .expect("retry of a succeeded worker");
    assert_eq!(retried.run.state, RunState::Running);
    assert_eq!(retried.tasks[2].state, TaskState::Pending);
    assert_eq!(retried.run.passed, None);
}

// T22

#[test]
fn preview_equals_dispatch() {
    let mut h = H::new();
    let proposal = h.proposal();
    let params = h.start_params(&proposal, false);
    let previews = [
        h.preview(Role::Implementation, Provider::Local, &proposal),
        h.preview(Role::Regression, Provider::Local, &proposal),
    ];
    let mut altered = params.clone();
    altered.command = "altered".into();
    // Another digest whatever the first digit is: a fixed digit is the same one time in sixteen.
    let first = if params.expect.regression.starts_with('0') {
        '1'
    } else {
        '0'
    };
    altered.expect.regression = format!("{first}{}", &params.expect.regression[1..]);
    assert_eq!(
        kind_of(h.rt.start(h.api.store(), altered)),
        RefusalKind::Stale
    );
    assert!(
        h.rt.list(
            h.api.store(),
            ListParams {
                project: h.project.clone(),
                limit: None
            }
        )
        .unwrap()
        .runs
        .is_empty()
    );
    let view = h.rt.start(h.api.store(), params).expect("started");
    let (i, r) = attempts(&view);
    for (attempt, task, preview) in [
        (&i, TaskRole::Implementation, &previews[0]),
        (&r, TaskRole::Regression, &previews[1]),
    ] {
        let stored =
            h.rt.packet(
                h.api.store(),
                PacketParams {
                    project: h.project.clone(),
                    run: view.run.id.clone(),
                    task,
                    attempt: Some(attempt.clone()),
                    provider: None,
                },
            )
            .unwrap();
        assert_eq!(&stored.packet, preview);
        assert_eq!(stored.packet.body, preview.body);
        assert_eq!(
            h.script.packet(attempt),
            *preview,
            "the launcher got the stored body"
        );
        let attempt_view = view.attempts.iter().find(|a| a.id == *attempt).unwrap();
        assert_eq!(
            attempt_view.packet_sha256.as_deref(),
            Some(preview.sha256.as_str())
        );
    }
    // Stale base, unknown project, unknown run.
    let mut old = h.start_params(&proposal, false);
    old.base = 0;
    assert_eq!(kind_of(h.rt.start(h.api.store(), old)), RefusalKind::Stale);
    let mut missing = h.start_params(&proposal, false);
    missing.project = "no-such-project".into();
    assert_eq!(
        kind_of(h.rt.start(h.api.store(), missing)),
        RefusalKind::NotFound
    );
    let shown = h.rt.show(
        h.api.store(),
        ShowParams {
            project: h.project.clone(),
            run: "run-none".into(),
        },
    );
    assert_eq!(kind_of(shown), RefusalKind::NotFound);
    // A proposal that changes nothing is refused as invalid.
    let mut same = proposal.clone();
    same.value = h
        .blueprint()
        .value(&proposal.node, &proposal.field)
        .unwrap()
        .to_owned();
    let params = StartParams {
        proposal: same,
        command: "same".into(),
        ..h.start_params(&proposal, false)
    };
    assert_eq!(
        kind_of(h.rt.start(h.api.store(), params)),
        RefusalKind::Invalid
    );
}

// T23

#[test]
fn host_status_counts_active_runs() {
    let mut h = H::new();
    assert_eq!(h.active(), 0);
    let running = h.start();
    let paused = h.try_start(true).unwrap();
    let (blocked, i, r) = h.running();
    h.failed(&i, 50, FailureKind::ExitStatus);
    assert_eq!(h.show(&blocked.run.id).run.state, RunState::Blocked);
    assert!(
        h.show(&blocked.run.id).run.active,
        "a sibling is still running"
    );
    let verified = h.verified();
    assert!(h.show(&running.run.id).run.active);
    assert!(!h.show(&paused.run.id).run.active);
    assert!(!h.show(&verified.run.id).run.active);
    assert_eq!(h.active(), 2);
    h.ended(&r, 60, WorkerExit::Stopped);
    assert_eq!(
        h.active(),
        1,
        "a blocked run with nothing running is not active"
    );
}

// T24

#[test]
fn refusals_and_events_are_path_free() {
    let mut h = H::new();
    let root = h.dir.path().to_string_lossy().into_owned();
    let forms = [
        root.clone(),
        root.replace('\\', "\\\\"),
        root.replace('\\', "/"),
    ];
    let clean = |text: &str| forms.iter().all(|form| !text.contains(form));
    let ok = h.verified().run.id;
    let (view, i, r) = h.running();
    let leak = format!("cannot start {root} or {}", root.replace('\\', "/"));
    h.ended(
        &i,
        10,
        WorkerExit::Failed(Failure {
            kind: FailureKind::SpawnFailed,
            message: leak,
        }),
    );
    h.failed(&r, 11, FailureKind::SpawnFailed);
    let run = view.run.id.clone();
    let mut text = serde_json::to_string(&h.show(&run)).unwrap();
    text.push_str(&serde_json::to_string(&h.events(&run)).unwrap());
    assert!(clean(&text), "{text}");
    assert!(text.contains("<data folder>"));
    assert_eq!(h.show(&run).run.state, RunState::Blocked);
    // A damaged project.
    let file = h
        .dir
        .path()
        .join("store")
        .join("projects")
        .join(format!("{}.json", h.project));
    std::fs::write(&file, b"{").unwrap();
    let proposal = Proposal {
        node: "n".into(),
        field: "f".into(),
        value: "v".into(),
        reason: "r".into(),
    };
    let params = StartParams {
        project: h.project.clone(),
        command: "damaged".into(),
        base: 1,
        proposal,
        implementation: local(),
        regression: local(),
        excluded: vec![],
        budget: BUDGET,
        expect: Expect {
            implementation: "a".into(),
            regression: "b".into(),
        },
        hold: false,
    };
    let refusals = [
        h.rt.start(h.api.store(), params).unwrap_err(),
        h.rt.approve(
            h.api.store(),
            CommandParams {
                project: h.project.clone(),
                run: ok.clone(),
                command: "approve".into(),
            },
        )
        .unwrap_err(),
        h.rt.recheck(
            h.api.store(),
            RecheckParams {
                project: h.project.clone(),
                run: run.clone(),
                command: "recheck".into(),
                base: 1,
                expect: Expect {
                    implementation: "a".into(),
                    regression: "b".into(),
                },
                hold: false,
            },
        )
        .unwrap_err(),
    ];
    assert_eq!(refusals[0].kind, RefusalKind::Damaged);
    assert_eq!(refusals[1].kind, RefusalKind::Damaged);
    for refusal in &refusals {
        assert!(clean(&refusal.message), "{refusal:?}");
        assert!(!refusal.message.contains(&h.project));
    }
    // Reads of a damaged project still answer and stay path-free.
    let shown = h.show(&run);
    assert!(!shown.run.stale);
    assert!(clean(&serde_json::to_string(&shown).unwrap()));
    let missing = h.rt.show(
        h.api.store(),
        ShowParams {
            project: h.project.clone(),
            run: "nope".into(),
        },
    );
    assert!(clean(&missing.unwrap_err().message));
}

// Reply validation, in the documented order.

#[test]
fn reply_validation_fails_in_order() {
    let mut h = H::new();
    let view = h.start();
    let (i, r) = attempts(&view);
    let packet = h.script.packet(&i);
    let good: WorkerReply = serde_json::from_str(&reply_for(&packet, None, 0)).unwrap();
    let with = |change: &dyn Fn(&mut WorkerReply)| {
        let mut reply = good.clone();
        change(&mut reply);
        serde_json::to_string(&reply).unwrap()
    };
    let cases = [
        (
            with(&|x| x.value = "token=abcdef123456".into()),
            FailureKind::UnsafeReply,
        ),
        ("not json".to_owned(), FailureKind::InvalidReply),
        (
            format!("{} {}", serde_json::to_string(&good).unwrap(), "{}"),
            FailureKind::InvalidReply,
        ),
        (
            serde_json::to_string(&json!({"value":"x"})).unwrap(),
            FailureKind::InvalidReply,
        ),
        (
            format!(
                "{},\"extra\":1}}",
                serde_json::to_string(&good).unwrap().trim_end_matches('}')
            ),
            FailureKind::InvalidReply,
        ),
        (
            with(&|x| x.cases.push(x.cases[0].clone())),
            FailureKind::InvalidReply,
        ),
        (
            with(&|x| x.cases.pop().map(drop).unwrap_or(())),
            FailureKind::InvalidReply,
        ),
        (
            with(&|x| x.failures = vec!["no-such-case".into()]),
            FailureKind::InvalidReply,
        ),
        (
            with(&|x| x.value = String::new()),
            FailureKind::InvalidReply,
        ),
        (
            with(&|x| x.decisions.clear()),
            FailureKind::ProvenanceMismatch,
        ),
        (
            with(&|x| x.assumptions.push("invented".into())),
            FailureKind::ProvenanceMismatch,
        ),
        (with(&|x| x.guards.clear()), FailureKind::ProvenanceMismatch),
    ];
    // One failing reply per attempt: retry the task each time.
    let mut attempt = i.clone();
    h.started(&attempt, 1, 1);
    h.started(&r, 2, 2);
    for (n, (text, kind)) in cases.into_iter().enumerate() {
        h.ended(&attempt, 10 + n as u64, WorkerExit::Replied(text.clone()));
        let shown = h.show(&view.run.id);
        let row = shown.attempts.iter().find(|a| a.id == attempt).unwrap();
        assert_eq!(row.state, AttemptState::Failed, "case {n}: {text}");
        assert_eq!(row.failure.as_ref().unwrap().kind, kind, "case {n}: {text}");
        assert!(!row.failure.as_ref().unwrap().message.contains("abcdef"));
        assert!(
            h.artifact(&view.run.id, &attempt, "candidate.json")
                .is_err()
        );
        let retried = h
            .retry(&view.run.id, TaskRole::Implementation)
            .expect("retry");
        attempt = attempts(&retried).0;
        h.started(&attempt, 1, 20 + n as u64);
    }
    // The good reply is accepted after all that.
    h.replied(&attempt, 99);
    h.replied(&r, 100);
    assert_eq!(h.show(&view.run.id).run.state, RunState::Verified);
    gapless(&mut h, &view.run.id);
}

#[test]
fn a_refused_join_can_be_retried_or_reassigned() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    let run = view.run.id.clone();
    h.replied(&i, 10);
    h.replied_with(&r, 11, Some("key"), 0);
    assert_eq!(h.show(&run).run.block, Some(BlockKind::ValueContradiction));
    // Nothing is merged, retried or applied automatically.
    assert_eq!(h.show(&run).attempts.len(), 2);
    // The succeeded regression task is assigned to another provider.
    let codex = Assignment {
        provider: Provider::Codex,
        model: Some("o-test".into()),
    };
    let swapped = h
        .assign(&run, TaskRole::Regression, codex)
        .expect("assigned after a refused join");
    assert_eq!(swapped.run.state, RunState::Running);
    assert_eq!(swapped.tasks[1].state, TaskState::Ready);
    assert_eq!(swapped.tasks[0].state, TaskState::Succeeded);
    let fresh = attempts(&swapped).1;
    h.started(&fresh, 7, 20);
    h.replied(&fresh, 21);
    let done = h.show(&run);
    assert_eq!(done.run.state, RunState::Verified);
    assert!(done.join.as_ref().unwrap().accepted);
    assert_eq!(done.join.as_ref().unwrap().regression, fresh);
    // A verification that passed cannot be retried or assigned.
    assert_eq!(
        kind_of(h.retry(&run, TaskRole::Verification)),
        RefusalKind::Invalid
    );
    assert_eq!(
        kind_of(h.retry(&run, TaskRole::Implementation)),
        RefusalKind::Invalid
    );
    gapless(&mut h, &run);
}

#[test]
fn artifacts_are_served_from_the_ledger() {
    let mut h = H::new();
    let (view, i, r) = h.running();
    h.replied(&i, 10);
    h.replied(&r, 11);
    let run = view.run.id.clone();
    let candidate = h.artifact(&run, &i, "candidate.json").unwrap();
    assert!(serde_json::from_str::<Blueprint>(&candidate.text).is_ok());
    assert_eq!(
        candidate.artifact.sha256,
        domain::digest(candidate.text.as_bytes())
    );
    assert_eq!(candidate.artifact.bytes, candidate.text.len());
    assert!(
        h.artifact(&run, &i, "blueprint.mjs")
            .unwrap()
            .text
            .contains("const data")
    );
    assert!(h.artifact(&run, &r, "regression.mjs").is_ok());
    let cases: Vec<String> =
        serde_json::from_str(&h.artifact(&run, &r, "cases.json").unwrap().text).unwrap();
    assert_eq!(cases.len(), h.blueprint().cases.len());
    assert_eq!(
        kind_of(h.artifact(&run, &i, "regression.mjs")),
        RefusalKind::NotFound
    );
    assert_eq!(
        kind_of(h.artifact(&run, &i, "../../x")),
        RefusalKind::NotFound
    );
    assert_eq!(
        kind_of(h.artifact(&run, "att-none", "candidate.json")),
        RefusalKind::NotFound
    );
    let shown = h.show(&run);
    let result = shown.attempts[0].result.as_ref().unwrap();
    assert_eq!(
        result.writes,
        ["blueprint.mjs", "record:pair/partition"]
            .map(|w| w.replace("pair", &shown.run.proposal.node))
    );
    assert_eq!(shown.writes.implementation, result.writes);
    assert_eq!(shown.writes.regression, ["regression.mjs"]);
    assert_eq!(shown.spec.focus, shown.run.proposal.node);
    assert_eq!(
        shown.spec.proposal_digest,
        proposal_digest(&shown.run.proposal)
    );
}

#[test]
fn reads_never_write_and_rows_are_immutable() {
    let mut h = H::new();
    let (_, failing, _) = h.running();
    h.failed(&failing, 5, FailureKind::ExitStatus);
    let view = h.verified();
    let run = view.run.id.clone();
    let before = h.api.store().db().total_changes();
    let _ = h.show(&run);
    let _ = h.events(&run);
    let _ =
        h.rt.list(
            h.api.store(),
            ListParams {
                project: h.project.clone(),
                limit: Some(5),
            },
        )
        .unwrap();
    let _ = h.fresh(&run, TaskRole::Regression, None);
    let _ = h
        .artifact(&run, &attempts(&view).0, "candidate.json")
        .unwrap();
    assert_eq!(
        h.rt.active_runs(h.api.store().db()).unwrap(),
        1,
        "the run with a running sibling"
    );
    assert_eq!(h.api.store().db().total_changes(), before);
    let db = h.api.store().db();
    for sql in [
        "UPDATE run_events SET at=0",
        "DELETE FROM run_events",
        "UPDATE run_packets SET sha256='x'",
        "DELETE FROM run_results",
        "UPDATE run_artifacts SET sha256='x'",
        "DELETE FROM run_joins",
        "UPDATE run_verifications SET run_id='x'",
        "UPDATE run_observations SET project='x'",
        "DELETE FROM run_commands",
    ] {
        let error = db.execute(sql, []).expect_err(sql);
        assert!(error.to_string().contains("immutable"), "{sql}: {error}");
    }
    let schema: String = db
        .query_row(
            "SELECT value FROM runtime_meta WHERE key='schema'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(schema, "1");
    // Listing: newest first, limits.
    let second = h.start();
    let listed =
        h.rt.list(
            h.api.store(),
            ListParams {
                project: h.project.clone(),
                limit: None,
            },
        )
        .unwrap()
        .runs;
    assert_eq!(listed.len(), 3);
    for pair in listed.windows(2) {
        assert!(
            pair[0].created_at > pair[1].created_at
                || (pair[0].created_at == pair[1].created_at && pair[0].id < pair[1].id)
        );
    }
    assert!(listed.iter().any(|r| r.id == second.run.id));
    for limit in [0, 501] {
        let error = h.rt.list(
            h.api.store(),
            ListParams {
                project: h.project.clone(),
                limit: Some(limit),
            },
        );
        assert_eq!(kind_of(error), RefusalKind::Invalid);
    }
    assert_eq!(
        h.rt.list(
            h.api.store(),
            ListParams {
                project: h.project.clone(),
                limit: Some(1)
            }
        )
        .unwrap()
        .runs
        .len(),
        1
    );
}

// Approval and recovery.

/// Step 3 of an approval, as far as a crash can leave it.
fn pending_approval(h: &mut H, run: &str, command: &str) -> History {
    let view = h.show(run);
    let current = h.blueprint();
    let after = edit::approve(&current, &view.run.proposal).unwrap();
    let history = History {
        id: format!("{APPROVAL_PREFIX}{run}"),
        summary: "Apply".into(),
        via: "run".into(),
        at: 5,
        before: current,
        after,
    };
    let mut unit = unit::Unit::begin(h.api.store().db_mut(), run, 5).unwrap();
    unit.tx
        .execute(
            "INSERT INTO run_approvals (run_id, change_id, command, requested_at, history, state)
             VALUES (?1, ?2, ?3, 5, ?4, 'pending')",
            rusqlite::params![
                run,
                history.id,
                command,
                serde_json::to_string(&history).unwrap()
            ],
        )
        .unwrap();
    unit.a.approval_pending = true;
    unit.a.push(EventBody::RunApproving {
        change: history.id.clone(),
    });
    unit.flush().unwrap();
    unit.commit().unwrap();
    history
}

use crate::domain::History;

#[test]
fn a_crash_after_the_commit_finishes_the_approval_at_host_start() {
    let mut h = H::new();
    let run = h.verified().run.id;
    let history = pending_approval(&mut h, &run, "crashed");
    assert_eq!(h.show(&run).run.state, RunState::Applying);
    assert!(h.show(&run).run.active);
    assert_eq!(kind_of(h.cancel(&run, None)), RefusalKind::Invalid);
    assert_eq!(kind_of(h.approve(&run)), RefusalKind::Invalid);
    h.api.store().commit(&history).unwrap();
    h.restart();
    let done = h.show(&run);
    assert_eq!(done.run.state, RunState::Approved);
    assert_eq!(h.history_len(), 1);
    // The client that lost its reply asks again and gets the outcome.
    let result =
        h.rt.approve(
            h.api.store(),
            CommandParams {
                project: h.project.clone(),
                run: run.clone(),
                command: "crashed".into(),
            },
        )
        .unwrap();
    assert_eq!(result.change.id, format!("approve-{run}"));
    assert_eq!(result.run.state, RunState::Approved);
    assert_eq!(h.history_len(), 1, "applied once");
    assert_eq!(h.approve(&run).unwrap(), result);
}

#[test]
fn a_crash_before_the_commit_replays_it_at_host_start() {
    let mut h = H::new();
    let run = h.verified().run.id;
    pending_approval(&mut h, &run, "crashed");
    h.restart();
    assert_eq!(h.show(&run).run.state, RunState::Approved);
    assert_eq!(h.history_len(), 1);
    assert_eq!(h.blueprint().revision, 2);
}

#[test]
fn a_replay_that_fails_returns_the_run_to_verified() {
    let mut h = H::new();
    let run = h.verified().run.id;
    pending_approval(&mut h, &run, "crashed");
    // The project moved on before the restart, so the stored change no longer fits.
    let node = h.blueprint().nodes[0].id.clone();
    h.edit(Edit::Move {
        positions: vec![Position {
            id: node,
            x: 9.0,
            y: 9.0,
        }],
    });
    h.restart();
    let after = h.show(&run);
    assert_eq!(after.run.state, RunState::Verified);
    assert!(after.approval.is_none());
    assert_eq!(h.history_len(), 1, "only the user's move");
    let kinds = h.kinds(&run);
    assert!(kinds.contains(&"run.approving".to_owned()));
    // And the user can approve again against the project as it is.
    assert_eq!(h.approve(&run).unwrap().run.state, RunState::Approved);
    assert_eq!(h.history_len(), 2);
}

#[test]
fn a_failed_commit_settles_back_to_verified() {
    let mut h = H::new();
    let run = h.verified().run.id;
    // The change ID of the approval is already taken by an unrelated change.
    let node = h.blueprint().nodes[0].id.clone();
    let base = h.blueprint().revision;
    h.api
        .edit(EditParams {
            project: h.project.clone(),
            base,
            change: format!("approve-{run}"),
            edit: Edit::Move {
                positions: vec![Position {
                    id: node,
                    x: 1.0,
                    y: 1.0,
                }],
            },
            instruction: false,
            focus: None,
        })
        .unwrap();
    let error = h.approve(&run).expect_err("the store refuses");
    assert_eq!(error.kind, RefusalKind::Internal);
    let after = h.show(&run);
    assert_eq!(after.run.state, RunState::Verified);
    assert!(after.approval.is_none());
    let kinds = h.kinds(&run);
    assert_eq!(kinds.iter().filter(|k| *k == "run.approving").count(), 1);
    assert!(!kinds.contains(&"run.approved".to_owned()));
    gapless(&mut h, &run);
}

// Event sequences.

#[derive(Debug, Clone)]
enum Op {
    Pause,
    Resume,
    CancelRun,
    CancelTask(u8),
    Retry(u8),
    Assign(u8),
    Reject,
    Recheck,
    Approve,
    Started(u8),
    Reply(u8),
    Fail(u8),
    Stop(u8),
}

fn ops() -> impl Strategy<Value = Op> {
    prop_oneof![
        Just(Op::Pause),
        Just(Op::Resume),
        Just(Op::CancelRun),
        (0u8..3).prop_map(Op::CancelTask),
        (0u8..3).prop_map(Op::Retry),
        (0u8..2).prop_map(Op::Assign),
        Just(Op::Reject),
        Just(Op::Recheck),
        Just(Op::Approve),
        (0u8..8).prop_map(Op::Started),
        (0u8..8).prop_map(Op::Reply),
        (0u8..8).prop_map(Op::Fail),
        (0u8..8).prop_map(Op::Stop),
    ]
}

fn role_of(n: u8) -> TaskRole {
    [
        TaskRole::Implementation,
        TaskRole::Regression,
        TaskRole::Verification,
    ][usize::from(n % 3)]
}

fn run_op(h: &mut H, run: &str, op: &Op) {
    let launched = h.script.launched();
    let pick = |n: u8| {
        launched
            .get(usize::from(n) % launched.len().max(1))
            .cloned()
    };
    match op {
        Op::Pause => drop(h.pause(run)),
        Op::Resume => drop(h.resume(run)),
        Op::CancelRun => drop(h.cancel(run, None)),
        Op::CancelTask(n) => drop(h.cancel(run, Some(role_of(*n)))),
        Op::Retry(n) => drop(h.retry(run, role_of(*n))),
        Op::Assign(n) => drop(h.assign(
            run,
            role_of(*n),
            Assignment {
                provider: Provider::Codex,
                model: None,
            },
        )),
        Op::Reject => drop(h.reject(run, "No.")),
        Op::Recheck => drop(h.recheck(run)),
        Op::Approve => drop(h.approve(run)),
        Op::Started(n) => {
            if let Some(a) = pick(*n) {
                h.started(&a, 1, 1);
            }
        }
        Op::Reply(n) => {
            if let Some(a) = pick(*n) {
                h.replied(&a, 2);
            }
        }
        Op::Fail(n) => {
            if let Some(a) = pick(*n) {
                h.failed(&a, 3, FailureKind::ExitStatus);
            }
        }
        Op::Stop(n) => {
            if let Some(a) = pick(*n) {
                h.ended(&a, 4, WorkerExit::Stopped);
            }
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 12, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn event_seq_is_gapless_for_generated_command_sequences(
        sequence in prop::collection::vec(ops(), 1..22),
        hold in any::<bool>(),
    ) {
        let cell = RefCell::new(H::new());
        let mut guard = cell.borrow_mut();
        let h = &mut *guard;
        let view = h.try_start(hold).unwrap();
        let run = view.run.id;
        for op in &sequence {
            let before = h.show(&run).run.last_seq;
            run_op(h, &run, op);
            gapless(h, &run);
            let now = h.show(&run);
            prop_assert!(now.run.last_seq >= before);
            // Every run of the project keeps a gapless log, successors included.
            let listed = h
                .rt
                .list(h.api.store(), ListParams { project: h.project.clone(), limit: None })
                .unwrap()
                .runs;
            for other in &listed {
                gapless(h, &other.id);
            }
            // Settled state agrees with its rows, and a final run is never active.
            if matches!(now.run.state, RunState::Approved | RunState::Rejected | RunState::Cancelled | RunState::Superseded) {
                prop_assert!(!now.run.active);
                prop_assert!(now.attempts.iter().all(|a| !matches!(a.state, AttemptState::Running | AttemptState::Stopping)));
            }
            prop_assert!(h.history_len() <= 1);
        }
    }
}
