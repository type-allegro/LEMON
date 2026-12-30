// The connections on which the window asks its host (docs/extension.md section 2.3): one for the
// requests of a moment, one for the map, one for what can take a minute, and those of the commands
// that wait for an agent. A connection answers one request at a time, so an answer of the person
// never waits behind an analysis. Each opens with its first request.
import type { LemonMethod } from "../../shared/host.ts";
import { SessionCalls, closedError, type HostClient } from "./client.ts";

type Road = "quick" | "map" | "long" | "session";

/** How long an answer may take, for those that can take longer than the 15 s of the others. */
const LONG: Partial<Record<LemonMethod, number>> = {
  "app.empty": 75_000,
  // An agent has 10 s to end by itself.
  "app.stop": 75_000,
  "app.storage": 75_000,
  "coderun.approve": 75_000,
  // A merge has 10 minutes for the hooks of the repository. Asking again with the same `change`
  // answers what it did (docs/desktop.md 9.1).
  "branch.apply": 75_000,
  // git reads every file of a large folder that changed since the last commit.
  "branch.at": 75_000,
  // A push, a fetch and a pull have 60 s for the remote, and a hook of the repository can take as long.
  "git.commit": 75_000,
  "git.fetch": 75_000,
  "git.init": 75_000,
  "git.look": 75_000,
  "git.pull": 75_000,
  "git.push": 75_000,
  // The other computer may not answer, and an answer of the person never waits behind that.
  "pair.join": 35_000,
  "revert.apply": 75_000,
  "revert.preview": 75_000,
};
const MAP_MS = 60_000;

const SESSION: ReadonlySet<string> = new Set<LemonMethod>([
  "session.continue",
  "session.interrupt",
  "session.pause",
  "session.resume",
  "session.send",
  "session.start",
  "session.stop",
]);

/** How long an answer of `method` may take where that is longer than for the others. */
export function longOf(method: string): number | undefined {
  return Object.hasOwn(LONG, method) ? LONG[method as LemonMethod] : undefined;
}

export function roadOf(method: string): Road {
  if (method.startsWith("flow.")) return "map";
  if (Object.hasOwn(LONG, method)) return "long";
  return SESSION.has(method) ? "session" : "quick";
}

export class Connections {
  private readonly make: (askAgain: boolean) => HostClient;
  private readonly open = new Map<Exclude<Road, "session">, HostClient>();
  private sessions: SessionCalls | null = null;
  private closed = false;

  /** `make` opens a connection; with `askAgain` one that carries reads alone. */
  constructor(make: (askAgain: boolean) => HostClient) {
    this.make = make;
  }

  call(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    if (this.closed) return Promise.reject(closedError());
    const road = roadOf(method);
    if (road === "session") {
      this.sessions ??= new SessionCalls(this.on("quick"), () => this.make(false));
      return this.sessions.call(method, params, timeoutMs);
    }
    const limit = timeoutMs ?? (road === "map" ? MAP_MS : LONG[method as LemonMethod]);
    return this.on(road).call(method, params, limit);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.sessions?.close();
    await Promise.all([...this.open.values()].map((client) => client.close()));
  }

  private on(road: Exclude<Road, "session">): HostClient {
    let client = this.open.get(road);
    if (!client) {
      client = this.make(road === "map");
      this.open.set(road, client);
    }
    return client;
  }
}
