// This computer's LEMON host as every LEMON page shows it (docs/extension.md sections 5.2 and
// 6.10). The host counts as not running by the rule of the status bar item `LEMON: host not
// running`: the service's status, which the watch loop sets after 3 s without an answer. While it
// does not answer, every page shows the host notice at its top, with Start LEMON host (the start of
// the status bar item, one at a time for every page) and Show log (the LEMON output channel); a
// page keeps what it showed, as not current, and a page with nothing to show shows the notice alone.
import * as vscode from "vscode";
import type { HostClient } from "../client";
import type { Lemon } from "../extension";
import { inWords } from "../refusal";
import type { Status } from "../service";
import type { Coded } from "../shared/journal";
import type { HostReach, ToWebview } from "../shared/messages";

/** A start that neither reached the host nor failed in this time failed. */
export const START_TIMEOUT_MS = 30_000;

/** The part of the service the notice reads. */
export interface ReachService {
  readonly status: Status;
  readonly reason: string;
  readonly client: Pick<HostClient, "onState"> | null;
  readonly watchClient: Pick<HostClient, "onState"> | null;
  readonly onDidChange: vscode.Event<void>;
  start(): Promise<void>;
}

export interface ReachOptions {
  now?: () => number;
  log?: (line: string) => void;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

const down = (status: Status) => status === "unreachable" || status === "unsupported";

export class HostReachTracker implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<HostReach>();
  /** Fires when what the notice says changes. */
  readonly onDidChange = this.emitter.event;
  private state: HostReach["state"] = "reachable";
  private since: number | null = null;
  private lastReached: number | null = null;
  private failure: string | null = null;
  /** The status the tracker saw last. */
  private seen: Status;
  /** When a connection of this window last failed while the host counted as reachable. */
  private failedAt: number | null = null;
  private readonly heard = new WeakSet<object>();
  private pending: { done: Promise<void>; resolve: () => void; timer: unknown } | null = null;
  private shown = "";
  private disposed = false;
  private readonly subscription: { dispose(): unknown };
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(
    private readonly service: ReachService,
    options: ReachOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
    this.setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.clearTimer =
      options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    this.seen = service.status;
    this.subscription = service.onDidChange(() => this.update());
    this.update();
  }

  /** What the pages show now. */
  view(): HostReach {
    this.update();
    return this.snapshot();
  }

  /** True while this computer's host does not answer, or is being started. */
  get down(): boolean {
    return this.view().state !== "reachable";
  }

  /**
   * Starts the host as the status bar item does (`LemonService.start`: new connections, whose
   * first `lemon-host client` that finds no host starts `lemon-host serve`). One start at a time:
   * a second press while one runs gets the same start. Resolves when the host answered or the
   * start failed; a failure is kept in `failure` in the person's language.
   */
  start(): Promise<void> {
    if (this.pending) return this.pending.done;
    let resolve: () => void = () => undefined;
    const done = new Promise<void>((settle) => (resolve = settle));
    const timer = this.setTimer(() => {
      if (!this.pending) return;
      const seconds = START_TIMEOUT_MS / 1000;
      const line = `The LEMON host did not answer within ${seconds} s of its start.`;
      this.log(line);
      this.finish(inWords("host.error.noAnswer", line, { seconds }));
    }, START_TIMEOUT_MS);
    this.pending = { done, resolve, timer };
    this.failure = null;
    this.state = "starting";
    this.since ??= this.now();
    this.changed();
    void this.service.start().then(
      () => this.update(),
      (error: unknown) => this.finish(error instanceof Error ? error.message : String(error)),
    );
    return done;
  }

  private snapshot(): HostReach {
    return {
      state: this.state,
      since: this.state === "reachable" ? null : this.since,
      lastReached: this.lastReached,
      failure: this.state === "reachable" ? null : this.failure,
    };
  }

  /**
   * Listens to each connection the service makes: the moment one fails is when it was lost. A
   * connection that does not tell its link gives no such moment: the loss counts from the status.
   */
  private listen(client: Pick<HostClient, "onState"> | null): void {
    if (!client || typeof client.onState !== "function" || this.heard.has(client)) return;
    this.heard.add(client);
    client.onState((link) => {
      if (this.disposed) return;
      this.failedAt = link === "unreachable" ? this.now() : null;
    });
  }

  private update(): void {
    if (this.disposed) return;
    const { status } = this.service;
    this.listen(this.service.client);
    this.listen(this.service.watchClient);
    const now = this.now();
    const was = this.seen;
    this.seen = status;
    if (status === "connected") {
      this.lastReached = now;
      this.since = null;
      this.failure = null;
      this.state = "reachable";
      if (this.pending) this.finish(null);
    } else {
      // Leaving `connected`: it answered until a connection failed (the watch loop says so up to
      // a wait's length later), or until now.
      const failed = this.failedAt;
      if (was === "connected")
        this.lastReached = failed !== null && now - failed <= START_TIMEOUT_MS ? failed : now;
      if (down(status)) {
        this.since ??= was === "connected" ? this.lastReached : now;
        if (this.pending && was !== status) {
          this.finish(
            this.service.reason ||
              inWords("map.hostUnreachable", "The LEMON host is not reachable."),
          );
          return;
        }
        if (!this.pending) this.state = "unreachable";
      } else if (this.pending || (this.state !== "reachable" && was !== status)) {
        // Into `connecting`: a start runs, the person's or one a setting asked for.
        this.state = "starting";
      }
    }
    this.changed();
  }

  /** Ends the running start: `failure` null when the host answered. */
  private finish(failure: string | null): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.clearTimer(pending.timer);
    if (failure !== null) {
      this.failure = failure;
      this.state = "unreachable";
      this.since ??= this.now();
    }
    this.changed();
    pending.resolve();
  }

  /** Tells the listeners when the notice changes; while reachable there is none to change. */
  private changed(): void {
    const reach = this.snapshot();
    const key = reach.state === "reachable" ? "reachable" : JSON.stringify(reach);
    if (key === this.shown) return;
    this.shown = key;
    this.emitter.fire(reach);
  }

  dispose(): void {
    this.disposed = true;
    if (this.pending) this.clearTimer(this.pending.timer);
    this.pending?.resolve();
    this.pending = null;
    this.subscription.dispose();
    this.emitter.dispose();
  }
}

const trackers = new WeakMap<object, HostReachTracker>();

/** The one tracker of this extension's service, made on first use. */
export function hostReach(lemon: Pick<Lemon, "service" | "log"> & Partial<Pick<Lemon, "context">>) {
  let tracker = trackers.get(lemon.service);
  if (!tracker) {
    tracker = new HostReachTracker(lemon.service, { log: (line) => lemon.log.line(line) });
    trackers.set(lemon.service, tracker);
    lemon.context?.subscriptions?.push(tracker);
  }
  return tracker;
}

/** The reach to put in a page's state: set only while this computer's host does not answer. */
export function reachOf(
  lemon: Pick<Lemon, "service" | "log">,
  host = "local",
): HostReach | undefined {
  if (host !== "local") return undefined;
  const reach = hostReach(lemon).view();
  return reach.state === "reachable" ? undefined : reach;
}

/** The sentence of a page with nothing to show while the host is down (App shows the notice). */
export const HOST_NOT_RUNNING: Coded = {
  code: "common.host.notRunning",
  args: {},
  text: "The LEMON host is not running.",
};

/**
 * What a page posts while this computer's host does not answer: its kept state with the reach, or
 * the notice alone. Null while the host answers, and for a desktop tab: the page loads as usual.
 */
export function whileDown<S extends object>(
  lemon: Pick<Lemon, "service" | "log">,
  host: string,
  kept: S | null,
): { state: S & { reach: HostReach } } | { message: ToWebview } | null {
  const reach = reachOf(lemon, host);
  if (!reach) return null;
  if (kept) return { state: { ...kept, reach } };
  return { message: { type: "unavailable", reason: HOST_NOT_RUNNING, reach } };
}

/**
 * Handles the two messages of the host notice, from any LEMON page: `startHost` starts the host
 * as the status bar item does, `showLog` opens the LEMON output channel. True when it was one.
 */
export function hostMessage(
  lemon: Pick<Lemon, "service" | "log"> & Partial<Pick<Lemon, "context">>,
  raw: unknown,
): boolean {
  const type =
    typeof raw === "object" && raw !== null ? (raw as { type?: unknown }).type : undefined;
  if (type === "startHost") {
    void hostReach(lemon).start();
    return true;
  }
  if (type === "showLog") {
    lemon.log.show();
    return true;
  }
  return false;
}
