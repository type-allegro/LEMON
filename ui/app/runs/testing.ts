/**
 * Test helpers for the runs area. Product code must never import this file.
 * A scripted host over the shared fake host: it serves the three run reads from a plain world and
 * records every call with its options. Commands are scripted per test with `host.on`.
 */
import { createElement, type ReactNode } from "react";
import { render } from "@testing-library/react";
import { vi } from "vitest";
import type { Impact, Packet, Proposal } from "../../contract";
import { createCommands } from "../commands";
import { AppProvider } from "../context";
import { createAppStore, type AppEnv } from "../store";
import { runsFor } from "./state";
import type { HelloExtras } from "../../remote";
import type {
  RunProblem,
  AttemptView,
  Assignment,
  EventBody,
  Join,
  RunEvent,
  RunState,
  RunView,
  TaskRole,
  TaskState,
  Verification,
} from "../../runtime";
import { createFakeHost, fixtureInfo, fixtureStates, hostError, type FakeHost } from "../testing";
import type { CallOptions } from "../../remote";

const lab = fixtureStates["frame-lab"];
export const labId = lab.blueprint.id;
export const impact = (lab as unknown as { impact: Impact }).impact;
export const proposal: Proposal = impact.proposal;

export const runMethodNames = [
  "hello",
  "run.list",
  "run.show",
  "run.events",
  "run.packet",
  "run.start",
];
/** What a host reports as its identity in hello: 64 hex digits that nobody can read. */
export const hostKey = "9c41f0a7d3b85e126a0f94c7e3d1b2a85f60c7e9d4a31b8206f5e7c9a1d3b4e6";
export const withRuns: typeof fixtureInfo = {
  ...fixtureInfo,
  host: hostKey,
  methods: [...runMethodNames, "context.preview", "project.open"],
};

export interface Sent {
  method: string;
  params: Record<string, unknown>;
  options: CallOptions | undefined;
}
export interface World {
  runs: RunView[];
  events: Record<string, RunEvent[]>;
  /** Runs that `run.list` names as unreadable. */
  problems?: RunProblem[];
}
export interface ScriptedHost extends FakeHost {
  sent: Sent[];
  /** Params and options of every call of one method, in order. */
  sentOf(method: string): Sent[];
  world: World;
}

/** An error the way the bridge gives it when the host cannot be reached. */
export function lostReply(message = "The connection dropped before the reply arrived.") {
  return Object.assign(new Error(message), { kind: "away" as const });
}
export function bridgeError(kind: "unconfirmed", message: string, data: object) {
  return Object.assign(new Error(message), { kind, data });
}
export { hostError };

export function scriptedHost(
  world: World = { runs: [], events: {} },
  info: HelloExtras & typeof fixtureInfo = withRuns,
): ScriptedHost {
  const inner = createFakeHost(undefined, info);
  const sent: Sent[] = [];
  inner.on("run.list", () => ({
    runs: world.runs.map((v) => structuredClone(v.run)),
    ...(world.problems ? { problems: structuredClone(world.problems) } : {}),
  }));
  inner.on("run.show", (p) => {
    const view = world.runs.find((v) => v.run.id === p.run);
    if (!view) throw hostError("not_found", "Unknown run.");
    return structuredClone(view);
  });
  inner.on("run.events", (p) => {
    const all = world.events[p.run] ?? [];
    const events = all.filter((e) => e.seq > p.after).slice(0, p.limit ?? 200);
    const last = all.at(-1)?.seq ?? 0;
    return {
      events: structuredClone(events),
      last,
      more: !!events.length && events.at(-1)!.seq < last,
    };
  });
  return {
    ...inner,
    world,
    sent,
    sentOf: (method) => sent.filter((s) => s.method === method),
    call(method, params, options) {
      sent.push({ method, params: structuredClone(params) as Record<string, unknown>, options });
      return inner.call(method, params, options);
    },
  };
}

const assignment = (
  provider: Assignment["provider"] = "local",
  model: string | null = null,
): Assignment => ({
  provider,
  model,
});

export function attempt(
  over: Partial<AttemptView> & Pick<AttemptView, "id" | "role">,
): AttemptView {
  return {
    number: 1,
    provider: "local",
    model: null,
    state: "succeeded",
    packetSha256: over.role === "verification" ? null : "p".repeat(64),
    queuedAt: 1_000,
    startedAt: 2_000,
    endedAt: 3_500,
    pid: 4242,
    exitCode: 0,
    failure: null,
    result: null,
    ...over,
  };
}

export interface ViewOptions {
  id?: string;
  state?: RunState;
  hold?: boolean;
  stale?: boolean;
  passed?: boolean | null;
  tasks?: [TaskState, TaskState, TaskState];
  attempts?: AttemptView[];
  join?: Join | null;
  verification?: Verification | null;
  block?: RunView["block"];
  cancel?: RunView["cancel"];
  approval?: RunView["approval"];
  rejection?: RunView["rejection"];
  lastSeq?: number;
  createdAt?: number;
  assignments?: [Assignment, Assignment];
  baseRevision?: number;
}

/** One run as the host would report it. Every field a test does not name gets a plain value. */
export function runView(o: ViewOptions = {}): RunView {
  const id = o.id ?? "run-a";
  const [implementation, regression] = o.assignments ?? [assignment(), assignment()];
  const tasks = o.tasks ?? ["succeeded", "succeeded", "pending"];
  const roles: TaskRole[] = ["implementation", "regression", "verification"];
  return {
    run: {
      id,
      project: labId,
      state: o.state ?? "running",
      hold: o.hold ?? false,
      active: false,
      stale: o.stale ?? false,
      passed: o.passed ?? null,
      block: o.block?.kind ?? null,
      createdAt: o.createdAt ?? 1_700_000_000_000,
      updatedAt: (o.createdAt ?? 1_700_000_000_000) + 5_000,
      baseRevision: o.baseRevision ?? lab.blueprint.revision,
      baseFingerprint: lab.fingerprint,
      proposal,
      lastSeq: o.lastSeq ?? 0,
      rechecks: null,
      supersededBy: null,
    },
    spec: { focus: proposal.node, proposalDigest: "d".repeat(64), excluded: [], budget: 4096 },
    writes: { implementation: ["blueprint.mjs"], regression: ["regression.mjs"] },
    tasks: roles.map((role, i) => ({
      role,
      state: tasks[i]!,
      assignment:
        role === "implementation" ? implementation : role === "regression" ? regression : null,
      attempt: null,
      attempts: 1,
    })),
    attempts: o.attempts ?? [],
    join: o.join ?? null,
    verification: o.verification ?? null,
    block: o.block ?? null,
    cancel: o.cancel ?? null,
    approval: o.approval ?? null,
    rejection: o.rejection ?? null,
  };
}

export function event(
  seq: number,
  body: EventBody,
  at = 1_700_000_000_000 + seq * 1_000,
): RunEvent {
  return { run: "run-a", seq, at, event: body };
}
export const stateEvent = (seq: number, from: RunState, to: RunState) =>
  event(seq, { kind: "run.state", from, to, block: null });

/** A packet body in the host's shape (docs/runtime.md section 9), with a label to tell bodies apart. */
export const bodyFor = (label = "") =>
  JSON.stringify({
    schema: "lemon.context.v1",
    label,
    current: { decisions: [{ id: "req-1" }], assumptions: [], guards: [] },
    cases: [{ id: "case-1" }],
    observations: { current: [{ id: "note:n1" }, { id: "note:n2" }], historical: [] },
  });

export function packet(over: Partial<Packet> = {}): Packet {
  const body = bodyFor();
  return {
    role: "implementation",
    provider: "local",
    focus: proposal.node,
    fingerprint: lab.fingerprint,
    body,
    included: ["req-1", "case-1", "note:n1", "note:n2"],
    excluded: {},
    bytes: body.length,
    sha256: "a".repeat(64),
    ...over,
  };
}

/**
 * A store over a scripted host with the project open, and `ui` rendered inside AppProvider.
 * The commands are the registry's, so a test file that mocks `../extensions` with the runs
 * extension gets the runs commands in it.
 */
export async function setup(
  options: {
    world?: World;
    info?: typeof fixtureInfo;
    open?: boolean;
    ui?: ReactNode;
    /** Scripts the host before the project opens and `ui` renders, so nothing asks it too early. */
    script?: (host: ScriptedHost) => void;
  } = {},
) {
  const world = options.world ?? { runs: [], events: {} };
  const host = scriptedHost(world, options.info);
  options.script?.(host);
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: vi.fn(),
    download: vi.fn(),
  };
  const app = createAppStore(env);
  const commands = createCommands(app);
  const runs = runsFor(app);
  await app.getState().connect();
  if (options.open !== false) await app.getState().openProject(labId);
  const view = options.ui
    ? render(createElement(AppProvider, { store: app, commands, children: options.ui }))
    : null;
  return { host, app, runs, commands, world, view };
}
