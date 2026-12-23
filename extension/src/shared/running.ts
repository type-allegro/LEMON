// The one rule that says a session runs (docs/extension.md section 6.3), shared by every count of
// running sessions: the RUNNING heading of the session window and of each computer, the status
// bar's `<n> running` and its tooltip, and the Revert tab's notice that a session still works in the
// folder; and by everything that says a file is being edited now: `EDITING NOW` and the spinner of
// the plan in the session window, `Editing <path>` in the lens, and the rings and the Run lines of
// the map. A session runs while its agent works or waits on the person within a turn; one that is
// idle (its turn is over, `Done` or not), paused, failed or ended does not.
import type { Session } from "./journal";

/** What a session of the RUNNING group is now, by the rule above. */
export type RunState = "running" | "idle" | "paused" | "failed" | "ended";

/**
 * The state of the rule. An end comes first (a failed process is `failed`, any other end
 * `ended`), then a request that waits on the person (the turn is still on), then a pause, then an
 * idle session; everything else runs. `pending` is the count of the session's waiting requests.
 */
export function runState(
  session: Pick<Session, "state" | "process" | "now">,
  pending = 0,
): RunState {
  const process = session.process?.state;
  if (process === "failed") return "failed";
  if (session.state === "ended" || process === "ended" || process === "interrupted") return "ended";
  const activity = session.now?.activity;
  if (pending > 0 || process === "waiting" || activity === "approval" || activity === "question")
    return "running";
  if (session.state === "paused" || process === "paused" || process === "pausing") return "paused";
  if (session.state === "idle" || process === "idle") return "idle";
  return "running";
}

/** Whether a session runs now (`runState` is `running`). */
export function isRunning(
  session: Pick<Session, "state" | "process" | "now">,
  pending = 0,
): boolean {
  return runState(session, pending) === "running";
}
