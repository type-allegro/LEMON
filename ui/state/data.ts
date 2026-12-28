// What the host knows of the projects: `app.state` (docs/desktop.md section 9.1). It is asked for
// when the host is there and with `after` at each news, one question at a time.
import { create } from "zustand";
import type { AppRequest, AppState, Call, Project } from "../../shared/app.ts";
import type { Coded } from "../../shared/journal.ts";
import type { Plan } from "../../shared/plan.ts";
import { askHost, type Problem } from "../bridge.ts";
import { share } from "./share.ts";
import { hostReady, useShell } from "./shell.ts";
import { useView } from "./view.ts";

export interface Data {
  /** The number of the answer that is shown. */
  seq: number;
  projects: Project[];
  calls: Call[];
  requests: AppRequest[];
  /** The plan of each project that was on screen. None yet: the host was not asked for it. */
  plans: Record<string, Plan | null>;
  /** The number of the newest change of work in copies: `coderun.list` is asked again with it. */
  runs: number;
  /** What the host says of its records (16.1), null for nothing. */
  records: Coded | null;
  /** `failed` only while there is no answer at all; `problem` is why the last question failed. */
  state: "loading" | "ready" | "failed";
  problem: Problem | null;
}

export const useData = create<Data>(() => ({
  seq: 0,
  projects: [],
  calls: [],
  requests: [],
  plans: {},
  runs: 0,
  records: null,
  state: "loading",
  problem: null,
}));

function take(answer: AppState, project: string | null): void {
  const { state, seq, ...before } = useData.getState();
  const plans =
    project !== null && answer.plan !== undefined
      ? { ...before.plans, [project]: answer.plan }
      : before.plans;
  useData.setState({
    seq: answer.seq,
    projects: share(before.projects, answer.projects ?? before.projects),
    calls: share(before.calls, answer.calls ?? before.calls),
    requests: share(before.requests, answer.requests ?? before.requests),
    plans: share(before.plans, plans),
    runs: answer.runs ?? before.runs,
    records: answer.records === undefined ? before.records : answer.records,
    state: "ready",
    problem: null,
  });
}

/** The project to show: the chosen one, else the one that called last. */
function projectToShow(projects: readonly Project[], chosen: string | null): string | null {
  if (projects.some((project) => project.id === chosen)) return chosen;
  return (
    projects.reduce<Project | null>(
      (newest, project) => (newest && newest.called >= project.called ? newest : project),
      null,
    )?.id ?? null
  );
}

let again: () => void = () => {};
/** Asks for everything once more, for the button beside a failure. */
export const loadAgain = (): void => again();

/** Keeps `useData` equal to what the host says. Returns how to stop. */
export function startData(): () => void {
  useData.setState(useData.getInitialState(), true);
  /** Each time the host comes back is a new turn: an answer of an older turn is not taken. */
  let turn = 0;
  let asking = false;
  let whole = true;
  let more = false;

  async function load(): Promise<void> {
    if (!hostReady()) return;
    if (asking) {
      more = true;
      return;
    }
    const { project } = useView.getState();
    const mine = turn;
    const after = whole ? undefined : useData.getState().seq;
    asking = true;
    whole = false;
    more = false;
    const reply = await askHost("app.state", {
      ...(project !== null && { project }),
      ...(after !== undefined && { after }),
    });
    if (mine !== turn) return;
    asking = false;
    if (reply.ok) {
      take(reply.result, project);
      const { projects } = useData.getState();
      const shown = projectToShow(projects, useView.getState().project);
      if (shown !== null && shown !== useView.getState().project)
        useView.getState().showProject(shown);
    } else {
      whole ||= after === undefined;
      const { state } = useData.getState();
      useData.setState({ problem: reply.error, state: state === "ready" ? state : "failed" });
    }
    if (more && (whole || useShell.getState().news > useData.getState().seq)) void load();
  }

  const loadWhole = () => {
    whole = true;
    void load();
  };
  again = loadWhole;

  const stops = [
    useShell.subscribe((now, before) => {
      if (hostReady(now) !== hostReady(before)) {
        turn += 1;
        asking = false;
        if (hostReady(now)) loadWhole();
      } else if (now.news !== before.news && (whole || now.news > useData.getState().seq))
        void load();
    }),
    useView.subscribe((now, before) => {
      if (now.project !== before.project) loadWhole();
    }),
  ];
  if (hostReady()) loadWhole();
  return () => {
    turn += 1;
    again = () => {};
    stops.forEach((stop) => stop());
  };
}

// ---- what the screens read ------------------------------------------------------------------

/** The plan on screen; undefined until the host was asked for it, null when there is none. */
export const currentPlan = (
  data: Data = useData.getState(),
  project: string | null = useView.getState().project,
): Plan | null | undefined => (project === null ? null : data.plans[project]);

/** Reads from the plan on screen. Give a part of it: a component is drawn when that part changes. */
export function usePlan<T>(select: (plan: Plan | null | undefined) => T): T {
  const project = useView((view) => view.project);
  return useData((data) => select(currentPlan(data, project)));
}

/** The project on screen. */
export function useProject(): Project | null {
  const id = useView((view) => view.project);
  return useData((data) => data.projects.find((project) => project.id === id) ?? null);
}

const opened = new WeakMap<AppRequest[], AppRequest[]>();
/** The requests of every project that wait, the oldest first (section 7.12). */
export function openRequests({ requests }: Pick<Data, "requests">): AppRequest[] {
  let list = opened.get(requests);
  if (!list) {
    list = requests.filter((one) => one.state === "open").sort((a, b) => a.at - b.at);
    opened.set(requests, list);
  }
  return list;
}
