/**
 * Pure rules of the runs area: words, which action is valid now, and how a refused command is
 * described. Everything follows docs/runtime.md (state machines in section 4, methods in section 5).
 * Nothing here talks to the host or reads the store.
 */
import type { Packet, Provider } from "../../contract";
import type { HelloExtras } from "../../remote";
import type {
  Assignment,
  AttemptState,
  BlockKind,
  RunState,
  RunSummary,
  RunView,
  TaskRole,
  TaskState,
} from "../../runtime";
import type { App } from "../store";

export const noRuns = "This host has no runs.";
export const needProject = "Open a project first.";
export const needPreview = "Preview a proposal first.";
export const needHost = "Connect to the host first.";
/** The methods that the whole area needs (docs/remote.md section 5). */
export const requiredMethods = ["run.list", "run.show", "run.events"] as const;

/** Sorted names the connected host listed in `hello`, or null when it listed none. */
export function methodsOf(app: Pick<App, "connection">): readonly string[] | null {
  const c = app.connection;
  if (c.status !== "ready") return null;
  const methods = (c.info as { methods?: HelloExtras["methods"] }).methods;
  // A host always lists `hello` at least, so an empty list means "not reported".
  return Array.isArray(methods) && methods.length ? methods : null;
}

/** False only when the host reported its methods and one of the three run reads is missing. */
export function hostHasRuns(app: Pick<App, "connection">): boolean {
  const methods = methodsOf(app);
  return !methods || requiredMethods.every((m) => methods.includes(m));
}

/** Why nothing may be asked of the host now, or null. A sentence for a tooltip. */
export function unavailable(
  app: Pick<App, "connection" | "away" | "project">,
  needs: { project?: boolean } = {},
): string | null {
  if (app.connection.status !== "ready") return needHost;
  if (!hostHasRuns(app)) return noRuns;
  if (app.away) return app.away;
  if (needs.project && !app.project) return needProject;
  return null;
}

const finals: ReadonlySet<RunState> = new Set(["approved", "rejected", "cancelled", "superseded"]);
export const isFinal = (state: RunState) => finals.has(state);

export const runWords: Record<RunState, { word: string; hint: string }> = {
  running: { word: "Running", hint: "Tasks are running or queued." },
  pausing: { word: "Pausing", hint: "Held. A running task is finishing; nothing new starts." },
  paused: { word: "Paused", hint: "Held. No task is running." },
  blocked: { word: "Blocked", hint: "A task failed or the join was refused. Nothing was applied." },
  interrupted: {
    word: "Interrupted",
    hint: "The host restarted while this run was active. Nothing restarts until you resume or retry.",
  },
  verified: { word: "Verified", hint: "Verification finished. Nothing is applied until approval." },
  applying: { word: "Applying", hint: "The host is writing the approved change." },
  approved: { word: "Approved", hint: "The change was applied to the project." },
  rejected: { word: "Rejected", hint: "Ended by the user. Nothing was applied." },
  cancelling: {
    word: "Cancelling",
    hint: "Cancel was requested. A process is still stopping, so it is not confirmed yet.",
  },
  cancelled: { word: "Cancelled", hint: "Ended by cancel. Nothing was applied." },
  superseded: { word: "Superseded", hint: "Replaced by a recheck. Nothing was applied." },
};

export const taskWords: Record<TaskState, string> = {
  pending: "Waiting",
  ready: "Ready",
  running: "Running",
  stopping: "Stopping (cancel requested)",
  succeeded: "Succeeded",
  failed: "Failed",
  lost: "Lost",
  cancelled: "Cancelled",
};
export const attemptWords: Record<AttemptState, string> = {
  queued: "Queued",
  running: "Running",
  stopping: "Stopping (cancel requested)",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  lost: "Lost",
};
export const roleWords: Record<TaskRole, string> = {
  implementation: "Implementation",
  regression: "Regression",
  verification: "Verification",
};
export const providerWords: Record<Provider, string> = {
  local: "Local stand-in",
  claude: "Claude Code",
  codex: "Codex",
};
export const blockWords: Record<BlockKind, string> = {
  taskFailed: "A task failed.",
  partialFailure: "One worker failed while the other did not.",
  missingCounterpart: "One worker succeeded and the other was lost or cancelled.",
  baseMismatch: "A result was built on a different base than the run.",
  writeOverlap: "Both results write the same file.",
  writeOutsideAllowed: "A result writes outside what its role may write.",
  valueContradiction: "The two results disagree on the value.",
};

export function assigneeText(a: Assignment | null | undefined): string {
  if (!a) return "Host";
  return a.model ? `${providerWords[a.provider]} (${a.model})` : providerWords[a.provider];
}

export function proposalText(run: Pick<RunSummary, "proposal">, nodeTitle?: string): string {
  const { field, value } = run.proposal;
  return `${field} to ${value}` + (nodeTitle ? ` · ${nodeTitle}` : "");
}

const two = (n: number) => String(n).padStart(2, "0");
/** Local date and time to the second. */
export function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${formatClock(ms)}`;
}
export function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
export function formatDuration(from: number | null, to: number | null): string | null {
  if (from === null || to === null || to < from) return null;
  const ms = to - from;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${two(Math.floor((ms % 60_000) / 1000))} s`;
}

export interface Availability {
  enabled: boolean;
  /** The tooltip: why it is disabled, or what it really does when enabled. */
  tip: string;
}
export interface TaskActions {
  cancel: Availability;
  retry: Availability;
  assign: Availability;
}
export interface RunActions {
  pause: Availability;
  resume: Availability;
  cancel: Availability;
  approve: Availability;
  reject: Availability;
  recheck: Availability;
  tasks: Record<TaskRole, TaskActions>;
}

export const tips = {
  pause: "Holds the next task. A running task finishes.",
  resume: "Clears the hold and lets queued tasks start.",
  cancel:
    "Asks the host to stop the run. It is cancelled only after every running process has stopped.",
  approve: "Applies the verified value to the project as one confirmed decision.",
  reject: "Ends the run without changing the project. A reason is required.",
  recheck: "Builds a new run from the project as it is now and supersedes this one.",
  retry: "Queues a new attempt for this task. You see the packet first.",
  assign: "Gives this task to another assignee. You see the packet first.",
  cancelTask: "Stops this task only. It is cancelled after its process has stopped.",
} as const;

const yes = (tip: string): Availability => ({ enabled: true, tip });
const no = (tip: string): Availability => ({ enabled: false, tip });
const pick = (ok: boolean, tip: string, why: string) => (ok ? yes(tip) : no(why));

/**
 * The actions that are valid now, from the run, task and attempt tables of docs/runtime.md.
 * `away` is the store's sentence while the host cannot be reached. It disables everything.
 */
export function actionsFor(view: RunView, away: string | null = null): RunActions {
  const { run } = view;
  const state = run.state;
  const word = runWords[state].word.toLowerCase();
  const final = isFinal(state);
  const closed = final || state === "applying";
  const stopping = view.attempts.some((a) => a.state === "running" || a.state === "stopping");
  const idle = !stopping;
  const settled =
    state === "paused" || state === "blocked" || state === "interrupted" || state === "verified";
  const whenSettled = `A run that is ${word} cannot do this. It needs a paused, blocked, interrupted or verified run.`;
  const notFinal = final
    ? `The run is ${word}.`
    : state === "applying"
      ? "The host is applying the run."
      : null;
  const refused = (a: Availability): Availability => (away && a.enabled ? no(away) : a);

  const joinRefused = !!view.join && !view.join.accepted;
  const reworkable = (role: TaskRole) => {
    const task = view.tasks.find((t) => t.role === role);
    return (
      task?.state === "succeeded" &&
      ((state === "blocked" && joinRefused) || (state === "verified" && run.passed === false))
    );
  };

  const taskActions = (role: TaskRole): TaskActions => {
    const task = view.tasks.find((t) => t.role === role);
    const text = task ? taskWords[task.state].toLowerCase() : "unknown";
    const worker = role !== "verification";
    const cancelOk =
      !!task &&
      ["ready", "pending", "running"].includes(task.state) &&
      !closed &&
      state !== "cancelling";
    const stopped = !!task && ["failed", "lost", "cancelled"].includes(task.state);
    const retryRun = state === "blocked" || state === "interrupted" || state === "verified";
    let retry: Availability;
    if (!task) retry = no("This run has no such task.");
    else if (!retryRun) retry = no(`A run that is ${word} cannot retry a task.`);
    else if (stopped && !worker && !view.join?.accepted)
      retry = no("Verification can be retried only after an accepted join.");
    else if (stopped || (worker && reworkable(role))) retry = yes(tips.retry);
    else
      retry = no(
        `The ${role} task is ${text}. Only a failed, lost or cancelled task can be retried.`,
      );
    let assign: Availability;
    if (!worker) assign = no("Only a worker task can be assigned.");
    else if (!task) assign = no("This run has no such task.");
    else if (closed || state === "cancelling")
      assign = no(notFinal ?? "The run is being cancelled.");
    else if (["ready", "failed", "lost", "cancelled"].includes(task.state) || reworkable(role))
      assign = yes(tips.assign);
    else
      assign = no(
        `The ${role} task is ${text}. A task can be assigned before it starts or after it stopped.`,
      );
    return {
      cancel: refused(
        cancelOk
          ? yes(tips.cancelTask)
          : no(
              notFinal ??
                (state === "cancelling"
                  ? "Cancel was already requested."
                  : `The ${role} task is ${text}. Only a waiting, ready or running task can be cancelled.`),
            ),
      ),
      retry: refused(retry),
      assign: refused(assign),
    };
  };

  const pause = pick(
    !run.hold && (state === "running" || state === "blocked"),
    tips.pause,
    run.hold
      ? "The run is already held."
      : `A run that is ${word} cannot be paused. Only a running or blocked run can.`,
  );
  const resume = pick(
    (run.hold || state === "interrupted") && !closed && state !== "cancelling",
    tips.resume,
    closed || state === "cancelling"
      ? (notFinal ?? "Cancel was requested.")
      : "The run is not held or interrupted.",
  );
  const cancel = pick(
    !closed && state !== "cancelling",
    tips.cancel,
    notFinal ?? "Cancel was already requested. It is confirmed when the processes have stopped.",
  );
  const approve = !run.passed
    ? no(
        state === "verified"
          ? "Verification did not pass."
          : `Only a verified run can be approved. This run is ${word}.`,
      )
    : state !== "verified"
      ? no(`Only a verified run can be approved. This run is ${word}.`)
      : run.stale
        ? no("The project's meaning changed after dispatch. Recheck first.")
        : yes(tips.approve);
  const reject = !settled
    ? no(whenSettled)
    : !idle
      ? no("A process is still running or stopping.")
      : yes(tips.reject);
  const recheck = !settled
    ? no(whenSettled)
    : !idle
      ? no("A process is still running or stopping.")
      : !run.stale
        ? no("The project's meaning has not changed since dispatch.")
        : yes(tips.recheck);

  return {
    pause: refused(pause),
    resume: refused(resume),
    cancel: refused(cancel),
    approve: refused(approve),
    reject: refused(reject),
    recheck: refused(recheck),
    tasks: {
      implementation: taskActions("implementation"),
      regression: taskActions("regression"),
      verification: taskActions("verification"),
    },
  };
}

/** What differs between two reads of one run, as sentences. Used after a `stale` answer. */
export function describeChange(before: RunView | null, after: RunView): string {
  if (!before) return `The run is ${runWords[after.run.state].word.toLowerCase()}.`;
  const out: string[] = [];
  const a = before.run;
  const b = after.run;
  if (a.state !== b.state)
    out.push(
      `It was ${runWords[a.state].word.toLowerCase()} and is now ${runWords[b.state].word.toLowerCase()}.`,
    );
  if (a.hold !== b.hold) out.push(b.hold ? "It is now held." : "The hold was cleared.");
  if (a.stale !== b.stale)
    out.push(b.stale ? "The project's meaning changed after dispatch." : "It is no longer stale.");
  if (a.passed !== b.passed)
    out.push(
      b.passed
        ? "Verification passed."
        : b.passed === false
          ? "Verification did not pass."
          : "Verification was cleared.",
    );
  for (const task of after.tasks) {
    const was = before.tasks.find((t) => t.role === task.role);
    if (was && was.state !== task.state)
      out.push(
        `The ${task.role} task was ${taskWords[was.state].toLowerCase()} and is now ${taskWords[task.state].toLowerCase()}.`,
      );
    else if (was && was.attempts !== task.attempts)
      out.push(`The ${task.role} task now has ${task.attempts} attempts.`);
  }
  return out.length ? out.join(" ") : "Nothing else about the run changed.";
}

export const modelPattern = /^[A-Za-z0-9._-]{1,64}$/;
/** The model text for an assignee: an error sentence, or the value to send (null for none). */
export function modelOf(
  provider: Provider,
  text: string,
): { ok: true; model: string | null } | { ok: false; why: string } {
  const model = text.trim();
  if (provider === "local")
    return model
      ? { ok: false, why: "The local stand-in takes no model." }
      : { ok: true, model: null };
  if (!model) return { ok: true, model: null };
  return modelPattern.test(model)
    ? { ok: true, model }
    : { ok: false, why: "A model may use letters, digits, dot, underscore and hyphen, up to 64." };
}

export type RecordClass = "required" | "optional";

/**
 * The host withholds one kind of record only: the optional description of a node, whose ID in a
 * packet is `note:<node id>` (host/src/context.rs). A node ID cannot contain a colon
 * (domain::valid_id), so the prefix is enough. Every other ID is sent always.
 */
const noteId = /^note:[A-Za-z0-9_-]{1,80}$/;

/** Whether a record may be left out, from its ID alone. The packet body is never read for it. */
export function recordClass(id: string): RecordClass {
  return noteId.test(id) ? "optional" : "required";
}

export interface NoteItem {
  id: string;
  /** The host always sends it, so it cannot be left out. */
  required: boolean;
  /** The host's reason when it is left out, else null. */
  reason: string | null;
}

/** The records a user may want to leave out, over one or more packets. Left-out ones carry the host's reason. */
export function noteItems(packets: readonly Packet[], withRequired: boolean): NoteItem[] {
  const items = new Map<string, NoteItem>();
  for (const packet of packets) {
    for (const id of packet.included) {
      const required = recordClass(id) === "required";
      if (required && !withRequired) continue;
      if (!items.has(id)) items.set(id, { id, required, reason: null });
    }
    for (const [id, reason] of Object.entries(packet.excluded))
      items.set(id, { id, required: recordClass(id) === "required", reason });
  }
  return [...items.values()];
}

/** What a chosen ID says when no packet mentions it. */
export const chosenReason = "Left out by your choice.";

/**
 * The boxes of a list of records that may be left out, with the user's own choices added. A chosen
 * ID is always a checked box, also when no packet is shown, so the choice can be undone.
 */
export function withChosen(items: readonly NoteItem[], chosen: readonly string[]): NoteItem[] {
  const out = items.map((item) =>
    chosen.includes(item.id) ? { ...item, reason: item.reason ?? chosenReason } : item,
  );
  for (const id of chosen)
    if (!out.some((item) => item.id === id))
      out.push({ id, required: false, reason: chosenReason });
  return out;
}

/**
 * The chosen IDs that the host will refuse for this project: not the description of a node that
 * has one. The same rule as host/src/context.rs.
 */
export function refusedChoices(
  chosen: readonly string[],
  nodes: readonly { id: string; detail?: string }[] | undefined,
): string[] {
  return chosen.filter((id) => {
    if (recordClass(id) === "required") return true;
    const node = nodes?.find((n) => n.id === id.slice("note:".length));
    return !node || !node.detail;
  });
}
