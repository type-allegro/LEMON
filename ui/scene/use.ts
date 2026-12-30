// The scene for the components of both screens (docs/canvas-timeline.md section 11): it is worked out
// once for everybody who shows a part of it, and a component is drawn again only when its part is
// another one. The canvas asks the host for the waits alone, the timeline for every event.
import { useMemo, useSyncExternalStore } from "react";
import type { AppEvent, AppRequest, Call } from "../../shared/app.ts";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import type { Plan, PlanChange } from "../../shared/plan.ts";
import { FarEvents } from "../pro/data/far.ts";
import { readBack, startRecorded, useRecorded } from "../pro/data/recorded.ts";
import { byTime } from "../pro/timeline/calc/events.ts";
import { currentMoment } from "../pro/timeline/moment.ts";
import { currentPlan, openRequests, useData } from "../state/data.ts";
import { isFarKey, ofProject, useFar, type FarCall } from "../state/far.ts";
import { open } from "../state/loaded.ts";
import { share } from "../state/share.ts";
import { useView } from "../state/view.ts";
import { clipsOf, rowsByFile, type Clips, type Laid, type RowGroup } from "./clips.ts";
import { APART_MS, driftOf, type Drift } from "./drift.ts";
import { byStep, type Wait } from "./forecast.ts";
import { scenePast } from "./past.ts";
import { sceneNow } from "./scene.ts";
import { waitEvents, waitsOf, type Told } from "./then.ts";
import type { Scene } from "./types.ts";

const SECOND = 1000;
/** As many as one answer may have asked for: waits are few. */
const WAITS = 1000;
const NO_EVENTS: readonly AppEvent[] = [];
const NO_CHANGES: readonly PlanChange[] = [];

/** Keeps the last answer: asked with the same things it gives the same object. */
function kept<A extends readonly unknown[], T>(
  of: (...given: A) => T,
  /** Puts what did not change of the answer before in its place. */
  put: (before: T | undefined, next: T) => T = share,
): (...given: A) => T {
  let last: { given: A; answer: T } | null = null;
  return (...given) => {
    if (!last || given.some((one, i) => !Object.is(one, last!.given[i])))
      last = { given, answer: put(last?.answer, of(...given)) };
    return last.answer;
  };
}

/** One answer of the host that is kept new while somebody needs it. */
class Feed<M extends LemonMethod> {
  readonly #method: M;
  readonly #tell: () => void;
  #entry: object | null = null;
  #stop = () => {};

  constructor(method: M, tell: () => void) {
    this.#method = method;
    this.#tell = tell;
  }

  /** `changed` names the state of what is shown: the question goes out again when it is another one. */
  want(params: Params<M> | null, changed: string): void {
    const entry = params && open(this.#method, params);
    if (entry !== this.#entry) {
      this.#stop();
      this.#entry = entry;
      this.#stop = entry?.watch(this.#tell) ?? (() => {});
    }
    entry?.changed(changed);
  }

  end(): void {
    this.#stop();
    this.#stop = () => {};
    this.#entry = null;
  }
}

const read = <M extends LemonMethod>(method: M, params: Params<M> | null): Result<M> | null =>
  params && open(method, params).read().data;

/** What the host said of the project on screen, with the clock. */
class Source {
  readonly #whole: boolean;
  readonly #watchers = new Set<() => void>();
  readonly #waits = new Feed("app.events", () => this.#tell());
  /** The newest waits at the paired computers. The timeline has them among its events. */
  readonly #far: FarEvents | null;
  #farWaits: readonly AppEvent[] = NO_EVENTS;
  readonly #changes = new Feed("plan.changes", () => this.#tell());
  readonly #told = kept(
    (
      project: string,
      plan: Plan | null,
      calls: readonly Call[],
      requests: readonly AppRequest[],
      events: readonly AppEvent[],
      changes: readonly PlanChange[],
      places: Told["places"],
    ): Told => ({
      ...{ project, plan, calls, requests, events, changes, whole: this.#whole },
      ...(places && { places }),
    }),
    (_before, next) => next,
  );
  readonly #places = kept((far: readonly FarCall[]): Told["places"] =>
    far.length === 0 ? undefined : Object.fromEntries(far.map(({ key, place }) => [key, place])),
  );
  readonly #events = kept(
    (own: readonly AppEvent[], far: readonly AppEvent[]) =>
      far.length === 0 ? own : [...own, ...far].sort(byTime),
    (_before, next) => next,
  );
  readonly #calls = kept((calls: readonly Call[], project: string) =>
    calls.filter((call) => call.project === project),
  );
  readonly #requests = kept((requests: readonly AppRequest[], project: string) =>
    requests.filter((request) => request.project === project),
  );
  #stops: (() => void)[] = [];
  /** The project whose waits at the paired computers are read. */
  #shown: string | null = null;
  #last: { told: Told | null; at: number } = { told: null, at: -Infinity };

  constructor(whole: boolean) {
    this.#whole = whole;
    const take = (put: readonly AppEvent[], gone: ReadonlySet<number>) => {
      if (put.length === 0 && gone.size === 0) return;
      this.#farWaits = this.#far?.events ?? NO_EVENTS;
      this.#tell();
    };
    this.#far = whole ? null : new FarEvents(() => Infinity, take, "waits");
  }

  /** What the host said and the moment of it, which goes on by a second. Null while nothing is known. */
  readonly now = (): { told: Told; at: number } | null => {
    const told = this.#read();
    const at = currentMoment();
    // A second within one second would be another scene for each component that asks.
    if (told !== this.#last.told || Math.abs(at - this.#last.at) >= SECOND)
      this.#last = { told, at };
    return told && { told, at: this.#last.at };
  };

  readonly watch = (watcher: () => void): (() => void) => {
    this.#watchers.add(watcher);
    if (this.#watchers.size === 1) this.#start();
    return () => {
      this.#watchers.delete(watcher);
      if (this.#watchers.size > 0) return;
      this.#stops.forEach((stop) => stop());
      this.#stops = [];
    };
  };

  #tell(): void {
    for (const watcher of this.#watchers) watcher();
  }

  #start(): void {
    const look = () => {
      this.#ask();
      this.#tell();
    };
    const timer = setInterval(() => this.#tell(), SECOND);
    this.#stops = [
      ...(this.#whole ? [startRecorded(), useRecorded.subscribe(() => this.#tell())] : []),
      this.#far?.start() ?? (() => {}),
      useData.subscribe(look),
      useFar.subscribe((now, before) => {
        if (now.calls !== before.calls) this.#tell();
      }),
      useView.subscribe((now, before) => {
        if (now.project !== before.project) look();
      }),
      () => clearInterval(timer),
      () => this.#waits.end(),
      () => this.#changes.end(),
    ];
    this.#ask();
  }

  /** The project on screen, its plan, and what to ask the host for. */
  #questions() {
    const { project } = useView.getState();
    const plan = currentPlan(useData.getState(), project);
    // Only a change that has a reason or made the percentage fall is told on the canvas, and an undo.
    const told = [
      ...(plan?.steps ?? []).flatMap(({ reason, undone }) => [reason?.at, undone]),
      plan?.percent.was?.at,
    ].flatMap((at) => at ?? []);
    return {
      ...{ project, plan, told: Math.max(...told) },
      waits:
        this.#whole || project === null
          ? null
          : { project, kinds: ["wait" as const], limit: WAITS },
      changes: plan && (this.#whole || told.length > 0) ? { plan: plan.id } : null,
    };
  }

  #ask(): void {
    const { project, plan, told, waits, changes } = this.#questions();
    const { calls, requests } = useData.getState();
    // Those of a paired computer are its own to tell of.
    const isOwn = (one: { id: string; project: string }) =>
      one.project === project && !isFarKey(one.id);
    const asked = requests.filter(isOwn);
    const left = calls.filter((one) => isOwn(one) && one.ended !== null);
    this.#show(project);
    this.#waits.want(
      waits,
      JSON.stringify([asked.map(({ id, state }) => [id, state]), left.map(({ id }) => id)]),
    );
    this.#changes.want(changes, String(this.#whole ? plan?.seq : told));
    // The end moved since the plan began.
    if (this.#whole && plan) readBack(plan.created);
  }

  #show(project: string | null): void {
    if (project === this.#shown) return;
    this.#shown = project;
    this.#farWaits = NO_EVENTS;
    this.#far?.show(project);
  }

  #read(): Told | null {
    const { project, plan, waits, changes } = this.#questions();
    if (project === null || plan === undefined) return null;
    const data = useData.getState();
    const recorded = useRecorded.getState();
    const events = this.#whole
      ? recorded.project === project
        ? recorded.model.events
        : NO_EVENTS
      : this.#events(
          read("app.events", waits)?.events ?? NO_EVENTS,
          project === this.#shown ? this.#farWaits : NO_EVENTS,
        );
    return this.#told(
      project,
      plan,
      this.#calls(data.calls, project),
      this.#requests(openRequests(data), project),
      events,
      read("plan.changes", changes)?.changes ?? NO_CHANGES,
      this.#places(ofProject(useFar.getState().calls, project)),
    );
  }
}

/** What a screen needs: the canvas only the waits, the timeline every event. */
export type Needs = "waits" | "events";

const SOURCES: Record<Needs, Source> = { waits: new Source(false), events: new Source(true) };
const SCENES: Record<Needs, typeof sceneNow> = { waits: kept(sceneNow), events: kept(sceneNow) };
const pastScene = kept(scenePast);
const files = { now: kept(rowsByFile), past: kept(rowsByFile) };
const drift = { now: kept(driftOf), past: kept(driftOf) };
/** The end hangs on no other event than the waits, and events come many a second. */
const ofWaits = kept((told: Told): Told => ({ ...told, events: waitEvents(told.events) }));

const clipMaker = () => {
  const known = new Map<string, Laid>();
  return kept((told: Told, scene: Scene) => clipsOf(told, scene, known));
};
const clips = { now: clipMaker(), past: clipMaker() };

/** The scene of now, or of `at`, with what it was made of. */
function shown(needs: Needs, at: number | null): { told: Told; scene: Scene } | null {
  const now = SOURCES[needs].now();
  if (!now) return null;
  const { told } = now;
  return { told, scene: at === null ? SCENES[needs](told, now.at) : pastScene(told, at) };
}

/** Reads from a source. The same answer is the same object, also when `of` makes it anew. */
function useOf<T>(needs: Needs, of: () => T): T {
  const keep = useMemo(() => {
    let last: T | undefined;
    return (next: T): T => (last = share(last, next));
  }, []);
  return useSyncExternalStore(SOURCES[needs].watch, () => keep(of()));
}

const whole = (scene: Scene | null): Scene | null => scene;

/**
 * The scene of the project on screen now, null until the host told of it. Its `at` goes on each
 * second: give `select` the part that is shown, made of plain objects and arrays, and the component is
 * drawn again only when that part is another one.
 */
export function useScene(needs: Needs): Scene | null;
export function useScene<T>(needs: Needs, select: (scene: Scene | null) => T): T;
export function useScene(needs: Needs, select: (scene: Scene | null) => unknown = whole): unknown {
  return useOf(needs, () => select(shown(needs, null)?.scene ?? null));
}

const NO_WAITS: ReadonlyMap<string, readonly Wait[]> = new Map();
const waitsByStep = kept(
  (told: Told) => byStep(waitsOf(told)),
  // Only what has fields can be shared.
  (_before, next) => next,
);

/** The times in which the person was asked, at each step of the project on screen. */
export function useWaits(project: string | null): ReadonlyMap<string, readonly Wait[]> {
  return useSyncExternalStore(SOURCES.waits.watch, () => {
    const told = SOURCES.waits.now()?.told;
    return told?.project === project ? waitsByStep(told) : NO_WAITS;
  });
}

/** The scene of an earlier moment. Null for `at` null, so that a screen can ask at any time. */
export function usePastScene(at: number | null): Scene | null;
export function usePastScene<T>(at: number | null, select: (scene: Scene | null) => T): T;
export function usePastScene(
  at: number | null,
  select: (scene: Scene | null) => unknown = whole,
): unknown {
  return useOf("events", () => select(at === null ? null : (shown("events", at)?.scene ?? null)));
}

/** The clips of now, or of the earlier moment `at`. */
export function useClips(at: number | null = null): Clips | null {
  return useOf("events", () => {
    const now = shown("events", at);
    return now && clips[at === null ? "now" : "past"](now.told, now.scene);
  });
}

/** The rows by file, for the screen that shows them. */
export function useFileRows(at: number | null = null): readonly RowGroup[] | null {
  return useOf("events", () => {
    const now = shown("events", at);
    return now && files[at === null ? "now" : "past"](now.told, now.scene);
  });
}

const ofStep = kept(
  (events: readonly AppEvent[], step: string | null, until: number): readonly AppEvent[] =>
    step === null ? NO_EVENTS : events.filter((event) => event.step === step && event.at <= until),
);

/** The events of one step in the order of time, up to now or up to `at`: for a view that lists them. */
export function useStepEvents(step: string | null, at: number | null = null): readonly AppEvent[] {
  return useOf("events", () => {
    const now = SOURCES.events.now();
    return now ? ofStep(now.told.events, step, at ?? Infinity) : NO_EVENTS;
  });
}

/** Why the end moved, up to now or up to `at`. It is worked out again every 15 s. */
export function useDrift(at: number | null = null): Drift | null {
  return useOf("events", () => {
    const now = SOURCES.events.now();
    const until = Math.floor((at ?? now?.at ?? 0) / APART_MS) * APART_MS;
    return now && drift[at === null ? "now" : "past"](ofWaits(now.told), until);
  });
}
