// The made-up bridge. `installBridge` runs in the page before its own scripts, so it can use nothing
// from this file but its argument.
import type { Action, BridgeEvent, HostState } from "../../shared/bridge.ts";
import type { Problem } from "../../ui/bridge.ts";
import type { Language, Sample } from "./sample.ts";

/** What the page asked the host or the window for. */
export type Logged =
  | { kind: "call"; method: string; params: Record<string, unknown> }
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
}

/** The stores of the window (reach.ts). */
export interface Reach {
  pro: () => Promise<typeof import("../../ui/pro/state.ts")>;
  view: () => Promise<typeof import("../../ui/state/view.ts")>;
}

/** What a test can do with the page that runs. */
export interface Handle {
  log: Logged[];
  sample: Sample;
  answers: Record<string, Canned>;
  send: (event: BridgeEvent) => void;
  app?: Reach;
}

declare global {
  interface Window {
    harness: Handle;
    /** The host of Pro (pro/host.ts), which answers outside of the page. */
    madeHost?: (method: string, params: Record<string, unknown>) => Promise<Canned | null>;
  }
}

export function installBridge({ sample, host, language, dark, answers }: BridgeStart): void {
  const listeners = new Set<(event: BridgeEvent) => void>();
  let { settings } = sample;
  let state = host;
  const handle: Handle = {
    log: [],
    sample,
    answers,
    send(event) {
      if (event.type === "host") state = event.host;
      listeners.forEach((listener) => listener(event));
    },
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

  window.harness = handle;
  window.lemonade = {
    async call(method, params) {
      handle.log.push({ kind: "call", method, params });
      await Promise.resolve();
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
        return { ok: true, result: method === "app.events" ? { ...result, seq } : result };
      }
      return refuse("unsupported", `The sample has no answer to ${method}.`);
    },
    on(listener) {
      listeners.add(listener);
      // The real window tells the state as it is a moment after a page began to listen.
      setTimeout(() => {
        const first: BridgeEvent[] = [
          { type: "look", language, dark },
          { type: "settings", settings },
          { type: "host", host: state },
          { type: "agents", agents: handle.sample.agents },
          { type: "window", maximized: false, focused: true },
        ];
        first.forEach(listener);
      });
      return () => void listeners.delete(listener);
    },
    async act(action) {
      handle.log.push({ kind: "act", action });
      await Promise.resolve();
      const canned = answers[action.do];
      if (canned && "error" in canned)
        return refuse(canned.error.kind ?? "invalid", canned.error.message ?? "Refused.");
      if (canned && "never" in canned) return new Promise(() => {});
      if (canned && "result" in canned) return { ok: true, result: structuredClone(canned.result) };
      if (action.do !== "settings") return { ok: true, result: null };
      settings = { ...settings, ...action.change };
      return { ok: true, result: settings };
    },
  };
}
