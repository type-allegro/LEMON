// The window's link to the host of this computer (docs/desktop.md chapter 3). It decides which host
// the window works with (3.3), installs and starts it, starts it again when it went away (16.2),
// holds the window's lease (3.2), and says how the host is and when something in it changed. No
// import from Electron, so a test runs it with a real host.
import { existsSync } from "node:fs";
import type { ActionResult, HostProblem, HostState } from "../../shared/bridge.ts";
import type { Coded } from "../../shared/journal.ts";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import {
  HostClient,
  HostError,
  NobodyError,
  closedError,
  hostCommand,
  type ClientOptions,
} from "./client.ts";
import { Connections } from "./connections.ts";
import {
  GONE,
  notEnded,
  notFound,
  notOurs,
  processesOf,
  type HostProcess,
  type Processes,
} from "./end.ts";
import { buildOf, installBinary } from "./install.ts";
import { Lease, type Presence } from "./lease.ts";
import { CONTRACT, isOlder, meet } from "./meet.ts";
import { installedBinary } from "./paths.ts";
import { startServe, type Served } from "./serve.ts";
import { Starts } from "./starts.ts";
import { refusal } from "../update/words.ts";
import { compareVersions } from "./version.ts";
import { askWhy } from "./why.ts";
import { workOf, type Ask } from "./work.ts";

/** For how long a host that is there may be silent before it is asked again. */
const HELLO_MS = 5_000;
/** For how long it is asked again before the window says that it does not answer. */
const SILENT_MS = 20_000;
/** For how long a host that was asked to stop may take: its agents end first. */
const STOP_MS = 12_000;
/** The longest wait the host takes. */
const NEWS_MS = 20_000;
const ANSWER_MS = 15_000;
const LOOK_AGAIN_MS = 250;
const END_MS = 2_000;
/** How often an older host that this window cannot work with is asked whether its work is over. */
const OLDER_MS = 5_000;
/** What `lemonade-host why` says of records that a newer LEMON wrote. */
const NEWER_RECORDS = "start.failed.newer";
/** The host in the list of the system's own programs. */
const PROCESS = process.platform === "win32" ? "lemonade-host.exe" : "lemonade-host serve";
/** An older host without work that did not end when it was asked to. */
const STAYS: Coded = {
  code: "versions.older.stays",
  args: {},
  text: "It was asked to end and still runs. This window goes on when it has ended.",
};

type Hello = Result<"hello">;

/** What came of a question to the host that runs: nobody was there, or somebody who says nothing. */
type Heard<T> = { said: T } | "nobody" | "silent";
const saidOf = <T>(heard: Heard<T>): T | null => (typeof heard === "string" ? null : heard.said);

/** What `journal.wait` told. */
export interface News {
  seq: number;
  /** The projects with something new, `["*"]` for many. */
  changed: string[];
  /** The host is there for the first time, or again: nothing it said before may be left out. */
  first: boolean;
}

export interface LinkOptions {
  root: string;
  version: string;
  /** The host this window came with. */
  bundled: string;
  log: (line: string) => void;
  onState: (state: HostState) => void;
  /** `ask` asks on the connection that waits for news, which waits again when this is done. */
  onNews: (news: News, ask: Ask) => void | Promise<void>;
  /** The processes of this computer, unless a test has its own. */
  processes?: Processes;
  /** For how long a host that was asked to stop is waited for. Default `STOP_MS`. */
  stopMs?: number;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/**
 * The time for the waits of the link, which nobody sets: a wait of 5 s is 5 s also when the clock of
 * the computer is corrected meanwhile.
 */
const now = () => performance.now();
const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

const askOn =
  (client: HostClient, timeoutMs = ANSWER_MS): Ask =>
  <M extends LemonMethod>(method: M, params: Params<M>) =>
    client.call(method, params as Record<string, unknown>, timeoutMs) as Promise<Result<M>>;

export class HostLink {
  private readonly options: LinkOptions;
  private state: HostState = { state: "starting" };
  private binary = "";
  /** The window's program could not take the place of the one that is installed. */
  private isStuck = false;
  /** When the host started that somebody decided about (section 3.3). */
  private met: number | null = null;
  /** The process that the question of `End it` named, and the turn it was asked in. */
  private named: { turn: number; host: HostProcess } | null = null;
  private readonly starts = new Starts();
  private served: Served | null = null;
  /** The host that was started last has not said anything yet. */
  private isMute = false;
  private asks: Connections | null = null;
  private news: HostClient | null = null;
  private lease: Lease | null = null;
  private presence: Presence | null = null;
  private beginning: Promise<void> | null = null;
  /** Counts the beginnings: what an older one still does is not taken any more. */
  private turn = 0;
  private closed = false;
  /** The calls whose answer is not there yet, and what is done when the last of them has it. */
  private waiting = 0;
  private free: (() => void) | null = null;

  constructor(options: LinkOptions) {
    this.options = options;
  }

  get current(): HostState {
    return this.state;
  }

  /**
   * Finds or starts the host. Never rejects: the state says what happened. When the link waits
   * before it tries again, it tries at once.
   */
  start(): Promise<void> {
    if (this.closed || this.state.state === "ready") return Promise.resolve();
    this.starts.ask();
    if (this.state.state === "away") return Promise.resolve();
    return this.restart();
  }

  /** The older host that was asked to end and stays, null when the window has another one. */
  private get left() {
    const { state } = this;
    return state.state === "failed" && state.why?.code === STAYS.code ? state : null;
  }

  private get processes(): Processes {
    return this.options.processes ?? processesOf();
  }

  /** What the question of `End it` names (docs/desktop.md section 14.3). */
  async older(): Promise<ActionResult<"olderHost">> {
    const { left, turn } = this;
    if (!left) throw refusal("not_found", GONE);
    const [host, heard] = await Promise.all([
      this.processes.find(this.options.root).catch((error: unknown) => {
        this.options.log(`The processes could not be read: ${said(error)}`);
        return null;
      }),
      this.withRunning(workOf),
    ]);
    if (turn !== this.turn || (!host && heard === "nobody")) throw refusal("not_found", GONE);
    if (!host) throw refusal("not_found", notFound(PROCESS));
    this.named = { turn, host };
    return { version: left.version ?? "", process: host.pid, running: saidOf(heard) };
  }

  /**
   * Ends the process that the question named, and goes on with the window's own host. When it was gone,
   * the window goes on too, and the refusal says that nothing was ended.
   */
  async endOlder(): Promise<null> {
    const { named, turn } = this;
    if (named?.turn !== turn) throw refusal("not_found", this.left ? notFound(PROCESS) : GONE);
    const { pid } = named.host;
    const ending = await this.processes.end(named.host).catch((error: unknown) => {
      this.options.log(`The older host could not be ended: ${said(error)}`);
      return "stays" as const;
    });
    if (ending === "stays") throw refusal("internal", notEnded(pid));
    if (turn === this.turn) void this.start();
    if (ending === "gone") throw refusal("not_found", GONE);
    if (ending === "other") throw refusal("not_found", notOurs(pid));
    this.options.log(`The older host was ended: process ${pid}.`);
    return null;
  }

  /** One request. Rejects with a HostError. */
  call<M extends LemonMethod>(
    method: M,
    params: Params<M>,
    timeoutMs?: number,
  ): Promise<Result<M>> {
    if (!this.asks) return Promise.reject(closedError());
    const answer = this.asks.call(method, params as Record<string, unknown>, timeoutMs);
    this.waiting += 1;
    const over = () => {
      this.waiting -= 1;
      if (this.waiting === 0) this.free?.();
    };
    answer.then(over, over);
    return answer as Promise<Result<M>>;
  }

  /** What the lease says of the window. */
  present(presence: Presence): void {
    this.presence = presence;
    this.lease?.set(presence);
  }

  /** Ends the connections. The host ends by itself when no window needs it (section 3.2). */
  async close(): Promise<void> {
    this.closed = true;
    this.turn += 1;
    await this.leave();
    // A host that says nothing is not waited for.
    await Promise.race([this.beginning, wait(END_MS)]);
  }

  private restart(): Promise<void> {
    this.beginning ??= this.begin((this.turn += 1)).finally(() => (this.beginning = null));
    return this.beginning;
  }

  private say(state: HostState): void {
    if (this.closed || JSON.stringify(state) === JSON.stringify(this.state)) return;
    this.state = state;
    this.options.onState(state);
  }

  /** `version`: of the host that does not fit. `why`: what the host says of itself. */
  private fail(reason: HostProblem, version?: string, why: Coded | null = null): void {
    void this.leave();
    this.say({
      state: "failed",
      reason,
      ...(version === undefined ? {} : { version }),
      ...(why && { why }),
    });
    if (reason === "olderHost") void this.outlast(this.turn);
  }

  private async leave(): Promise<void> {
    const { asks, news, lease } = this;
    this.asks = this.news = this.lease = this.free = null;
    await Promise.all([lease?.end(), news?.close(true), asks?.close()]);
  }

  private connect(options: Partial<ClientOptions> = {}): HostClient {
    const { root, log } = this.options;
    const { binary } = this;
    return new HostClient({
      binary,
      root,
      log,
      backoffMs: 50,
      maxBackoffMs: LOOK_AGAIN_MS,
      ...options,
    });
  }

  /** What the host that runs says to `body`. */
  private async withRunning<T>(body: (ask: Ask) => Promise<T>): Promise<Heard<T>> {
    const client = this.connect({ patient: false });
    try {
      return { said: await body(askOn(client, HELLO_MS)) };
    } catch (error) {
      return error instanceof NobodyError ? "nobody" : "silent";
    } finally {
      await client.close(true);
    }
  }

  private async begin(turn: number): Promise<void> {
    const { root, version, bundled } = this.options;
    const own = installedBinary(root, process.platform);
    await this.leave();
    this.say({ state: "starting" });
    this.binary = existsSync(bundled) ? bundled : own;
    if (!existsSync(this.binary)) return this.fail("missing");

    const window = { version, build: buildOf(bundled) };
    const heard = await this.withRunning(async (ask) => {
      const hello = await ask("hello", {});
      // A host that does not say how much runs may have work: it is not stopped.
      const works = isOlder(window, hello) && (await workOf(ask).catch(() => 1)) > 0;
      return { hello, meeting: meet(window, hello, works) };
    });
    if (turn !== this.turn) return;
    if (heard === "silent") return this.outwait(turn);
    const running = saidOf(heard);
    this.met = running?.hello.started ?? null;
    const meeting = running?.meeting;
    if (meeting === "newerHost" || meeting === "olderHost")
      return this.fail(meeting, running?.hello.version);
    if (running && meeting === "replace") {
      const { hello } = running;
      this.options.log(`Replacing the running host ${hello.version}.`);
      const gone = await this.stop(hello.started);
      if (turn !== this.turn) return;
      if (!gone) return this.fail("olderHost", hello.version, STAYS);
    }
    if (meeting === undefined || meeting === "own" || meeting === "replace") {
      const problem = await this.install();
      if (turn !== this.turn) return;
      if (problem) return this.fail(problem);
    } else if (existsSync(own)) this.binary = own;
    await this.reach(turn, meeting === "later");
  }

  /**
   * A host that says nothing may work: nothing is installed over it and none is started beside it. The
   * window looks at it anew when it answers again or is gone (section 3.3).
   */
  private async outwait(turn: number): Promise<void> {
    for (const end = now() + SILENT_MS; now() < end;) {
      await wait(LOOK_AGAIN_MS);
      if (turn !== this.turn) return;
      const heard = await this.withRunning((ask) => ask("hello", {}));
      if (turn !== this.turn) return;
      if (heard !== "silent") return this.begin(turn);
    }
    const why = await this.askWhy();
    if (turn === this.turn) this.fail("silent", undefined, why);
  }

  /** What keeps a host from starting, in its own words. */
  private async askWhy(): Promise<Coded | null> {
    const why = await askWhy(hostCommand(this.binary, ["why", "--root", this.options.root]));
    if (why) this.options.log(`The host does not start: ${why.text}`);
    return why;
  }

  /** Puts the window's host into `<root>/bin`, unless a newer one is there. */
  private async install(): Promise<HostProblem | null> {
    const { root, version, bundled, log } = this.options;
    const { binary, action } = await installBinary({
      bundled,
      root,
      version,
      platform: process.platform,
      log,
      // Windows does not replace a program that runs.
      shutdown: async () => void (await this.withRunning((ask) => ask("shutdown", {}))),
    });
    if (!existsSync(binary)) return action === "missing" ? "missing" : "install";
    this.binary = binary;
    this.isStuck = action === "failed";
    return null;
  }

  /**
   * Asks the running host to stop and waits until it is gone. Returns whether it is: one that says
   * nothing any more is not.
   */
  private async stop(started: number): Promise<boolean> {
    await this.withRunning((ask) => ask("shutdown", {}));
    const { stopMs = STOP_MS } = this.options;
    for (const end = now() + stopMs; now() < end; await wait(50)) {
      const heard = await this.withRunning((ask) => ask("hello", {}));
      const hello = saidOf(heard);
      if (heard === "nobody" || (hello && hello.started !== started)) return true;
    }
    return false;
  }

  /**
   * An older host this window cannot speak with works on, or does not end. The window connects when it
   * is gone, and shows the same until then.
   */
  private async outlast(turn: number): Promise<void> {
    for (;;) {
      await wait(OLDER_MS);
      if (turn !== this.turn) return;
      const heard = await this.withRunning(async (ask) => {
        const { started } = await ask("hello", {});
        return { started, works: await workOf(ask).catch(() => 1) };
      });
      if (turn !== this.turn) return;
      const host = saidOf(heard);
      let isGone = heard === "nobody" || (host !== null && host.started !== this.met);
      if (!isGone && host?.works === 0) isGone = await this.stop(host.started);
      if (turn !== this.turn) return;
      if (isGone) return void this.restart();
    }
  }

  /**
   * An older host whose work is over goes, but not under a call: the one that ended the work can
   * still wait for its answer. Then the host is asked again as soon as nothing waits. Returns whether
   * it goes now.
   */
  private replace(turn: number): boolean {
    if (this.waiting === 0) {
      void this.restart();
      return true;
    }
    this.free = () => {
      this.free = null;
      void this.lookAgain(turn);
    };
    return false;
  }

  /** On a connection of its own: the one of the news waits for the next change. */
  private async lookAgain(turn: number): Promise<void> {
    const works = saidOf(await this.withRunning((ask) => workOf(ask).catch(() => 1)));
    if (works === 0 && turn === this.turn) this.replace(turn);
  }

  /** Connects to the host, which is started when none answers, and listens to it. */
  private async reach(turn: number, later: boolean): Promise<void> {
    const news = this.connect({
      serveIntervalMs: 0,
      startServe: () => this.nobody(turn, news),
    });
    this.news = news;
    const hello = await this.hello(turn, news);
    if (turn !== this.turn || !hello) return;
    if (hello === "unknown") return this.begin(turn);
    // Nobody waits for the news: the window has its host now.
    void this.listen(turn, news, later);
  }

  /**
   * Whether nobody decided about this host and it is not the program this window starts: one that said
   * nothing while the window looked for it, and works again. Asked once for each host.
   */
  private isUnknown({ started, build }: Hello): boolean {
    if (started === this.met) return false;
    this.met = started;
    return build !== buildOf(this.binary);
  }

  /**
   * The first answer of the host. Null when this turn is over, or the link gave up; `unknown` when
   * somebody has to decide about this host first (section 3.3).
   */
  private async hello(turn: number, news: HostClient): Promise<Hello | "unknown" | null> {
    for (;;) {
      const hello = await askOn(news, HELLO_MS)("hello", {}).catch(() => null);
      if (turn !== this.turn || this.news !== news) return null;
      if (hello) {
        this.isMute = false;
        this.starts.answered();
        if (this.isUnknown(hello)) return "unknown";
        if (hello.app !== CONTRACT) {
          const older = compareVersions(hello.version, this.options.version) < 0;
          // The old program was started again because the window's own could not take its place.
          if (older && this.isStuck) this.fail("install");
          else this.fail(older ? "olderHost" : "newerHost", hello.version);
          return null;
        }
        this.asks ??= new Connections((askAgain) => this.connect({ askAgain }));
        this.attach(hello.started);
        this.say({ state: "ready", version: hello.version });
        return hello;
      }
      // One that holds the lock and says nothing counts as one that is not there.
      await this.nobody(turn, news);
      if (this.news !== news) return null;
    }
  }

  private attach(started: number): void {
    if (this.lease) return this.lease.again(started);
    const { version, log } = this.options;
    // The lease has its own time for the next try.
    const connect = () => this.connect({ patient: false });
    this.lease = new Lease({ connect, pid: process.pid, version, log });
    if (this.presence) this.lease.set(this.presence);
    this.lease.begin();
  }

  /** Nobody answers: starts a host when it is time for it, and says so. */
  private async nobody(turn: number, news: HostClient): Promise<void> {
    if (turn !== this.turn || this.news !== news) return;
    if (this.state.state === "ready") {
      this.say({ state: "away" });
      this.lease?.lost();
      // What was asked of the host that is gone is refused; what is asked now waits for the next.
      void this.asks?.close();
      this.asks = new Connections((askAgain) => this.connect({ askAgain }));
    }
    const next = this.starts.look(now(), this.served?.runs() ?? false);
    const { root, log } = this.options;
    if (next === "wait") return;
    // One that ended without a word can say why, and it can be something that no other start changes.
    if (next === "stop" || this.isMute) {
      const why = await this.askWhy();
      if (turn !== this.turn || this.news !== news) return;
      if (why?.code === NEWER_RECORDS) return this.fail("newerHost", undefined, why);
      if (next === "stop") return this.fail("silent", undefined, why);
    }
    log("No LEMON host is running for this root. Starting one.");
    this.isMute = true;
    // Windows takes a moment to say whether it could start.
    this.served = { runs: () => true };
    try {
      const serve = ["serve", "--root", root, "--window", "on"];
      this.served = await startServe(hostCommand(this.binary, serve));
    } catch (error) {
      this.served = null;
      log(`The host could not be started: ${said(error)}`);
    }
  }

  /** One answer the host refuses does not stop the news. */
  private async tell(news: News, ask: Ask): Promise<void> {
    try {
      await this.options.onNews(news, ask);
    } catch (error) {
      if (error instanceof HostError && !error.answered) throw error;
      this.options.log(`The news could not be read: ${said(error)}`);
    }
  }

  /** Waits for changes for as long as this turn lasts. `later`: the host is replaced when its work is over. */
  private async listen(turn: number, news: HostClient, later: boolean): Promise<void> {
    const ask = askOn(news, NEWS_MS + ANSWER_MS);
    const here = () => turn === this.turn && this.news === news;
    let after = 0;
    let first = true;
    while (here()) {
      try {
        const { seq, changed } = await ask("journal.wait", {
          after,
          timeoutMs: first ? 0 : NEWS_MS,
        });
        if (!here()) return;
        if (first || seq !== after) await this.tell({ seq, changed, first }, ask);
        if (later && here() && (await workOf(ask)) === 0 && here() && this.replace(turn)) return;
        after = seq;
        first = false;
      } catch (error) {
        if (!here()) return;
        this.options.log(`No news: ${said(error)}`);
        if (error instanceof HostError && !error.answered) {
          const hello = await this.hello(turn, news);
          if (hello === "unknown") return void this.restart();
          if (!hello) return;
          first = true;
        } else await wait(LOOK_AGAIN_MS);
      }
    }
  }
}
