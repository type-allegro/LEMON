/**
 * The runs area's own state: one zustand vanilla store per AppStore. It reaches the host only
 * through `app.getState().env.host`, changes the project only through the app store's actions
 * (`reload` after an approval), and keeps every run command's ID until the host has answered.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import { freshId, type Provider } from "../../contract";
import type {
  CallOptions,
  ClientErrorData,
  ClientErrorKind,
  Destination,
  HostRef,
} from "../../remote";
import type {
  ApproveResult,
  RunProblem,
  RunState,
  RunSummary,
  RunView,
  TaskRole,
} from "../../runtime";
import { asHostError } from "../host";
import type { AppStore } from "../store";
import { emptyLog, gapLimit, reduceEvents, type EventLog } from "./events";
import { describeChange, isFinal, runWords, unavailable } from "./model";

/** Timings in milliseconds. A test may change them. */
export const tuning = {
  list: 5000,
  events: 2000,
  /** Polling is this many times slower while the window is hidden. */
  hiddenFactor: 5,
  /** After this long without an answer a command counts as lost. The main process gives up at 35 s. */
  command: 40_000,
};
export const defaultBudget = 65536;
const listLimit = 50;
/** Run views fetched per list refresh, so that a long list never floods the host. */
const viewsPerPass = 10;

export interface Choice {
  provider: Provider;
  /** Raw text of the model field. Empty means none. */
  model: string;
}
export type WorkerRole = Exclude<TaskRole, "verification">;
export type CommandMethod =
  | "run.start"
  | "run.pause"
  | "run.resume"
  | "run.cancel"
  | "run.retry"
  | "run.assign"
  | "run.approve"
  | "run.reject"
  | "run.recheck";

/** A run command that was sent and has no final answer. Its ID is kept until the host answers. */
export interface Pending {
  id: string;
  method: CommandMethod;
  /** The params without `command`, kept verbatim for "Ask again". */
  params: Record<string, unknown>;
  options?: CallOptions;
  title: string;
  run: string | null;
  status: "sending" | "lost" | "unconfirmed";
  message: string | null;
  /** With `unconfirmed`: where the run would go, and where the last one went. */
  target?: { destination: Destination; previous: Destination | null };
}
export type DispatchRequest =
  | { mode: "start" }
  | { mode: "assign" | "retry"; run: string; task: WorkerRole }
  | { mode: "recheck"; run: string };
export interface Outcome {
  level: "info" | "warn" | "error";
  text: string;
  /** Set when the text says what state a run is in. The text follows the run, so it stays true. */
  about?: { run: string; title: string; state: RunState };
}

/** The sentence after the host accepted a command. It names the state the run is in now. */
export const acceptedText = (title: string, state: RunState) =>
  `${title} accepted. The run is ${runWords[state].word.toLowerCase()}.`;

/** The notice for a reply that did not arrive. It is dropped once that command is settled. */
export const lostNotice = (title: string) =>
  `The reply to ${title} did not arrive. Open Sessions to ask again.`;
export interface AttemptRef {
  run: string;
  id: string;
  task: TaskRole;
  number: number;
}
/** What the Activity panel marks as missed: events above `mark`, up to `upTo` (what existed on opening). */
export interface Session {
  mark: number;
  upTo: number | null;
}

export type Answer<T = unknown> =
  | { ok: true; result: T }
  | {
      ok: false;
      /** `lost`: no reply (away or timeout). `blocked`: nothing was sent. */
      why: "lost" | "unconfirmed" | "stale" | "refused" | "blocked";
      message: string;
      kind?: ClientErrorKind;
      data?: ClientErrorData;
    };

export interface RunsState {
  project: string | null;
  host: string;
  runs: RunSummary[];
  /** True once `run.list` answered for this project. */
  listed: boolean;
  /** The host's message when the last read failed, or null. */
  problem: string | null;
  /** Runs of the project that the host cannot read, with its sentence for each. */
  damaged: RunProblem[];
  views: Record<string, RunView>;
  selected: string | null;
  attempt: AttemptRef | null;
  logs: Record<string, EventLog>;
  sessions: Record<string, Session>;
  /** Highest `seq` the user has seen, when `hosts.seen` is not available. Key: host name and run. */
  seen: Record<string, number>;
  pending: Pending | null;
  dialog: DispatchRequest | null;
  outcome: Outcome | null;
  assignees: Record<WorkerRole, Choice>;
  budget: number;
  excluded: string[];
}

export interface RunsActions {
  refreshList(): Promise<void>;
  /** Reads one run again. Resolves with it, or null when the host did not give it. */
  show(run: string): Promise<RunView | null>;
  select(run: string | null): Promise<void>;
  selectAttempt(ref: AttemptRef | null): void;
  /** Fetches and applies the events after the last applied one. Resolves with how many were applied. */
  fetchEvents(run: string): Promise<number>;
  /** One tick of the selected run's polling. */
  pollSelected(): Promise<void>;
  pause(run: string): Promise<Answer>;
  resume(run: string): Promise<Answer>;
  cancel(run: string, task?: TaskRole): Promise<Answer>;
  approve(run: string): Promise<Answer>;
  reject(run: string, reason: string): Promise<Answer>;
  retryVerification(run: string): Promise<Answer>;
  /** Sends a dispatching command with a fresh ID. The Start dialog and the task actions use it. */
  dispatch(
    method: CommandMethod,
    params: Record<string, unknown>,
    meta: { title: string; run: string | null },
  ): Promise<Answer>;
  /** Sends the pending command again with the same ID. */
  askAgain(): Promise<Answer>;
  /** After `unconfirmed`: sends the pending command again with `options.confirm`. */
  confirmPending(): Promise<Answer>;
  /** After `unconfirmed`: nothing was sent, so only forgets it. */
  cancelPending(): void;
  /** Drops a lost command's ID and reads the run again. */
  discardPending(): Promise<void>;
  openDialog(request: DispatchRequest): void;
  closeDialog(): void;
  setChoice(role: WorkerRole, choice: Choice): void;
  setBudget(budget: number): void;
  setExcluded(ids: string[]): void;
  /** The Activity panel was opened for a run: remembers what the user has seen so far. */
  openActivity(run: string): Promise<void>;
  /** The Activity panel rendered events up to `seq`. */
  reportSeen(run: string, seq: number): Promise<void>;
  clearOutcome(): void;
}
export type Runs = RunsState & RunsActions;
export type RunsStore = StoreApi<Runs>;

const stores = new WeakMap<AppStore, RunsStore>();
/** The runs store of one app store. Created on first use. */
export function runsFor(app: AppStore): RunsStore {
  let store = stores.get(app);
  if (!store) {
    store = createRuns(app);
    stores.set(app, store);
    followApp(app, store);
  }
  return store;
}

export function hostName(app: AppStore): string {
  const c = app.getState().connection;
  return c.status === "ready" ? c.info.host : "";
}

function mergeSummary(list: RunSummary[], summary: RunSummary): RunSummary[] {
  return list.some((r) => r.id === summary.id)
    ? list.map((r) => (r.id === summary.id ? summary : r))
    : [summary, ...list];
}

function createRuns(app: AppStore): RunsStore {
  const flights = new Map<string, Promise<number>>();
  let listing: Promise<void> | null = null;
  let refCache: { host: string; ref: HostRef | null } | null = null;
  /** Whether the app answers `hosts.*`: null until it was asked. */
  let clientSide: boolean | null = null;

  const store = createStore<Runs>()((set, get) => {
    const host = () => app.getState().env.host;
    const projectId = () => app.getState().project?.blueprint.id ?? null;
    /** The open project's ID when the host may be asked now, else null. */
    const readable = () => (unavailable(app.getState(), { project: true }) ? null : projectId());
    const fresh = (): RunsState => ({
      project: projectId(),
      host: hostName(app),
      runs: [],
      listed: false,
      problem: null,
      damaged: [],
      views: {},
      selected: null,
      attempt: null,
      logs: {},
      sessions: {},
      seen: {},
      pending: null,
      dialog: null,
      outcome: null,
      assignees: {
        implementation: { provider: "local", model: "" },
        regression: { provider: "local", model: "" },
      },
      budget: defaultBudget,
      excluded: [],
    });

    function readFailed(reason: unknown) {
      const error = asHostError(reason);
      // While the host is away its sentence is shown by the panels, not a second message.
      set({ problem: error.kind === "away" ? null : error.message });
    }

    async function show(run: string): Promise<RunView | null> {
      const project = readable();
      if (!project) return null;
      try {
        const view = await host().call("run.show", { project, run });
        if (get().project !== project) return null;
        set((s) => ({
          views: { ...s.views, [run]: view },
          runs: s.runs.some((r) => r.id === run) ? mergeSummary(s.runs, view.run) : s.runs,
          problem: null,
        }));
        return view;
      } catch (reason) {
        const error = asHostError(reason);
        if (error.kind === "not_found") {
          set((s) => ({
            runs: s.runs.filter((r) => r.id !== run),
            selected: s.selected === run ? null : s.selected,
          }));
        } else readFailed(reason);
        return null;
      }
    }

    async function loadViews(runs: RunSummary[]) {
      const wanted = [...runs].sort(
        (a, b) => Number(b.id === get().selected) - Number(a.id === get().selected),
      );
      let budget = viewsPerPass;
      for (const summary of wanted) {
        if (budget === 0) break;
        const have = get().views[summary.id];
        if (have && have.run.lastSeq === summary.lastSeq && have.run.state === summary.state)
          continue;
        budget -= 1;
        await show(summary.id);
        if (get().project !== projectId()) return;
      }
    }

    async function refreshList() {
      if (listing) return listing;
      const project = readable();
      if (!project) return;
      listing = (async () => {
        try {
          const { runs, problems = [] } = await host().call("run.list", {
            project,
            limit: listLimit,
          });
          if (get().project !== project) return;
          set({ runs, damaged: problems, listed: true, problem: null });
          await loadViews(runs);
        } catch (reason) {
          readFailed(reason);
        } finally {
          listing = null;
        }
      })();
      return listing;
    }

    async function fetchOnce(run: string): Promise<number> {
      const project = readable();
      if (!project) return 0;
      let total = 0;
      try {
        for (let round = 0; round < 40; round += 1) {
          const log = get().logs[run] ?? emptyLog;
          const result = await host().call("run.events", { project, run, after: log.last });
          if (get().project !== project) return total;
          const reduced = reduceEvents(get().logs[run] ?? emptyLog, result.events, {
            last: result.last,
            more: result.more,
          });
          set((s) => {
            const session = s.sessions[run];
            return {
              logs: { ...s.logs, [run]: reduced.log },
              sessions:
                session && session.upTo === null
                  ? { ...s.sessions, [run]: { ...session, upTo: result.last } }
                  : s.sessions,
              problem: null,
            };
          });
          total += reduced.applied.length;
          if (reduced.refetchFrom !== null) {
            if (reduced.log.gaps >= gapLimit) break;
            continue;
          }
          if (!result.more || reduced.applied.length === 0) break;
        }
      } catch (reason) {
        readFailed(reason);
      }
      return total;
    }

    function fetchEvents(run: string): Promise<number> {
      const running = flights.get(run);
      if (running) return running;
      const flight = fetchOnce(run).finally(() => flights.delete(run));
      flights.set(run, flight);
      return flight;
    }

    async function pollSelected() {
      const run = get().selected;
      if (!run || !readable()) return;
      const summary = get().views[run]?.run ?? get().runs.find((r) => r.id === run);
      const log = get().logs[run] ?? emptyLog;
      // A final run is fetched once more only while events are missing.
      if (summary && isFinal(summary.state) && log.last >= summary.lastSeq) return;
      if ((await fetchEvents(run)) > 0) await show(run);
    }

    // The host reference that `hosts.seen` wants, or null when the app cannot report one.
    // `hosts.*` are answered by the app itself, so no host lists them among its methods
    // (docs/remote.md section 4). Asking is the test: an app without a connection manager answers
    // unsupported, once.
    async function hostRef(): Promise<HostRef | null> {
      const name = hostName(app);
      if (refCache?.host === name) return refCache.ref;
      if (clientSide === false) return null;
      try {
        const ref = (await host().call("hosts.list", {})).current;
        clientSide = true;
        refCache = { host: name, ref };
        return ref;
      } catch (reason) {
        if (asHostError(reason).kind === "unsupported") clientSide = false;
        return null;
      }
    }
    const seenKey = (run: string) => `${get().host}/${run}`;

    async function readSeen(run: string): Promise<number> {
      const memory = get().seen[seenKey(run)] ?? 0;
      if (!readable()) return memory;
      const ref = await hostRef();
      if (!ref) return memory;
      try {
        return Math.max(memory, (await host().call("hosts.seen", { host: ref, run })).seq);
      } catch {
        return memory;
      }
    }

    /** Runs one attempt of a command. Keeps the ID unless the host answered. */
    async function transmit(pending: Pending): Promise<Answer> {
      set({ pending: { ...pending, status: "sending", message: null } });
      const caller = host() as unknown as {
        call(
          method: string,
          params: Record<string, unknown>,
          options?: CallOptions,
        ): Promise<unknown>;
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silence = new Promise<"silence">((resolve) => {
        timer = setTimeout(() => resolve("silence"), tuning.command);
      });
      const lost = (message: string): Answer => {
        set({ pending: { ...pending, status: "lost", message } });
        app.getState().notify("warn", lostNotice(pending.title));
        return { ok: false, why: "lost", message };
      };
      try {
        const first = await Promise.race([
          caller
            .call(pending.method, { ...pending.params, command: pending.id }, pending.options)
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            ),
          silence,
        ]);
        if (first === "silence")
          return lost(
            "The host did not answer in time. It may or may not have applied the command.",
          );
        if ("error" in first) {
          const error = asHostError(first.error);
          if (error.kind === "away")
            return lost(error.message || "The connection dropped before the reply arrived.");
          if (error.kind === "unconfirmed" && error.data?.destination) {
            set({
              pending: {
                ...pending,
                status: "unconfirmed",
                message: error.message,
                target: {
                  destination: error.data.destination,
                  previous: error.data.previous ?? null,
                },
              },
            });
            return {
              ok: false,
              why: "unconfirmed",
              message: error.message,
              kind: error.kind,
              data: error.data,
            };
          }
          set({ pending: null });
          return {
            ok: false,
            why: error.kind === "stale" ? "stale" : "refused",
            message: error.message,
            kind: error.kind,
            ...(error.data ? { data: error.data } : {}),
          };
        }
        await succeeded(pending, first.result);
        return { ok: true, result: first.result };
      } finally {
        clearTimeout(timer);
      }
    }

    async function succeeded(p: Pending, result: unknown) {
      set({ pending: null });
      if (p.method === "run.approve") {
        const done = result as ApproveResult;
        set({
          outcome: {
            level: "info",
            text: `Approved. The host applied change ${done.change.id} as revision ${done.change.revision}.`,
          },
        });
        // Approval is a run command, so the project's own state must be read again.
        await app.getState().reload();
        if (p.run) await show(p.run);
        void refreshList();
        return;
      }
      const view = result as RunView;
      const id = view.run.id;
      set((s) => ({
        views: { ...s.views, [id]: view },
        runs: mergeSummary(s.runs, view.run),
        outcome: {
          level: "info",
          text: acceptedText(p.title, view.run.state),
          about: { run: id, title: p.title, state: view.run.state },
        },
        dialog: null,
        ...(p.method === "run.start" || p.method === "run.recheck"
          ? { selected: id, attempt: null }
          : {}),
      }));
      if (p.method === "run.start" || p.method === "run.recheck")
        app.getState().showPanel("right", "sessions");
      void refreshList();
      void fetchEvents(id);
    }

    async function failed(
      answer: Extract<Answer, { ok: false }>,
      title: string,
      run: string | null,
    ) {
      if (answer.why === "lost") {
        set({
          outcome: {
            level: "warn",
            text: `The reply to ${title} did not arrive. The host may have applied it. Ask again sends the same command, so it cannot apply twice.`,
          },
        });
      } else if (answer.why === "stale") {
        const before = run ? (get().views[run] ?? null) : null;
        const after = run ? await show(run) : null;
        void refreshList();
        set({
          outcome: {
            level: "warn",
            text: run
              ? `${title} was refused because the run changed: ${answer.message} ${after ? describeChange(before, after) : "Read the run again."}`
              : `${title} was refused as out of date: ${answer.message}`,
          },
        });
      } else if (answer.why === "blocked") {
        set({ outcome: { level: "error", text: answer.message } });
      } else if (answer.why === "refused") {
        set({ outcome: { level: "error", text: `${title} was not applied. ${answer.message}` } });
      }
    }

    async function dispatch(
      method: CommandMethod,
      params: Record<string, unknown>,
      meta: { title: string; run: string | null },
      options?: CallOptions,
    ): Promise<Answer> {
      const why = unavailable(app.getState(), { project: true });
      if (why) return { ok: false, why: "blocked", message: why };
      if (get().pending)
        return {
          ok: false,
          why: "blocked",
          message: "Another run command is waiting for an answer. Ask again or discard it first.",
        };
      const project = projectId();
      if (!project) return { ok: false, why: "blocked", message: "Open a project first." };
      return transmit({
        id: freshId("cmd"),
        method,
        params: { project, ...params },
        ...(options ? { options } : {}),
        title: meta.title,
        run: meta.run,
        status: "sending",
        message: null,
      });
    }

    async function act(
      method: CommandMethod,
      run: string,
      extra: Record<string, unknown>,
      title: string,
    ): Promise<Answer> {
      set({ outcome: null });
      const answer = await dispatch(method, { run, ...extra }, { title, run });
      if (!answer.ok) await failed(answer, title, run);
      return answer;
    }

    return {
      ...fresh(),

      refreshList,
      show,

      async select(run) {
        set({ selected: run, attempt: null, outcome: null });
        if (!run) return;
        await Promise.all([show(run), fetchEvents(run)]);
      },

      selectAttempt(ref) {
        set({ attempt: ref });
      },

      fetchEvents,
      pollSelected,

      pause: (run) => act("run.pause", run, {}, "Pause"),
      resume: (run) => act("run.resume", run, {}, "Resume"),
      cancel: (run, task) =>
        act("run.cancel", run, task ? { task } : {}, task ? `Cancel ${task} task` : "Cancel"),
      approve: (run) => act("run.approve", run, {}, "Approve"),
      reject: (run, reason) => act("run.reject", run, { reason }, "Reject"),
      retryVerification: (run) =>
        act("run.retry", run, { task: "verification" }, "Retry verification"),

      dispatch: (method, params, meta) => dispatch(method, params, meta),

      async askAgain() {
        const pending = get().pending;
        if (!pending || pending.status !== "lost")
          return { ok: false, why: "blocked", message: "No command is waiting to be asked again." };
        const why = unavailable(app.getState(), { project: true });
        if (why) return { ok: false, why: "blocked", message: why };
        const answer = await transmit(pending);
        if (!answer.ok) await failed(answer, pending.title, pending.run);
        return answer;
      },

      async confirmPending() {
        const pending = get().pending;
        if (!pending || pending.status !== "unconfirmed" || !pending.target)
          return { ok: false, why: "blocked", message: "Nothing is waiting for confirmation." };
        const why = unavailable(app.getState(), { project: true });
        if (why) return { ok: false, why: "blocked", message: why };
        return transmit({
          ...pending,
          options: { ...pending.options, confirm: pending.target.destination },
        });
      },

      cancelPending() {
        if (get().pending?.status === "unconfirmed") set({ pending: null });
      },

      async discardPending() {
        const pending = get().pending;
        if (!pending) return;
        set({
          pending: null,
          outcome: {
            level: "warn",
            text: `${pending.title} was discarded. The host may or may not have applied it. What follows is what the host reports now.`,
          },
        });
        if (pending.run) await show(pending.run);
        void refreshList();
      },

      openDialog(request) {
        set({ dialog: request });
      },
      closeDialog() {
        // A command that waits for confirmation was not sent, so closing forgets it.
        if (get().pending?.status === "unconfirmed") set({ pending: null });
        set({ dialog: null });
      },
      setChoice(role, choice) {
        set((s) => ({ assignees: { ...s.assignees, [role]: choice } }));
      },
      setBudget(budget) {
        set({ budget });
      },
      setExcluded(ids) {
        set({ excluded: ids });
      },

      async openActivity(run) {
        const mark = await readSeen(run);
        const log = get().logs[run];
        set((s) => ({
          sessions: {
            ...s.sessions,
            [run]: { mark, upTo: log && log.last > 0 ? log.last : (s.sessions[run]?.upTo ?? null) },
          },
        }));
      },

      async reportSeen(run, seq) {
        const key = seenKey(run);
        if (seq <= (get().seen[key] ?? 0)) return;
        set((s) => ({ seen: { ...s.seen, [key]: seq } }));
        if (!readable()) return;
        const ref = await hostRef();
        if (!ref) return;
        try {
          await host().call("hosts.seen", { host: ref, run, seq });
        } catch {
          // The mark stays in memory. It is display only.
        }
      },

      clearOutcome() {
        set({ outcome: null });
      },
    };
  });

  // What the window says must stay true. A notice that names the state of a run follows the run,
  // and the notice about a lost reply goes when that command is settled.
  store.subscribe((now, before) => {
    const about = now.outcome?.about;
    if (about) {
      const run = now.views[about.run]?.run ?? now.runs.find((r) => r.id === about.run);
      if (run && run.state !== about.state)
        store.setState({
          outcome: {
            level: "info",
            text: acceptedText(about.title, run.state),
            about: { ...about, state: run.state },
          },
        });
    }
    if (before.pending?.status === "lost" && now.pending?.id !== before.pending.id) {
      const text = lostNotice(before.pending.title);
      const shown = app.getState();
      for (const notice of shown.notices) if (notice.text === text) shown.dismissNotice(notice.id);
    }
  });
  return store;
}

/** Wires one runs store to its app store: a new project or host starts empty, a host that is back is read again. */
export function followApp(app: AppStore, runs: RunsStore): () => void {
  return app.subscribe((state, before) => {
    const project = state.project?.blueprint.id ?? null;
    const host = hostName(app);
    const now = runs.getState();
    if (project !== now.project || host !== now.host) {
      runs.setState({
        project,
        host,
        runs: [],
        listed: false,
        problem: null,
        damaged: [],
        views: {},
        selected: null,
        attempt: null,
        logs: {},
        sessions: {},
        pending: null,
        dialog: null,
        outcome: null,
        excluded: [],
      });
      void runs.getState().refreshList();
    } else if (before.away && !state.away) {
      void runs.getState().refreshList();
    }
  });
}
