// A bridge for the tests of the store: it answers when the test says so, and keeps what was asked.
import type {
  Action,
  AppSettings,
  Bridge,
  BridgeEvent,
  HostState,
  Reply,
} from "../../shared/bridge.ts";
import type { AppRequest, AppState, Call, Project } from "../../shared/app.ts";
import type { Plan, PlanStep } from "../../shared/plan.ts";

export interface Asked {
  method: string;
  params: Record<string, unknown>;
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
    call: (method, params) =>
      new Promise<Reply>((resolve) => {
        const end = (reply: Reply) => {
          waiting.delete(asked);
          resolve(reply);
          return settle();
        };
        const asked: Asked = {
          method,
          params,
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
  language: "system",
  brightness: "mode",
  notify: { requests: true, finished: true },
  editor: null,
  panels: {},
  project: null,
  zoom: 1,
  keptClosed: 0,
  ...change,
});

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
  ...change,
});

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
