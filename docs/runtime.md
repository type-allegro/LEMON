# LEMON runtime contract 1

Runs, parallel tasks, joins, verification, approval and recovery inside the host. Types are in `host/src/runtime.rs` and mirrored in `ui/runtime.ts`. Methods use the envelope, error kinds and rules of `docs/protocol.md`. JSON is camelCase, times are Unix milliseconds from the wall clock, and IDs come from `domain::id` with the prefixes in `runtime.rs`. The remote link, the UI design and real provider calls are out of scope.

Deliberate differences between the mirrors (field names are otherwise identical):

- TS `RefusalKind` is an alias of `ErrorKind` from `ui/contract.ts`, with the same snake_case values.
- Rust params with `#[serde(default)]` are optional (`field?: T`) in TS. TS param interfaces reuse `CommandParams` through `extends`, with the same fields.
- `EventKind` and `RunMethods` exist only in TS. The launcher seam (`LaunchRequest`, `LaunchEvent`, `WorkerExit`, `Launcher`) exists only in Rust, because it never crosses the wire.

## 1 Model

- A **run** belongs to the host and lives in the host SQLite (`Store::db`, tables in section 7). It keeps going when every client is gone. Nothing is pushed: clients poll `run.events` by sequence number, and the same poll is how a client catches up after a detach.
- At creation a run fixes: project, base revision, base fingerprint, a **base snapshot** (the Blueprint JSON at that revision), one `Proposal`, its `RunSpec` (`focus` = `proposal.node`, proposal digest = SHA-256 of the proposal's JSON, `excluded`, `budget`), one `Assignment` per worker role and its `Writes`. Only `run.assign` changes an assignment.
- A run has three **tasks**: `implementation` and `regression` (workers, run in parallel, each in its own OS process and its own empty work directory `<root>/runs/<run>/<attempt>`) and `verification` (inside the host, starts only after an accepted join).
- Each try of a task is an **attempt**. A worker attempt is created `queued` together with its frozen packet. A verification attempt has no packet, `provider` null and `pid` = the host's own process ID.
- Workers never write project state and never approve. A worker returns one JSON reply in the packet's `replyShape` (`WorkerReply`). Only the host materializes artifacts, and only `run.approve` writes the project.

## 2 Packets, replies and artifacts

**Packet.** `packet(run, role, provider)` = `context::build(base snapshot, Options { focus, role, provider, proposal: Some(proposal), excluded, budget, progress: [] }, observations(project))`. `observations(project)` returns every row of `run_observations` for the project in `seq` order. `context.preview` must pass the same list, so a preview and a dispatch with the same options are byte-identical. `run.start`, `run.retry`, `run.assign` and `run.recheck` build the packet when the command is accepted. They refuse with `stale` unless its `sha256` equals the digest the client previewed (`expect`), then store it in `run_packets`. That stored body is the exact stdin of the attempt and is what `run.packet` returns. Conversation text never enters a packet. Only `note:<node id>` (the optional description of a node) may be in `excluded`; `context.preview` and `run.start` refuse any other ID as `invalid`, and a node ID cannot contain a colon (`domain::valid_id`), so the prefix tells a note from every other record.

**Allowed writes**, fixed at creation, are the packet's `allowedWrites`: for implementation `blueprint.mjs` and `record:<proposal.node>/<proposal.field>`, for regression `regression.mjs`. The packet names the record address so that what a worker is told and what its result is checked against are one list. A packet without a proposal (a preview outside a run) names the module only.

**Reply validation**, in order. The first failure fails the attempt with that `FailureKind`:

1. `context::ensure_safe(text)` → `unsafeReply`.
2. Parse `text` as exactly one `WorkerReply` object with unknown fields denied → `invalidReply`.
3. No list has duplicates, the `cases` set equals every case ID of the packet, and `failures` ⊆ `cases` → `invalidReply`. If the packet has a proposal, `value` is not empty → `invalidReply`.
4. The `decisions`, `assumptions` and `guards` sets equal the IDs in the packet's `current.decisions`, `current.assumptions` and `current.guards` → `provenanceMismatch`.

**Materialization.** `candidate(v)` = the base snapshot with one record appended: `{ id: "A-" + first 32 hex of sha256(baseFingerprint + ":" + proposalDigest + ":" + v), node, field: proposal.field, value: v, kind: assumption, origin: agent, reason: proposal.reason, supersedes: the current record ID for that address or null }`. Nothing else changes, revision included. Evaluate it with `policy::evaluate(candidate, focus)`. An error fails the attempt with `materializeFailed`.

- Implementation: artifacts `candidate.json` (`serde_json::to_vec` of the candidate) and `blueprint.mjs` (`code`). Writes are `blueprint.mjs`, plus the record address when `v` differs from the base value.
- Regression: artifacts `regression.mjs` (`testCode` of its own candidate) and `cases.json` (JSON array of `reply.cases` in packet order). Writes are `regression.mjs`.
- `TaskResult.digest` = SHA-256 of the canonical JSON of `{role, fingerprint, proposalDigest, reply, writes, artifacts}`. The attempt ID is excluded, so equal content gives equal digests.

**Join.** This is a pure function of the run's fixed values and the two current results. It runs in the transaction that stores the second worker success, whichever arrives first. It collects every problem, in this order:

1. `baseMismatch`: a result's `fingerprint` ≠ base fingerprint, or `proposalDigest` ≠ the spec's.
2. `writeOutsideAllowed`: a result writes outside its role's allowed writes.
3. `writeOverlap`: the two write sets intersect.
4. `valueContradiction`: the implementation value ≠ the regression value, or either ≠ `proposal.value`.

With no problem it is accepted: `digest` = sha256(implDigest + ":" + regDigest), the verification task becomes `ready` and its attempt is queued. Otherwise it is refused, and the run blocks with the first problem's kind, both `Side`s and every problem. Nothing is merged, retried or applied automatically. With v1's fixed writes, kinds 2 and 3 are defensive and are tested on the pure function.

**Verification.** Evaluate the implementation's `candidate.json` with `policy::evaluate(candidate, focus)`. For every ID in the regression's `cases.json`, record its `CheckResult` (expected and observed). A missing check is recorded with `observed: "missing"` and `passed: false`. `passed` = every check passed and the case set equals the base snapshot's case set. Each failed check becomes an Observation `{ node: check.node, author: "verification", message: "Candidate value <v> for <field> failed case <id>.", fingerprint: base fingerprint, caseId, expected, observed }`. An evaluation error fails the attempt with `evaluationFailed`. The candidate is never committed, and no record changes kind, origin or value because of a verification.

**Failure observations.** A worker attempt that ends `failed` or `lost` adds `{ node: proposal.node, author: "runtime", message: "<Role> attempt <n> with <provider> failed: <kind>." or "... was lost when the host stopped.", fingerprint: base fingerprint, caseId: null, expected: null, observed: null }`. Later packets carry these observations, so a new assignee sees earlier failures.

## 3 Approval and recheck

`run.approve` holds the host's store lock from step 1 to step 5:

1. The run is `verified` with `passed` true, and `store.load(project).fingerprint()` equals the base fingerprint. Otherwise refuse with `invalid` or `stale`. Only meaning matters: a move or fold after dispatch keeps the run approvable.
2. `history = History { id: "approve-" + run, summary: "Apply run <run>: set <field> to <value>.", via: "run", at: now, before: current, after: edit::approve(&current, &proposal) }`, with `after.revision == current.revision + 1` required.
3. One transaction inserts `run_approvals` (pending, with `history`) and appends `run.approving`. The run settles to `applying`.
4. `store.commit(&history)`. If it fails, one transaction deletes the approval row, the run settles back to `verified`, and the store's error kind is returned.
5. One transaction marks the approval applied and stores `ApproveResult { run, change }`. The `Change` is built as `project.confirm` builds one, with via `run`. It appends `run.approved`, settles to `approved` and stores the command.

A later `run.approve` on an approved run, with any command ID, returns the stored `ApproveResult` and applies nothing. Rejected, cancelled and superseded runs never reach step 3.

**Recheck.** A change of meaning after dispatch (the preview preference, for example) makes `stale` true and approval answers `stale`. `run.recheck` is the only way forward. It is accepted when the run is `paused`, `blocked`, `interrupted` or `verified`, no attempt is running or stopping, `stale` is true and `base` equals the stored revision. In one transaction it creates a successor exactly as `run.start` would, from the current Blueprint, with the same proposal, the worker tasks' current assignments, `excluded`, `budget` and `rechecks: <old>`, and checks `expect` against the successor's packets. The old run ends `superseded`, with `supersededBy` set and a `run.superseded` event.

## 4 State machines

**Run state** is settled after every transaction that touches a run. The first matching rule wins, and each change appends `run.state`:

1. A final disposition is stored → `approved`, `rejected`, `cancelled` or `superseded`.
2. An approval row is pending → `applying`.
3. Cancel requested: with an attempt running or stopping → `cancelling`. Otherwise store disposition `cancelled` (`confirmedAt` = now, or null if an attempt was lost) → `cancelled`.
4. The `interrupted` flag is set → `interrupted`.
5. The verification task `succeeded` → `verified`.
6. A task is `failed`, `lost` or `cancelled`, or the latest join refers to both current worker attempts and was refused → `blocked`. The block kind is the refused join's kind; else `partialFailure` if a worker task failed while the other is succeeded, running or ready; else `missingCounterpart` if one worker task succeeded and the other is lost or cancelled; else `taskFailed`.
7. `hold` is set → `pausing` with an attempt running or stopping, otherwise `paused`.
8. → `running`.

**Scheduling.** A queued attempt starts only when the settled state is `running` or `blocked`, `hold` is false and `interrupted` is false. Worker attempts that become startable in the same transaction start as one `Launcher::launch` batch. The launcher spawns every process of the batch and reports each `Started` before it writes any packet, so attempts started together overlap. A running process is never suspended.

| From                                           | Command or event                                                        | To                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------- |
| none                                           | `run.start` (`hold` false / true)                                       | `running` / `paused`                                  |
| `running`                                      | `run.pause`                                                             | `pausing` (an attempt runs) / `paused`                |
| `pausing`                                      | the last running attempt ends                                           | `paused` (`blocked` if it failed or the join refused) |
| `pausing`, `paused`                            | `run.resume`                                                            | `running`                                             |
| `running`, `pausing`, `paused`                 | `attempt.ended` failed, or a task-level cancel confirmed                | `blocked`                                             |
| `running`, `pausing`, `paused`, `blocked`      | `join.recorded` refused                                                 | `blocked`                                             |
| `running`, `blocked`                           | `join.recorded` accepted (verification queued and started)              | `running`                                             |
| `paused`                                       | `join.recorded` accepted (verification queued, held)                    | `paused`                                              |
| `running`                                      | `verification.recorded`                                                 | `verified` (`passed` true or false)                   |
| `blocked`, `interrupted`                       | `run.retry` / `run.assign` / `run.resume` leaving no stopped task       | `running` (`pausing`/`paused` if held)                |
| `blocked`, `interrupted`                       | `run.retry` / `run.assign` / `run.resume` with a stopped task left      | `blocked`                                             |
| `verified` (not passed)                        | `run.retry` of a worker task                                            | `running`                                             |
| `verified` (passed)                            | `run.approve` accepted                                                  | `applying`                                            |
| `applying`                                     | store commit done / commit failed (also replayed at host start)         | `approved` / `verified`                               |
| any non-final except `applying`                | `run.cancel` without `task`                                             | `cancelling` (an attempt runs) / `cancelled`          |
| `cancelling`                                   | the last stopping attempt ends                                          | `cancelled` (`confirmedAt` set)                       |
| `paused`, `blocked`, `interrupted`, `verified` | `run.reject` (nothing running) / `run.recheck` (stale, nothing running) | `rejected` / `superseded`                             |
| `running`, `pausing`, `blocked`                | host start with running or stopping attempts, or queued attempts        | `interrupted`                                         |
| `cancelling`                                   | host start                                                              | `cancelled` (`confirmedAt` null, attempts `lost`)     |

**Task**

| From                                   | Command or event                                                                        | To                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------ |
| none                                   | `run.start`: worker / verification                                                      | `ready` (attempt queued) / `pending` |
| `pending`                              | join accepted                                                                           | `ready`                              |
| `ready`                                | `attempt.started`                                                                       | `running`                            |
| `running`                              | attempt `succeeded` (result stored) / attempt `failed`                                  | `succeeded` / `failed`               |
| `running`                              | `run.cancel` (run, or `task` = this task)                                               | `stopping`                           |
| `ready`, `pending`                     | `run.cancel` (run, or this task)                                                        | `cancelled`                          |
| `stopping`                             | attempt ended (`Stopped`, failed, or a late reply dropped)                              | `cancelled`                          |
| `running`, `stopping`                  | host start                                                                              | `lost`                               |
| `failed`, `lost`, `cancelled`          | `run.retry`                                                                             | `ready`                              |
| `ready`, `failed`, `lost`, `cancelled` | `run.assign` (worker only, `task.assigned`)                                             | `ready`                              |
| `succeeded` (worker)                   | `run.assign` while the run is blocked by a refused join or verified with `passed` false | `ready`                              |
| `succeeded` (worker)                   | `run.retry` while the run is blocked by a refused join or verified with `passed` false  | `ready`                              |
| `succeeded`, `failed` (verification)   | a worker task gets a new attempt                                                        | `pending`                            |

**Attempt**

| From                  | Command or event                                                       | To                                                   |
| --------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------- |
| none                  | task becomes `ready` (start, retry, assign, accepted join)             | `queued`                                             |
| `queued`              | `LaunchEvent::Started` (verification: the host begins evaluating)      | `running`                                            |
| `queued`              | `Ended(Failed)` without `Started` (`spawnFailed`)                      | `failed`                                             |
| `queued`              | `run.cancel`, or `run.assign` replacing it                             | `cancelled`                                          |
| `running`             | `Ended(Replied)`, valid and materialized / invalid, or `Ended(Failed)` | `succeeded` / `failed`                               |
| `running`             | `run.cancel` (sets the cancel channel, `attempt.stopping`)             | `stopping`                                           |
| `stopping`            | `Ended(Stopped)` or `Ended(Failed)` / `Ended(Replied)`                 | `cancelled` / `cancelled` + `attempt.dropped` `late` |
| `running`, `stopping` | host start                                                             | `lost`                                               |
| `succeeded`, `failed` | another `Ended` for this attempt ID                                    | unchanged + `attempt.dropped` `duplicate`            |
| `cancelled`, `lost`   | another `Ended` for this attempt ID                                    | unchanged + `attempt.dropped` `late`                 |

An `Ended` for an attempt ID the host does not know is ignored without an event. A task-level cancel needs the confirmed stop before the run settles to `blocked`. A verification attempt cannot be interrupted, so its result arriving after a cancel is dropped as `late`.

## 5 Methods

All `run.*` methods take named params and refuse unknown ones (`deny_unknown_fields`). `project` must exist and own `run`, else `not_found`. Reads (`list`, `show`, `events`, `packet`, `artifact`) never write.

Commands carry `command`, a client ID in the alphabet of `id`. An accepted command is stored in `run_commands` with its method, the SHA-256 of its canonical params JSON, and its result, in the same transaction as its effect. Repeating it with the same method and digest returns the stored result verbatim, with no effect and no event, also after a restart. The same ID with another method or other params gets `conflict`. A refused command changed nothing and is not stored. Runs use `command` instead of `change`. Only `run.start` and `run.recheck` carry `base`, because they fix a revision. Every other command is guarded by run state and fingerprint, so moves and folds never make it `stale`. A state that does not allow the command gets `invalid`. A base, digest or fingerprint mismatch gets `stale`. Messages are English and path-free.

| Method         | Params           | Result           | Accepted when (else kind)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------- | ---------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run.list`     | `ListParams`     | `ListResult`     | Runs of the project, newest `createdAt` first, then ID. `limit` 1–500, default 100 (`invalid`). A run whose stored rows cannot be read is not in `runs`: `problems` names it as `{ run, message }`, the others are listed, and nothing of it runs.                                                                                                                                                                                                                                                            |
| `run.show`     | `ShowParams`     | `RunView`        | Always. `tasks` in role order, `attempts` in queue order. `join` and `verification` are the latest.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `run.events`   | `EventsParams`   | `EventsResult`   | Events with `seq > after`, ascending. `limit` 1–1000, default 200. `last` = the run's last seq. `more` is true when events remain.                                                                                                                                                                                                                                                                                                                                                                            |
| `run.packet`   | `PacketParams`   | `PacketResult`   | With `attempt`: that attempt's frozen packet (`frozen` true). Without it: the packet a new attempt would get now for `provider`, default the current assignee (`frozen` false, `attempt` null). Verification task → `invalid`.                                                                                                                                                                                                                                                                                |
| `run.artifact` | `ArtifactParams` | `ArtifactResult` | `path` is exactly one of that attempt's artifact paths (`not_found`). `text` is the stored UTF-8. Never read from disk.                                                                                                                                                                                                                                                                                                                                                                                       |
| `run.start`    | `StartParams`    | `RunView`        | `base` = the stored revision (`stale`). `policy::impact(current, proposal)` succeeds (`invalid`). A `model` is accepted only for `claude` and `codex` and must match `[A-Za-z0-9._-]{1,64}` (`invalid`). For `local` a model is `unsupported`. Both packets build (`invalid`) and their digests equal `expect` (`stale`). One transaction creates the run, tasks, queued attempts and packets. The batch launches unless `hold`.                                                                              |
| `run.pause`    | `CommandParams`  | `RunView`        | `hold` false and the state is `running` or `blocked`. Sets `hold`, appends `run.hold`. Running attempts continue.                                                                                                                                                                                                                                                                                                                                                                                             |
| `run.resume`   | `CommandParams`  | `RunView`        | `hold` or `interrupted` is set, and the run is not final, `applying` or `cancelling`. Clears both and starts queued attempts.                                                                                                                                                                                                                                                                                                                                                                                 |
| `run.cancel`   | `CancelParams`   | `RunView`        | The run is not final or `applying`. With `task`, that task is `ready`, `pending` or `running`. Queued attempts end `cancelled`. Running ones get the cancel signal and become `stopping`. Appends `run.cancelRequested`. A second `run.cancel` without `task` on a run that is `cancelling` is accepted and cancels nothing twice. A stop is confirmed no sooner than 200 ms after the signal, so a request that was already on its way meets `cancelling`, not a run that became final between two requests. |
| `run.retry`    | `RetryParams`    | `RunView`        | The task table allows it. A worker needs `expect` equal to the fresh packet's digest (`stale`). Verification needs no `expect` and an accepted current join. Queues attempt n+1 and clears `interrupted`.                                                                                                                                                                                                                                                                                                     |
| `run.assign`   | `AssignParams`   | `RunView`        | The task table allows it. `model` follows the rule of `run.start`. `expect` equals the packet for the new provider (`stale`). Cancels a queued attempt, appends `task.assigned`, queues a new attempt, clears `interrupted`.                                                                                                                                                                                                                                                                                  |
| `run.approve`  | `CommandParams`  | `ApproveResult`  | Section 3. Not verified and passed → `invalid`. Fingerprint changed → `stale`. Already approved → the first result.                                                                                                                                                                                                                                                                                                                                                                                           |
| `run.reject`   | `RejectParams`   | `RunView`        | State `paused`, `blocked`, `interrupted` or `verified`, with no attempt running or stopping. `reason` is 1–500 chars and passes `ensure_safe` (`invalid`). Ends `rejected`.                                                                                                                                                                                                                                                                                                                                   |
| `run.recheck`  | `RecheckParams`  | `RunView`        | Section 3. Returns the successor. Not stale → `invalid`.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

`host.status` reports `activeRuns`, the number of runs with `active` true. A run is active when its state is `running`, `pausing`, `cancelling` or `applying`, or any of its attempts is `running` or `stopping`. Paused, interrupted, verified, final runs and blocked runs with nothing running are not active.

## 6 Events

Per run, `seq` starts at 1 and grows by exactly 1. Events are immutable and are written in the transaction that causes them. Payloads are the `EventBody` variants.

| `kind`                            | Payload                                                                      | Appended when                                            |
| --------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------- |
| `run.created`                     | project, baseRevision, baseFingerprint, proposal, both assignments, rechecks | `run.start`, `run.recheck` (successor)                   |
| `run.state`                       | from, to, block                                                              | the settled state changed                                |
| `run.hold`                        | hold                                                                         | `run.pause` (true), `run.resume` (false)                 |
| `run.cancelRequested`             | task or null                                                                 | `run.cancel` accepted                                    |
| `run.interrupted`                 | lost attempt IDs                                                             | host start                                               |
| `run.approving` / `run.approved`  | change / change, revision                                                    | approval steps 3 and 5                                   |
| `run.rejected` / `run.superseded` | reason / by                                                                  | `run.reject` / `run.recheck`                             |
| `task.assigned`                   | task, from, to                                                               | `run.assign`                                             |
| `attempt.queued`                  | attempt, task, number, provider, model, packetSha256                         | an attempt is created                                    |
| `attempt.started`                 | attempt, task, pid, startedAt                                                | `LaunchEvent::Started`, or verification begins           |
| `attempt.stopping`                | attempt, task                                                                | cancel signal sent                                       |
| `attempt.ended`                   | attempt, task, state, startedAt, endedAt, pid, exitCode, failure             | the attempt reaches `succeeded`, `failed` or `cancelled` |
| `attempt.lost`                    | attempt, task, pid, startedAt                                                | host start                                               |
| `attempt.dropped`                 | attempt, task, reason (`late` / `duplicate`)                                 | a result that cannot be accepted                         |
| `result.stored`                   | attempt, task, digest, artifacts                                             | a valid reply was materialized                           |
| `join.recorded`                   | join                                                                         | both current worker results exist                        |
| `verification.recorded`           | verification                                                                 | verification finished                                    |
| `observation.recorded`            | observation                                                                  | a failed check, failed attempt or lost attempt           |

## 7 Tables

All tables live in the store's connection and are created with `CREATE TABLE IF NOT EXISTS` by `Runtime::open`, which also stores `('schema','1')` in `runtime_meta`. JSON columns hold the `runtime.rs` or `domain.rs` type named. Rows marked immutable are never updated or deleted.

| Table               | Columns (key first)                                                                                                                                                                                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime_meta`      | key, value                                                                                                                                                                                                                                                                                                 |
| `runs`              | id, project, created_at, updated_at, base_revision, base_fingerprint, base_snapshot (Blueprint JSON), proposal, spec (`RunSpec`), writes (`Writes`), state, hold, interrupted, cancel (`Cancel`), rejection (`Rejection`), disposition, rechecks, superseded_by, last_seq. Index on (project, created_at). |
| `run_tasks`         | (run_id, role), state, assignment (`Assignment`, null for verification), attempt, attempts                                                                                                                                                                                                                 |
| `run_attempts`      | id, run_id, role, number (unique per run and role), provider, model, state, packet_sha256, queued_at, started_at, ended_at, pid, exit_code, failure (`Failure`)                                                                                                                                            |
| `run_packets`       | attempt_id, sha256, packet (`Packet`). Immutable.                                                                                                                                                                                                                                                          |
| `run_results`       | attempt_id, digest, result (`TaskResult`). Immutable.                                                                                                                                                                                                                                                      |
| `run_artifacts`     | (attempt_id, path), sha256, bytes (BLOB). Immutable.                                                                                                                                                                                                                                                       |
| `run_joins`         | id, run_id, at, join (`Join`). Immutable.                                                                                                                                                                                                                                                                  |
| `run_verifications` | attempt_id, run_id, verification (`Verification`). Immutable.                                                                                                                                                                                                                                              |
| `run_events`        | (run_id, seq), at, kind, body (`EventBody`). Immutable.                                                                                                                                                                                                                                                    |
| `run_observations`  | seq (INTEGER PRIMARY KEY AUTOINCREMENT), id unique, project, fingerprint, run_id, attempt_id, observation (`Observation`). Immutable.                                                                                                                                                                      |
| `run_commands`      | command, method, digest, run_id, at, result (JSON). Immutable.                                                                                                                                                                                                                                             |
| `run_approvals`     | run_id, change_id unique, command, requested_at, history (`History`), state (`pending`/`applied`), result (`ApproveResult`)                                                                                                                                                                                |

Every state change is one `IMMEDIATE` transaction that includes its events, its observations and its command row.

## 8 Recovery

`Runtime::open(store, root, launcher)` runs these steps before the host serves any request, and never calls the launcher:

1. Delete everything under `<root>/runs/`. Work directories hold no evidence.
2. Every attempt `running` or `stopping` becomes `lost` (`attempt.lost`), and its task becomes `lost`. A lost worker attempt adds its failure observation.
3. For each affected run: if cancel was requested, it ends `cancelled` with `confirmedAt` null. Otherwise set `interrupted` and append `run.interrupted { lost }`. A run with no lost attempt that would start a queued attempt (settled `running` or `blocked`, `hold` false) is also marked interrupted, with `lost: []`.
4. A pending approval replays `store.commit(&stored history)`. Store replay is idempotent, so this is safe whether or not the first commit landed. Success finishes step 5 of section 3. Failure deletes the row and the run settles to `verified`.
5. Settle every non-final run. Nothing restarts until a user command (`run.retry`, `run.assign` or `run.resume`).

A client whose reply was lost repeats the command with the same `command` and gets the stored outcome (section 5).

## 9 Stand-in worker (`provider: local`)

- argv: `<current_exe> stand-in [--hold-ms <n>]`, with n 0–600000, default 0. Only the launcher's own configuration sets `--hold-ms` (tests). A project never does. The environment is cleared except `SYSTEMROOT` on Windows, and cwd is the work directory.
- stdin: the packet body bytes, then `\n`. The launcher keeps stdin open until it has read the reply.
- The stand-in reads one line of at most `MAX_FRAME`+1 bytes, which must be JSON with `schema` `lemon.context.v1` and `role` `implementation` or `regression`. Otherwise it exits 2 with no stdout.
- Its reply is derived from the packet alone by the pure function `stand_in_reply(body)`:
  - `value` is `proposal.value`, or `""` without a proposal.
  - `decisions`, `assumptions` and `guards` are the `id`s of `current.decisions`, `current.assumptions` and `current.guards`, in packet order.
  - `cases` are the `cases[*].id`, in packet order.
  - `failures` are the distinct non-null `caseId`s of `observations.current` then `observations.historical`, in order.
  - It is serialized compact, with keys in replyShape order.
- It then sleeps `hold-ms`. If stdin reaches EOF meanwhile (the host is gone), it exits 3 at once with no stdout. Then it writes the reply as one line, flushes and exits 0. It writes nothing to stderr.
- Launcher: `kill_on_drop`, stdout capped at 4 MiB, stderr discarded, deadline 180 s → `timedOut`. Exit 0 with exactly one line → `Replied`. Nonzero exit → `exitStatus`. No line → `noReply`. Cancel kills the process, waits for it and sends `Stopped`. `pid` = `child.id()`, `startedAt` is taken after the spawn and `endedAt` after the exit has been collected.
- `claude` and `codex` go through `provider::invoke_observed(provider, &packet, &workdir, &Settings { model, limit: 180 s }, cancel, on_start)`, a sibling of `provider::invoke` that calls `on_start(pid)` once when the run process (not the login check) has been spawned. `Started` is sent from that callback with that `pid`, and `startedAt` is taken there. `Ok` → `Replied(reply.text)`. `Provider cancelled` with the signal set → `Stopped`. `Provider timed out` → `timedOut`. Any other error → `providerFailed`, with the module's path-free message.

## 10 Invariants

| #   | Invariant                                                                                                                                                       | Tests        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | A run's creation values (project, base revision, fingerprint, snapshot, proposal, spec, writes) never change. Assignments change only by `run.assign`.          | T9, T17, T18 |
| 2   | Only `run.approve` writes project state, through one `store.commit` whose change ID is `approve-<run>`.                                                         | T7, T8, T11  |
| 3   | A worker attempt has a frozen packet before it starts. Its stdin is the stored body, and the stored digest equals the digest the user previewed.                | T18, T22     |
| 4   | A packet is built only from the base snapshot, the run spec and stored observations. Conversation text never enters it.                                         | T18, T19     |
| 5   | Workers started together run in separate processes and directories. Each records pid, `startedAt` and `endedAt` in events, so their overlap can be proven.      | T1, T2       |
| 6   | Verification starts only after an accepted join for the current pair of worker results.                                                                         | T5, T6, T13  |
| 7   | A refused join or a partial failure blocks the run with both sides' evidence. Nothing is merged or applied.                                                     | T4, T5, T6   |
| 8   | The join outcome and digest do not depend on which result arrived first.                                                                                        | T3           |
| 9   | Verification records expected and observed per case. Failed checks are Observations bound to the base fingerprint. No record changes source because of a check. | T21          |
| 10  | Approval is accepted only for a verified, passed run whose base fingerprint equals the project's current fingerprint.                                           | T7, T9       |
| 11  | Moving or folding nodes after dispatch keeps a run approvable.                                                                                                  | T10          |
| 12  | Approval applies at most once. Every repeated approval returns the first result.                                                                                | T8           |
| 13  | After cancel or reject nothing is applied, including a success that arrives late.                                                                               | T7, T11      |
| 14  | A result is accepted only for a `running` attempt. Every other result is dropped with `attempt.dropped`, by attempt ID.                                         | T11, T16     |
| 15  | Pause never stops a running process. `pausing` and `paused` show whether one is still running.                                                                  | T13          |
| 16  | A requested cancel (`cancelling`, `stopping`) is distinct from a confirmed one (`cancelled` with `confirmedAt`), which follows only after the process is gone.  | T11, T12     |
| 17  | At host start, running attempts become `lost` and their runs `interrupted`. No process starts until a user command.                                             | T14, T15     |
| 18  | The same `command` with the same params returns the stored outcome, also after a restart. Other params get `conflict`.                                          | T8, T17      |
| 19  | Event `seq` per run is gapless and immutable, and reads never write.                                                                                            | T16, T17     |
| 20  | Assign is accepted only before start or after failure, loss or cancel. The new packet keeps the decisions and carries earlier failures.                         | T18          |
| 21  | Every packet carries every case of the Blueprint, including shared-checker cases outside the focus, and every reply must list them.                             | T19          |
| 22  | A reply cannot change provenance (`provenanceMismatch`). Approval appends exactly one confirmed decision, at the proposal address.                              | T8, T21      |
| 23  | Refusals, events and evidence contain no file system paths. Work directories are removed.                                                                       | T12, T24     |
| 24  | `activeRuns` counts exactly the active runs.                                                                                                                    | T14, T23     |

## 11 Test plan

Owner 1 tests use real stand-in processes. Owner 2 tests use a scripted `Launcher` that emits chosen `LaunchEvent`s, on a `Store` in a temporary root built from `samples.rs` constructors. Nodes are found by kind, never by sample ID.

| Test                                               | Owner | Given                                                          | When                                                                     | Then                                                                                                                                                | Topic                          |
| -------------------------------------------------- | ----- | -------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| T1 `stand_in_batch_overlaps`                       | 1     | `ProcessLauncher` with hold 200 ms, two local requests         | one `launch` batch                                                       | both `Started` before any stdin write, distinct pids ≠ host pid, max(startedAt) < min(endedAt), both `Replied`                                      | parallel overlap               |
| T2 `attempt_events_prove_overlap`                  | 2     | launcher reports both `Started` before either `Ended`          | `run.start`                                                              | `attempt.started`/`attempt.ended` carry pid, startedAt and endedAt, and the intervals intersect                                                     | parallel overlap               |
| T3 `join_ignores_arrival_order`                    | 2     | two runs on the same base and proposal                         | run A: implementation ends first; run B: regression ends first           | both joins accepted with equal `digest`, equal verification checks                                                                                  | order inversion of results     |
| T4 `join_refuses_overlapping_writes`               | 2     | two `TaskResult`s that both write `blueprint.mjs`              | pure join                                                                | refused, problems include `writeOverlap`, both results kept in the sides                                                                            | write conflict                 |
| T5 `contradicting_values_block_with_both_sides`    | 2     | replies with different `value`                                 | both attempts end                                                        | `blocked` `valueContradiction`, `Block.sides` holds both results, no verification attempt, store revision unchanged                                 | write conflict                 |
| T6 `partial_failure_blocks_without_join`           | 2     | implementation replies, regression `Failed(exitStatus)`        | both end                                                                 | `blocked` `partialFailure` with result and failure, a runtime observation, no join row                                                              | partial failure                |
| T7 `rejected_run_never_applies`                    | 2     | verified, passed run                                           | `run.reject`, then `run.approve`, then `run.recheck`                     | `rejected`, approve and recheck `invalid`, store history unchanged                                                                                  | user rejection                 |
| T8 `duplicate_approval_applies_once`               | 2     | verified, passed run                                           | approve with c1, then c2, then c1                                        | identical `ApproveResult` three times, one change `approve-<run>`, revision +1, one new confirmed decision, other assumptions keep their origin     | duplicate approval             |
| T9 `semantic_change_makes_approval_stale`          | 2     | verified, passed run                                           | `setValue` of the resolver's `preview`, then approve, then recheck       | approve `stale`, `stale` true, successor packets equal `context.preview`, old run `superseded`, successor approval applies                          | approval after semantic change |
| T10 `move_only_keeps_approval_valid`               | 2     | verified, passed run                                           | `move` and `fold` edits, then approve                                    | `approved`, and the result keeps the new positions and folding                                                                                      | approval after a move only     |
| T11 `cancel_then_late_success_is_dropped`          | 2     | both attempts running                                          | `run.cancel`; then `Replied` (implementation) and `Stopped` (regression) | `cancelling` until both end, then `cancelled` with `confirmedAt`, `attempt.dropped` `late`, no `result.stored`, approve `invalid`, store unchanged  | cancel then late success       |
| T12 `cancel_kills_stand_in`                        | 1     | stand-in with hold 30 s running                                | send cancel                                                              | `Ended(Stopped)` within 5 s, the pid is gone and the work directory is removed                                                                      | cancel then late success       |
| T13 `pause_holds_next_task_only`                   | 2     | both attempts running                                          | `run.pause`; both end; `run.resume`                                      | `pausing` while they run, then `paused`, join accepted, verification queued without `attempt.started`; after resume `verified`                      | pause                          |
| T14 `restart_marks_running_attempts_lost`          | 2     | both running, runtime dropped without stopping                 | `Runtime::open` on the same root                                         | both `lost`, `run.interrupted` with both IDs, two observations, launcher never called, `activeRuns` 0; retries queue attempt 2                      | host restart mid-run           |
| T15 `stand_in_exits_when_host_is_gone`             | 1     | stand-in holding 30 s after reading its packet                 | close its stdin                                                          | exits 3 within 2 s with empty stdout                                                                                                                | host restart mid-run           |
| T16 `duplicate_result_dropped_and_poll_repeatable` | 2     | launcher sends `Ended(Replied)` twice for one attempt          | `run.events` after 0, twice                                              | one `result.stored`, one `attempt.dropped` `duplicate`, identical polls, seq 1..n without gaps                                                      | duplicate events               |
| T17 `lost_reply_returns_stored_outcome`            | 2     | `run.start` accepted, reply discarded                          | same command and params, again after `Runtime::open`; then other params  | identical result, one run listed, no new events; other params `conflict`                                                                            | lost reply                     |
| T18 `assignee_swap_keeps_decisions_and_failures`   | 2     | implementation failed `invalidReply`                           | `run.packet` for `claude`, then `run.assign` with that digest            | the frozen packet equals the preview, has the same current decisions, assumptions and guards, carries the failure observation, plus `task.assigned` | assignee swap                  |
| T19 `packet_keeps_shared_checker_cases`            | 2     | two resolvers, each with a case                                | `run.start` focused on the first                                         | both packets include both case IDs, and a reply omitting the other case fails `invalidReply`                                                        | shared-checker cases           |
| T20 `stand_in_reply_is_deterministic`              | 1     | packets of the three templates with observations               | `stand_in_reply` twice; a wrong schema                                   | identical replies with the derived fields; exit 2 for the wrong schema                                                                              | stand-in protocol              |
| T21 `verification_records_without_promotion`       | 2     | candidate failing one case                                     | verification runs                                                        | expected and observed per case, one observation bound to the base fingerprint, candidate records equal base records plus the appended assumption    | verification                   |
| T22 `preview_equals_dispatch`                      | 2     | `context.preview` digests                                      | `run.start` with them, and with one altered                              | stored packets have those bodies and digests; the altered digest gets `stale` and nothing is stored                                                 | frozen packets                 |
| T23 `host_status_counts_active_runs`               | 2     | runs running, paused, blocked with a sibling running, verified | `host.status`                                                            | `activeRuns` 2                                                                                                                                      | active runs                    |
| T24 `refusals_and_events_are_path_free`            | 2     | a spawn failure and a damaged project                          | collect refusals and all events                                          | none contains the root path                                                                                                                         | path-free evidence             |

## 12 Implementation split

- **Task 1, worker processes.** Files: `host/src/worker.rs` and new `host/src/worker/*.rs`, `host/src/main.rs` (add only the `stand-in` subcommand), `host/src/provider.rs` (add only `invoke_observed`; `invoke` keeps its signature and behavior). It delivers `ProcessLauncher { exe, hold_ms, deadline }` implementing `runtime::Launcher` (batch barrier, work directories, pid and times, kill on cancel, the provider adapter) and `stand_in_reply`, plus T1, T12, T15 and T20. It depends only on `runtime.rs` types, `context` and `provider`.
- **Task 2, run ledger.** Files: `host/src/runtime.rs` (append `mod` declarations and impls below the types; the existing types do not change) and new `host/src/runtime/*.rs`, `host/src/rpc.rs` (`run.*` dispatch, `host.status`, the Runtime in `Host`), `host/src/api.rs` (share the one `Store` with the runtime, pass `observations(project)` to `context.preview`, report `activeRuns`). It delivers tables, settle, commands, join, materialization, verification, approval and recovery, with a scripted launcher, plus T2–T11, T13, T14 and T16–T24. `Host::open` takes the launcher as an argument. `main.rs` passes `worker::ProcessLauncher` once both tasks are merged (the coordinator wires that line).
- `RunMethods` from `ui/runtime.ts` are part of `HostMethods` and of the bridge allow-list.

## 13 Decisions on the former open questions

1. The provider adapter reports the process ID of the run process at spawn (`provider::invoke_observed`), so attempts with `claude` and `codex` record a real `pid`.
2. A model can be chosen per assignment for `claude` and `codex`. It is validated by the provider adapter's pattern and reaches the CLI as one argument. `LaunchRequest.model` carries it.
3. After a refused join, or a verification that did not pass, a succeeded worker task can be retried or assigned to another provider.
4. Writes stay fixed in version 1. `writeOverlap` and `writeOutsideAllowed` remain defensive and are tested on the pure join function.
5. The `Host` owns one lock around the project API and the runtime, which share one `Store`. Launcher events take the same lock.
6. A worker whose output passes 4 MiB, or that exits 0 with more than one line, ends `noReply` and its process tree is killed.
7. The launcher removes the work directory before it sends `Ended`, so the ledger never sees an ended attempt whose directory still exists.
8. The stand-in with a hold of 0 does not wait for its input to close before it replies. With a hold above 0 it exits without a reply as soon as its input closes, which is how it notices that the host is gone.
9. The host process reads two environment variables at start and nothing else decides them: `LEMON_STAND_IN_HOLD_MS` (0 to 600000, default 0) is the hold of every stand-in, and `LEMON_EXTERNAL_PROVIDERS` is `on` (default) or `off`. With `off`, an attempt for `claude` or `codex` ends at once as `spawnFailed` with "External providers are turned off on this host.", no process is started and no work directory is made. Every test host runs with `off`, so no test can call a model by accident. Any other value of either variable stops the host at start.
