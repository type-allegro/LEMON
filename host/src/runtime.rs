//! Runs, tasks and approvals. The contract is docs/runtime.md.
//!
//! This file holds the public wire and storage types of the runtime and the
//! launcher seam between the run ledger and worker processes. It contains no
//! logic. JSON uses camelCase, and every type here has a mirror in
//! ui/runtime.ts except the launcher seam, which never crosses the wire.
use crate::domain::{Change, CheckResult, Observation, Packet, Proposal, Provider};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tokio::sync::{mpsc, watch};

/// Prefix of run IDs (`run-<32 hex>`, from `domain::id`).
pub const RUN_PREFIX: &str = "run";
/// Prefix of attempt IDs (`att-<32 hex>`).
pub const ATTEMPT_PREFIX: &str = "att";
/// Prefix of observation IDs written by the runtime (`obs-<32 hex>`).
pub const OBSERVATION_PREFIX: &str = "obs";
/// Prefix of join IDs (`join-<32 hex>`).
pub const JOIN_PREFIX: &str = "join";
/// The approval change ID is this prefix followed by the run ID.
pub const APPROVAL_PREFIX: &str = "approve-";
/// argv\[1\] of the stand-in worker, a child process of the host binary.
pub const STAND_IN_COMMAND: &str = "stand-in";

macro_rules! choices {
    ($(#[$meta:meta])* $name:ident { $($kind:ident),* $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($kind),* }
    }
}

macro_rules! record {
    ($(#[$meta:meta])* $name:ident { $($(#[$field_meta:meta])* $key:ident : $type:ty),* $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name { $($(#[$field_meta])* pub $key: $type),* }
    }
}

choices!(
    /// The three tasks of every run. Verification runs inside the host.
    TaskRole {
        Implementation,
        Regression,
        Verification
    }
);
choices!(
    /// Settled run state. See "Run state" in docs/runtime.md.
    RunState {
        Running,
        Pausing,
        Paused,
        Blocked,
        Interrupted,
        Verified,
        Applying,
        Approved,
        Rejected,
        Cancelling,
        Cancelled,
        Superseded,
    }
);
choices!(TaskState {
    Pending,
    Ready,
    Running,
    Stopping,
    Succeeded,
    Failed,
    Lost,
    Cancelled
});
choices!(AttemptState {
    Queued,
    Running,
    Stopping,
    Succeeded,
    Failed,
    Cancelled,
    Lost
});
choices!(FailureKind {
    SpawnFailed,
    ExitStatus,
    NoReply,
    InvalidReply,
    ProvenanceMismatch,
    UnsafeReply,
    MaterializeFailed,
    TimedOut,
    ProviderFailed,
    EvaluationFailed,
});
choices!(BlockKind {
    TaskFailed,
    PartialFailure,
    MissingCounterpart,
    BaseMismatch,
    WriteOverlap,
    WriteOutsideAllowed,
    ValueContradiction,
});
choices!(DropReason { Late, Duplicate });

/// Protocol error kinds (docs/protocol.md) as the runtime reports them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefusalKind {
    Invalid,
    NotFound,
    Stale,
    Conflict,
    Unsupported,
    Damaged,
    Internal,
}

record!(
    /// A refused runtime call. `message` is one English sentence without paths.
    Refusal {
        kind: RefusalKind,
        message: String
    }
);
record!(Assignment {
    provider: Provider,
    model: Option<String>
});
record!(
    /// SHA-256 digests of the packets the user previewed, one per worker role.
    Expect {
        implementation: String,
        regression: String
    }
);
record!(
    /// Allowed writes, fixed at creation from the frozen packets.
    Writes { implementation: Vec<String>, regression: Vec<String> }
);
record!(
    /// Creation values that never change.
    RunSpec { focus: String, proposal_digest: String, excluded: Vec<String>, budget: usize }
);
record!(Failure {
    kind: FailureKind,
    message: String
});
record!(
    /// Exactly the replyShape of a context packet.
    WorkerReply {
        value: String, decisions: Vec<String>, assumptions: Vec<String>, guards: Vec<String>,
        cases: Vec<String>, failures: Vec<String>,
    }
);
record!(Artifact {
    path: String,
    sha256: String,
    bytes: usize
});
record!(
    /// What the host materialized from one valid worker reply.
    TaskResult {
        attempt: String, role: TaskRole, fingerprint: String, proposal_digest: String,
        reply: WorkerReply, writes: Vec<String>, artifacts: Vec<Artifact>, digest: String,
    }
);
record!(Problem {
    kind: BlockKind,
    message: String
});
record!(Join {
    id: String, implementation: String, regression: String, accepted: bool,
    problems: Vec<Problem>, digest: Option<String>, at: u64,
});
record!(Verification {
    attempt: String, join: String, passed: bool, checks: Vec<CheckResult>,
    observations: Vec<String>, at: u64,
});
record!(
    /// One task's evidence in a blocked run.
    Side {
        role: TaskRole, state: TaskState, attempt: Option<String>, provider: Option<Provider>,
        failure: Option<Failure>, result: Option<TaskResult>,
    }
);
record!(Block {
    kind: BlockKind,
    since: u64,
    sides: Vec<Side>,
    problems: Vec<Problem>,
});
record!(Cancel {
    requested_at: u64,
    confirmed_at: Option<u64>
});
record!(Approval {
    command: String, change: String, requested_at: u64, applied_at: Option<u64>,
    revision: Option<u64>,
});
record!(Rejection {
    command: String,
    at: u64,
    reason: String
});
record!(TaskView {
    role: TaskRole, state: TaskState, assignment: Option<Assignment>, attempt: Option<String>,
    attempts: u32,
});
record!(AttemptView {
    id: String, role: TaskRole, number: u32, provider: Option<Provider>, model: Option<String>,
    state: AttemptState, packet_sha256: Option<String>, queued_at: u64, started_at: Option<u64>,
    ended_at: Option<u64>, pid: Option<u32>, exit_code: Option<i32>, failure: Option<Failure>,
    result: Option<TaskResult>,
});
record!(RunSummary {
    id: String, project: String, state: RunState, hold: bool, active: bool, stale: bool,
    passed: Option<bool>, block: Option<BlockKind>, created_at: u64, updated_at: u64,
    base_revision: u64, base_fingerprint: String, proposal: Proposal, last_seq: u64,
    rechecks: Option<String>, superseded_by: Option<String>,
});
record!(RunView {
    run: RunSummary, spec: RunSpec, writes: Writes, tasks: Vec<TaskView>,
    attempts: Vec<AttemptView>, join: Option<Join>, verification: Option<Verification>,
    block: Option<Block>, cancel: Option<Cancel>, approval: Option<Approval>,
    rejection: Option<Rejection>,
});

/// The payload of one run event. `kind` names the variant on the wire.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum EventBody {
    #[serde(rename = "run.created")]
    RunCreated {
        project: String,
        base_revision: u64,
        base_fingerprint: String,
        proposal: Proposal,
        implementation: Assignment,
        regression: Assignment,
        rechecks: Option<String>,
    },
    #[serde(rename = "run.state")]
    RunState {
        from: RunState,
        to: RunState,
        block: Option<BlockKind>,
    },
    #[serde(rename = "run.hold")]
    RunHold { hold: bool },
    #[serde(rename = "run.cancelRequested")]
    RunCancelRequested { task: Option<TaskRole> },
    #[serde(rename = "run.interrupted")]
    RunInterrupted { lost: Vec<String> },
    #[serde(rename = "run.approving")]
    RunApproving { change: String },
    #[serde(rename = "run.approved")]
    RunApproved { change: String, revision: u64 },
    #[serde(rename = "run.rejected")]
    RunRejected { reason: String },
    #[serde(rename = "run.superseded")]
    RunSuperseded { by: String },
    #[serde(rename = "task.assigned")]
    TaskAssigned {
        task: TaskRole,
        from: Assignment,
        to: Assignment,
    },
    #[serde(rename = "attempt.queued")]
    AttemptQueued {
        attempt: String,
        task: TaskRole,
        number: u32,
        provider: Option<Provider>,
        model: Option<String>,
        packet_sha256: Option<String>,
    },
    #[serde(rename = "attempt.started")]
    AttemptStarted {
        attempt: String,
        task: TaskRole,
        pid: Option<u32>,
        started_at: u64,
    },
    #[serde(rename = "attempt.stopping")]
    AttemptStopping { attempt: String, task: TaskRole },
    #[serde(rename = "attempt.ended")]
    AttemptEnded {
        attempt: String,
        task: TaskRole,
        state: AttemptState,
        started_at: Option<u64>,
        ended_at: u64,
        pid: Option<u32>,
        exit_code: Option<i32>,
        failure: Option<Failure>,
    },
    #[serde(rename = "attempt.lost")]
    AttemptLost {
        attempt: String,
        task: TaskRole,
        pid: Option<u32>,
        started_at: Option<u64>,
    },
    #[serde(rename = "attempt.dropped")]
    AttemptDropped {
        attempt: String,
        task: TaskRole,
        reason: DropReason,
    },
    #[serde(rename = "result.stored")]
    ResultStored {
        attempt: String,
        task: TaskRole,
        digest: String,
        artifacts: Vec<Artifact>,
    },
    #[serde(rename = "join.recorded")]
    JoinRecorded { join: Join },
    #[serde(rename = "verification.recorded")]
    VerificationRecorded { verification: Verification },
    #[serde(rename = "observation.recorded")]
    ObservationRecorded { observation: Observation },
}

record!(RunEvent {
    run: String,
    seq: u64,
    at: u64,
    event: EventBody
});

record!(StartParams {
    project: String, command: String, base: u64, proposal: Proposal,
    implementation: Assignment, regression: Assignment, excluded: Vec<String>, budget: usize,
    expect: Expect, #[serde(default)] hold: bool,
});
record!(ListParams {
    project: String,
    #[serde(default)]
    limit: Option<u32>,
});
record!(ShowParams {
    project: String,
    run: String
});
record!(EventsParams {
    project: String, run: String, after: u64, #[serde(default)] limit: Option<u32>,
});
record!(
    /// Params of run.pause, run.resume and run.approve.
    CommandParams {
        project: String,
        run: String,
        command: String
    }
);
record!(CancelParams {
    project: String, run: String, command: String, #[serde(default)] task: Option<TaskRole>,
});
record!(RetryParams {
    project: String, run: String, command: String, task: TaskRole,
    #[serde(default)] expect: Option<String>,
});
record!(AssignParams {
    project: String,
    run: String,
    command: String,
    task: TaskRole,
    assignment: Assignment,
    expect: String,
});
record!(PacketParams {
    project: String, run: String, task: TaskRole, #[serde(default)] attempt: Option<String>,
    #[serde(default)] provider: Option<Provider>,
});
record!(RejectParams {
    project: String,
    run: String,
    command: String,
    reason: String
});
record!(RecheckParams {
    project: String,
    run: String,
    command: String,
    base: u64,
    expect: Expect,
    #[serde(default)]
    hold: bool,
});
record!(ArtifactParams {
    project: String,
    run: String,
    attempt: String,
    path: String
});

record!(
    /// A run whose stored rows cannot be read. The rows are kept as they are.
    RunProblem {
        run: String,
        message: String
    }
);
record!(ListResult {
    runs: Vec<RunSummary>,
    #[serde(default)]
    problems: Vec<RunProblem>,
});
record!(EventsResult {
    events: Vec<RunEvent>,
    last: u64,
    more: bool
});
record!(PacketResult {
    packet: Packet,
    attempt: Option<String>,
    frozen: bool
});
record!(ApproveResult {
    run: RunSummary,
    change: Change
});
record!(ArtifactResult {
    artifact: Artifact,
    text: String
});

/// One worker attempt handed to a launcher. Never serialized.
#[derive(Debug)]
pub struct LaunchRequest {
    pub attempt: String,
    pub provider: Provider,
    /// Chosen model for `claude` or `codex`, already validated. Always `None` for `local`.
    pub model: Option<String>,
    pub packet: Packet,
    /// `<root>/runs/<run>/<attempt>`. The launcher creates it empty and removes it after `Ended`.
    pub workdir: PathBuf,
    /// The runtime sends `true` to stop the attempt's process tree.
    pub cancel: watch::Receiver<bool>,
}

/// What a worker process produced. Lateness is decided by the runtime.
#[derive(Debug, Clone, PartialEq)]
pub enum WorkerExit {
    /// The complete reply text: the stand-in's stdout line or `provider::Reply::text`.
    Replied(String),
    Failed(Failure),
    /// Cancellation confirmed: the process tree is gone and produced no reply.
    Stopped,
}

/// Sent by a launcher. `Started` precedes `Ended` for the same attempt; a
/// spawn failure sends only `Ended`. Times are Unix milliseconds.
#[derive(Debug, Clone, PartialEq)]
pub enum LaunchEvent {
    Started {
        attempt: String,
        pid: Option<u32>,
        started_at: u64,
    },
    Ended {
        attempt: String,
        ended_at: u64,
        exit_code: Option<i32>,
        exit: WorkerExit,
    },
}

/// Starts one batch of worker attempts. It spawns every request of the batch
/// and sends `Started` for each before it delivers any packet, then sends one
/// `Ended` per attempt. It must be called inside a Tokio runtime and must not block.
pub trait Launcher: Send + Sync + 'static {
    fn launch(&self, batch: Vec<LaunchRequest>, events: mpsc::UnboundedSender<LaunchEvent>);
}

mod events;
mod methods;
mod pure;
mod recovery;
mod rows;
mod schema;
#[cfg(test)]
mod tests;
mod unit;

pub use methods::Runtime;
pub use pure::proposal_digest;
pub use rows::observations;
pub use schema::ensure_schema;
