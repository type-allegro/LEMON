// The paired computers of this one (docs/desktop.md section 10.9): one connection to the host of each
// while the window is open, the calls that go there, and pairing, which the host of this computer does.
// What a connection does next is decided in connection.ts, and what goes on over it beside the calls of
// the page is in together.ts. No import from Electron, and the clock, the host and the programs are
// given, so a test runs it as it is.
import { randomBytes, randomUUID } from "node:crypto";
import type { NetworkInterfaceInfo } from "node:os";
import type { Far, PairOffer, Paired } from "../../shared/app.ts";
import type { BridgeEvent, Computer } from "../../shared/bridge.ts";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import { HostError, type ErrorKind, type SpawnFn } from "../host/client.ts";
import type { Presence } from "../host/lease.ts";
import type { News } from "../host/link.ts";
import { inWords, refusalOf, refusalText } from "../host/refusal.ts";
import { CLOCK, type Clock } from "../update/updates.ts";
import { coded, refusal } from "../update/words.ts";
import { addressesOf, nameOf } from "./addresses.ts";
import { startClient, type Client } from "./client.ts";
import {
  isRef,
  newConnection,
  refOf,
  step,
  type Connection,
  type Effect,
  type Heard,
  type Refused,
  type Reply,
  type Whose,
} from "./connection.ts";
import type { OwnConnection } from "./own.ts";
import { Seen } from "./seen.ts";
import { Together } from "./together.ts";
import {
  AwayError,
  NOT_PAIRED,
  NO_NETWORK,
  notConnected,
  notServed,
  tooMany,
  whyOf,
} from "./words.ts";

/** How often the list is read while an offer is open: another computer can join it at any time. */
const OFFER_MS = 1_000;
/** When the list is read again that could not be read. */
const AGAIN_MS = 5_000;
/** For how long the clients are waited for when the window closes. */
const CLOSE_MS = 3_000;

const KINDS: ReadonlySet<string> = new Set<ErrorKind>([
  "invalid",
  "not_found",
  "stale",
  "conflict",
  "unsupported",
  "damaged",
  "internal",
]);

/** Asks the host of this computer. */
export type AskHost = <M extends LemonMethod>(method: M, params: Params<M>) => Promise<Result<M>>;

export type Shown = Omit<Extract<BridgeEvent, { type: "computers" }>, "type">;

export interface ComputersOptions {
  root: string;
  /** Where it is kept when each computer was seen last. */
  file: string;
  /** The program of the host, which can be another one after an update of LEMON. */
  binary: () => string;
  ask: AskHost;
  /** Opens a connection to the host of this computer, beside those on which the page asks. */
  connect: () => OwnConnection;
  /** This program, as a paired computer hears of it. */
  pid: number;
  version: string;
  /** What the system says of this computer. */
  hostname: () => string;
  interfaces: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  send: (shown: Shown) => void;
  /** Something changed at a paired computer, or it is connected again. */
  onNews: (computer: string, seq: number) => void;
  log: (line: string) => void;
  clock?: Clock;
  spawn?: SpawnFn;
}

interface Entry {
  paired: Paired;
  connection: Connection;
  clients: Map<number, Client>;
  callOff: () => void;
}

interface Waiter {
  name: string;
  resolve: (result: unknown) => void;
  reject: (why: Error) => void;
}

/** Why a call is not asked, for the page. */
function refusedFor(why: Refused, name: string): Error {
  switch (why) {
    case "away":
      return new AwayError(notConnected(name));
    case "unsupported":
      return refusal("unsupported", notServed(name));
    case "many":
      return refusal("invalid", tooMany(name));
    case "large":
      return refusal("invalid", coded("host.error.tooLarge", "The request is too large."));
    case "notJson":
      return refusal(
        "invalid",
        coded("host.error.notJson", "The request cannot be written as JSON."),
      );
  }
}

/** What the other host refused, with its kind and its code, as `HostClient` tells that of this one. */
function refusalIn({ message, data }: Extract<Reply, { ok: false }>): HostError {
  const kind = KINDS.has(data.kind as string) ? (data.kind as ErrorKind) : "internal";
  const text =
    refusalText(data, message) ||
    inWords("host.error.refused", "LEMON’s background program refused this.");
  const { code, args } = refusalOf(data);
  return new HostError(kind, text, true, code, args);
}

export class Computers {
  private readonly options: ComputersOptions;
  private readonly clock: Clock;
  private readonly seen: Seen;
  private readonly together: Together;
  /** The name this computer has on the others, null until its host said its key. */
  private self: Far | null = null;
  /** Counts the hosts of this computer: the answer of an earlier one is not taken. */
  private hosts = 0;
  private callOffHello: () => void = () => undefined;
  private readonly prefix = randomBytes(4).toString("hex");
  private entries = new Map<string, Entry>();
  private offered: PairOffer | null = null;
  private readonly waiters = new Map<number, Waiter>();
  private calls = 0;
  /** Counts the questions for the list: the answer to an earlier one is not taken. */
  private looks = 0;
  private callOffLook: () => void = () => undefined;
  private told = "";
  /** The host said which computers are paired. */
  private isKnown = false;
  private hasEnded = false;

  constructor(options: ComputersOptions) {
    this.options = options;
    this.clock = options.clock ?? CLOCK;
    this.seen = new Seen(options.file, options.log);
    const { connect, pid, version, onNews, log } = options;
    this.together = new Together({
      clock: this.clock,
      connect,
      pid,
      version,
      onNews,
      log,
      ask: (ref, method, params, whose) => this.call(ref, method, params, whose),
      paired: () => new Map([...this.entries].map(([ref, { paired }]) => [ref, paired.name])),
    });
  }

  /** What the page shows: for one that begins to listen. */
  get current(): Shown {
    const computers = [...this.entries.values()].map(shownOf);
    return { computers, offer: this.offered, self: this.self };
  }

  /** The host of this computer is there, or it is gone. Never rejects. */
  async hostIs(isThere: boolean): Promise<void> {
    if (this.hasEnded) return;
    const turn = (this.hosts += 1);
    this.callOffHello();
    if (!isThere) return this.together.ownIs(null);
    const isLast = () => turn === this.hosts && !this.hasEnded;
    try {
      const { host, methods } = await this.options.ask("hello", {});
      if (!isLast()) return;
      this.self = { computer: refOf(host), name: nameOf(this.options.hostname()) };
      this.together.ownIs({ self: this.self, methods: new Set(methods) });
      this.tell();
    } catch {
      if (isLast()) this.callOffHello = this.clock.later(AGAIN_MS, () => void this.hostIs(true));
    }
  }

  /** The host of this computer has news. */
  ownNews(news: News): void {
    this.together.hear(news);
  }

  /** What the window is now, for the paired computers. */
  present(presence: Presence): void {
    this.together.present(presence);
  }

  /**
   * Reads which computers are paired, connects to the new ones and lets go of the others. For a host
   * that is there now, and after everything that can change the list. Never rejects.
   */
  async look(): Promise<void> {
    const look = (this.looks += 1);
    this.callOffLook();
    const isLast = () => look === this.looks && !this.hasEnded;
    try {
      const { computers, offer } = await this.options.ask("pair.list", {});
      if (isLast()) this.take(computers, offer);
    } catch (error) {
      if (!isLast()) return;
      this.expire();
      // A host from before pairing has no such list, and never will.
      const isOld = error instanceof HostError && error.answered && error.kind === "unsupported";
      if (!isOld) this.lookIn(this.offered ? OFFER_MS : AGAIN_MS);
    }
  }

  /** One request to the host of a paired computer. */
  call(
    ref: string,
    method: string,
    params: Record<string, unknown>,
    whose: Whose = "page",
  ): Promise<unknown> {
    const entry = this.entries.get(ref);
    if (!entry) return Promise.reject(refusal("not_found", NOT_PAIRED));
    return new Promise((resolve, reject) => {
      const call = (this.calls += 1);
      this.waiters.set(call, { name: entry.paired.name, resolve, reject });
      this.hear(entry, { is: "call", call, method, params, whose });
    });
  }

  /** Shows this computer to another one. `replace`: the paired one whose place the new one takes. */
  async offer(replace?: string): Promise<PairOffer> {
    const { hostname, interfaces } = this.options;
    const addresses = addressesOf(interfaces());
    if (addresses.length === 0) throw refusal("conflict", NO_NETWORK);
    const name = nameOf(hostname());
    const offer = await this.pair("pair.offer", {
      name,
      addresses,
      ...(replace && { replace }),
    });
    this.offered = offer;
    this.tell();
    void this.look();
    return offer;
  }

  async cancel(): Promise<null> {
    await this.pair("pair.cancel", {});
    this.offered = null;
    this.tell();
    void this.look();
    return null;
  }

  /** Pairs with the computer that shows this address and this code. */
  async join(asked: { address: string; code: string; replace?: string }): Promise<Computer> {
    const { address, code, replace } = asked;
    const name = nameOf(this.options.hostname());
    const paired = await this.pair("pair.join", {
      name,
      address,
      code,
      ...(replace && { replace }),
      change: `pair-${randomUUID()}`,
    });
    // It can be one that was paired before, with a pairing that is another one now.
    if (!this.hasEnded) this.adopt(paired);
    this.tell();
    await this.look();
    const entry = this.entries.get(paired.ref);
    return entry ? shownOf(entry) : { ...paired, state: "away", why: null, seen: null };
  }

  /** Forgets a computer on this one. */
  async remove(ref: string): Promise<null> {
    await this.pair("pair.remove", { ref, change: `unpair-${randomUUID()}` });
    const entry = this.entries.get(ref);
    if (entry) this.drop(entry);
    this.tell();
    void this.look();
    return null;
  }

  private async pair<M extends LemonMethod>(method: M, params: Params<M>): Promise<Result<M>> {
    try {
      return await this.options.ask(method, params);
    } catch (error) {
      // It can be done all the same, when only its answer was lost.
      void this.look();
      throw error;
    }
  }

  /** The window closes. Resolves when no client is left. */
  async end(): Promise<void> {
    this.keepSeen();
    this.hasEnded = true;
    this.callOffLook();
    this.callOffHello();
    const clients = [...this.entries.values()].flatMap(({ clients }) => [...clients.values()]);
    // Before the computers go: what is carried to them is answered here.
    const together = this.together.end();
    for (const entry of [...this.entries.values()]) this.drop(entry);
    let callOff = () => undefined as void;
    const late = new Promise<void>((done) => (callOff = this.clock.later(CLOSE_MS, done)));
    await Promise.race([Promise.all([together, ...clients.map(({ gone }) => gone)]), late]);
    callOff();
  }

  // ---- the list -------------------------------------------------------------------------------

  private take(computers: readonly Paired[], offer: PairOffer | null): void {
    const before = this.offered;
    // An offer that is gone before its time was joined, by one that can be in the list already.
    const isJoined = before !== null && offer === null && this.clock.now() < before.until;
    this.offered = offer;
    this.isKnown = true;
    const known = this.entries;
    // Its name is part of a path.
    const listed = computers.filter(({ ref }) => isRef(ref));
    const refs = new Set(listed.map(({ ref }) => ref));
    for (const [ref, entry] of [...known]) if (!refs.has(ref)) this.drop(entry);
    for (const paired of listed) {
      const entry = known.get(paired.ref);
      const isRenewed =
        !entry ||
        entry.paired.address !== paired.address ||
        (isJoined && entry.connection.phase !== "connected");
      if (isRenewed) this.adopt(paired);
      else entry.paired = paired;
    }
    // In the order of the host.
    this.entries = new Map(listed.map(({ ref }) => [ref, this.entries.get(ref)!]));
    this.keepSeen();
    this.tell();
    if (offer) this.lookIn(OFFER_MS);
  }

  /** Connects to a computer that was paired now, also when it was paired before. */
  private adopt(paired: Paired): void {
    let entry = this.entries.get(paired.ref);
    if (entry) entry.paired = paired;
    else {
      const { ref } = paired;
      const connection = newConnection(ref, `win-${this.prefix}`, this.seen.of(ref));
      entry = { paired, connection, clients: new Map(), callOff: () => undefined };
      this.entries.set(ref, entry);
    }
    this.hear(entry, { is: "paired" });
    this.together.arrange();
  }

  private drop(entry: Entry): void {
    this.entries.delete(entry.paired.ref);
    this.hear(entry, { is: "over" });
    this.together.arrange();
  }

  private lookIn(ms: number): void {
    this.callOffLook();
    this.callOffLook = this.clock.later(ms, () => void this.look());
  }

  /** While the host says nothing, an offer still ends when its time is over. */
  private expire(): void {
    if (this.offered && this.clock.now() >= this.offered.until) this.offered = null;
    this.tell();
  }

  // ---- the connections ------------------------------------------------------------------------

  private hear(entry: Entry, heard: Heard): void {
    const before = entry.connection;
    const { state, effects } = step(before, heard);
    entry.connection = state;
    for (const effect of effects) this.perform(entry, effect);
    const isConnected = state.phase === "connected";
    const isOther = isConnected !== (before.phase === "connected");
    if (isOther && !isConnected) this.together.leave(state.ref);
    if (state.phase === before.phase && state.reason === before.reason) return;
    if (this.hasEnded || this.entries.get(state.ref) !== entry) return;
    const reason = state.reason === null ? "" : ` (${state.reason})`;
    this.options.log(`${state.ref}: ${state.phase}${reason}`);
    if (isOther) this.keepSeen();
    this.tell();
    if (isOther && isConnected) this.together.join(state.ref, state.methods);
  }

  private perform(entry: Entry, effect: Effect): void {
    switch (effect.do) {
      case "start":
        return this.start(entry, effect.client, effect.text);
      case "write":
        return entry.clients.get(effect.client)?.write(effect.text);
      case "end":
      case "kill":
        return entry.clients.get(effect.client)?.[effect.do]();
      case "time":
        entry.callOff();
        entry.callOff =
          effect.ms === null
            ? () => undefined
            : this.clock.later(effect.ms, () => this.hear(entry, { is: "time" }));
        return;
      case "answer":
      case "refuse": {
        const waiter = this.waiters.get(effect.call);
        this.waiters.delete(effect.call);
        if (!waiter) return;
        if (effect.do === "refuse") waiter.reject(refusedFor(effect.why, waiter.name));
        else if (effect.reply.ok) waiter.resolve(effect.reply.result);
        else waiter.reject(refusalIn(effect.reply));
      }
    }
  }

  private start(entry: Entry, client: number, hello: string): void {
    const { root, binary, spawn } = this.options;
    const { clock } = this;
    const { ref } = entry.paired;
    const started = startClient({
      binary: binary(),
      root,
      ref,
      clock,
      ...(spawn && { spawn }),
      onLine: (text) => this.hear(entry, { is: "line", client, text, at: clock.now() }),
      onExit: (code) => {
        entry.clients.delete(client);
        this.hear(entry, { is: "exit", client, code });
      },
    });
    entry.clients.set(client, started);
    // Its host reads it as soon as the two are connected.
    started.write(hello);
  }

  // ---- what is told ---------------------------------------------------------------------------

  private keepSeen(): void {
    if (!this.isKnown || this.hasEnded) return;
    this.seen.keep(
      new Map([...this.entries].map(([ref, { connection }]) => [ref, connection.seen])),
    );
  }

  /** Tells the page what is new. That a computer answered once more is no news. */
  private tell(): void {
    if (this.hasEnded) return;
    const { computers, offer, self } = this.current;
    const news = JSON.stringify([computers.map(({ seen: _, ...rest }) => rest), offer, self]);
    if (news === this.told) return;
    this.told = news;
    this.options.send({ computers, offer, self });
  }
}

function shownOf({ paired: { ref, name, address }, connection }: Entry): Computer {
  const { phase, reason, seen } = connection;
  const isRefused = phase === "refused" || phase === "incompatible";
  return {
    ref,
    name,
    address,
    state: phase === "connected" ? "connected" : isRefused ? "refused" : "away",
    why: reason && whyOf(reason, name),
    seen,
  };
}
