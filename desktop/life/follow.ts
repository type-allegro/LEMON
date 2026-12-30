// What main itself takes from the state of the host (docs/desktop.md sections 5.7 and 10.5): a new
// call, a request that came or ended, a plan that was finished. Pure: it is given what
// `app.state` answered.
import type { AppRequest, AppState, Call, CallId, Project } from "../../shared/app.ts";
import type { Tool } from "../../shared/journal.ts";
import type { Plan } from "../../shared/plan.ts";
import type { Called } from "./arguments.ts";

export interface Happened {
  /** The call to show. The newest one, when several came at once. */
  call: Call | null;
  /** It is new: the window comes forward for it. */
  forward: boolean;
  /** The agents that called. */
  called: Tool[];
  /** Requests that began to wait and that the window can show. */
  asked: AppRequest[];
}

export class Follow {
  /** When the last call came that is known, or this window started. */
  private last: number;
  /** The host has told of the calls there are. */
  private isTold = false;
  /** The call the program was started for, until the host tells of it. */
  private wanted: Called | null = null;
  /** The call that was shown last. */
  private shown: Called | null = null;
  private calls: readonly Call[] = [];
  private projects: readonly Project[] = [];
  private requests: ReadonlyMap<string, AppRequest> = new Map();
  /** Every request that waited while this window was there. */
  private readonly seen = new Set<string>();
  private readonly plans = new Map<string, { id: string; done: boolean }>();
  private readonly started: number;

  /** What was there before `started` is not new. */
  constructor(started: number) {
    this.started = started;
    this.last = started;
  }

  /**
   * Whether this call was shown already, or a later one was or is waited for: the programs of the hooks start
   * in any order. A later one that is still to come says that the clock was set back since, and nothing of
   * the order.
   */
  isLate({ id, at }: Called, now = Date.now()): boolean {
    const last = Math.max(this.shown?.at ?? 0, this.wanted?.at ?? 0);
    return last <= now && (at < last || (at === last && this.shown?.id === id));
  }

  /** The program was started for this conversation. Its call, when the host told of it already. */
  want(called: Called): Call | null {
    // Whoever calls between that call and the start of this window can find the window open already.
    if (!this.isTold) this.last = Math.min(this.last, called.at);
    this.wanted = called;
    return this.found(null);
  }

  /** The state of all projects. */
  take(state: AppState, now = Date.now()): Happened {
    if (state.projects) this.projects = state.projects;
    return { ...this.takeCalls(state.calls, now), asked: this.takeRequests(state.requests) };
  }

  /** The plan of a project: itself when it was finished since the last look. */
  takePlan(project: string, plan: Plan | null | undefined): Plan | null {
    if (plan === undefined) return null;
    if (plan === null) {
      this.plans.delete(project);
      return null;
    }
    const known = this.plans.get(project);
    // An older host called a plan done that had only dropped steps left (section 8.3).
    const done = plan.state === "done" && plan.percent.total > 0;
    this.plans.set(project, { id: plan.id, done });
    const before = known?.id === plan.id ? known.done : plan.updated < this.started;
    return done && !before ? plan : null;
  }

  /** The request as it is now, undefined when it is gone. */
  request(id: string): AppRequest | undefined {
    return this.requests.get(id);
  }

  call(id: CallId): Call | null {
    return this.calls.find((call) => call.id === id) ?? null;
  }

  project(id: string): Project | undefined {
    return this.projects.find((project) => project.id === id);
  }

  get projectIds(): string[] {
    return this.projects.map(({ id }) => id);
  }

  private takeCalls(calls: Call[] | undefined, now: number): Omit<Happened, "asked"> {
    if (!calls) return { call: null, forward: false, called: [] };
    // After the clock was set back a new call can have an earlier time than the last one.
    const isBack = this.isTold && now < this.last;
    // One that was started in the window is on screen already, and one that the program of its hook told of.
    const isShown = ({ id, called }: Call) => id === this.shown?.id && called === this.shown.at;
    // Nobody called in one that joined (section 5.2), so it began after the last call of its project.
    const isJoined = ({ project, called }: Call) =>
      called > (this.project(project)?.called ?? called);
    const fresh = calls
      .filter(({ origin, called }) => origin === "called" && (called > this.last || isBack))
      .filter(
        (call) => call.called !== this.call(call.id)?.called && !isShown(call) && !isJoined(call),
      )
      .sort((a, b) => b.called - a.called);
    this.calls = calls;
    this.isTold = true;
    this.last = Math.max(this.last, ...calls.map(({ called }) => called));
    const wanted = this.wanted && this.call(this.wanted.id);
    return {
      call: this.found(fresh[0] ?? null),
      forward: fresh.length > 0,
      called: [...new Set([...fresh, ...(wanted ? [wanted] : [])].map(({ agent }) => agent))],
    };
  }

  /** The call to show: the newest one or the one that is wanted, whichever the person made last. */
  private found(newest: Call | null): Call | null {
    const { wanted } = this;
    const known = wanted && this.call(wanted.id);
    const isWanted = known && wanted.at >= (newest?.called ?? 0);
    const call = isWanted ? known : newest;
    if (!call) return null;
    this.shown = { id: call.id, at: isWanted ? wanted.at : call.called };
    if (wanted && wanted.at <= this.shown.at) this.wanted = null;
    return call;
  }

  private takeRequests(requests: AppRequest[] | undefined): AppRequest[] {
    if (!requests) return [];
    this.requests = new Map(requests.map((request) => [request.id, request]));
    const fresh = requests.filter(({ id, state }) => state === "open" && !this.seen.has(id));
    for (const { id } of fresh) this.seen.add(id);
    // One that waits in the terminal alone cannot be answered here (section 7.6).
    return fresh.filter(({ at, where }) => at >= this.started && where !== "terminal");
  }
}
