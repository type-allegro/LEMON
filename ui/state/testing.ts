// A bridge for the tests of the store: it answers when the test says so, and keeps what was asked.
import type {
  Action,
  AppSettings,
  Bridge,
  BridgeEvent,
  Computer,
  HostState,
  Reminder,
  Reply,
  UpdateState,
} from "../../shared/bridge.ts";
import type { AppRequest, AppState, Call, PairOffer, Project, Reach } from "../../shared/app.ts";
import type { Coded } from "../../shared/journal.ts";
import type { Plan, PlanStep } from "../../shared/plan.ts";

export interface Asked {
  method: string;
  params: Record<string, unknown>;
  /** The paired computer whose host is asked, null for the one of this computer. */
  computer: string | null;
  /** Answers this one call. */
  answer: (result: unknown) => Promise<void>;
  refuse: (kind: string, message: string) => Promise<void>;
}

export interface FakeBridge extends Bridge {
  asked: Asked[];
  /** The calls nobody answered yet. */
  open: () => Asked[];
  acted: Action[];
  send: (event: BridgeEvent) => void;
  host: (host: HostState["state"]) => void;
}

/** Lets every promise that is already settled run its consequences. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

export function fakeBridge(): FakeBridge {
  const listeners = new Set<(event: BridgeEvent) => void>();
  const waiting = new Set<Asked>();
  const bridge: FakeBridge = {
    asked: [],
    acted: [],
    open: () => [...waiting],
    call: (method, params, options) =>
      new Promise<Reply>((resolve) => {
        const end = (reply: Reply) => {
          waiting.delete(asked);
          resolve(reply);
          return settle();
        };
        const asked: Asked = {
          method,
          params,
          computer: options?.computer ?? null,
          answer: (result) => end({ ok: true, result }),
          refuse: (kind, message) => end({ ok: false, error: { kind, message, code: null } }),
        };
        waiting.add(asked);
        bridge.asked.push(asked);
      }),
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    act(action) {
      bridge.acted.push(action);
      return Promise.resolve({ ok: true, result: null });
    },
    send: (event) => listeners.forEach((listener) => listener(event)),
    host: (state) =>
      bridge.send({
        type: "host",
        host:
          state === "ready"
            ? { state, version: "1.0.0" }
            : state === "failed"
              ? { state, reason: "silent" }
              : { state },
      }),
  };
  return bridge;
}

export const settings = (change: Partial<AppSettings> = {}): AppSettings => ({
  setup: true,
  mode: "lite",
  screens: { lite: "map", pro: "workbench" },
  language: "system",
  brightness: "mode",
  notify: { requests: true, finished: true },
  editor: null,
  panels: {},
  project: null,
  zoom: 1,
  keptClosed: 0,
  updates: true,
  reachable: false,
  ...change,
});

const page = (version: string) => `https://example.invalid/releases/tag/v${version}`;

/** What the main process says of a newer version, in each of its states. */
export const newer = {
  found: (version: string, self = true): UpdateState => ({
    ...{ state: "found", version, page: page(version), self },
  }),
  working: (
    version: string,
    step: Extract<UpdateState, { state: "working" }>["step"],
    got: number,
    of: number | null,
  ): UpdateState => ({ state: "working", version, step, got, of }),
  failed: (version: string, why: Coded, self = true): UpdateState => ({
    ...{ state: "failed", version, page: page(version), self, why },
  }),
};

/** A paired computer. The last digit of its key is `key`. */
export const computer = (name: string, key: number, change: Partial<Computer> = {}): Computer => ({
  ref: `h-00000000000000${String(key).padStart(2, "0")}`,
  name,
  address: `100.64.1.${key}`,
  state: "connected",
  why: null,
  seen: 1,
  ...change,
});

/** This computer is shown to another one until `until`. */
export const pairOffer = (until: number, change: Partial<PairOffer> = {}): PairOffer => ({
  addresses: ["100.64.1.7:47110"],
  code: "K7QM4XTR",
  until,
  ...change,
});

/** A notification that waits for the end of a usage limit of this conversation. */
export const reminder = (call: string, at: number): Reminder => ({ call, at });

export const project = (id: string, change: Partial<Project> = {}): Project => ({
  id,
  name: id,
  above: null,
  root: `/work/${id}`,
  branch: "main",
  git: true,
  called: 1,
  opened: null,
  waiting: 0,
  checks: { set: null, found: null },
  joins: true,
  ...change,
});

/**
 * How the host says a conversation is reached in the usual case of its origin, its agent and what it
 * does (docs/inside.md section 3). A test of another case writes its own.
 */
export function reachOf({ origin, agent, state }: Pick<Call, "origin" | "agent" | "state">): Reach {
  const said = { why: null, hold: null };
  if (origin === "app") return { by: "lemon", send: "now", ...said };
  if (agent === "cursor") {
    const text = "Cursor takes messages in its own chat.";
    return {
      by: "hooks",
      send: "never",
      why: { code: "session.refused.cursor", args: {}, text },
      hold: null,
    };
  }
  const turn = state === "working" || state === "waiting";
  return { by: agent === "codex" ? "none" : "hooks", send: turn ? "turn" : "takes", ...said };
}

/** A conversation with the usual `reach` of what it is. */
export const withReach = (call: Omit<Call, "reach">): Call => ({ ...call, reach: reachOf(call) });

export const call = (id: string, change: Partial<Call> = {}): Call => ({
  id,
  project: "one",
  origin: "called",
  run: null,
  agent: "codex",
  conversation: id,
  session: 1,
  title: id,
  state: "working",
  called: 1,
  ended: null,
  resume: null,
  reading: null,
  reach: reachOf({ origin: "called", agent: "codex", state: "working", ...change }),
  ...change,
});

export const request = (id: string, change: Partial<AppRequest> = {}): AppRequest => ({
  id,
  kind: "question",
  via: "question",
  project: "one",
  call: null,
  session: 1,
  agent: "codex",
  subagent: null,
  step: null,
  title: { code: "x", args: {}, text: id },
  at: 1,
  where: "both",
  can: ["answer"],
  offers: [],
  modes: [],
  detail: { kind: "question", questions: [], why: null },
  state: "open",
  ended: null,
  ...change,
});

export const step = (id: string, change: Partial<PlanStep> = {}): PlanStep => ({
  id,
  feature: "f",
  name: id,
  size: 1,
  after: [],
  state: "todo",
  now: null,
  share: null,
  tasks: [],
  owners: [],
  started: null,
  ended: null,
  order: 0,
  by: { kind: "claim", conversation: null, at: 1 },
  reason: null,
  part: 0,
  ...change,
});

export const plan = (id: string, steps: PlanStep[], change: Partial<Plan> = {}): Plan => ({
  id,
  workspace: "one",
  number: 1,
  title: id,
  state: "active",
  from: "reported",
  features: [{ id: "f", name: "f", after: [], order: 0, percent: 0 }],
  steps,
  percent: { value: 0, done: 0, total: 1, estimate: true, was: null },
  created: 1,
  updated: 1,
  seq: 1,
  ...change,
});

export const state = (seq: number, change: Partial<AppState> = {}): AppState => ({
  seq,
  projects: [project("one")],
  calls: [],
  requests: [],
  plan: null,
  ...change,
});
