// `LemonClient`: the TypeScript SDK of docs/extension.md section 21.2.
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { LemonMethod, Params, Result } from "./shared/host.js";
import type { Decision, IngestEvent, JournalSince, Session } from "./shared/journal.js";
import { LemonError, Spawner, type ConnectOptions, type Peer } from "./link.js";

/** An event of `lemon.log`: the kinds of `journal.ingest`, and `note` for an assumption. */
export type LogEvent =
  | IngestEvent
  | {
      kind: "note";
      summary: string;
      at?: number;
      detail: { key: string; value: string; why?: string; paths?: string[] };
      files?: string[];
    };

export interface WatchOptions {
  /** A workspace: its folder, or the ID the host gave it. */
  workspace: string;
  /** Events with a `seq` above this arrive. Default: what the host holds now. */
  after?: number;
  /** Ends the iteration. */
  signal?: AbortSignal;
  /** Events one `journal.since` page holds, 1 to 1000. Default 1000. */
  limit?: number;
}

/** Reads that may be sent again after a reconnect without any effect the second time. */
const REPEATABLE =
  /^(hello|host\.status|journal\.(status|workspaces|since|wait|sessions|session|episodes|episode|blame|version|decisions|map|open)|usage\.show|flow\.[a-z]+|transcript\.(list|status))$/;
/** Waits before the next try after a failure: 250 ms, 1 s, then 2 s (section 5.3). */
const RETRY_MS = [250, 1000, 2000];
/** How long one `journal.wait` waits. The host answers sooner when anything changes. */
const WAIT_MS = 5000;

function empty(batch: JournalSince): boolean {
  return (
    batch.events.length === 0 &&
    batch.sessions.length === 0 &&
    batch.episodes.length === 0 &&
    batch.decisions.length === 0 &&
    batch.steps.length === 0 &&
    batch.approvals.length === 0 &&
    batch.questions.length === 0 &&
    batch.runs.length === 0 &&
    batch.flow === null
  );
}

export class LemonClient {
  private readonly spawner: Spawner;
  private readonly requestTimeoutMs: number;
  private peer: Peer | null = null;
  private opening: Promise<Peer> | null = null;
  private closed = false;
  private readonly stops = new Set<() => void>();
  private readonly ids = new Map<string, string>();
  private readonly roots = new Map<string, string>();

  private constructor(options: ConnectOptions) {
    this.spawner = new Spawner(options);
    this.requestTimeoutMs = options.requestTimeoutMs ?? 35_000;
  }

  /**
   * Connects to the host of the root, starting it when none runs (local only). Rejects with a
   * `LemonError` when no host can be reached.
   */
  static async connect(options: ConnectOptions = {}): Promise<LemonClient> {
    const client = new LemonClient(options);
    await client.ensure();
    return client;
  }

  /** The folder of the data this client talks to. */
  get root(): string {
    return this.spawner.root;
  }

  private ensure(): Promise<Peer> {
    if (this.closed) {
      return Promise.reject(
        new LemonError("The connection to the LEMON host was closed.", "closed"),
      );
    }
    if (this.peer && !this.peer.closed) return Promise.resolve(this.peer);
    this.opening ??= this.spawner
      .connect((ended) => {
        if (this.peer === ended) this.peer = null;
      })
      .then((peer) => {
        this.peer = peer;
        if (this.closed) peer.close();
        return peer;
      })
      .finally(() => {
        this.opening = null;
      });
    return this.opening;
  }

  /** Any method of the host, typed by the method maps of `extension/src/shared`. */
  call<M extends LemonMethod>(method: M, params: Params<M>): Promise<Result<M>>;
  call(method: string, params?: unknown): Promise<unknown>;
  async call(method: string, params: unknown = {}): Promise<unknown> {
    const again =
      REPEATABLE.test(method) || (params as { change?: unknown } | null)?.change !== undefined;
    const waits = (params as { timeoutMs?: unknown } | null)?.timeoutMs;
    const timeout = this.requestTimeoutMs + (typeof waits === "number" ? waits : 0);
    for (let attempt = 0; ; attempt++) {
      const peer = await this.ensure();
      try {
        return await peer.send(method, params, timeout);
      } catch (error) {
        const dropped = error instanceof LemonError && error.code === "dropped";
        if (!dropped || !again || attempt > 0 || this.closed) throw error;
        if (this.peer === peer) this.peer = null;
      }
    }
  }

  /** `journal.status`: the journal, the spool, the daemon link and the OTLP receiver. */
  status(): Promise<Result<"journal.status">> {
    return this.call("journal.status", {});
  }

  /** `journal.sessions` of a workspace (its folder or ID), newest first. */
  async sessions(query: {
    workspace: string;
    limit?: number;
    before?: number;
  }): Promise<{ sessions: Session[] }> {
    const workspace = await this.workspaceId(query.workspace);
    return this.call("journal.sessions", {
      workspace,
      limit: query.limit ?? 50,
      ...(query.before === undefined ? {} : { before: query.before }),
    });
  }

  /** The decision ledger of a workspace. */
  async decisions(query: { workspace: string }): Promise<{ decisions: Decision[] }> {
    return this.call("journal.decisions", { workspace: await this.workspaceId(query.workspace) });
  }

  /**
   * Records events of an external tool (`journal.ingest`): one session per `(tool, session)`,
   * one episode per `prompt` event. The same `change` twice stores once; the SDK makes one when
   * none is given, so a call that is sent again after a dropped connection stores once as well.
   */
  async log(entry: {
    workspace: string;
    tool: string;
    session: string;
    events: LogEvent[];
    change?: string;
  }): Promise<Result<"journal.ingest">> {
    const workspace = await this.workspaceRoot(entry.workspace);
    return this.call("journal.ingest", {
      workspace,
      tool: entry.tool,
      session: entry.session,
      events: entry.events as IngestEvent[],
      change: entry.change ?? randomUUID(),
    });
  }

  /** The Why answer of a line (`why_line`): who wrote it, in which work and why. */
  async why(query: { workspace: string; path: string; line: number }): Promise<WhyAnswer> {
    const cwd = await this.workspaceRoot(query.workspace);
    const client = { name: "lemon-sdk", version: "0.2" };
    const answer = (await this.call("mcp.call", {
      tool: "why_line",
      arguments: { path: query.path, line: query.line },
      client,
      link: { cwd, client, ancestry: [] },
    })) as unknown as WhyAnswer & { error?: string };
    if (typeof answer.error === "string") throw new LemonError(answer.error, "invalid");
    return answer;
  }

  /**
   * Batches of what changed in a workspace, in order, as they happen: every `journal.since`
   * page that holds anything. After a dropped connection it reconnects and resumes from the last
   * `seq` it delivered, so nothing is delivered twice and nothing is missed.
   */
  async *watch(options: WatchOptions): AsyncGenerator<JournalSince, void, undefined> {
    const limit = options.limit ?? 1000;
    const stopped = () => options.signal?.aborted === true || this.closed;
    const end = new Promise<"stop">((resolve) => {
      const stop = () => resolve("stop");
      options.signal?.addEventListener("abort", stop, { once: true });
      this.stops.add(stop);
    });
    try {
      const workspace = await this.retrying(() => this.workspaceId(options.workspace), stopped);
      const first = await this.retrying(() => this.status(), stopped);
      if (workspace === undefined || first === undefined) return;
      let heard = first.seq;
      let cursor = options.after ?? heard;
      while (!stopped()) {
        const page = await this.retrying<JournalSince>(
          () => this.call("journal.since", { workspace, after: cursor, limit }),
          stopped,
        );
        if (!page) return;
        if (!empty(page)) yield page;
        cursor = Math.max(cursor, page.last);
        if (page.events.length >= limit) continue;
        const waited = await Promise.race([
          this.retrying<Result<"journal.wait">>(
            () => this.call("journal.wait", { after: heard, timeoutMs: WAIT_MS }),
            stopped,
          ),
          end,
        ]);
        if (waited === "stop" || waited === undefined) return;
        heard = Math.max(heard, waited.seq);
      }
    } finally {
      for (const stop of this.stops) {
        if (!options.signal || options.signal.aborted) this.stops.delete(stop);
      }
    }
  }

  /** Runs `step`, again after 250 ms, 1 s and then every 2 s while the connection fails. */
  private async retrying<T>(
    step: () => Promise<T>,
    stopped: () => boolean,
  ): Promise<T | undefined> {
    for (let attempt = 0; ; attempt++) {
      if (stopped()) return undefined;
      try {
        return await step();
      } catch (error) {
        const transient =
          error instanceof LemonError &&
          ["dropped", "timeout", "link", "unreachable", "nohost"].includes(error.code);
        if (!transient || stopped()) {
          if (stopped()) return undefined;
          throw error;
        }
        await delay(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] ?? 2000);
      }
    }
  }

  /** The ID of a workspace given as a folder or as the ID itself. */
  private async workspaceId(workspace: string): Promise<string> {
    if (!isAbsolute(workspace)) return workspace;
    const known = this.ids.get(workspace);
    if (known) return known;
    let id: string | undefined;
    if (this.spawner.remote) {
      const all = await this.call("journal.workspaces", {});
      const wanted = norm(workspace);
      id = all.workspaces
        .filter((ws) => wanted === norm(ws.root) || wanted.startsWith(`${norm(ws.root)}/`))
        .sort((a, b) => b.root.length - a.root.length)[0]?.id;
      if (!id) throw new LemonError("That folder is not a workspace of that host.", "not_found");
    } else {
      id = (await this.call("journal.open", { root: workspace })).id;
    }
    this.ids.set(workspace, id);
    this.roots.set(id, workspace);
    return id;
  }

  /** The folder of a workspace given as a folder or as its ID. */
  private async workspaceRoot(workspace: string): Promise<string> {
    if (isAbsolute(workspace)) return workspace;
    const known = this.roots.get(workspace);
    if (known) return known;
    const all = await this.call("journal.workspaces", {});
    const found = all.workspaces.find((ws) => ws.id === workspace);
    if (!found) throw new LemonError("That workspace is not known to the host.", "not_found");
    this.roots.set(workspace, found.root);
    return found.root;
  }

  /** Ends the connection and every `watch`. */
  close(): void {
    this.closed = true;
    for (const stop of this.stops) stop();
    this.stops.clear();
    this.peer?.close();
    this.peer = null;
  }
}

const norm = (path: string): string => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

/** The answer of `lemon.why`. */
export interface WhyAnswer {
  known: boolean;
  unattributed: boolean;
  actor: string | null;
  episode: { number: number; title: string } | null;
  at: number | null;
  confidence: unknown;
  prompt: string | null;
  message: string | null;
  steps: { kind: string; text: string; provenance: string }[];
  decisions: { key: string; value: string; status: string }[];
}
