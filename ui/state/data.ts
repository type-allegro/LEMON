// What the host knows of the projects: `app.state` (docs/desktop.md section 9.1). It is asked for
// when the host is there and with `after` at each news, one question at a time. Behind the conversations
// and the requests of this computer stand those of the paired ones (docs/inside.md section 9.3).
import { create } from "zustand";
import type { AppRequest, AppState, Call, Project } from "../../shared/app.ts";
import type { Coded } from "../../shared/journal.ts";
import type { Plan } from "../../shared/plan.ts";
import { askHost, routeBy, type Problem } from "../bridge.ts";
import { isFarKey, keyOf, planInstead, startFar, useFar } from "./far.ts";
import { callHere, requestHere } from "./keyed.ts";
import { routeOf } from "./route.ts";
import { share } from "./share.ts";
import { hostReady, useShell } from "./shell.ts";
import { useView } from "./view.ts";

export interface Data {
  /** The number of the answer that is shown. */
  seq: number;
  projects: Project[];
  /**
   * Those of this computer, and behind them those that paired computers have of the projects here. One
   * of a paired computer has keys for its IDs (ui/state/keyed.ts): a request that names it goes to its
   * host, and `whereIs` tells its place.
   */
  calls: Call[];
  /**
   * Those of this computer, and behind them all of the paired computers: while this window is open, a
   * request there waits for its answer, whatever its project. `project` is the one here that is the same
   * repository, else the key of the project there, which `projects` does not have.
   */
  requests: AppRequest[];
  /** The plan of each project that was on screen. None yet: the host was not asked for it. */
  plans: Record<string, Plan | null>;
  /** The number of the newest change of work in copies: `coderun.list` is asked again with it. */
  runs: number;
  /** How much of the work that was started in the app still runs, in every project (12.10). */
  running: number;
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
  running: 0,
  records: null,
  state: "loading",
  problem: null,
}));

/** What a partial approval left out is asked about in words of its own (docs/inside.md section 5). */
const named = (request: AppRequest): AppRequest =>
  request.detail.kind === "apply" && request.detail.rest
    ? { ...request, title: { ...request.title, code: "ask.title.applyRest" } }
    : request;

// ---- the things of paired computers in the lists ---------------------------------------------

const isFar = ({ id }: { id: string }): boolean => isFarKey(id);
const isOwn = (one: { id: string }): boolean => !isFar(one);
/** `list` itself when `next` holds the same things: who reads it is not drawn again then. */
const orSame = <T>(list: T[], next: T[]): T[] =>
  next.length === list.length && next.every((one, i) => one === list[i]) ? list : next;

/** `list` with what the host of this computer says now. Those of paired computers stay behind them. */
const withOwn = <T extends { id: string }>(list: T[], own: T[] | undefined): T[] =>
  own ? orSame(list, [...share(list.filter(isOwn), own), ...list.filter(isFar)]) : list;

/** `list` with what the paired computers have now, behind those of this computer. */
const withFar = <T extends { id: string }>(list: T[], far: T[]): T[] =>
  orSame(list, [...list.filter(isOwn), ...share(list.filter(isFar), far)]);

/** Puts what `useFar` has into the lists, by its keys. */
function takeFar(): void {
  const far = useFar.getState();
  const before = useData.getState();
  const calls = withFar(
    before.calls,
    far.calls.flatMap(({ call, place, project }) =>
      project === null ? [] : [callHere(place, call, project)],
    ),
  );
  const requests = withFar(
    before.requests,
    far.requests.map(({ request, place, project }) =>
      requestHere(place, named(request), project ?? keyOf(place, request.project)),
    ),
  );
  if (calls !== before.calls || requests !== before.requests) useData.setState({ calls, requests });
}

function take(answer: AppState, project: string | null): void {
  const { state, seq, ...before } = useData.getState();
  const plans =
    project !== null && answer.plan !== undefined
      ? { ...before.plans, [project]: answer.plan }
      : before.plans;
  useData.setState({
    seq: answer.seq,
    projects: share(before.projects, answer.projects ?? before.projects),
    calls: withOwn(before.calls, answer.calls),
    requests: withOwn(before.requests, answer.requests?.map(named)),
    plans: share(before.plans, plans),
    runs: answer.runs ?? before.runs,
    running: answer.running ?? before.running,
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

  routeBy(routeOf);
  const stops = [
    useFar.subscribe((now, before) => {
      if (now.calls !== before.calls || now.requests !== before.requests) takeFar();
    }),
    // The plan on screen can be the one of a paired computer.
    startFar(),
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
    routeBy(null);
    stops.forEach((stop) => stop());
  };
}

// ---- what the screens read ------------------------------------------------------------------

/**
 * The plan on screen; undefined until the host was asked for it, null when there is none. A repository
 * has one plan over all paired computers (docs/inside.md section 9.3): the one here when it counts, else
 * the one there. `planPlace` of `useFar` says where it lives, and `useData` tells of both.
 */
export function currentPlan(
  data: Data = useData.getState(),
  project: string | null = useView.getState().project,
): Plan | null | undefined {
  if (project === null) return null;
  const own = data.plans[project];
  const repo = data.projects.find(({ id }) => id === project)?.repo ?? null;
  return planInstead(own, repo)?.plan ?? own;
}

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

/**
 * The host has told what it has, and the window shows none of its projects, as after a new
 * installation: nothing was called there.
 */
export function useNoProject(): boolean {
  const id = useView((view) => view.project);
  return useData(
    (data) => data.state === "ready" && data.projects.every((project) => project.id !== id),
  );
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
