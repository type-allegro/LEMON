// The made-up bridge. `installBridge` runs in the page before its own scripts, so it can use nothing
// from this file but its argument.
import type { Action, BridgeEvent, HostState } from "../../shared/bridge.ts";
import type { Problem } from "../../ui/bridge.ts";
import type { FarSample, Language, Sample } from "./sample.ts";
import type { Shown } from "./story/host.ts";

/** What the page asked the host or the window for. `computer`: the host of a paired computer. */
export type Logged =
  | {
      kind: "call";
      method: string;
      params: Record<string, unknown>;
      /** The paired computer whose host is asked. Not there for the host of this one. */
      computer?: string;
    }
  | { kind: "act"; action: Action };

/** How a method is answered: a result, a refusal, or not at all. */
export type Canned = { result: unknown } | { error: Partial<Problem> } | { never: true };

export interface BridgeStart {
  sample: Sample;
  host: HostState;
  language: Language;
  dark: boolean;
  /** By the method, or by the method and its parameters as JSON behind a space. */
  answers: Record<string, Canned>;
  /** What the person chose on the screens of a scene. */
  shown?: Shown;
}

/** The stores of the window (reach.ts). */
export interface Reach {
  pro: () => Promise<typeof import("../../ui/pro/state.ts")>;
  view: () => Promise<typeof import("../../ui/state/view.ts")>;
  canvas: () => Promise<typeof import("../../ui/canvas/state.ts")>;
  timeline: () => Promise<typeof import("../../ui/timeline/state.ts")>;
}

export interface FarChange {
  computer?: Partial<FarSample["computer"]>;
  state?: Partial<FarSample["state"]>;
  plans?: FarSample["plans"];
}

/** What a test can do with the page that runs. */
export interface Handle {
  log: Logged[];
  sample: Sample;
  answers: Record<string, Canned>;
  send: (event: BridgeEvent) => void;
  /** Changes a paired computer or what its host knows, and says so as the main process does. */
  putFar: (ref: string, change: FarChange) => void;
  app?: Reach;
  /** The choices of a scene, and what holds the first news of the window back until they are set (reach.ts). */
  shown?: Shown;
  hold?: (until: Promise<unknown>) => void;
}

declare global {
  interface Window {
    harness: Handle;
    /** The host of Pro (pro/host.ts) or of a scene (story/host.ts), which answers outside of the page. */
    madeHost?: (method: string, params: Record<string, unknown>) => Promise<Canned | null>;
  }
}

export function installBridge({ sample, host, language, dark, answers, shown }: BridgeStart): void {
  const listeners = new Set<(event: BridgeEvent) => void>();
  let { settings } = sample;
  let state = host;
  // A scene is also what the person chose there. A page that sets it (reach.ts) holds the first news
  // of the window back until then, so that the first screen it draws is the one of the scene.
  let held: Promise<unknown> | null = null;
  const handle: Handle = {
    log: [],
    sample,
    answers,
    ...(shown && { shown, hold: (until) => void (held = until) }),
    send(event) {
      if (event.type === "host") state = event.host;
      // The main process said how the paired computers are: their hosts answer by that.
      if (event.type === "computers") {
        listed = event.computers;
        for (const told of listed) Object.assign(farOf(told.ref)?.computer ?? {}, told);
      }
      listeners.forEach((listener) => listener(event));
    },
    putFar(ref, change) {
      const one = farOf(ref);
      if (!one) throw new Error(`No paired computer is ${ref}`);
      Object.assign(one.computer, change.computer);
      listed = listed.map((told) => (told.ref === ref ? { ...one.computer } : told));
      Object.assign(one.plans, change.plans);
      if (change.state || change.plans)
        one.state = { ...one.state, ...change.state, seq: one.state.seq + 1 };
      // The list first: a computer that is connected again is read from its first news on.
      farEvents(ref).forEach(handle.send);
    },
  };
  const farOf = (ref: string) =>
    handle.sample.far?.computers.find(({ computer }) => computer.ref === ref);
  /** The paired computers as the main process listed them last. One that is not listed is not reached. */
  let listed = sample.far?.computers.map(({ computer }) => ({ ...computer })) ?? [];
  const isReached = (ref: string) => listed.find((one) => one.ref === ref)?.state === "connected";
  /** The list as the main process tells it, and the news of each computer that is connected. */
  const farEvents = (only?: string): BridgeEvent[] => {
    const { far } = handle.sample;
    if (!far) return [];
    return [
      {
        type: "computers",
        computers: listed.map((one) => ({ ...one })),
        offer: null,
        self: far.self,
      },
      ...far.computers
        .filter(({ computer: { ref } }) => isReached(ref) && (only ?? ref) === ref)
        .map(({ computer: { ref }, state: { seq } }): BridgeEvent => ({
          ...{ type: "farNews", computer: ref, seq },
        })),
    ];
  };
  const refuse = (kind: string, message: string) =>
    ({ ok: false, error: { kind, message, code: null } }) as const;

  /** The host's answer to `app.state` (docs/desktop.md section 9.1), always whole. */
  const appState = ({ project }: Record<string, unknown>) => ({
    ...handle.sample.state,
    ...(typeof project === "string" && { plan: handle.sample.plans[project] ?? null }),
  });

  /** The plan of a project or the one with this ID, and all of a project, the current one first. */
  const planOf = ({ workspace, plan }: Record<string, unknown>) =>
    typeof workspace === "string"
      ? (handle.sample.plans[workspace] ?? null)
      : (allPlans().find(({ id }) => id === plan) ?? null);
  const allPlans = () => [
    ...Object.values(handle.sample.plans).filter((plan) => plan !== null),
    ...handle.sample.older,
  ];
  const known: Record<string, (params: Record<string, unknown>) => unknown> = {
    "app.state": appState,
    "plan.show": planOf,
    "plan.list": ({ workspace }) => ({
      plans: allPlans().filter((plan) => plan.workspace === workspace),
    }),
  };

  /**
   * What the host of a paired computer answers. It knows its own IDs alone. First comes what the test
   * says of this computer, then what the sample has of its project, then what the test says of every
   * host.
   */
  const answerThere = (ref: string, method: string, params: Record<string, unknown>) => {
    const there = farOf(ref);
    if (!there || !isReached(ref)) {
      const name = there?.computer.name ?? ref;
      // As the main process says it (desktop/computers/words.ts).
      const said = { code: "computer.refused.away", args: { name } };
      const error = { kind: "away", message: `${name} is not connected now.`, ...said };
      return { ok: false, error } as const;
    }
    const ok = (result: unknown) => ({ ok: true, result: structuredClone(result) }) as const;
    const said = (given: Canned | undefined) => {
      if (!given) return null;
      if ("never" in given) return new Promise<never>(() => {});
      if ("error" in given) {
        const error = { kind: "invalid", message: "Refused.", code: null, ...given.error };
        return { ok: false, error } as const;
      }
      return ok(given.result);
    };
    const asked = `${method} ${JSON.stringify(params)}`;
    const own = said(there.answers[asked] ?? there.answers[method]);
    if (own) return own;
    const { state: known, plans, events, stored, words, outputs } = there;
    const { project, after, before, until, limit = 1000, kinds } = params;
    const unknown = () => refuse("not_found", `${ref} has nothing like ${JSON.stringify(params)}.`);
    switch (method) {
      case "app.state":
        return ok({
          ...known,
          ...(typeof project === "string" && { plan: plans[project] ?? null }),
        });
      case "plan.show":
        return ok(plans[String(params["workspace"])] ?? null);
      case "app.events": {
        const { seq } = known;
        // A host has the events of its own projects alone. One in which nothing was done has none.
        if (!known.projects.some(({ id }) => id === project)) return unknown();
        const done = events[project as string] ?? [];
        const most = Number(limit);
        const all = done
          .filter(({ kind }) => !Array.isArray(kinds) || kinds.includes(kind))
          .filter(({ at }) => typeof until !== "number" || at <= until)
          .sort((a, b) => a.at - b.at || a.id - b.id);
        if (typeof after === "number") {
          const news = all.filter(({ id }) => (stored[id] ?? 1) > after);
          return ok({ seq, events: news.slice(0, most), more: news.length > most });
        }
        const end =
          typeof before === "number" ? all.findIndex(({ id }) => id === before) : all.length;
        if (end < 0) return unknown();
        return ok({ seq, events: all.slice(0, end).slice(-most), more: end > most });
      }
      case "app.words":
        return ok({
          words: (params["events"] as number[]).flatMap((event) =>
            words[event] === undefined ? [] : [{ event, text: words[event] }],
          ),
        });
      case "app.output": {
        const wrote = outputs[params["event"] as number];
        return wrote ? ok(wrote) : unknown();
      }
    }
    return (
      said(answers[asked] ?? answers[method]) ??
      refuse("unsupported", `${there.computer.name} has no answer to ${method}.`)
    );
  };
  /** The host of this computer has nothing of what a conversation did on another one. */
  const elsewhere = new Set(sample.far?.computers.flatMap(({ has }) => has));
  const ownEvents = <T extends { events: { call: string | null }[] }>(answer: T): T => ({
    ...answer,
    events: answer.events.filter(({ call }) => call === null || !elsewhere.has(call)),
  });

  window.harness = handle;
  window.lemonade = {
    async call(method, params, options) {
      const computer = options?.computer;
      handle.log.push({ kind: "call", method, params, ...(computer && { computer }) });
      await Promise.resolve();
      if (computer) return answerThere(computer, method, params);
      if (state.state !== "ready")
        return refuse("internal", "The connection to LEMON’s background program is closed.");
      const given = answers[`${method} ${JSON.stringify(params)}`] ?? answers[method];
      const own = known[method];
      if (!given && own) return { ok: true, result: structuredClone(own(params)) };
      const canned = given ?? (await window.madeHost?.(method, params));
      if (canned && "never" in canned) return new Promise(() => {});
      if (canned && "error" in canned)
        return {
          ok: false,
          error: { kind: "invalid", message: "Refused.", code: null, ...canned.error },
        };
      // Data crosses the real bridge as a copy.
      if (given && "result" in given) return { ok: true, result: structuredClone(given.result) };
      if (canned) {
        const result = canned.result as object;
        // What the host knows, it knows up to the last change.
        const { seq } = handle.sample.state;
        if (method !== "app.events") return { ok: true, result };
        const told = result as { events: { call: string | null }[] };
        return { ok: true, result: { ...(elsewhere.size > 0 ? ownEvents(told) : told), seq } };
      }
      return refuse("unsupported", `The sample has no answer to ${method}.`);
    },
    on(listener) {
      listeners.add(listener);
      // The real window tells the state as it is a moment after a page began to listen.
      const tell = () => {
        const first: BridgeEvent[] = [
          { type: "look", language, dark },
          { type: "settings", settings },
          { type: "host", host: state },
          { type: "agents", agents: handle.sample.agents },
          { type: "window", maximized: false, focused: true },
          ...farEvents(),
        ];
        first.forEach(listener);
      };
      setTimeout(() => (held ? void held.then(tell) : tell()));
      return () => void listeners.delete(listener);
    },
    async act(action) {
      handle.log.push({ kind: "act", action });
      await Promise.resolve();
      const canned = answers[action.do];
      // With its code and arguments when the test gives them, as the main process refuses.
      if (canned && "error" in canned)
        return {
          ok: false,
          error: { kind: "invalid", message: "Refused.", code: null, ...canned.error },
        } as const;
      if (canned && "never" in canned) return new Promise(() => {});
      if (canned && "result" in canned) return { ok: true, result: structuredClone(canned.result) };
      if (action.do !== "settings") return { ok: true, result: null };
      settings = { ...settings, ...action.change };
      return { ok: true, result: settings };
    },
  };
}
