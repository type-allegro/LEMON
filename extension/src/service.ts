// The connection to the host and the state of every workspace folder. Events arrive by the watch
// loop of docs/extension.md section 5.2: a long `journal.wait` on a connection of its own, then
// `journal.since` for each workspace it names. A host without `journal.wait` is polled (section
// 5.1).
import { mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { HostClient, HostError, SessionCalls, closedError, hostCommand } from "./client";
import { installBinary } from "./install";
import { Journal } from "./journal";
import { LatencyLog } from "./latency";
import type { Log } from "./log";
import { globalState } from "./memento";
import {
  bundledTarget,
  checkoutOf,
  hostFileName,
  hostPath,
  installedBinary,
  isHostScript,
  resolveRoot,
} from "./paths";
import { inWords } from "./refusal";
import { startServe } from "./serve";
import type {
  Decision,
  Episode,
  JournalEvent,
  Session,
  TerminalStart,
  Workspace,
} from "./shared/journal";
import { WorkspaceState, type FolderInfo, type SincePage } from "./state";
import { storedHere } from "./stored";
import { Unsent, type RecordParams } from "./unsent";
import {
  Coalescer,
  POLL_FOCUSED_MS,
  POLL_UNFOCUSED_MS,
  UNREACHABLE_AFTER_MS,
  WAIT_MS,
  WatchLoop,
  catchUp,
  type WaitAnswer,
  type Watched,
  type WatchApi,
} from "./watch";

export type Status = "connecting" | "connected" | "unreachable" | "unsupported";
/** How events arrive: by `journal.wait`, or by the poll of a host that lacks it (section 5.1). */
export type Delivery = "wait" | "poll";

const NOT_READY_MS = 3000;
const OPEN_RETRY_MS = 10_000;
/** How long a record that no host took waits before it is told again (section 4.3). */
const UNSENT_RETRY_MS = 5000;
/** What a host answers to a record of a source it does not know (`journal.record`). */
const UNKNOWN_SOURCE = "Unknown source.";
const INITIAL_WINDOW = 4000;
/** Slack of a call beyond the wait it carries. */
const WAIT_SLACK_MS = 5000;
const PAUSED_KEY = "lemon.paused";
/** Global state: `lastOf(workspace)` per host (section 5.3). */
const LAST_KEY = "lemon.lastSeq";

type Page = SincePage;

/** What the pages ask `flow.*` through (section 2.3): reads, answered in the order asked. */
export interface FlowCalls {
  /**
   * `wanted` is asked when the request's turn comes: a request that waited behind another one and
   * that nobody waits for any more is then rejected instead of sent.
   */
  call(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
    wanted?: () => boolean,
  ): Promise<unknown>;
}

export class LemonService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange: vscode.Event<void> = this.emitter.event;
  readonly states = new Map<string, WorkspaceState>();
  status: Status = "connecting";
  reason = "";
  root = "";
  /** The connection of requests the person causes. */
  client: HostClient | null = null;
  journal: Journal | null = null;
  /** The connection of the watch loop: nothing else waits behind a `journal.wait`. */
  watchClient: HostClient | null = null;
  /**
   * The connection of the `flow.*` calls, made at the first of them: a slow analysis holds back
   * neither a session nor its changes. It never says whether the host is down.
   */
  private flowClient: HostClient | null = null;
  private makeFlowClient: (() => HostClient) | null = null;
  private flowTail: Promise<unknown> = Promise.resolve();
  /** The folders whose `journal.open` the command connection answered since the last start. */
  private readonly opened = new Set<WorkspaceState>();
  /** The `flow.*` calls that wait for a folder to open: each looks again when one did. */
  private readonly openWaits = new Set<() => void>();
  private readonly flowCalls: FlowCalls = {
    call: (method, params, timeoutMs, wanted) => this.callFlow(method, params, timeoutMs, wanted),
  };
  /**
   * The session commands (section 2.3): what waits for an agent holds back neither a read nor
   * another session. The first of its connections opens once the window has sent its first state;
   * none of them ever says whether the host is down.
   */
  sessionCalls: SessionCalls | null = null;
  delivery: Delivery = "wait";
  /** Event to rendered row (section 5.5). */
  readonly latency: LatencyLog;
  private ready = false;
  private loop: WatchLoop<Page> | null = null;
  /** Events older than this arrived late (a start or a reconnect) and are not measured. */
  private liveSince = 0;
  private refreshing = false;
  private refreshAgain = false;
  private generation = 0;
  private connectTimer: NodeJS.Timeout | null = null;
  private openTimer: NodeJS.Timeout | null = null;
  /** The record that is told now: the next one waits for what becomes of it, to stay behind it. */
  private lastRecord: Promise<number> = Promise.resolve(0);
  /** What no host took yet, and when it is told again (section 4.3). */
  private readonly unsent = new Unsent();
  private unsentTimer: NodeJS.Timeout | null = null;
  private sendingUnsent = false;
  /** The host process of the last `hello`, and the one that knows no start of a command. */
  private process = "";
  private withoutStarts: string | null = null;
  private disposed = false;
  private readonly retryOpenAt = new Map<string, number>();
  private readonly subscriptions: vscode.Disposable[] = [];
  /** The views hear of merged state at most once per 50 ms. */
  private readonly post = new Coalescer(() => {
    this.emitter.fire();
    this.storeLast();
  });
  /** Resolves when the first connection attempt is over (for tests). */
  firstAttempt: Promise<void>;
  private firstDone: () => void = () => undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly log: Log,
  ) {
    this.latency = new LatencyLog({ file: process.env.LEMON_LATENCY_LOG });
    this.firstAttempt = new Promise((resolve) => {
      this.firstDone = resolve;
    });
    this.subscriptions.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.syncFolders();
        void this.openMissing();
      }),
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused) this.pollNow();
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("lemon.root") || e.affectsConfiguration("lemon.hostPath")) {
          void this.start();
        } else if (e.affectsConfiguration("lemon")) {
          this.emitter.fire();
        }
      }),
    );
    this.syncFolders();
  }

  // --- settings -----------------------------------------------------------------------------

  private config(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration("lemon");
  }

  get paused(): boolean {
    return this.context.workspaceState.get<boolean>(PAUSED_KEY, false);
  }

  /** Saves and commits are recorded (setting on and not paused). */
  get recording(): boolean {
    return this.config().get<boolean>("recordEdits", true) && !this.paused;
  }

  async togglePaused(): Promise<boolean> {
    const next = !this.paused;
    await this.context.workspaceState.update(PAUSED_KEY, next);
    this.emitter.fire();
    return next;
  }

  /** The journal root from the settings, `LEMON_ROOT` and the operating system. */
  currentRoot(): string {
    return resolveRoot({
      setting: this.config().get<string>("root", ""),
      env: process.env,
      platform: process.platform,
      home: homedir(),
    });
  }

  // --- folders ------------------------------------------------------------------------------

  private syncFolders(): void {
    const seen = new Set<string>();
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (folder.uri.scheme !== "file") continue;
      const key = folder.uri.toString();
      seen.add(key);
      if (!this.states.has(key)) {
        const info: FolderInfo = { name: folder.name, path: folder.uri.fsPath, uri: folder.uri };
        const state = new WorkspaceState(info);
        this.subscriptions.push(state.onDidChange(() => this.post.poke()));
        this.states.set(key, state);
      }
    }
    for (const [key, state] of this.states) {
      if (!seen.has(key)) {
        state.dispose();
        this.states.delete(key);
        this.opened.delete(state);
      }
    }
    this.lookAgain();
    this.emitter.fire();
  }

  stateList(): WorkspaceState[] {
    return [...this.states.values()];
  }

  /**
   * The state of the folder that holds `uri`. In a window on a folder inside a checkout, a file of
   * that checkout beside the folder belongs to it too: the map and Changes open such files.
   */
  stateFor(uri: vscode.Uri): WorkspaceState | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) return this.states.get(folder.uri.toString());
    if (uri.scheme !== "file") return undefined;
    return this.stateList().find(
      (s) => s.checkout?.inside && hostPath(s, uri.fsPath, process.platform) !== null,
    );
  }

  stateByWorkspace(id: string): WorkspaceState | undefined {
    return this.stateList().find((s) => s.id === id);
  }

  findSession(id: number): { state: WorkspaceState; session: Session } | undefined {
    for (const state of this.states.values()) {
      const session = state.sessions.get(id);
      if (session) return { state, session };
    }
    return undefined;
  }

  findEpisode(id: number): { state: WorkspaceState; episode: Episode } | undefined {
    for (const state of this.states.values()) {
      const episode = state.episodes.get(id);
      if (episode) return { state, episode };
    }
    return undefined;
  }

  findDecision(id: number): { state: WorkspaceState; decision: Decision } | undefined {
    for (const state of this.states.values()) {
      const decision = state.decisions.get(id);
      if (decision) return { state, decision };
    }
    return undefined;
  }

  allEpisodes(): Episode[] {
    return this.stateList().flatMap((s) => s.episodeList());
  }

  allDecisions(): Decision[] {
    return this.stateList().flatMap((s) => s.decisionList());
  }

  /** The held event with this `id` (section 22.2). */
  findEvent(workspaceId: string, id: number): JournalEvent | undefined {
    return this.stateByWorkspace(workspaceId)?.events.find((e) => e.id === id);
  }

  // --- flow.* on a connection of its own (section 2.3) -----------------------------------------

  /** The `flow.*` calls of this computer's host; null while there is no host to ask, as `client`. */
  get flow(): FlowCalls | null {
    return this.client ? this.flowCalls : null;
  }

  private callFlow(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 15_000,
    wanted: () => boolean = () => true,
  ): Promise<unknown> {
    const { generation } = this;
    const until = Date.now() + timeoutMs;
    const run = this.flowTail.then(async () => {
      // A restart ends what was asked before it, whether it waits or is on its way.
      const goes = () => generation === this.generation && wanted();
      await this.folderOpened(String(params.workspace), until, goes);
      if (generation !== this.generation || !this.makeFlowClient) throw closedError();
      if (!wanted())
        throw new HostError(
          "internal",
          inWords("host.error.replaced", "A newer request took this one's place."),
        );
      this.flowClient ??= this.makeFlowClient();
      return this.flowClient.call(method, params, timeoutMs);
    });
    this.flowTail = run.catch(() => undefined);
    return run;
  }

  /**
   * Resolves once `journal.open` answered for every folder of `workspace` this window holds, or
   * the request is no longer to be sent.
   */
  private async folderOpened(workspace: string, until: number, goes: () => boolean): Promise<void> {
    while (
      goes() &&
      this.stateList().some((state) => state.id === workspace && !this.opened.has(state))
    ) {
      const left = until - Date.now();
      if (left <= 0)
        throw new HostError(
          "internal",
          inWords("map.hostUnreachable", "The LEMON host is not reachable."),
        );
      await new Promise<void>((resolve) => {
        const look = () => {
          clearTimeout(timer);
          this.openWaits.delete(look);
          resolve();
        };
        const timer = setTimeout(look, left);
        this.openWaits.add(look);
      });
    }
  }

  private lookAgain(): void {
    for (const look of [...this.openWaits]) look();
  }

  /** (Re)start: pick the binary, create the clients, and begin watching. Never throws. */
  async start(): Promise<void> {
    const generation = ++this.generation;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.loop?.stop();
    this.loop = null;
    const old = this.client;
    const oldWatch = this.watchClient;
    const oldFlow = this.flowClient;
    this.sessionCalls?.close();
    this.sessionCalls = null;
    this.client = null;
    this.watchClient = null;
    this.flowClient = null;
    this.makeFlowClient = null;
    this.opened.clear();
    this.lookAgain();
    this.journal = null;
    this.ready = false;
    void old?.close();
    void oldWatch?.close();
    void oldFlow?.close();
    this.setStatus("connecting");
    try {
      const config = this.config();
      const platform = process.platform;
      this.root = this.currentRoot();
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const hostPath = (config.get<string>("hostPath", "") ?? "").trim();
      let binary: string;
      if (hostPath && isHostScript(hostPath)) {
        // A development stand-in: it runs under Node and cannot be a hook (see Connect).
        binary = hostPath;
      } else {
        const target = bundledTarget(platform, process.arch);
        const bundled = hostPath
          ? hostPath
          : target
            ? join(this.context.extensionPath, "bin", target, hostFileName(platform))
            : null;
        const version = String(
          (this.context.extension.packageJSON as { version?: string }).version ?? "0",
        );
        // A native `lemon.hostPath` is installed like the bundled binary: hooks name <root>/bin.
        const result = await installBinary({
          bundled,
          root: this.root,
          version,
          platform,
          log: this.log.line,
          shutdown: () => this.shutdownRunning(installedBinary(this.root, platform)),
          followSource: hostPath !== "",
        });
        binary = result.binary;
        if (!(await exists(binary))) {
          if (!hostPath || !(await exists(hostPath))) {
            throw new HostError(
              "internal",
              inWords("host.error.notInstalled", "The LEMON host program is not installed."),
            );
          }
          binary = hostPath;
        }
      }
      if (generation !== this.generation || this.disposed) return;
      const root = this.root;
      const make = (label: string, askAgain = false) =>
        new HostClient({
          binary,
          root,
          askAgain,
          log: (line) => this.log.line(label ? `${label}: ${line}` : line),
          startServe: () => startServe(hostCommand(binary, ["serve", "--root", root])),
        });
      const client = make("");
      this.client = client;
      this.watchClient = make("watch");
      // Its calls may be sent twice: they are reads, and `flow.refresh`, which only scans again.
      this.makeFlowClient = () => make("flow", true);
      this.sessionCalls = new SessionCalls(client, () => make("session"));
      this.journal = new Journal(client);
      this.log.line(`Root ${root}, host ${binary}`);
    } catch (error) {
      this.setStatus("unreachable", message(error));
      this.firstDone();
    }
    if (generation === this.generation && !this.disposed) this.scheduleConnect(0);
  }

  /** Send `shutdown` through a short-lived client so that a running host lets go of its binary. */
  private async shutdownRunning(binary: string): Promise<void> {
    const client = new HostClient({ binary, root: this.root });
    try {
      await client.call("shutdown", {}, 2000);
    } finally {
      await client.close();
    }
  }

  /** Refresh now: read what the host has beyond what the views hold, without waiting for the loop. */
  pollNow(): void {
    if (this.disposed || !this.client || !this.loop) return;
    if (this.delivery === "poll") {
      this.loop?.kick();
      return;
    }
    if (this.refreshing) {
      this.refreshAgain = true;
      return;
    }
    this.refreshing = true;
    const generation = this.generation;
    void (async () => {
      try {
        do {
          this.refreshAgain = false;
          const api = this.api(this.client);
          if (!api || generation !== this.generation) return;
          await catchUp(api, this.watchedStates());
        } while (this.refreshAgain && generation === this.generation);
      } catch (error) {
        this.log.line(`Could not refresh: ${message(error)}`);
      } finally {
        this.refreshing = false;
      }
    })();
  }

  // --- connection ---------------------------------------------------------------------------

  private setStatus(status: Status, reason = ""): void {
    if (this.status === status && this.reason === reason) return;
    if (this.status !== status || reason)
      this.log.line(`Host status: ${status}${reason ? ` (${reason})` : ""}`);
    this.status = status;
    this.reason = reason;
    this.emitter.fire();
  }

  private scheduleConnect(ms: number): void {
    if (this.disposed) return;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    const generation = this.generation;
    this.connectTimer = setTimeout(() => void this.connectCycle(generation), ms);
  }

  /** Says hello, opens the folders and starts the loop; tries again every 3 s until it works. */
  private async connectCycle(generation: number): Promise<void> {
    if (generation !== this.generation || !this.journal) return;
    try {
      await this.connect(generation);
    } catch (error) {
      if (generation === this.generation) this.fail(error);
    } finally {
      this.firstDone();
    }
    if (this.disposed || generation !== this.generation) {
      // start() ran while this attempt was in flight: its own attempt is queued.
      if (this.journal && !this.disposed) this.scheduleConnect(0);
      return;
    }
    if (!this.ready) this.scheduleConnect(NOT_READY_MS);
  }

  private fail(error: unknown): void {
    if (error instanceof HostError && error.answered) {
      this.log.line(`Host refused a request: ${error.message}`);
      return;
    }
    this.ready = false;
    this.setStatus("unreachable", message(error));
  }

  /** The `hello` of a connection: false when this host cannot serve the extension. */
  private async hello(client: HostClient): Promise<boolean> {
    const hello = (await client.call("hello", {}, 10_000)) as {
      protocol?: number;
      methods?: string[];
      host?: string;
      started?: string;
    };
    if (hello.protocol !== 1) {
      this.setStatus(
        "unsupported",
        inWords("host.error.protocol", "The host speaks another protocol. Update LEMON."),
      );
      return false;
    }
    if (!Array.isArray(hello.methods) || !hello.methods.includes("journal.since")) {
      this.setStatus(
        "unsupported",
        inWords("host.error.noJournal", "This host has no journal. Update LEMON."),
      );
      return false;
    }
    this.delivery = hello.methods.includes("journal.wait") ? "wait" : "poll";
    this.process = `${hello.host} ${hello.started}`;
    return true;
  }

  private async connect(generation: number): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.liveSince = Date.now();
    if (!(await this.hello(client))) return;
    if (generation !== this.generation) return;
    for (const state of this.stateList()) {
      await this.openState(state);
    }
    if (generation !== this.generation) return;
    this.ready = true;
    this.setStatus("connected");
    this.emitter.fire();
    this.startLoop(generation);
    void this.sendUnsent();
  }

  // --- the watch loop -----------------------------------------------------------------------

  /** The two calls of the loop on one of the connections. */
  private api(client: HostClient | null): WatchApi<Page> | null {
    if (!client) return null;
    return {
      wait: async (after, timeoutMs): Promise<WaitAnswer> => {
        const answer = (await client.call(
          "journal.wait",
          { after, timeoutMs },
          timeoutMs + WAIT_SLACK_MS,
        )) as Partial<WaitAnswer> | null;
        if (
          !answer ||
          typeof answer.seq !== "number" ||
          !Array.isArray(answer.changed) ||
          !answer.changed.every((id) => typeof id === "string")
        ) {
          throw new HostError(
            "internal",
            inWords("host.error.unknownForm", "The host answered journal.wait in an unknown form."),
          );
        }
        return { seq: answer.seq, changed: answer.changed };
      },
      since: (workspace, after, limit) =>
        client.call("journal.since", { workspace, after, limit }, 15_000) as Promise<Page>,
    };
  }

  private watchedOf(state: WorkspaceState): Watched<Page> | null {
    const id = state.id;
    if (!id) return null;
    return {
      id,
      last: () => state.after,
      apply: (page) => {
        const before = state.events[state.events.length - 1]?.seq ?? 0;
        // Events from before this connection began are history, not latency. They are tracked
        // before the merge, which tells the views, so that the stamp after it finds them.
        const fresh = page.events.filter((e) => e.seq > before && e.at >= this.liveSince);
        this.latency.track(
          id,
          fresh,
          (session) =>
            page.sessions.find((s) => s.id === session)?.origin ?? state.originOf(session),
        );
        state.apply(page);
        if (page.events.length > 0) storedHere(page.events);
      },
    };
  }

  private watchedStates(): Watched<Page>[] {
    this.syncFolders();
    const out: Watched<Page>[] = [];
    for (const state of this.stateList()) {
      const watched = this.watchedOf(state);
      if (watched) out.push(watched);
    }
    return out;
  }

  private startLoop(generation: number): void {
    this.loop?.stop();
    const api = this.api(this.delivery === "wait" ? this.watchClient : this.client);
    if (!api || generation !== this.generation) return;
    const loop = new WatchLoop<Page>({
      api,
      watched: () => this.watchedStates(),
      waitMs: WAIT_MS,
      ...(this.delivery === "poll"
        ? { poll: () => (vscode.window.state.focused ? POLL_FOCUSED_MS : POLL_UNFOCUSED_MS) }
        : {}),
      onAnswer: () => {
        if (generation !== this.generation) return;
        this.ready = true;
        this.setStatus("connected");
      },
      onFailure: (error, silentMs) => {
        if (generation !== this.generation) return;
        if (
          error instanceof HostError &&
          error.kind === "unsupported" &&
          this.delivery === "wait"
        ) {
          // The host named journal.wait and refuses it: serve it by the poll of section 5.1.
          this.log.line("The host refused journal.wait. Polling instead.");
          this.delivery = "poll";
          queueMicrotask(() => this.startLoop(generation));
          return;
        }
        if (error instanceof HostError && error.answered) {
          this.log.line(`Host refused a request: ${error.message}`);
          return;
        }
        if (silentMs >= UNREACHABLE_AFTER_MS) {
          this.ready = false;
          this.setStatus("unreachable", message(error));
        }
      },
      onReconnect: async () => {
        const client = this.client;
        if (client && generation === this.generation) {
          this.liveSince = Date.now();
          if (await this.hello(client)) {
            await this.openMissing(true);
            void this.sendUnsent();
          }
        }
      },
    });
    this.loop = loop;
    void loop.start();
  }

  // --- opening folders ----------------------------------------------------------------------

  /** Opens the folders the host has not opened yet (or failed to open), when their time is up. */
  private async openMissing(force = false): Promise<void> {
    if (!this.client) return;
    for (const state of this.stateList()) {
      if (state.workspace) continue;
      const key = state.folder.uri.toString();
      if (!force && Date.now() < (this.retryOpenAt.get(key) ?? 0)) continue;
      try {
        await this.openState(state);
      } catch (error) {
        this.log.line(`Could not open ${state.folder.name}: ${message(error)}`);
      }
    }
  }

  private async openState(state: WorkspaceState): Promise<void> {
    const journal = this.journal;
    if (!journal) return;
    let ws: Workspace & { tree?: string };
    try {
      ws = await journal.call("journal.open", { root: state.folder.path });
    } catch (error) {
      if (error instanceof HostError && error.answered) {
        this.log.line(`Could not open ${state.folder.name}: ${error.message}`);
        state.workspace = null;
        this.lookAgain();
        this.retryOpenAt.set(state.folder.uri.toString(), Date.now() + OPEN_RETRY_MS);
        this.scheduleOpenRetry();
        return;
      }
      throw error;
    }
    state.workspace = ws;
    state.checkout = checkoutOf(ws, state.folder.path, process.platform);
    // An answer of the connection before a restart opened nothing on this one.
    if (journal === this.journal) this.opened.add(state);
    this.lookAgain();
    this.retryOpenAt.delete(state.folder.uri.toString());
    const status = await journal.call("journal.status", {});
    // From the stored `lastOf` when the host holds events newer than the window (section 5.3).
    const window = Math.max(0, status.seq - INITIAL_WINDOW);
    const stored = this.storedLast(ws.id);
    const after = stored !== undefined && stored <= status.seq ? Math.min(window, stored) : window;
    const [sessions, episodes, decisions] = [
      await journal.call("journal.sessions", { workspace: ws.id, limit: 500 }),
      await journal.call("journal.episodes", { workspace: ws.id, limit: 500 }),
      await journal.call("journal.decisions", { workspace: ws.id }),
    ];
    state.load(sessions.sessions, episodes.episodes, decisions.decisions);
    state.after = after;
    const watched = this.watchedOf(state);
    const api = this.api(this.client);
    if (watched && api) await catchUp(api, [watched]);
    state.fire();
  }

  private scheduleOpenRetry(): void {
    if (this.openTimer || this.disposed) return;
    this.openTimer = setTimeout(() => {
      this.openTimer = null;
      void this.openMissing();
    }, OPEN_RETRY_MS);
  }

  // --- lastOf, stored per host (section 5.3) --------------------------------------------------

  private storedLast(workspace: string): number | undefined {
    const all = globalState(this.context).get<Record<string, Record<string, number>>>(LAST_KEY, {});
    const value = all[this.root]?.[workspace];
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  private storeLast(): void {
    if (!this.root) return;
    const mine: Record<string, number> = {};
    for (const state of this.states.values()) {
      if (state.id && state.after > 0) mine[state.id] = state.after;
    }
    if (Object.keys(mine).length === 0) return;
    const all = globalState(this.context).get<Record<string, Record<string, number>>>(LAST_KEY, {});
    const old = all[this.root] ?? {};
    if (Object.keys(mine).every((id) => old[id] === mine[id])) return;
    void globalState(this.context).update(LAST_KEY, { ...all, [this.root]: { ...old, ...mine } });
  }

  // --- recording ----------------------------------------------------------------------------

  /**
   * Tell the host what the person did, and return how many events it stored. While no host answers,
   * the record waits and goes to the next one that does, after those that wait already (section
   * 4.3). One the host refuses is logged. Never throws.
   */
  record(params: RecordParams): Promise<number> {
    const at = Date.now();
    const stored = this.lastRecord.then(() => this.recordNow(params, at));
    this.lastRecord = stored.catch(() => 0);
    return stored;
  }

  /**
   * Tells the host that the person started a command in a terminal, in its place among the records.
   * Only a host that answers now hears of it: it never waits with what no host took (section 4.11).
   * A host that does not know this is not asked again until it is another one. Never throws.
   */
  recordStart(payload: TerminalStart): Promise<void> {
    const told = this.lastRecord.then(() => this.startNow(payload));
    this.lastRecord = told.then(() => 0);
    return told;
  }

  private async startNow(payload: TerminalStart): Promise<void> {
    const journal = this.journal;
    if (!journal || !this.ready || this.unsent.size > 0) return;
    const { process } = this;
    if (this.withoutStarts === process) return;
    try {
      await journal.call("journal.record", { source: "terminalStart", payload }, 10_000);
    } catch (error) {
      if (error instanceof HostError && error.answered && error.message === UNKNOWN_SOURCE) {
        this.withoutStarts = process;
        this.log.line("This host does not take the start of a terminal command, only its end.");
      } else {
        this.log.line(`Could not tell the start of a terminal command: ${message(error)}`);
      }
    }
  }

  private async recordNow(params: RecordParams, at: number): Promise<number> {
    if (this.unsent.size === 0) {
      const stored = await this.tell(params);
      if (stored !== null) return stored;
    }
    const left = this.unsent.add(params, at);
    if (left > 0) this.log.line(`${left} of the oldest records were left out: no host took them.`);
    if (!this.unsentTimer) void this.sendUnsent();
    return 0;
  }

  /** The events the host stored of a record, 0 of one it refused, null when it did not answer. */
  private async tell(params: RecordParams, again = false): Promise<number | null> {
    const journal = this.journal;
    if (!journal) return null;
    try {
      const result = await journal.call("journal.record", params, 10_000);
      if (result.stored > 0) this.pollNow();
      return result.stored;
    } catch (error) {
      const refused = error instanceof HostError && error.answered;
      // One that waits is told every few seconds: the log has its first failure.
      if (refused || !again) this.log.line(`Could not record: ${message(error)}`);
      return refused ? 0 : null;
    }
  }

  /** Tells the host what it has not taken yet, oldest first, until it does not answer. */
  private async sendUnsent(): Promise<void> {
    if (this.unsentTimer) clearTimeout(this.unsentTimer);
    this.unsentTimer = null;
    if (this.sendingUnsent || this.disposed) return;
    this.sendingUnsent = true;
    try {
      for (let next = await this.unsent.next(); next; next = await this.unsent.next()) {
        if ((await this.tell(next.params, true)) === null) {
          if (!this.disposed)
            this.unsentTimer = setTimeout(() => void this.sendUnsent(), UNSENT_RETRY_MS);
          return;
        }
        next.done();
      }
    } finally {
      this.sendingUnsent = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.openTimer) clearTimeout(this.openTimer);
    if (this.unsentTimer) clearTimeout(this.unsentTimer);
    this.loop?.stop();
    this.storeLast();
    this.post.dispose();
    void this.client?.close();
    void this.watchClient?.close();
    void this.flowClient?.close();
    this.lookAgain();
    this.sessionCalls?.close();
    for (const s of this.subscriptions) s.dispose();
    for (const state of this.states.values()) state.dispose();
    this.emitter.dispose();
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
