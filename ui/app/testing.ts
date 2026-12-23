/**
 * A fake host for tests only. Product code must never import this file.
 * It is built from the client state fixtures and models just enough of protocol 1 for the shell:
 * base checks with `stale`, a change log, and revert as "restore the blueprint before that change".
 * It does not re-evaluate checks. `evaluation` stays what the fixture says.
 */
import blank from "../fixtures/blank.json";
import frameLab from "../fixtures/frame-lab.json";
import inventory from "../fixtures/inventory.json";
import type { HelloExtras } from "../remote";
import type {
  Change,
  Edit,
  ErrorKind,
  HostClient,
  HostInfo,
  HostMethods,
  Method,
  ProjectState,
  Template,
} from "../contract";

/** Whether a control is off: disabled, or aria-disabled (it stays a stop and describes why). */
export function isOff(element: Element): boolean {
  return (
    (element as HTMLButtonElement).disabled === true ||
    element.getAttribute("aria-disabled") === "true"
  );
}

export const fixtureStates = {
  blank: blank as unknown as ProjectState,
  "frame-lab": frameLab as unknown as ProjectState,
  inventory: inventory as unknown as ProjectState,
} satisfies Record<Template, ProjectState>;

export const fixtureInfo: HostInfo & HelloExtras = {
  protocol: 1,
  host: "test-host",
  remote: false,
  os: "test",
  version: "0.0.0",
  time: 0,
  started: 0,
  methods: [],
};

export function hostError(kind: ErrorKind, message: string) {
  return Object.assign(new Error(message), { kind });
}

export interface Call {
  method: string;
  params: Record<string, unknown>;
}
type Handler = (params: never) => unknown | Promise<unknown>;

export interface FakeHost extends HostClient {
  /** Every request in order, including ones that were refused. */
  calls: Call[];
  /** Requests of one method. */
  of(method: Method): Record<string, unknown>[];
  /** The state the host would return for a project. */
  state(id: string): ProjectState;
  /** Makes the next call of a method fail once with this error. */
  failNext(method: Method, error: Error): void;
  /** Replaces a method. The handler may delay to hold a request in flight. */
  on<M extends Method>(
    method: M,
    handler: (params: HostMethods[M][0]) => Promise<HostMethods[M][1]> | HostMethods[M][1],
  ): void;
  /** Holds every request of a method before it is answered until the returned function is called. */
  hold(method: Method): () => void;
  /** Changes a stored project behind the client's back, as another client would. */
  touch(id: string): void;
}

function apply(b: ProjectState["blueprint"], edit: Edit) {
  const next = structuredClone(b);
  switch (edit.op) {
    case "move":
      for (const p of edit.positions) {
        const n = next.nodes.find((x) => x.id === p.id);
        if (n) Object.assign(n, { x: p.x, y: p.y });
      }
      break;
    case "fold":
      for (const n of next.nodes) if (edit.ids.includes(n.id)) n.folded = edit.folded;
      break;
    case "addNode":
      next.nodes.push(edit.node);
      break;
    case "removeNode":
      next.nodes = next.nodes.filter((n) => n.id !== edit.id);
      next.edges = next.edges.filter((e) => e.from !== edit.id && e.to !== edit.id);
      break;
    case "rename": {
      const n = next.nodes.find((x) => x.id === edit.id);
      if (n) Object.assign(n, { title: edit.title, detail: edit.detail });
      break;
    }
    case "connect":
      next.edges.push(edit.edge);
      break;
    case "disconnect":
      next.edges = next.edges.filter((e) => e.id !== edit.id);
      break;
    default:
      break;
  }
  return next;
}

export function createFakeHost(
  seed: Record<string, ProjectState> = {
    [fixtureStates["frame-lab"].blueprint.id]: fixtureStates["frame-lab"],
  },
  info: HostInfo & HelloExtras = fixtureInfo,
): FakeHost {
  const projects = new Map(Object.entries(structuredClone(seed)));
  const log = new Map<string, { change: Change; before: ProjectState["blueprint"] }>();
  const failures = new Map<string, Error[]>();
  const overrides = new Map<string, Handler>();
  const calls: Call[] = [];
  const holds = new Map<string, Promise<void>>();
  let serial = 0;

  const get = (id: string) => {
    const state = projects.get(id);
    if (!state) throw hostError("not_found", "Unknown project.");
    return state;
  };
  function write(
    params: { project: string; base: number; change: string },
    via: string,
    summary: string,
    next: (b: ProjectState["blueprint"]) => ProjectState["blueprint"],
  ) {
    const state = get(params.project);
    if (params.base !== state.blueprint.revision)
      throw hostError("stale", "The project changed since this client read it.");
    const stored = log.get(params.change);
    if (stored) return { ...state, change: stored.change };
    const blueprint = next(state.blueprint);
    blueprint.revision = state.blueprint.revision + 1;
    const change: Change = {
      id: params.change,
      summary,
      via,
      at: 0,
      revision: blueprint.revision,
      touched: [],
      before: state.fingerprint,
      after: state.fingerprint,
    };
    log.set(change.id, { change, before: state.blueprint });
    projects.set(params.project, { ...state, blueprint });
    return { ...projects.get(params.project)!, change };
  }

  const handlers: Record<string, Handler> = {
    hello: () => info,
    "host.status": () => ({ activeRuns: 0 }),
    "project.list": () => ({
      projects: [...projects.values()]
        .map((s) => ({
          id: s.blueprint.id,
          name: s.blueprint.name,
          revision: s.blueprint.revision,
          problem: null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    }),
    "project.create": (p: HostMethods["project.create"][0]) => {
      const template = fixtureStates[p.template];
      if (p.template === "blank" && (!p.name || !p.goal))
        throw hostError("invalid", "A blank project needs a name and a goal.");
      const copy = structuredClone(template);
      copy.blueprint.id = `project-${++serial}`;
      if (p.name) copy.blueprint.name = p.name;
      if (p.goal) copy.blueprint.goal = p.goal;
      projects.set(copy.blueprint.id, copy);
      return structuredClone(copy);
    },
    "project.open": (p: HostMethods["project.open"][0]) => structuredClone(get(p.project)),
    "project.edit": (p: HostMethods["project.edit"][0]) =>
      write(p, p.instruction ? "instruction" : "direct", p.edit.op, (b) => apply(b, p.edit)),
    "project.revert": (p: HostMethods["project.revert"][0]) => {
      const target = log.get(p.target);
      if (!target) throw hostError("not_found", "Unknown change.");
      return write(p, "revert", "Revert " + target.change.summary, () =>
        structuredClone(target.before),
      );
    },
    "project.export": (p: HostMethods["project.export"][0]) => ({
      json: JSON.stringify(get(p.project).blueprint),
    }),
  };

  return {
    calls,
    of: (method) => calls.filter((c) => c.method === method).map((c) => c.params),
    state: (id) => structuredClone(get(id)),
    failNext(method, error) {
      failures.set(method, [...(failures.get(method) ?? []), error]);
    },
    on(method, handler) {
      overrides.set(method, handler as Handler);
    },
    hold(method) {
      let release!: () => void;
      holds.set(method, new Promise<void>((resolve) => (release = resolve)));
      return () => {
        release();
        holds.delete(method);
      };
    },
    touch(id) {
      const state = get(id);
      projects.set(id, {
        ...state,
        blueprint: { ...state.blueprint, revision: state.blueprint.revision + 1 },
      });
    },
    async call(method, params) {
      calls.push({ method, params: structuredClone(params) as Record<string, unknown> });
      await holds.get(method);
      const failure = failures.get(method)?.shift();
      if (failure) throw failure;
      const handler = overrides.get(method) ?? handlers[method];
      if (!handler) throw hostError("unsupported", "Unknown method.");
      return (await handler(params as never)) as never;
    },
  };
}
