/**
 * Runtime types, mirrored from host/src/runtime.rs. The contract is docs/runtime.md.
 * Field names match the Rust JSON (camelCase). Optional params are `field?: T`
 * where Rust uses `#[serde(default)]`. The launcher seam is host-only.
 */
import type {
  Change,
  CheckResult,
  ErrorKind,
  Observation,
  Packet,
  Proposal,
  Provider,
} from "./contract";

export const RUN_PREFIX = "run";
export const ATTEMPT_PREFIX = "att";
export const OBSERVATION_PREFIX = "obs";
export const JOIN_PREFIX = "join";
export const APPROVAL_PREFIX = "approve-";
export const STAND_IN_COMMAND = "stand-in";

export type TaskRole = "implementation" | "regression" | "verification";
export type RunState =
  | "running"
  | "pausing"
  | "paused"
  | "blocked"
  | "interrupted"
  | "verified"
  | "applying"
  | "approved"
  | "rejected"
  | "cancelling"
  | "cancelled"
  | "superseded";
export type TaskState =
  "pending" | "ready" | "running" | "stopping" | "succeeded" | "failed" | "lost" | "cancelled";
export type AttemptState =
  "queued" | "running" | "stopping" | "succeeded" | "failed" | "cancelled" | "lost";
export type FailureKind =
  | "spawnFailed"
  | "exitStatus"
  | "noReply"
  | "invalidReply"
  | "provenanceMismatch"
  | "unsafeReply"
  | "materializeFailed"
  | "timedOut"
  | "providerFailed"
  | "evaluationFailed";
export type BlockKind =
  | "taskFailed"
  | "partialFailure"
  | "missingCounterpart"
  | "baseMismatch"
  | "writeOverlap"
  | "writeOutsideAllowed"
  | "valueContradiction";
export type DropReason = "late" | "duplicate";
/** Same values as the protocol error kinds. */
export type RefusalKind = ErrorKind;

export interface Refusal {
  kind: RefusalKind;
  message: string;
}
export interface Assignment {
  provider: Provider;
  model: string | null;
}
export interface Expect {
  implementation: string;
  regression: string;
}
export interface Writes {
  implementation: string[];
  regression: string[];
}
export interface RunSpec {
  focus: string;
  proposalDigest: string;
  excluded: string[];
  budget: number;
}
export interface Failure {
  kind: FailureKind;
  message: string;
}
export interface WorkerReply {
  value: string;
  decisions: string[];
  assumptions: string[];
  guards: string[];
  cases: string[];
  failures: string[];
}
export interface Artifact {
  path: string;
  sha256: string;
  bytes: number;
}
export interface TaskResult {
  attempt: string;
  role: TaskRole;
  fingerprint: string;
  proposalDigest: string;
  reply: WorkerReply;
  writes: string[];
  artifacts: Artifact[];
  digest: string;
}
export interface Problem {
  kind: BlockKind;
  message: string;
}
export interface Join {
  id: string;
  implementation: string;
  regression: string;
  accepted: boolean;
  problems: Problem[];
  digest: string | null;
  at: number;
}
export interface Verification {
  attempt: string;
  join: string;
  passed: boolean;
  checks: CheckResult[];
  observations: string[];
  at: number;
}
export interface Side {
  role: TaskRole;
  state: TaskState;
  attempt: string | null;
  provider: Provider | null;
  failure: Failure | null;
  result: TaskResult | null;
}
export interface Block {
  kind: BlockKind;
  since: number;
  sides: Side[];
  problems: Problem[];
}
export interface Cancel {
  requestedAt: number;
  confirmedAt: number | null;
}
export interface Approval {
  command: string;
  change: string;
  requestedAt: number;
  appliedAt: number | null;
  revision: number | null;
}
export interface Rejection {
  command: string;
  at: number;
  reason: string;
}
export interface TaskView {
  role: TaskRole;
  state: TaskState;
  assignment: Assignment | null;
  attempt: string | null;
  attempts: number;
}
export interface AttemptView {
  id: string;
  role: TaskRole;
  number: number;
  provider: Provider | null;
  model: string | null;
  state: AttemptState;
  packetSha256: string | null;
  queuedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  pid: number | null;
  exitCode: number | null;
  failure: Failure | null;
  result: TaskResult | null;
}
export interface RunSummary {
  id: string;
  project: string;
  state: RunState;
  hold: boolean;
  active: boolean;
  stale: boolean;
  passed: boolean | null;
  block: BlockKind | null;
  createdAt: number;
  updatedAt: number;
  baseRevision: number;
  baseFingerprint: string;
  proposal: Proposal;
  lastSeq: number;
  rechecks: string | null;
  supersededBy: string | null;
}
export interface RunView {
  run: RunSummary;
  spec: RunSpec;
  writes: Writes;
  tasks: TaskView[];
  attempts: AttemptView[];
  join: Join | null;
  verification: Verification | null;
  block: Block | null;
  cancel: Cancel | null;
  approval: Approval | null;
  rejection: Rejection | null;
}

export type EventBody =
  | {
      kind: "run.created";
      project: string;
      baseRevision: number;
      baseFingerprint: string;
      proposal: Proposal;
      implementation: Assignment;
      regression: Assignment;
      rechecks: string | null;
    }
  | { kind: "run.state"; from: RunState; to: RunState; block: BlockKind | null }
  | { kind: "run.hold"; hold: boolean }
  | { kind: "run.cancelRequested"; task: TaskRole | null }
  | { kind: "run.interrupted"; lost: string[] }
  | { kind: "run.approving"; change: string }
  | { kind: "run.approved"; change: string; revision: number }
  | { kind: "run.rejected"; reason: string }
  | { kind: "run.superseded"; by: string }
  | { kind: "task.assigned"; task: TaskRole; from: Assignment; to: Assignment }
  | {
      kind: "attempt.queued";
      attempt: string;
      task: TaskRole;
      number: number;
      provider: Provider | null;
      model: string | null;
      packetSha256: string | null;
    }
  | {
      kind: "attempt.started";
      attempt: string;
      task: TaskRole;
      pid: number | null;
      startedAt: number;
    }
  | { kind: "attempt.stopping"; attempt: string; task: TaskRole }
  | {
      kind: "attempt.ended";
      attempt: string;
      task: TaskRole;
      state: AttemptState;
      startedAt: number | null;
      endedAt: number;
      pid: number | null;
      exitCode: number | null;
      failure: Failure | null;
    }
  | {
      kind: "attempt.lost";
      attempt: string;
      task: TaskRole;
      pid: number | null;
      startedAt: number | null;
    }
  | { kind: "attempt.dropped"; attempt: string; task: TaskRole; reason: DropReason }
  | {
      kind: "result.stored";
      attempt: string;
      task: TaskRole;
      digest: string;
      artifacts: Artifact[];
    }
  | { kind: "join.recorded"; join: Join }
  | { kind: "verification.recorded"; verification: Verification }
  | { kind: "observation.recorded"; observation: Observation };
export type EventKind = EventBody["kind"];
export interface RunEvent {
  run: string;
  seq: number;
  at: number;
  event: EventBody;
}

export interface StartParams {
  project: string;
  command: string;
  base: number;
  proposal: Proposal;
  implementation: Assignment;
  regression: Assignment;
  excluded: string[];
  budget: number;
  expect: Expect;
  hold?: boolean;
}
export interface ListParams {
  project: string;
  limit?: number;
}
export interface ShowParams {
  project: string;
  run: string;
}
export interface EventsParams {
  project: string;
  run: string;
  after: number;
  limit?: number;
}
/** Params of run.pause, run.resume and run.approve. */
export interface CommandParams {
  project: string;
  run: string;
  command: string;
}
export interface CancelParams extends CommandParams {
  task?: TaskRole;
}
export interface RetryParams extends CommandParams {
  task: TaskRole;
  expect?: string;
}
export interface AssignParams extends CommandParams {
  task: TaskRole;
  assignment: Assignment;
  expect: string;
}
export interface PacketParams {
  project: string;
  run: string;
  task: TaskRole;
  attempt?: string;
  provider?: Provider;
}
export interface RejectParams extends CommandParams {
  reason: string;
}
export interface RecheckParams extends CommandParams {
  base: number;
  expect: Expect;
  hold?: boolean;
}
export interface ArtifactParams {
  project: string;
  run: string;
  attempt: string;
  path: string;
}

/** A run whose stored rows cannot be read. It is named, and nothing of it runs. */
export interface RunProblem {
  run: string;
  message: string;
}
export interface ListResult {
  runs: RunSummary[];
  /** The runs of the project that cannot be read. A host from before this field sends none. */
  problems?: RunProblem[];
}
export interface EventsResult {
  events: RunEvent[];
  last: number;
  more: boolean;
}
export interface PacketResult {
  packet: Packet;
  attempt: string | null;
  frozen: boolean;
}
export interface ApproveResult {
  run: RunSummary;
  change: Change;
}
export interface ArtifactResult {
  artifact: Artifact;
  text: string;
}

/** Method name to [params, result], to be merged into HostMethods by the coordinator. */
export interface RunMethods {
  "run.list": [ListParams, ListResult];
  "run.show": [ShowParams, RunView];
  "run.events": [EventsParams, EventsResult];
  "run.packet": [PacketParams, PacketResult];
  "run.artifact": [ArtifactParams, ArtifactResult];
  "run.start": [StartParams, RunView];
  "run.pause": [CommandParams, RunView];
  "run.resume": [CommandParams, RunView];
  "run.cancel": [CancelParams, RunView];
  "run.retry": [RetryParams, RunView];
  "run.assign": [AssignParams, RunView];
  "run.approve": [CommandParams, ApproveResult];
  "run.reject": [RejectParams, RunView];
  "run.recheck": [RecheckParams, RunView];
}
