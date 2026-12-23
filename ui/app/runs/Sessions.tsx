import { useState, type ReactNode } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import type { AttemptView, RunSummary, RunView, TaskRole, TaskView } from "../../runtime";
import { useApp, useAppStore } from "../context";
import { useHostName } from "../hosts/name";
import { ReasonButton } from "../reason";
import {
  actionsFor,
  assigneeText,
  attemptWords,
  blockWords,
  formatDuration,
  formatTime,
  hostHasRuns,
  needHost,
  noRuns,
  proposalText,
  providerWords,
  roleWords,
  runWords,
  taskWords,
  tips,
  type Availability,
} from "./model";
import { StateWord, Unavailable } from "./Parts";
import { useRuns, useRunsStore } from "./hooks";

const waiting = "Another run command is waiting for an answer. Ask again or discard it first.";

/** What a screen reader calls a row of the Runs list: state, proposal, assignees, revision and time. */
export function rowName(
  run: Pick<RunSummary, "state" | "hold" | "stale" | "baseRevision" | "createdAt">,
  proposal: string,
  assignees: string | null,
): string {
  const state = runWords[run.state].word;
  const held = run.hold && run.state !== "paused" && run.state !== "pausing";
  return [
    state + (held ? ", held" : "") + (run.stale ? ", stale" : ""),
    proposal,
    (assignees ?? "Loading assignees").replace(/\.$/, ""),
    `Base revision ${run.baseRevision}`,
    formatTime(run.createdAt),
  ].join(". ");
}

/** A lost reply: the same command can be asked again, with the same ID, and never twice. */
export function PendingNotice() {
  const store = useRunsStore();
  const pending = useRuns((s) => s.pending);
  if (!pending) return null;
  if (pending.status === "sending")
    return (
      <p className="runs-note" role="status">
        Sending {pending.title}. Waiting for the host.
      </p>
    );
  if (pending.status !== "lost") return null;
  return (
    <div className="runs-callout runs-warn" role="alert">
      <p>
        <strong>{pending.title}</strong>: {pending.message} The host may have applied it. Ask again
        sends the same command, so it cannot apply twice.
      </p>
      <p className="runs-note mono clip" title={pending.id}>
        Command {pending.id}
      </p>
      <div className="runs-actions">
        <button type="button" className="button" onClick={() => void store.getState().askAgain()}>
          Ask again
        </button>
        <button
          type="button"
          className="button flat"
          title="Forgets the command ID and reads the run again. The host may or may not have applied it."
          onClick={() => void store.getState().discardPending()}
        >
          Discard
        </button>
      </div>
    </div>
  );
}

/** Right panel: the runs of the open project and, for the selected one, everything the host knows. */
export function Sessions() {
  const store = useRunsStore();
  const runsOk = useApp((s) => hostHasRuns(s));
  const ready = useApp((s) => s.connection.status === "ready");
  const hasProject = useApp((s) => !!s.project);
  const away = useApp((s) => s.away);
  const nodes = useApp((s) => s.project?.blueprint.nodes);
  const hostLabel = useHostName().label;
  const runs = useRuns((s) => s.runs);
  const listed = useRuns((s) => s.listed);
  const problem = useRuns((s) => s.problem);
  const damaged = useRuns((s) => s.damaged);
  const selected = useRuns((s) => s.selected);
  const views = useRuns((s) => s.views);
  const outcome = useRuns((s) => s.outcome);

  if (!ready) return <Unavailable why={needHost} />;
  if (!runsOk) return <Unavailable why={noRuns} />;
  if (!hasProject) return <Unavailable why="Open a project to see its runs." />;
  const view = selected ? views[selected] : undefined;
  const title = (id: string) => nodes?.find((n) => n.id === id)?.title;

  return (
    <div className="runs-sessions">
      {away && (
        <p className="runs-note" role="status">
          {away} Showing what was loaded. Nothing is sent while the host is away.
        </p>
      )}
      <PendingNotice />
      {outcome && (
        <p
          className={"runs-outcome runs-" + outcome.level}
          role={outcome.level === "error" ? "alert" : "status"}
        >
          {outcome.text}
        </p>
      )}
      {problem && (
        <p className="runs-outcome runs-error" role="alert">
          {problem}
        </p>
      )}
      {!!damaged.length && (
        <ul className="runs-damaged" aria-label="Runs that cannot be read">
          {damaged.map((bad) => (
            <li key={bad.run} className="runs-outcome runs-error" role="alert">
              Run{" "}
              <span className="mono" title={bad.run}>
                {bad.run}
              </span>{" "}
              cannot be read and nothing of it runs. {bad.message}
            </li>
          ))}
        </ul>
      )}
      {listed && !runs.length && !damaged.length && (
        <p className="empty-note">No runs yet. Dispatch one from a proposal.</p>
      )}
      {!!runs.length && (
        <ul className="runs-list" aria-label="Runs">
          {runs.map((run) => {
            const known = views[run.id];
            const assignees = known
              ? `Implementation: ${assigneeText(known.tasks.find((t) => t.role === "implementation")?.assignment)}. Regression: ${assigneeText(known.tasks.find((t) => t.role === "regression")?.assignment)}.`
              : null;
            const text = proposalText(run, title(run.proposal.node));
            return (
              <li key={run.id}>
                <button
                  type="button"
                  className="runs-row"
                  aria-current={run.id === selected ? "true" : undefined}
                  aria-label={rowName(run, text, assignees)}
                  title={`${text}. ${assignees ?? ""} Base revision ${run.baseRevision}. Created ${formatTime(run.createdAt)}. Host ${hostLabel}.`}
                  onClick={() => void store.getState().select(run.id)}
                >
                  <span className="runs-row-head">
                    <StateWord state={run.state} hold={run.hold} />
                    {run.stale && (
                      <span
                        className="runs-tag runs-tag-warn"
                        role="status"
                        aria-label="Stale run"
                        title="The project's meaning changed after dispatch."
                      >
                        Stale
                      </span>
                    )}
                  </span>
                  <span className="clip">{text}</span>
                  <span className="clip runs-dim">{assignees ?? "Loading assignees"}</span>
                  <span className="clip runs-dim">
                    Base revision {run.baseRevision} · {formatTime(run.createdAt)} · {hostLabel}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {selected && !view && !problem && <p className="runs-note">Loading the run.</p>}
      {view && <RunDetail view={view} nodeTitle={title(view.run.proposal.node)} />}
    </div>
  );
}

function Act({
  a,
  onClick,
  children,
  primary,
}: {
  a: Availability;
  onClick: () => void;
  children: ReactNode;
  primary?: boolean;
}) {
  return (
    <ReasonButton
      type="button"
      className={"button " + (primary ? "primary" : "flat")}
      title={a.tip}
      reason={a.enabled ? null : a.tip}
      onClick={onClick}
    >
      {children}
    </ReasonButton>
  );
}

function RunDetail({ view, nodeTitle }: { view: RunView; nodeTitle?: string }) {
  const store = useRunsStore();
  const away = useApp((s) => s.away);
  const hostLabel = useHostName().label;
  const pending = useRuns((s) => s.pending);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const { run } = view;
  const base = actionsFor(view, away);
  const hold = (a: Availability): Availability =>
    pending && a.enabled ? { enabled: false, tip: waiting } : a;
  const act = (task: TaskRole) => ({
    cancel: hold(base.tasks[task].cancel),
    retry: hold(base.tasks[task].retry),
    assign: hold(base.tasks[task].assign),
  });
  const state = store.getState();

  async function reject() {
    const answer = await state.reject(run.id, reason.trim());
    if (answer.ok) {
      setRejecting(false);
      setReason("");
    }
  }

  return (
    <article className="runs-detail" aria-label="Selected run">
      <header className="runs-detail-head">
        <StateWord state={run.state} hold={run.hold} />
        <span className="mono clip runs-dim" title={run.id}>
          {run.id}
        </span>
      </header>
      <p className="runs-note">{proposalText(run, nodeTitle)}</p>
      {run.stale && !["approved", "rejected", "cancelled", "superseded"].includes(run.state) && (
        <div className="runs-callout runs-warn" role="note">
          <p>
            <strong>Stale.</strong> The project&apos;s meaning changed after this run was
            dispatched. Approving is blocked. Recheck builds a new run from the project as it is
            now.
          </p>
        </div>
      )}
      <div className="runs-actions" role="group" aria-label="Run actions">
        <Act a={hold(base.pause)} onClick={() => void state.pause(run.id)}>
          Pause
        </Act>
        <Act a={hold(base.resume)} onClick={() => void state.resume(run.id)}>
          Resume
        </Act>
        <Act a={hold(base.cancel)} onClick={() => void state.cancel(run.id)}>
          Cancel
        </Act>
        <Act
          a={hold(base.recheck)}
          onClick={() => state.openDialog({ mode: "recheck", run: run.id })}
        >
          Recheck
        </Act>
        <Act
          a={rejecting ? { enabled: false, tip: "Enter the reason below." } : hold(base.reject)}
          onClick={() => setRejecting(true)}
        >
          Reject…
        </Act>
        <Act a={hold(base.approve)} primary onClick={() => void state.approve(run.id)}>
          Approve
        </Act>
      </div>
      <p className="runs-note">Pause: {tips.pause}</p>
      {rejecting && (
        <form
          className="runs-form"
          onSubmit={(e) => {
            e.preventDefault();
            void reject();
          }}
        >
          <label>
            Reason for rejecting
            <textarea
              value={reason}
              maxLength={500}
              rows={2}
              autoFocus
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="runs-actions">
            <ReasonButton
              type="submit"
              className="button"
              title={tips.reject}
              reason={reason.trim() ? null : "A reason is required."}
            >
              Reject
            </ReasonButton>
            <button type="button" className="button flat" onClick={() => setRejecting(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <dl className="values runs-values">
        <dt>Host</dt>
        <dd className="clip" title={hostLabel}>
          {hostLabel}
        </dd>
        <dt>Base revision</dt>
        <dd>{run.baseRevision}</dd>
        <dt>Created</dt>
        <dd>{formatTime(run.createdAt)}</dd>
        <dt>Updated</dt>
        <dd>{formatTime(run.updatedAt)}</dd>
        {run.rechecks && (
          <>
            <dt>Recheck of</dt>
            <dd className="mono clip" title={run.rechecks}>
              {run.rechecks}
            </dd>
          </>
        )}
        {run.supersededBy && (
          <>
            <dt>Superseded by</dt>
            <dd className="mono clip" title={run.supersededBy}>
              {run.supersededBy}
            </dd>
          </>
        )}
        {view.cancel && (
          <>
            <dt>Cancel requested</dt>
            <dd>{formatTime(view.cancel.requestedAt)}</dd>
            <dt>Cancel confirmed</dt>
            <dd>
              {view.cancel.confirmedAt !== null
                ? formatTime(view.cancel.confirmedAt)
                : run.state === "cancelling"
                  ? "Not yet. A process is still stopping."
                  : "Never. The host stopped before the process ended."}
            </dd>
          </>
        )}
        {view.approval && (
          <>
            <dt>Approval</dt>
            <dd>
              {view.approval.appliedAt !== null
                ? `Applied ${formatTime(view.approval.appliedAt)} as revision ${view.approval.revision}`
                : `Requested ${formatTime(view.approval.requestedAt)}, not applied yet`}
            </dd>
          </>
        )}
        {view.rejection && (
          <>
            <dt>Rejected</dt>
            <dd className="clip" title={view.rejection.reason}>
              {view.rejection.reason}
            </dd>
          </>
        )}
      </dl>

      {view.block && (
        <section className="runs-section" aria-label="Block reason">
          <h3 className="runs-heading">Blocked</h3>
          <p>{blockWords[view.block.kind]}</p>
          <ul className="runs-plain">
            {view.block.problems.map((p, i) => (
              <li key={i}>
                <span className="mono">{p.kind}</span>: {p.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="runs-section" aria-label="Tasks">
        <h3 className="runs-heading">Tasks</h3>
        <ul className="runs-plain">
          {view.tasks.map((task) => (
            <Task key={task.role} task={task} view={view} actions={act(task.role)} />
          ))}
        </ul>
      </section>

      <section className="runs-section" aria-label="Attempts">
        <h3 className="runs-heading">Attempts</h3>
        {view.attempts.length ? (
          <ul className="runs-plain">
            {view.attempts.map((attempt) => (
              <Attempt key={attempt.id} attempt={attempt} run={run.id} />
            ))}
          </ul>
        ) : (
          <p className="runs-note">The host reported no attempts.</p>
        )}
      </section>

      {view.join && (
        <section className="runs-section" aria-label="Join">
          <h3 className="runs-heading">Join: {view.join.accepted ? "accepted" : "refused"}</h3>
          <p className="runs-note">At {formatTime(view.join.at)}.</p>
          {!view.join.accepted && (
            <>
              <ul className="runs-plain" aria-label="Join problems">
                {view.join.problems.map((p, i) => (
                  <li key={i}>
                    <span className="mono">{p.kind}</span>: {p.message}
                  </li>
                ))}
              </ul>
              <ul className="runs-plain" aria-label="Both sides">
                {(view.block?.sides ?? []).map((side) => (
                  <li key={side.role} className="runs-side">
                    <strong>{roleWords[side.role]}</strong> · {taskWords[side.state]}
                    {side.provider ? ` · ${providerWords[side.provider]}` : ""}
                    {side.result && (
                      <span className="mono clip" title={side.result.reply.value}>
                        {" "}
                        value {side.result.reply.value}
                      </span>
                    )}
                    {side.failure && (
                      <span>
                        {" "}
                        · {side.failure.kind}: {side.failure.message}
                      </span>
                    )}
                  </li>
                ))}
                {!view.block?.sides?.length && (
                  <>
                    <li>Implementation result: {view.join.implementation}</li>
                    <li>Regression result: {view.join.regression}</li>
                  </>
                )}
              </ul>
            </>
          )}
        </section>
      )}

      {view.verification && (
        <section className="runs-section" aria-label="Verification">
          <h3 className="runs-heading">
            Verification: {view.verification.passed ? "passed" : "did not pass"}
          </h3>
          <ul className="runs-plain">
            {view.verification.checks.map((check) => (
              <li key={check.id} className="runs-check">
                <span className={check.passed ? "ok" : "bad"}>
                  {check.passed ? (
                    <CircleCheck size={13} aria-hidden />
                  ) : (
                    <CircleX size={13} aria-hidden />
                  )}{" "}
                  {check.passed ? "Passed" : "Failed"}
                </span>{" "}
                <span className="clip" title={check.title}>
                  {check.title}
                </span>
                <span className="mono runs-dim clip" title={check.expected}>
                  Expected {check.expected}
                </span>
                <span className="mono runs-dim clip" title={check.observed}>
                  Observed {check.observed}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

function Task({
  task,
  view,
  actions,
}: {
  task: TaskView;
  view: RunView;
  actions: { cancel: Availability; retry: Availability; assign: Availability };
}) {
  const store = useRunsStore();
  const worker = task.role !== "verification";
  const run = view.run.id;
  return (
    <li
      className="runs-task"
      aria-label={[
        roleWords[task.role],
        assigneeText(task.assignment),
        taskWords[task.state].toLowerCase(),
      ].join(", ")}
    >
      <div className="runs-task-head">
        <strong>{roleWords[task.role]}</strong>
        <span>{taskWords[task.state]}</span>
        <span className="clip runs-dim" title={assigneeText(task.assignment)}>
          {assigneeText(task.assignment)}
        </span>
      </div>
      <div className="runs-actions" role="group" aria-label={`${roleWords[task.role]} actions`}>
        <Act
          a={actions.retry}
          onClick={() =>
            worker
              ? store.getState().openDialog({
                  mode: "retry",
                  run,
                  task: task.role as "implementation" | "regression",
                })
              : void store.getState().retryVerification(run)
          }
        >
          Retry
        </Act>
        {worker && (
          <Act
            a={actions.assign}
            onClick={() =>
              store.getState().openDialog({
                mode: "assign",
                run,
                task: task.role as "implementation" | "regression",
              })
            }
          >
            Assign…
          </Act>
        )}
        <Act a={actions.cancel} onClick={() => void store.getState().cancel(run, task.role)}>
          Cancel task
        </Act>
      </div>
    </li>
  );
}

function Attempt({ attempt, run }: { attempt: AttemptView; run: string }) {
  const store = useRunsStore();
  const app = useAppStore();
  const chosen = useRuns((s) => s.attempt?.id === attempt.id);
  const who = attempt.provider ? providerWords[attempt.provider] : "Host";
  const duration = formatDuration(attempt.startedAt, attempt.endedAt);
  const frozen = attempt.role !== "verification" && !!attempt.packetSha256;
  return (
    <li
      className="runs-attempt"
      aria-label={[
        `${roleWords[attempt.role]} attempt ${attempt.number}`,
        attempt.model ? `${who} (${attempt.model})` : who,
        attemptWords[attempt.state].toLowerCase(),
      ].join(", ")}
    >
      <div className="runs-task-head">
        <strong>
          {roleWords[attempt.role]} #{attempt.number}
        </strong>
        <span>{attemptWords[attempt.state]}</span>
        <span className="clip runs-dim" title={attempt.model ? `${who} (${attempt.model})` : who}>
          {attempt.model ? `${who} (${attempt.model})` : who}
        </span>
      </div>
      <dl className="values runs-values">
        <dt>Process ID</dt>
        <dd>{attempt.pid ?? "none"}</dd>
        <dt>Started</dt>
        <dd>{attempt.startedAt === null ? "not started" : formatTime(attempt.startedAt)}</dd>
        <dt>Ended</dt>
        <dd>{attempt.endedAt === null ? "not ended" : formatTime(attempt.endedAt)}</dd>
        <dt>Duration</dt>
        <dd>{duration ?? "none"}</dd>
        {attempt.failure && (
          <>
            <dt>Failure</dt>
            <dd className="clip" title={attempt.failure.message}>
              {attempt.failure.kind}: {attempt.failure.message}
            </dd>
          </>
        )}
      </dl>
      <div className="runs-actions">
        <ReasonButton
          type="button"
          className="button flat"
          aria-pressed={chosen}
          title="Shows the packet this attempt received in the Memory panel."
          reason={frozen ? null : "A verification attempt has no packet."}
          onClick={() => {
            store
              .getState()
              .selectAttempt(
                chosen ? null : { run, id: attempt.id, task: attempt.role, number: attempt.number },
              );
            if (!chosen) app.getState().showPanel("bottom", "memory");
          }}
        >
          {chosen ? "Hide packet" : "Show packet"}
        </ReasonButton>
      </div>
    </li>
  );
}
