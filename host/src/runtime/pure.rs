//! The pure parts of the run ledger: packets, reply validation, materialization,
//! the join and the verification. None of these touch a database or a clock.
use super::{rows::RunRow, *};
use crate::{
    context::{self, Options},
    domain::{
        Blueprint, CheckResult, Kind, Observation, Origin, Packet, Proposal, Provider, Record,
        Role, digest,
    },
    policy,
};
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub(super) fn task_role(role: TaskRole) -> Role {
    match role {
        TaskRole::Implementation => Role::Implementation,
        TaskRole::Regression => Role::Regression,
        TaskRole::Verification => Role::Verification,
    }
}

/// SHA-256 of the proposal's JSON.
pub fn proposal_digest(proposal: &Proposal) -> String {
    digest(&serde_json::to_vec(proposal).expect("serializable proposal"))
}

/// `packet(run, role, provider)` of docs/runtime.md, section 2.
pub(super) fn build_packet(
    base: &Blueprint,
    spec: &RunSpec,
    proposal: &Proposal,
    role: TaskRole,
    provider: Provider,
    observations: &[Observation],
) -> anyhow::Result<Packet> {
    context::build(
        base,
        &Options {
            focus: spec.focus.clone(),
            role: task_role(role),
            provider,
            proposal: Some(proposal.clone()),
            excluded: spec.excluded.clone(),
            budget: spec.budget,
            progress: Vec::new(),
        },
        observations,
    )
}

/// What reply validation and the writes need from a frozen packet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Facts {
    pub cases: Vec<String>,
    pub decisions: Vec<String>,
    pub assumptions: Vec<String>,
    pub guards: Vec<String>,
    pub proposal: bool,
    pub writes: Vec<String>,
}

pub(super) fn facts(body: &str) -> Option<Facts> {
    let v: Value = serde_json::from_str(body).ok()?;
    let ids = |list: &Value| -> Option<Vec<String>> {
        list.as_array()?
            .iter()
            .map(|item| item.get("id")?.as_str().map(str::to_owned))
            .collect()
    };
    Some(Facts {
        cases: ids(&v["cases"])?,
        decisions: ids(&v["current"]["decisions"])?,
        assumptions: ids(&v["current"]["assumptions"])?,
        guards: ids(&v["current"]["guards"])?,
        proposal: !v["proposal"].is_null(),
        writes: v["allowedWrites"]
            .as_array()?
            .iter()
            .map(|w| w.as_str().map(str::to_owned))
            .collect::<Option<_>>()?,
    })
}

/// The address a run may write besides the module.
pub(super) fn record_write(proposal: &Proposal) -> String {
    format!("record:{}/{}", proposal.node, proposal.field)
}

fn failure(kind: FailureKind, message: &str) -> Failure {
    Failure {
        kind,
        message: message.to_owned(),
    }
}

fn distinct(list: &[String]) -> bool {
    list.iter().collect::<BTreeSet<_>>().len() == list.len()
}

fn same_set(a: &[String], b: &[String]) -> bool {
    a.iter().collect::<BTreeSet<_>>() == b.iter().collect::<BTreeSet<_>>()
}

/// Reply validation, in the order of docs/runtime.md, section 2.
pub(super) fn validate_reply(text: &str, packet: &Facts) -> Result<WorkerReply, Failure> {
    if context::ensure_safe(text).is_err() {
        return Err(failure(
            FailureKind::UnsafeReply,
            "The reply contained text that looks like a credential or a private address.",
        ));
    }
    let reply: WorkerReply = serde_json::from_str(text).map_err(|_| {
        failure(
            FailureKind::InvalidReply,
            "The reply is not exactly one reply object.",
        )
    })?;
    let lists = [
        &reply.decisions,
        &reply.assumptions,
        &reply.guards,
        &reply.cases,
        &reply.failures,
    ];
    if !lists.iter().all(|list| distinct(list)) {
        return Err(failure(
            FailureKind::InvalidReply,
            "The reply lists the same ID twice.",
        ));
    }
    if !same_set(&reply.cases, &packet.cases) {
        return Err(failure(
            FailureKind::InvalidReply,
            "The reply does not list every check of the context.",
        ));
    }
    if !reply.failures.iter().all(|id| reply.cases.contains(id)) {
        return Err(failure(
            FailureKind::InvalidReply,
            "The reply names a failure that is not one of the checks.",
        ));
    }
    if packet.proposal && reply.value.is_empty() {
        return Err(failure(
            FailureKind::InvalidReply,
            "The reply has no value although the context has a proposal.",
        ));
    }
    if !same_set(&reply.decisions, &packet.decisions)
        || !same_set(&reply.assumptions, &packet.assumptions)
        || !same_set(&reply.guards, &packet.guards)
    {
        return Err(failure(
            FailureKind::ProvenanceMismatch,
            "The reply does not list the decisions, assumptions and guards of the context.",
        ));
    }
    Ok(reply)
}

/// The base snapshot with one agent assumption appended and nothing else changed.
pub(super) fn candidate(
    base: &Blueprint,
    proposal: &Proposal,
    base_fingerprint: &str,
    proposal_digest: &str,
    value: &str,
) -> Blueprint {
    let mut candidate = base.clone();
    let key = digest(format!("{base_fingerprint}:{proposal_digest}:{value}").as_bytes());
    candidate.records.push(Record {
        id: format!("A-{}", &key[..32]),
        node: proposal.node.clone(),
        field: proposal.field.clone(),
        value: value.to_owned(),
        kind: Kind::Assumption,
        origin: Origin::Agent,
        reason: proposal.reason.clone(),
        supersedes: base
            .current(&proposal.node, &proposal.field)
            .map(|r| r.id.clone()),
    });
    candidate
}

pub(super) struct Made {
    pub result: TaskResult,
    pub files: Vec<(String, Vec<u8>)>,
}

fn file(path: &str, bytes: Vec<u8>) -> (String, Vec<u8>) {
    (path.to_owned(), bytes)
}

/// Materializes one valid reply. The packet's case order fixes `cases.json`.
pub(super) fn materialize(
    run: &RunRow,
    role: TaskRole,
    attempt: &str,
    reply: WorkerReply,
    packet_cases: &[String],
) -> Result<Made, Failure> {
    let broken = |message: &str| failure(FailureKind::MaterializeFailed, message);
    let candidate = candidate(
        &run.base,
        &run.proposal,
        &run.base_fingerprint,
        &run.spec.proposal_digest,
        &reply.value,
    );
    let evaluation = policy::evaluate(&candidate, &run.spec.focus)
        .map_err(|_| broken("The candidate could not be evaluated."))?;
    let (files, writes) = match role {
        TaskRole::Implementation => {
            let mut writes = vec!["blueprint.mjs".to_owned()];
            if run.base.value(&run.proposal.node, &run.proposal.field) != Some(reply.value.as_str())
            {
                writes.push(record_write(&run.proposal));
            }
            let bytes = serde_json::to_vec(&candidate)
                .map_err(|_| broken("The candidate could not be stored."))?;
            (
                vec![
                    file("candidate.json", bytes),
                    file("blueprint.mjs", evaluation.code.into_bytes()),
                ],
                writes,
            )
        }
        TaskRole::Regression => {
            let cases = serde_json::to_vec(packet_cases)
                .map_err(|_| broken("The checks could not be stored."))?;
            (
                vec![
                    file("regression.mjs", evaluation.test_code.into_bytes()),
                    file("cases.json", cases),
                ],
                vec!["regression.mjs".to_owned()],
            )
        }
        TaskRole::Verification => return Err(broken("A verification has no worker reply.")),
    };
    let artifacts: Vec<Artifact> = files
        .iter()
        .map(|(path, bytes)| Artifact {
            path: path.clone(),
            sha256: digest(bytes),
            bytes: bytes.len(),
        })
        .collect();
    let canonical = json!({
        "role": role,
        "fingerprint": run.base_fingerprint,
        "proposalDigest": run.spec.proposal_digest,
        "reply": reply,
        "writes": writes,
        "artifacts": artifacts,
    });
    let digest = digest(
        &serde_json::to_vec(&canonical).map_err(|_| broken("The result could not be stored."))?,
    );
    Ok(Made {
        result: TaskResult {
            attempt: attempt.to_owned(),
            role,
            fingerprint: run.base_fingerprint.clone(),
            proposal_digest: run.spec.proposal_digest.clone(),
            reply,
            writes,
            artifacts,
            digest,
        },
        files,
    })
}

/// The values of a run that never change, which the join compares against.
pub(super) struct Fixed<'a> {
    pub fingerprint: &'a str,
    pub proposal_digest: &'a str,
    pub proposal: &'a Proposal,
    pub writes: &'a Writes,
}

fn problem(kind: BlockKind, message: String) -> Problem {
    Problem { kind, message }
}

fn who(role: TaskRole) -> &'static str {
    match role {
        TaskRole::Implementation => "implementation",
        TaskRole::Regression => "regression",
        TaskRole::Verification => "verification",
    }
}

/// The join of docs/runtime.md, section 2: a pure function of the run's fixed
/// values and the two results. It collects every problem, in the documented
/// order, and returns the digest only when there is none.
pub(super) fn join(
    fixed: &Fixed<'_>,
    implementation: &TaskResult,
    regression: &TaskResult,
) -> (Vec<Problem>, Option<String>) {
    let mut problems = Vec::new();
    let sides = [
        (implementation, &fixed.writes.implementation),
        (regression, &fixed.writes.regression),
    ];
    for (result, _) in sides {
        if result.fingerprint != fixed.fingerprint
            || result.proposal_digest != fixed.proposal_digest
        {
            problems.push(problem(
                BlockKind::BaseMismatch,
                format!(
                    "The {} result was made for a different base or proposal.",
                    who(result.role)
                ),
            ));
        }
    }
    for (result, allowed) in sides {
        if let Some(path) = result.writes.iter().find(|w| !allowed.contains(w)) {
            problems.push(problem(
                BlockKind::WriteOutsideAllowed,
                format!(
                    "The {} result writes {path}, which its role may not write.",
                    who(result.role)
                ),
            ));
        }
    }
    if let Some(path) = implementation
        .writes
        .iter()
        .find(|w| regression.writes.contains(w))
    {
        problems.push(problem(
            BlockKind::WriteOverlap,
            format!("Both results write {path}."),
        ));
    }
    let wanted = fixed.proposal.value.as_str();
    if implementation.reply.value != regression.reply.value
        || implementation.reply.value != wanted
        || regression.reply.value != wanted
    {
        problems.push(problem(
            BlockKind::ValueContradiction,
            "The results do not agree on one value, or not on the proposed one.".to_owned(),
        ));
    }
    if problems.is_empty() {
        let both = format!("{}:{}", implementation.digest, regression.digest);
        (problems, Some(digest(both.as_bytes())))
    } else {
        (problems, None)
    }
}

pub(super) struct Checked {
    pub passed: bool,
    pub checks: Vec<CheckResult>,
    /// One per failed check, without IDs yet.
    pub failed: Vec<Observation>,
}

/// Verification of docs/runtime.md, section 2.
pub(super) fn verify(
    run: &RunRow,
    candidate: &Blueprint,
    cases: &[String],
) -> anyhow::Result<Checked> {
    let evaluation = policy::evaluate(candidate, &run.spec.focus)?;
    let value = candidate
        .value(&run.proposal.node, &run.proposal.field)
        .unwrap_or_default()
        .to_owned();
    let mut checks = Vec::new();
    for id in cases {
        checks.push(
            evaluation
                .checks
                .iter()
                .find(|check| check.id == *id)
                .cloned()
                .unwrap_or_else(|| CheckResult {
                    id: id.clone(),
                    node: run.proposal.node.clone(),
                    title: String::new(),
                    inputs: Vec::new(),
                    expected: String::new(),
                    observed: "missing".to_owned(),
                    passed: false,
                }),
        );
    }
    let base_cases: Vec<String> = run.base.cases.iter().map(|c| c.id.clone()).collect();
    let passed = checks.iter().all(|c| c.passed) && same_set(cases, &base_cases);
    let failed = checks
        .iter()
        .filter(|check| !check.passed)
        .map(|check| Observation {
            id: String::new(),
            node: check.node.clone(),
            author: "verification".to_owned(),
            message: format!(
                "Candidate value {value} for {} failed case {}.",
                run.proposal.field, check.id
            ),
            fingerprint: run.base_fingerprint.clone(),
            case_id: Some(check.id.clone()),
            expected: Some(check.expected.clone()),
            observed: Some(check.observed.clone()),
        })
        .collect();
    Ok(Checked {
        passed,
        checks,
        failed,
    })
}
