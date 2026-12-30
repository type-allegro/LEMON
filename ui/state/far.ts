// What the paired computers have of the projects here (docs/inside.md section 9.3). Their hosts are
// asked for `app.state` when they tell of news, one question at a time for each computer. What was read
// stays while a computer is away, and nothing is kept longer than the window is open. Here each thing
// comes with its place. The lists of `useData` have the conversations and the requests too, by their keys
// (ui/state/keyed.ts), so that every screen shows them and every button reaches their host
// (ui/state/route.ts).
import { create } from "zustand";
import type { AppRequest, AppState, Call, Project } from "../../shared/app.ts";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import type { Plan, PlanStep } from "../../shared/plan.ts";
import { askHost, type Answer } from "../bridge.ts";
import { currentPlan, useData } from "./data.ts";
import { share } from "./share.ts";
import { useShell } from "./shell.ts";
import { useView } from "./view.ts";

/** Where a thing of a paired computer is. Null in the place of one stands for this computer. */
export interface Place {
  /** The `ref` of the computer. */
  computer: string;
  /** Its name, as the main process gives it. */
  name: string;
  /** The project there, by the ID its own host gives it. */
  project: string;
  /**
   * Null while the computer is connected. While it is away, when this was read: it stays without
   * colour, and nothing of it can be pressed.
   */
  away: number | null;
}

/** A project of a paired computer. `project` is as its host tells it. */
export interface FarProject {
  /** `keyOf(place, project.id)`. */
  key: string;
  project: Project;
  place: Place;
  /** The project here that is the same repository, null when this computer has none. */
  here: string | null;
}

/** A conversation of a paired computer. `call` is as its host tells it, with the IDs of that host. */
export interface FarCall {
  /** `keyOf(place, call.id)`. */
  key: string;
  call: Call;
  place: Place;
  /** The project here that is the same repository, null when this computer has none. */
  project: string | null;
}

/** A request of a paired computer. `request` is as its host tells it. */
export interface FarRequest {
  /** `keyOf(place, request.id)`. */
  key: string;
  request: AppRequest;
  place: Place;
  /** The project here that is the same repository, null when this computer has none. */
  project: string | null;
  /** The names of the project there, null when it was taken off the list there. */
  there: Pick<Project, "name" | "above"> | null;
}

/** What a paired computer said last. */
export interface FarComputer {
  /** The number of its answer. A view with data of its own asks again when it is another one. */
  seq: number;
  /** When that answer came. */
  at: number;
  projects: Project[];
  calls: Call[];
  requests: AppRequest[];
  /** The plan of each project there that was asked for, as its host tells it. */
  plans: Readonly<Record<string, Plan | null>>;
  /** The number of its newest change of work in copies, as `Data.runs`. */
  runs: number;
}

export interface FarState {
  /** By `ref`: those that were read, connected or away. */
  computers: Readonly<Record<string, FarComputer>>;
  /** Every project of theirs. */
  projects: readonly FarProject[];
  /** Every conversation of theirs. `ofProject` gives those of a project here. */
  calls: readonly FarCall[];
  /**
   * Every request of theirs, for a few seconds also those that ended. While this window holds a place
   * there, each request of that host waits for the answer of a window, whatever its project.
   */
  requests: readonly FarRequest[];
  /** Those that wait, the oldest first, like `openRequests`. */
  open: readonly FarRequest[];
  /** Where the plan on screen lives. Null for this computer, and while there is no plan. */
  planPlace: Place | null;
}

export const useFar = create<FarState>(() => ({
  computers: {},
  projects: [],
  calls: [],
  requests: [],
  open: [],
  planPlace: null,
}));

// ---- places and keys ------------------------------------------------------------------------

/** Every place there was since the window opened. Where one stands here is its number in a key. */
const places: Place[] = [];

function slotOf(computer: string, project: string): number {
  const at = places.findIndex((one) => one.computer === computer && one.project === project);
  return at >= 0 ? at : places.push({ computer, name: computer, project, away: null }) - 1;
}

/** The place of a project there, as it is now: the same object until something of it changes. */
export function placeAt(
  ref: string,
  project: string,
  { computers: read }: Pick<FarState, "computers"> = useFar.getState(),
): Place {
  const slot = slotOf(ref, project);
  const known = places[slot];
  const computer = useShell.getState().computers.find((one) => one.ref === ref);
  const place = share(known, {
    computer: ref,
    // One that was removed is still named by what holds a key of it.
    name: computer?.name ?? known?.name ?? ref,
    project,
    away: computer?.state === "connected" ? null : (read[ref]?.at ?? known?.away ?? Date.now()),
  });
  places[slot] = place;
  return place;
}

/** The IDs of a host are far below it. */
const SPAN = 2 ** 32;
/** The offset of the first place, in spans: 2^44, above every time in milliseconds. Exact up to 2^53. */
const FIRST = 2 ** 12;
const FAR_KEY = /^(.*)@(h-[0-9a-f]{16})$/s;

/**
 * The name of a thing on screen: for lists and for what is chosen. Two hosts can give the same ID. For
 * this computer it is the ID itself. For a paired one it is `<id>@<ref>`, which is also how a plan here
 * names a conversation there, and for an ID that is a number the number behind an offset of its place.
 */
export function keyOf(place: Place | null, id: string): string;
export function keyOf(place: Place | null, id: number): number;
export function keyOf(place: Place | null, id: string | number): string | number {
  if (!place) return id;
  if (typeof id === "string") return `${id}@${place.computer}`;
  return id + SPAN * (FIRST + slotOf(place.computer, place.project));
}

/** Whether an ID is the key of a thing of a paired computer. */
export const isFarKey = (id: string): boolean => FAR_KEY.test(id);

/** The way back from a key: the place, null for this computer, and the ID as its own host knows it. */
export function ofKey(key: string): { place: Place | null; id: string };
export function ofKey(key: number): { place: Place | null; id: number };
export function ofKey(key: string | number): { place: Place | null; id: string | number } {
  if (typeof key === "number") {
    const place = places[Math.floor(key / SPAN) - FIRST];
    if (!place) return { place: null, id: key };
    return { place: placeAt(place.computer, place.project), id: key % SPAN };
  }
  const [, id, ref] = FAR_KEY.exec(key) ?? [];
  if (id === undefined || ref === undefined) return { place: null, id: key };
  return { place: placeAt(ref, projectOf(ref, id)), id };
}

/** The project there that has this conversation or this request, else the one that is on screen. */
function projectOf(ref: string, id: string): string {
  const read = useFar.getState().computers[ref];
  const thing = [...(read?.calls ?? []), ...(read?.requests ?? [])].find((one) => one.id === id);
  if (thing) return thing.project;
  if (read?.projects.some((project) => project.id === id)) return id;
  const shown = sameAs(read, repoOf(useView.getState().project))[0]?.id;
  return shown ?? places.find(({ computer }) => computer === ref)?.project ?? "";
}

/**
 * The key of a conversation as a plan at this place names it, in the owners of a step or in a change
 * (docs/desktop.md section 8.5). A plan names one of its own computer `<agent>/<conversation>`, and one
 * of another computer with the `ref` of that one behind it. From here it is the other way round.
 */
export function callKey(place: Place | null, told: string): string {
  const [, id, ref] = FAR_KEY.exec(told) ?? [];
  if (id === undefined) return keyOf(place, told);
  return ref === useShell.getState().self?.computer ? id : told;
}

/** Asks the host of a place, or the one of this computer. */
export const askAt = <M extends LemonMethod>(
  place: Pick<Place, "computer"> | null,
  method: M,
  params: Params<M>,
): Promise<Answer<Result<M>>> =>
  place ? askHost(method, params, { computer: place.computer }) : askHost(method, params);

// ---- one repository, one plan ---------------------------------------------------------------

const repoOf = (project: string | null): string | null =>
  useData.getState().projects.find(({ id }) => id === project)?.repo ?? null;

/** The projects of a paired computer that are this repository. */
const sameAs = (read: FarComputer | undefined, repo: string | null): readonly Project[] =>
  repo === null ? [] : (read?.projects.filter((project) => project.repo === repo) ?? []);

/**
 * Whether a plan is the one that conversations report to: an agent reported it, and no other took its
 * place. The to-do list an agent keeps of itself is none (docs/desktop.md section 8.7).
 */
export const counts = (plan: Plan | null | undefined): boolean =>
  plan?.from === "reported" && plan.state !== "replaced";

/** A plan that counts goes before a to-do list, and that before none. */
const rankOf = (plan: Plan | null | undefined): number =>
  counts(plan) ? 2 : plan && plan.state !== "replaced" ? 1 : 0;

/** Of two that count alike, the one in work, then the newer one: a report changes neither. */
const goesBefore = (one: Plan, other: Plan): boolean => {
  const inWork = ({ state }: Plan) => Number(state !== "done");
  return (
    (rankOf(one) - rankOf(other) || inWork(one) - inWork(other) || one.created - other.created) > 0
  );
};

/**
 * The plan of a paired computer that is shown for a repository in place of `own`, the one here, with its
 * ID and its conversations by their keys. Null while the one here goes first, and while it is not known
 * yet.
 */
export function planInstead(
  own: Plan | null | undefined,
  repo: string | null,
  far: Pick<FarState, "computers"> = useFar.getState(),
): { plan: Plan; place: Place } | null {
  if (own === undefined || counts(own)) return null;
  let best: { ref: string; project: string; plan: Plan } | null = null;
  for (const { ref } of useShell.getState().computers) {
    const read = far.computers[ref];
    for (const { id: project } of sameAs(read, repo)) {
      const plan = read?.plans[project];
      if (plan && rankOf(plan) > rankOf(own) && (!best || goesBefore(plan, best.plan)))
        best = { ref, project, plan };
    }
  }
  if (!best) return null;
  const place = placeAt(best.ref, best.project, far);
  return { plan: seenFromHere(best.plan, place), place };
}

/** The plans that were brought to the keys of this computer, by their project. */
const brought = new Map<string, { from: Plan; self: string | undefined; plan: Plan }>();

function seenFromHere(from: Plan, place: Place): Plan {
  const self = useShell.getState().self?.computer;
  const project = keyOf(place, place.project);
  const known = brought.get(project);
  if (known?.from === from && known.self === self) return known.plan;
  const step = (one: PlanStep): PlanStep => ({
    ...one,
    owners: one.owners.map((owner) => callKey(place, owner)),
    by: {
      ...one.by,
      conversation: one.by.conversation && callKey(place, one.by.conversation),
    },
    reason: one.reason && {
      ...one.reason,
      conversation: callKey(place, one.reason.conversation),
    },
  });
  const plan = share(known?.plan, {
    ...from,
    id: keyOf(place, from.id),
    steps: from.steps.map(step),
  });
  brought.set(project, { from, self, plan });
  return plan;
}

// ---- what the screens read ------------------------------------------------------------------

/** The things that did not change stay the same objects, so what shows them is not drawn again. */
function kept<T extends { key: string }>(before: readonly T[], next: readonly T[]): readonly T[] {
  const known = new Map(before.map((one) => [one.key, one]));
  const list = next.map((one) => share(known.get(one.key), one));
  return list.length === before.length && list.every((one, i) => one === before[i]) ? before : list;
}

const chosen = new WeakMap<object, Map<string, unknown>>();
/**
 * Those of a project here, of `calls`, `requests` or `open`: none without a project. The same list gives
 * the same answer, so a screen can choose with it: `useFar((far) => ofProject(far.calls, project))`.
 */
export function ofProject<T extends { project: string | null }>(
  list: readonly T[],
  project: string | null,
): readonly T[] {
  let lists = chosen.get(list) as Map<string, readonly T[]> | undefined;
  if (!lists) chosen.set(list, (lists = new Map()));
  const known = lists.get(project ?? "");
  if (known) return known;
  const some = project === null ? [] : list.filter((one) => one.project === project);
  lists.set(project ?? "", some);
  return some;
}

/** Works out the lists of `useFar`, with what the computers said now. */
function show(computers: FarState["computers"] = useFar.getState().computers): void {
  const before = useFar.getState();
  const { projects } = useData.getState();
  const { project: shown } = useView.getState();
  /** The project here for a repository: the one on screen, else the one that called last. */
  const here = new Map<string, Project>();
  for (const project of projects) {
    if (!project.repo) continue;
    const other = here.get(project.repo);
    if (other?.id === shown) continue;
    if (!other || project.id === shown || project.called > other.called)
      here.set(project.repo, project);
  }
  const all: FarProject[] = [];
  const calls: FarCall[] = [];
  const requests: FarRequest[] = [];
  for (const { ref } of useShell.getState().computers) {
    const read = computers[ref];
    const projectsThere = new Map<string, FarProject>();
    for (const project of read?.projects ?? []) {
      const place = placeAt(ref, project.id, { computers });
      const same = project.repo ? here.get(project.repo) : undefined;
      const key = keyOf(place, project.id);
      projectsThere.set(project.id, { key, project, place, here: same?.id ?? null });
    }
    all.push(...projectsThere.values());
    for (const call of read?.calls ?? []) {
      const place = placeAt(ref, call.project, { computers });
      const project = projectsThere.get(call.project)?.here ?? null;
      calls.push({ key: keyOf(place, call.id), call, place, project });
    }
    for (const request of read?.requests ?? []) {
      const place = placeAt(ref, request.project, { computers });
      const found = projectsThere.get(request.project);
      const there = found ? { name: found.project.name, above: found.project.above } : null;
      const project = found?.here ?? null;
      requests.push({ key: keyOf(place, request.id), request, place, project, there });
    }
  }
  const own = shown === null ? undefined : useData.getState().plans[shown];
  useFar.setState({
    computers,
    projects: kept(before.projects, all),
    calls: kept(before.calls, calls),
    requests: kept(before.requests, requests),
    open: kept(
      before.open,
      requests
        .filter(({ request }) => request.state === "open")
        .sort((a, b) => a.request.at - b.request.at),
    ),
    planPlace: planInstead(own, repoOf(shown), { computers })?.place ?? null,
  });
}

/** The plan on screen when it was looked at last. */
let planShown: Plan | null | undefined;

/** Takes what the paired computers have now. */
function put(computers: FarState["computers"]): void {
  show(computers);
  const plan = currentPlan();
  if (plan === planShown) return;
  planShown = plan;
  // Who reads the plan on screen listens to `useData`. That gets nothing of another computer: it only
  // has them look again.
  useData.setState({});
}

// ---- reading --------------------------------------------------------------------------------

/** An answer: its number, and the news that had come when it was asked for. It has them for sure. */
interface Read {
  seq: number;
  heard: number;
}

/** Reads one computer: a question at its news and when another project is on screen, one at a time. */
class Reader {
  readonly #ref: string;
  /** Ends with each connection: an answer of an older turn is not taken. */
  #turn = 0;
  #asking = false;
  /** Something came while a question was under way. */
  #more = false;
  /** The number of the newest news of this turn. Before the first one nothing is asked. */
  #heard: number | null = null;
  /** The newest answer of this turn, and by project the newest one with its plan. */
  #lists: Read | null = null;
  readonly #plans = new Map<string, Read>();

  constructor(ref: string) {
    this.#ref = ref;
  }

  /** The connection is over, and what comes after it is read from the beginning. */
  end(): void {
    this.#turn += 1;
    this.#asking = false;
    this.#heard = null;
    this.#lists = null;
    this.#plans.clear();
  }

  hear(seq: number): void {
    // The number of a journal only rises: this is the first news of another one.
    if (this.#heard !== null && seq < this.#heard) this.end();
    this.#heard = seq;
    void this.look();
  }

  /** Asks for what was not read yet. */
  async look(): Promise<void> {
    if (this.#asking) {
      this.#more = true;
      return;
    }
    const heard = this.#heard;
    const params = this.#next();
    if (heard === null || !params) return;
    const turn = this.#turn;
    this.#asking = true;
    this.#more = false;
    const reply = await askAt({ computer: this.#ref }, "app.state", params);
    if (turn !== this.#turn) return;
    this.#asking = false;
    if (reply.ok) {
      const read = { seq: reply.result.seq, heard };
      this.#lists = read;
      if (params.project !== undefined) this.#plans.set(params.project, read);
      take(this.#ref, reply.result, params.project);
    }
    // After a failure the next news try again, and those that came meanwhile are the next ones.
    if (reply.ok || this.#more) void this.look();
  }

  /**
   * The next question, null when everything is read. The plan of the project on screen comes with it,
   * and of two such projects there each has a question of its own.
   */
  #next(): Params<"app.state"> | null {
    const heard = this.#heard ?? 0;
    const isOld = (read: Read | null | undefined) =>
      !read || Math.max(read.seq, read.heard) < heard;
    const computer = useFar.getState().computers[this.#ref];
    const project = sameAs(computer, repoOf(useView.getState().project)).find(({ id }) =>
      isOld(this.#plans.get(id)),
    )?.id;
    if (project === undefined && !isOld(this.#lists)) return null;
    const last = project === undefined ? this.#lists : this.#plans.get(project);
    return { ...(project !== undefined && { project }), ...(last && { after: last.seq }) };
  }
}

function take(ref: string, answer: AppState, project: string | undefined): void {
  const { computers } = useFar.getState();
  const before = computers[ref];
  const plans = {
    ...before?.plans,
    ...(project !== undefined && answer.plan !== undefined && { [project]: answer.plan }),
  };
  const read: FarComputer = {
    seq: answer.seq,
    at: Date.now(),
    projects: share(before?.projects, answer.projects ?? before?.projects ?? []),
    calls: share(before?.calls, answer.calls ?? before?.calls ?? []),
    requests: share(before?.requests, answer.requests ?? before?.requests ?? []),
    plans: share(before?.plans, plans),
    runs: answer.runs ?? before?.runs ?? 0,
  };
  put({ ...computers, [ref]: read });
}

/**
 * Reads the plan of a project there that is not on screen, for a view that shows it: it is in `plans` of
 * its computer then. Unlike `app.state` this also tells of a plan that was replaced. False when it could
 * not be read.
 */
export async function readPlan({ computer, project }: Place): Promise<boolean> {
  const reply = await askAt({ computer }, "plan.show", { workspace: project });
  const { computers } = useFar.getState();
  const read = computers[computer];
  if (!reply.ok || !read) return false;
  const plans = share(read.plans, { ...read.plans, [project]: reply.result });
  if (plans !== read.plans) put({ ...computers, [computer]: { ...read, plans } });
  return true;
}

/** Keeps `useFar` equal to what the paired computers say. Returns how to stop. */
export function startFar(): () => void {
  useFar.setState(useFar.getInitialState(), true);
  places.length = 0;
  brought.clear();
  planShown = currentPlan();
  const readers = new Map<string, Reader>();

  /** Reads those that are connected, and lets go of those that are gone or refused. */
  const meet = () => {
    const { computers } = useShell.getState();
    const there = computers.filter(({ state }) => state !== "refused");
    for (const [ref, reader] of readers) {
      if (there.some((one) => one.ref === ref && one.state === "connected")) continue;
      reader.end();
      readers.delete(ref);
    }
    for (const { ref, state } of there)
      if (state === "connected" && !readers.has(ref)) readers.set(ref, new Reader(ref));
    const read = Object.entries(useFar.getState().computers);
    put(Object.fromEntries(read.filter(([ref]) => there.some((one) => one.ref === ref))));
  };
  /** The repository on screen when it was looked at last. */
  let repo: string | null = null;
  const look = () => {
    show();
    planShown = currentPlan();
    const now = repoOf(useView.getState().project);
    if (now === repo) return;
    repo = now;
    for (const reader of readers.values()) void reader.look();
  };

  const stops = [
    useShell.subscribe((now, before) => {
      // The name of this computer comes with them.
      if (now.computers !== before.computers) meet();
      if (now.farNews && now.farNews !== before.farNews)
        readers.get(now.farNews.computer)?.hear(now.farNews.seq);
    }),
    useData.subscribe((now, before) => {
      if (now.projects !== before.projects || now.plans !== before.plans) look();
    }),
    useView.subscribe((now, before) => {
      if (now.project !== before.project) look();
    }),
  ];
  meet();
  return () => {
    stops.forEach((stop) => stop());
    for (const reader of readers.values()) reader.end();
  };
}
