// The paired computers (docs/desktop.md section 10.9) with a host of this computer, programs of the
// other ones and a clock that the test moves. Nothing listens and nothing is started.
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { NetworkInterfaceInfo } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PairOffer, Paired, PlanCarry, Project } from "../../shared/app.ts";
import { tc } from "../../ui/l10n/index.ts";
import { HostError, NobodyError, type ChildLike, type SpawnFn } from "../host/client.ts";
import { Computers, type AskHost, type ComputersOptions, type Shown } from "./computers.ts";
import { MOST_WAITING, refOf, type Reason } from "./connection.ts";
import {
  NOT_PAIRED,
  NO_NETWORK,
  notConnected,
  notServed,
  planUnsure,
  tooMany,
  whyOf,
} from "./words.ts";

const keyOf = (n: number) => String(n).padStart(2, "0").repeat(32);
const paired = (n: number, more: Partial<Paired> = {}): Paired => ({
  ref: refOf(keyOf(n)),
  name: `computer ${n}`,
  address: `100.64.0.${n}`,
  ...more,
});
const OFFER: PairOffer = { addresses: ["100.64.0.9"], code: "SECRET-CODE", until: 0 };
const METHODS = ["hello", "app.state", "answer"];
/** Those of a host that knows one project over two computers. */
const FAR = [
  "app.attach",
  "app.beat",
  "app.state",
  "journal.wait",
  "plan.carried",
  "plan.carry",
  "plan.far",
  "plan.show",
];

let box = "";
beforeEach(() => (box = mkdtempSync(join(tmpdir(), "lemonade computers "))));
afterEach(() => rmSync(box, { recursive: true, force: true }));

/** Lets what was written be read, and what was promised be said. */
async function settle(): Promise<void> {
  for (let n = 0; n < 6; n += 1) await new Promise((done) => setImmediate(done));
}

type Line = { id: string; method: string; params: Record<string, unknown> };

/** Stands in for `lemonade-host client`: the test says what comes out of it and how it ends. */
class StandIn extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly lines: Line[] = [];
  readonly ref: string;
  hasEnded = false;
  isKilled = false;
  /** Whether it ends when its input is closed. */
  isPolite = true;
  /** Answers by itself what it has an answer for. */
  says: ((line: Line) => unknown) | null = null;

  constructor(link: string) {
    super();
    this.ref = /(h-[0-9a-f]{16})\.json$/.exec(link)?.[1] ?? link;
    let text = "";
    this.stdin.on("data", (bytes: Buffer) => {
      const parts = (text + bytes.toString("utf8")).split("\n");
      text = parts.pop()!;
      for (const part of parts) this.take(JSON.parse(part) as Line);
    });
    this.stdin.on("end", () => this.isPolite && this.exit(0));
  }
  private take(line: Line): void {
    this.lines.push(line);
    const said = this.says?.(line);
    if (said !== undefined) this.reply(said, line.id);
  }
  get last(): Line {
    return this.lines.at(-1)!;
  }
  sent(method: string): Line[] {
    return this.lines.filter((line) => line.method === method);
  }
  reply(result: unknown, id = this.last.id): void {
    this.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  }
  refuse(message: string, data: Record<string, unknown>): void {
    const error = { code: -32000, message, data };
    this.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: this.last.id, error })}\n`);
  }
  hello(n: number, more: Record<string, unknown> = {}): void {
    this.reply({ protocol: 1, host: keyOf(n), methods: METHODS, ...more }, this.lines[0]!.id);
  }
  exit(code: number | null): void {
    if (this.hasEnded) return;
    this.hasEnded = true;
    this.emit("close", code, null);
  }
  kill(): boolean {
    this.isKilled = true;
    queueMicrotask(() => this.exit(null));
    return true;
  }
}

/** This computer's host, as far as pairing goes. */
class Host {
  computers: Paired[] = [];
  offer: PairOffer | null = null;
  readonly asked: { method: string; params: Record<string, unknown> }[] = [];
  /** What it refuses with, by method. */
  readonly refuses = new Map<string, Error>();
  /** Holds back the answers until the test lets them go. */
  held: (() => void)[] | null = null;
  joins: Paired | null = null;
  /** Its key, by the number of a computer, and what it serves. */
  key = 9;
  methods: string[] = FAR;
  projects: Partial<Project>[] = [];
  /** A call of a plan tool that waits here. */
  calls: PlanCarry[] = [];

  readonly ask: AskHost = async (method, params) => {
    this.asked.push({ method, params: params as Record<string, unknown> });
    const why = this.refuses.get(method);
    if (why) throw why;
    const answer = this.answer(method, params as Record<string, unknown>);
    if (this.held) await new Promise<void>((go) => this.held!.push(go));
    return answer as never;
  };
  times(method: string): number {
    return this.asked.filter((one) => one.method === method).length;
  }
  private answer(method: string, params: Record<string, unknown>): unknown {
    switch (method) {
      case "hello":
        return { protocol: 1, host: keyOf(this.key), methods: this.methods };
      case "app.state":
        return { seq: 1, projects: this.projects };
      case "plan.show":
        return null;
      case "plan.carry":
        return { calls: this.calls.splice(0) };
      case "plan.carried":
        return {};
      case "pair.list":
        return { computers: [...this.computers], offer: this.offer, reachable: false };
      case "pair.offer":
        return (this.offer = { ...OFFER, addresses: params.addresses as string[], until: 600_000 });
      case "pair.cancel":
        this.offer = null;
        return {};
      case "pair.join":
        this.computers = [
          ...this.computers.filter(({ ref }) => ref !== this.joins!.ref),
          this.joins!,
        ];
        return this.joins;
      case "pair.remove":
        this.computers = this.computers.filter(({ ref }) => ref !== params.ref);
        return {};
      default:
        throw new Error(`The test's host does not know ${method}.`);
    }
  }
}

const at = (address: string, internal = false) =>
  ({ address, internal, family: "IPv4" }) as NetworkInterfaceInfo;

function rig(more: Partial<ComputersOptions> = {}) {
  const host = new Host();
  const programs: StandIn[] = [];
  const started: { command: string; args: string[] }[] = [];
  const events: Shown[] = [];
  const logged: string[] = [];
  const news: [string, number][] = [];
  const own = { open: 0 };
  let time = 0;
  let waiting: { at: number; work: () => void }[] = [];
  const spawn: SpawnFn = (command, args) => {
    started.push({ command, args });
    const program = new StandIn(args.at(-1)!);
    programs.push(program);
    return program as unknown as ChildLike;
  };
  const computers = new Computers({
    root: box,
    file: join(box, "computers.json"),
    binary: () => "/bin/lemonade-host",
    ask: host.ask,
    connect() {
      own.open += 1;
      const ask = host.ask as (method: string, params: unknown) => Promise<unknown>;
      return { call: ask, close: async () => void (own.open -= 1) };
    },
    pid: 7,
    version: "0.1.0",
    onNews: (computer, seq) => news.push([computer, seq]),
    hostname: () => "desk",
    interfaces: () => ({ lo: [at("127.0.0.1", true)], eth: [at("192.168.0.2")] }),
    send: (shown) => events.push(shown),
    log: (line) => logged.push(line),
    spawn,
    clock: {
      now: () => time,
      later(ms, work) {
        const entry = { at: time + ms, work };
        waiting.push(entry);
        return () => void (waiting = waiting.filter((one) => one !== entry));
      },
    },
    ...more,
  });
  /** Goes on to this many milliseconds later, and does what is due on the way. */
  const pass = async (ms: number) => {
    const until = time + ms;
    for (;;) {
      const next = waiting.filter((one) => one.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      time = Math.max(time, next.at);
      waiting = waiting.filter((one) => one !== next);
      next.work();
      await settle();
    }
    time = until;
    await settle();
  };
  /** The program that was started last for this computer. */
  const of = (n: number) => programs.findLast(({ ref }) => ref === refOf(keyOf(n)))!;
  const shown = (n: number) =>
    computers.current.computers.find(({ ref }) => ref === refOf(keyOf(n)));
  /** Pairs with these before the window opened, and connects to each. */
  const connect = async (...numbers: number[]) => {
    host.computers = numbers.map((n) => paired(n));
    await computers.look();
    await settle();
    for (const n of numbers) of(n).hello(n);
    await settle();
  };
  return {
    computers,
    host,
    programs,
    started,
    events,
    logged,
    news,
    own,
    pass,
    of,
    shown,
    connect,
    waits: () => waiting.length,
    now: () => time,
  };
}

const told = (promise: Promise<unknown>) =>
  promise.then(
    (result) => ({ result }),
    (error: { kind: string; code: string | null; message: string; args: unknown }) => ({
      kind: error.kind,
      code: error.code,
      message: error.message,
      args: error.args,
    }),
  );
/** Whether it is answered yet. */
function watched(promise: Promise<unknown>) {
  const seen: { said: unknown } = { said: null };
  void told(promise).then((said) => (seen.said = said));
  return seen;
}

describe("the paired computers", () => {
  it("are connected to, each with a program of its own", async () => {
    const { computers, host, started, events, of, shown } = rig();
    host.computers = [paired(1), paired(2)];
    await computers.look();
    const link = (n: number) => join(box, "hosts", `${refOf(keyOf(n))}.json`);
    expect(started).toEqual(
      [1, 2].map((n) => ({
        command: "/bin/lemonade-host",
        args: ["client", "--root", box, "--link", link(n)],
      })),
    );
    await settle();
    expect(of(1).lines).toMatchObject([{ method: "hello", params: {} }]);
    expect(shown(1)).toEqual({ ...paired(1), state: "away", why: null, seen: null });
    of(2).hello(2);
    await settle();
    expect(events.map(({ computers }) => computers.map(({ state }) => state))).toEqual([
      ["away", "away"],
      ["away", "connected"],
    ]);
  });

  it("are told as they are to a page that begins to listen late", async () => {
    const { computers, connect, events } = rig();
    expect(computers.current).toEqual({ computers: [], offer: null, self: null });
    await connect(1);
    await computers.offer();
    await settle();
    expect(computers.current).toEqual(events.at(-1));
    expect(computers.current).toMatchObject({
      computers: [{ ref: refOf(keyOf(1)), state: "connected", why: null, seen: 0 }],
      offer: { code: "SECRET-CODE" },
    });
  });

  it("say in a sentence why they are not there", async () => {
    const { computers, host, of, pass, shown } = rig();
    host.computers = [paired(1), paired(2), paired(3)];
    await computers.look();
    await settle();
    of(1).exit(2);
    of(2).exit(3);
    of(3).hello(3, { protocol: 2 });
    await settle();
    expect(shown(1)).toMatchObject({
      state: "away",
      why: { code: "computer.why.waiting", args: { name: "computer 1" } },
    });
    expect(shown(2)).toMatchObject({ state: "refused", why: { code: "computer.why.key" } });
    expect(shown(3)).toMatchObject({ state: "refused", why: { code: "computer.why.protocol" } });
    await pass(60_000);
    // Only the first one is tried again.
    expect(of(1)).not.toBe(undefined);
    expect(host.times("pair.list")).toBe(1);
  });

  it("come back by themselves", async () => {
    const { connect, programs, of, pass, shown } = rig();
    await connect(1);
    of(1).exit(6);
    expect(shown(1)).toMatchObject({ state: "away", why: { code: "computer.why.dropped" } });
    await pass(499);
    expect(programs).toHaveLength(1);
    await pass(1);
    expect(programs).toHaveLength(2);
    of(1).hello(1);
    await settle();
    expect(shown(1)).toMatchObject({ state: "connected", why: null, seen: 500 });
  });

  it("are tried again where the program cannot be started", async () => {
    let isBroken = true;
    const programs: StandIn[] = [];
    const { computers, host, pass, shown } = rig({
      spawn(_command, args) {
        if (isBroken) throw new Error("EAGAIN");
        const program = new StandIn(args.at(-1)!);
        programs.push(program);
        return program as unknown as ChildLike;
      },
    });
    host.computers = [paired(1)];
    await computers.look();
    await settle();
    expect(shown(1)).toMatchObject({ state: "away", why: { code: "computer.why.dropped" } });
    isBroken = false;
    await pass(500);
    programs[0]!.hello(1);
    await settle();
    expect(shown(1)?.state).toBe("connected");
  });

  it("are not taken from a list that names a path", async () => {
    const { computers, host, started } = rig();
    host.computers = [paired(1, { ref: "../../elsewhere" })];
    await computers.look();
    expect(started).toEqual([]);
    expect(computers.current.computers).toEqual([]);
  });

  it("are asked for again while the host does not answer, and never of an old one", async () => {
    const { computers, host, pass, waits } = rig();
    host.refuses.set("pair.list", new NobodyError());
    await computers.look();
    await pass(5_000);
    expect(host.times("pair.list")).toBe(2);
    host.refuses.set("pair.list", new HostError("unsupported", "no such method", true));
    await pass(5_000);
    expect(host.times("pair.list")).toBe(3);
    expect(waits()).toBe(0);
  });

  it("are as the last question found them, whichever answer comes first", async () => {
    const { computers, host } = rig();
    host.held = [];
    host.computers = [paired(1)];
    const first = computers.look();
    host.computers = [];
    const second = computers.look();
    await settle();
    host.held[1]!();
    await second;
    host.held[0]!();
    await first;
    expect(computers.current.computers).toEqual([]);
  });

  it("keep when they were seen, for the next window", async () => {
    const first = rig();
    await first.connect(1);
    await first.pass(42_000);
    const call = first.computers.call(refOf(keyOf(1)), "app.state", {});
    await settle();
    first.of(1).reply({});
    await call;
    await first.computers.end();
    const second = rig();
    second.host.refuses.set("pair.list", new NobodyError());
    await second.computers.look();
    second.host.refuses.clear();
    second.host.computers = [paired(1), paired(2)];
    await second.computers.look();
    expect(second.shown(1)?.seen).toBe(42_000);
    expect(second.shown(2)?.seen).toBeNull();
    // One that is not paired any more is forgotten.
    second.host.computers = [paired(2)];
    await second.computers.look();
    expect(readFileSync(join(box, "computers.json"), "utf8")).not.toContain(refOf(keyOf(1)));
  });

  it("write no file where nothing is paired, and read one that is damaged as none", async () => {
    const { computers } = rig();
    await computers.look();
    await computers.end();
    expect(existsSync(join(box, "computers.json"))).toBe(false);
    writeFileSync(join(box, "computers.json"), "{");
    const { connect, shown } = rig();
    await connect(1);
    expect(shown(1)).toMatchObject({ state: "connected", seen: 0 });
  });
});

describe("a call to a paired computer", () => {
  it("goes to its host, and its answer to the page", async () => {
    const { computers, connect, of } = rig();
    await connect(1, 2);
    const call = computers.call(refOf(keyOf(2)), "app.state", { project: "p" });
    await settle();
    expect(of(2).last).toMatchObject({ method: "app.state", params: { project: "p" } });
    expect(of(1).lines).toHaveLength(1);
    // Marks at which other programs break a line are part of a text.
    of(2).reply({ text: "one\u2028two\u0085three" });
    expect(await call).toEqual({ text: "one\u2028two\u0085three" });
  });

  it("is read in the pieces in which it comes", async () => {
    const { computers, connect, of } = rig();
    await connect(1);
    const call = computers.call(refOf(keyOf(1)), "app.state", {});
    await settle();
    const text = `${JSON.stringify({ id: of(1).last.id, result: "가나다 레몬" })}\n`;
    for (const byte of Buffer.from(text)) of(1).stdout.write(Buffer.from([byte]));
    expect(await call).toBe("가나다 레몬");
  });

  it("is refused as the other host refuses it", async () => {
    const { computers, connect, of } = rig();
    await connect(1);
    const ask = async (message: string, data: Record<string, unknown>) => {
      const answer = told(computers.call(refOf(keyOf(1)), "app.state", {}));
      await settle();
      of(1).refuse(message, data);
      return answer;
    };
    const coded = { code: "plan.refused.gone", args: { n: 1 } };
    expect(await ask("It is gone.", { kind: "stale", coded })).toEqual({
      kind: "stale",
      ...coded,
      message: "It is gone.",
    });
    expect(await ask("What?", { kind: "nonsense" })).toMatchObject({
      kind: "internal",
      code: null,
    });
  });

  it("is away at once while the computer is not connected", async () => {
    const { computers, host, connect, of } = rig();
    await connect(1);
    of(1).exit(6);
    const { code, text, args } = notConnected("computer 1");
    expect(await told(computers.call(refOf(keyOf(1)), "app.state", {}))).toEqual({
      kind: "away",
      code,
      args,
      message: text,
    });
    host.computers = [];
    await computers.look();
    expect(await told(computers.call(refOf(keyOf(1)), "app.state", {}))).toMatchObject({
      kind: "not_found",
      code: NOT_PAIRED.code,
    });
  });

  it("is not asked when the other host does not serve it", async () => {
    const { computers, connect, of } = rig();
    await connect(1);
    expect(await told(computers.call(refOf(keyOf(1)), "git.push", {}))).toMatchObject({
      kind: "unsupported",
      code: notServed("").code,
    });
    expect(of(1).lines).toHaveLength(1);
  });

  it("waits with the others, and the one too many does not", async () => {
    const { computers, connect, of } = rig();
    await connect(1);
    const order: number[] = [];
    const calls = Array.from({ length: MOST_WAITING + 1 }, (_, n) =>
      computers.call(refOf(keyOf(1)), "app.state", { n }).then(() => order.push(n)),
    );
    expect(await told(computers.call(refOf(keyOf(1)), "app.state", {}))).toMatchObject({
      kind: "invalid",
      code: tooMany("").code,
    });
    await settle();
    for (let n = 0; n <= MOST_WAITING; n += 1) {
      // The next one is not written before this one is answered.
      expect(of(1).lines).toHaveLength(n + 2);
      expect(of(1).last.params).toEqual({ n });
      of(1).reply({});
      await settle();
    }
    await Promise.all(calls);
    expect(order).toEqual(Array.from({ length: MOST_WAITING + 1 }, (_, n) => n));
  });

  it("ends the connection when it is not answered in 35 seconds", async () => {
    const { computers, connect, of, pass, shown } = rig();
    await connect(1);
    const call = watched(computers.call(refOf(keyOf(1)), "app.state", {}));
    const program = of(1);
    await pass(34_999);
    expect(call.said).toBeNull();
    await pass(1);
    expect(call.said).toMatchObject({ kind: "away" });
    expect(program.isKilled).toBe(true);
    expect(shown(1)).toMatchObject({ state: "away", why: { code: "computer.why.late" } });
    await pass(500);
    expect(of(1)).not.toBe(program);
  });

  it("is away when the computer is removed while it waits", async () => {
    const { computers, connect, of, events, programs, pass } = rig();
    await connect(1, 2);
    const calls = [1, 2].map(() => watched(computers.call(refOf(keyOf(1)), "app.state", {})));
    await computers.remove(refOf(keyOf(1)));
    await settle();
    for (const { said } of calls) expect(said).toMatchObject({ kind: "away" });
    expect(events.at(-1)!.computers.map(({ name }) => name)).toEqual(["computer 2"]);
    expect(of(1).hasEnded).toBe(true);
    await pass(60_000);
    expect(programs).toHaveLength(2);
  });

  it("is asked again once when it is a write whose answer was lost", async () => {
    const { computers, connect, of, pass } = rig();
    await connect(1);
    const write = told(
      computers.call(refOf(keyOf(1)), "answer", { change: "c-1", request: "r", text: "yes" }),
    );
    await settle();
    const first = of(1);
    const sent = first.last;
    first.exit(6);
    expect(await write).toMatchObject({ kind: "away" });
    await pass(500);
    expect(of(1).lines).toHaveLength(1);
    of(1).hello(1);
    await settle();
    expect(of(1).last).toEqual(sent);
    const read = computers.call(refOf(keyOf(1)), "app.state", {});
    await settle();
    expect(of(1).lines).toHaveLength(2);
    of(1).reply({ done: true });
    await settle();
    expect(of(1).last.method).toBe("app.state");
    of(1).reply("read");
    expect(await read).toBe("read");
  });
});

describe("the name of this computer on the others", () => {
  it("is made of the key of its host, and is not known before", async () => {
    const { computers, host, events } = rig();
    await computers.look();
    expect(events).toEqual([{ computers: [], offer: null, self: null }]);
    await computers.hostIs(true);
    const self = { computer: refOf(keyOf(9)), name: "desk" };
    expect(events.slice(1)).toEqual([{ computers: [], offer: null, self }]);
    // The same host again is no news, and another one is.
    await computers.hostIs(false);
    expect(computers.current.self).toEqual(self);
    await computers.hostIs(true);
    expect(events).toHaveLength(2);
    host.key = 8;
    await computers.hostIs(true);
    expect(events.at(-1)!.self).toEqual({ computer: refOf(keyOf(8)), name: "desk" });
  });

  it("is asked for again, and never of a host that is gone", async () => {
    const { computers, host, pass, waits } = rig();
    host.refuses.set("hello", new NobodyError());
    await computers.hostIs(true);
    await pass(5_000);
    expect(host.times("hello")).toBe(2);
    await computers.hostIs(false);
    expect(waits()).toBe(0);
    host.refuses.clear();
    host.held = [];
    const late = computers.hostIs(true);
    await settle();
    await computers.hostIs(false);
    host.held[0]!();
    await late;
    expect(computers.current.self).toBeNull();
  });
});

describe("one project over two computers", () => {
  const repo = "5e1f";
  /** The other computer has the project too, with the only plan of it. */
  const says = ({ method, params }: Line) => {
    switch (method) {
      case "journal.wait":
        return { seq: 3, changed: params.after === 3 ? [] : ["*"] };
      case "app.state":
        return { seq: 3, projects: [{ id: "there", repo }] };
      case "plan.show":
        return { state: "active", from: "reported" };
      case "plan.carry":
        return { calls: [] };
      case "plan.far":
        return undefined;
      default:
        return {};
    }
  };
  const call: PlanCarry = {
    ...{ id: "k1", repo, tool: "report_progress", args: { changes: [] } },
    from: { agent: "codex", conversation: "c-1", title: "Dates" },
  };
  /** Both hosts are there, and the window shows the project. */
  const both = async () => {
    const all = rig();
    const { computers, host, connect, of, pass } = all;
    host.projects = [{ id: "here", repo }];
    computers.present({ visible: true, focused: true, project: "here" });
    await computers.hostIs(true);
    host.computers = [paired(1)];
    await computers.look();
    await settle();
    of(1).says = says;
    of(1).hello(1, { methods: FAR });
    await pass(2_000);
    return { ...all, connect };
  };

  it("goes over the one connection there, and tells the page the news", async () => {
    const { of, news, programs, pass } = await both();
    expect(programs).toHaveLength(1);
    expect(of(1).sent("app.attach")[0]!.params).toEqual({
      ...{ pid: 7, version: "0.1.0", visible: true },
    });
    expect(of(1).sent("app.beat").at(-1)!.params).toEqual({
      ...{ visible: true, focused: true, project: "there" },
    });
    expect(news).toEqual([[refOf(keyOf(1)), 3]]);
    of(1).exit(6);
    await pass(500);
    of(1).says = says;
    of(1).hello(1, { methods: FAR });
    await pass(1_000);
    expect(news).toHaveLength(2);
    expect(of(1).sent("app.attach")).toHaveLength(1);
  });

  it("lets a call of the page go first", async () => {
    const { computers, of, pass } = await both();
    const program = of(1);
    program.says = null;
    await pass(1_000);
    // One is asked, and the others wait behind it.
    const before = program.lines.length;
    const read = computers.call(refOf(keyOf(1)), "app.state", { project: "there" });
    await settle();
    expect(program.lines).toHaveLength(before);
    program.reply({ seq: 3, changed: [], calls: [] });
    await settle();
    expect(program.last).toMatchObject({ method: "app.state", params: { project: "there" } });
    program.reply("read");
    expect(await read).toBe("read");
  });

  it("asks once after a long call, and not for what it missed", async () => {
    const { computers, of, pass } = await both();
    const program = of(1);
    program.says = (line) => (line.params.project === "long" ? undefined : says(line));
    const long = computers.call(refOf(keyOf(1)), "app.state", { project: "long" });
    await pass(20_000);
    const before = program.lines.length;
    program.reply("over");
    await long;
    await settle();
    const after = program.lines.slice(before).map(({ method }) => method);
    expect([...after].sort()).toEqual(["app.beat", "journal.wait", "plan.carry"]);
  });

  it("answers an agent here when the computer is removed under its call", async () => {
    const { computers, host, own, of, pass, waits } = await both();
    host.calls = [call];
    await pass(100);
    expect(of(1).sent("plan.far")).toHaveLength(1);
    await computers.remove(refOf(keyOf(1)));
    await settle();
    const { code, args, text } = planUnsure("computer 1");
    expect(host.asked.findLast(({ method }) => method === "plan.carried")!.params).toEqual({
      id: "k1",
      answer: { refused: { code, args, text } },
    });
    const count = [host.asked.length, of(1).lines.length];
    await pass(60_000);
    expect([host.asked.length, of(1).lines.length]).toEqual(count);
    expect([waits(), own.open]).toEqual([0, 0]);
  });

  it("ends with the window, in the middle of everything", async () => {
    const { computers, host, own, of, events, news, pass, waits } = await both();
    host.calls = [call];
    await pass(100);
    void told(computers.call(refOf(keyOf(1)), "app.state", {}));
    const [told_, heard] = [events.length, news.length];
    await computers.end();
    expect(of(1).hasEnded).toBe(true);
    expect(host.times("plan.carried")).toBe(1);
    expect([waits(), own.open]).toEqual([0, 0]);
    const count = [host.asked.length, of(1).lines.length];
    computers.present({ visible: false, focused: false, project: null });
    computers.ownNews({ seq: 9, changed: ["*"], first: true });
    await computers.hostIs(true);
    await pass(60_000);
    expect([host.asked.length, of(1).lines.length]).toEqual(count);
    expect([events.length, news.length]).toEqual([told_, heard]);
  });

  it("closes with the window also when no host answers any more", async () => {
    const { computers, host, own, of, pass } = await both();
    host.calls = [call];
    await pass(100);
    of(1).isPolite = false;
    host.held = [];
    const end = watched(computers.end());
    await settle();
    // The agent’s answer has a second, and the program that does not end is ended after 1.5.
    await pass(1_499);
    expect(end.said).toBeNull();
    await pass(1);
    expect(end.said).not.toBeNull();
    expect(own.open).toBe(0);
  });

  it("leaves a host alone that does not know it, and says nothing of it", async () => {
    const { computers, host, connect, of, logged, news, pass } = rig();
    await computers.hostIs(true);
    await connect(1);
    await pass(10_000);
    expect(of(1).lines).toHaveLength(1);
    expect(news).toEqual([]);
    expect(host.times("app.state")).toBe(0);
    expect(logged).toEqual([`${refOf(keyOf(1))}: connected`]);
  });
});

describe("an offer of this computer", () => {
  it("names this computer and where it is reached", async () => {
    const { computers, host, events } = rig({
      interfaces: () => ({
        lo: [at("127.0.0.1", true)],
        eth: [at("192.168.0.2")],
        tail: [at("100.99.1.2")],
      }),
    });
    const offer = await computers.offer();
    expect(host.asked[0]).toEqual({
      method: "pair.offer",
      params: { name: "desk", addresses: ["100.99.1.2", "192.168.0.2"] },
    });
    expect(offer).toEqual(host.offer);
    expect(events.at(-1)!.offer).toEqual(offer);
    await computers.offer(refOf(keyOf(3)));
    expect(host.asked.findLast(({ method }) => method === "pair.offer")!.params).toMatchObject({
      replace: refOf(keyOf(3)),
    });
  });

  it("is refused without a network, and the host is not asked", async () => {
    for (const interfaces of [{}, { lo: [at("127.0.0.1", true)] }]) {
      const { computers, host } = rig({ interfaces: () => interfaces });
      expect(await told(computers.offer())).toEqual({
        kind: "conflict",
        code: NO_NETWORK.code,
        args: {},
        message: NO_NETWORK.text,
      });
      expect(host.asked).toEqual([]);
    }
  });

  it("finds the computer that joined it, and asks no more", async () => {
    const { computers, host, events, of, pass, shown } = rig();
    await computers.offer();
    await pass(3_000);
    expect(host.times("pair.list")).toBe(4);
    host.computers = [paired(1)];
    host.offer = null;
    await pass(1_000);
    expect(events.at(-1)).toMatchObject({ offer: null, computers: [{ name: "computer 1" }] });
    of(1).hello(1);
    await settle();
    expect(shown(1)?.state).toBe("connected");
    const before = host.times("pair.list");
    await pass(10_000);
    expect(host.times("pair.list")).toBe(before);
  });

  it("brings back at once a refused computer that joined it", async () => {
    const { computers, host, of, pass, programs, shown } = rig();
    host.computers = [paired(1)];
    await computers.look();
    await settle();
    of(1).exit(3);
    expect(shown(1)?.state).toBe("refused");
    await computers.offer(refOf(keyOf(1)));
    await settle();
    expect(programs).toHaveLength(1);
    host.offer = null;
    await pass(1_000);
    expect(programs).toHaveLength(2);
    of(1).hello(1);
    await settle();
    expect(shown(1)?.state).toBe("connected");
  });

  it("ends when the person takes it back, and with its time", async () => {
    const { computers, host, events, pass } = rig();
    await computers.offer();
    expect(await computers.cancel()).toBeNull();
    expect(events.at(-1)!.offer).toBeNull();
    await settle();
    await computers.offer();
    host.refuses.set("pair.list", new NobodyError());
    await pass(599_000);
    expect(events.at(-1)!.offer).not.toBeNull();
    await pass(1_000);
    expect(events.at(-1)!.offer).toBeNull();
  });
});

describe("joining another computer", () => {
  it("answers with it, and connects to it", async () => {
    const { computers, host, of, shown } = rig();
    host.joins = paired(1);
    const computer = await computers.join({ address: "100.64.0.1", code: "SECRET-CODE" });
    expect(host.asked[0]).toEqual({
      method: "pair.join",
      params: {
        name: "desk",
        address: "100.64.0.1",
        code: "SECRET-CODE",
        change: expect.stringMatching(/^pair-[0-9a-f-]{36}$/),
      },
    });
    expect(computer).toEqual({ ...paired(1), state: "away", why: null, seen: null });
    await settle();
    of(1).hello(1);
    await settle();
    expect(shown(1)?.state).toBe("connected");
  });

  it("connects anew to one that was paired before", async () => {
    const { computers, host, connect, of, programs } = rig();
    await connect(1);
    const before = of(1);
    host.joins = paired(1);
    await computers.join({ address: "a", code: "c", replace: refOf(keyOf(1)) });
    expect(host.asked.find(({ method }) => method === "pair.join")!.params).toMatchObject({
      replace: refOf(keyOf(1)),
    });
    expect(before.isKilled).toBe(true);
    expect(programs).toHaveLength(2);
  });

  it("is refused as the host refuses it", async () => {
    const { computers, host, connect, started } = rig();
    await connect(1);
    const why = new HostError("conflict", "The code is wrong.", true, "pair.refused.code");
    host.refuses.set("pair.join", why);
    await expect(computers.join({ address: "a", code: "c" })).rejects.toBe(why);
    host.refuses.set("pair.remove", why);
    await expect(computers.remove(refOf(keyOf(1)))).rejects.toBe(why);
    await settle();
    // Nothing was paired, and nothing was let go of.
    expect(computers.current.computers).toMatchObject([{ name: "computer 1", state: "connected" }]);
    expect(started).toHaveLength(1);
  });

  it("finds the computer when only the answer of the host was lost", async () => {
    const { computers, host, shown } = rig();
    host.refuses.set("pair.join", new HostError("internal", "The connection closed."));
    host.computers = [paired(1)];
    expect(await told(computers.join({ address: "a", code: "c" }))).toMatchObject({
      kind: "internal",
    });
    await settle();
    expect(shown(1)?.name).toBe("computer 1");
    host.refuses.set("pair.remove", new HostError("internal", "The connection closed."));
    host.computers = [];
    expect(await told(computers.remove(refOf(keyOf(1))))).toMatchObject({ kind: "internal" });
    await settle();
    expect(shown(1)).toBeUndefined();
  });

  it("gives every change a name of its own", async () => {
    const { computers, host, connect } = rig();
    await connect(1, 2);
    await computers.remove(refOf(keyOf(1)));
    await computers.remove(refOf(keyOf(2)));
    const changes = host.asked
      .filter(({ method }) => method === "pair.remove")
      .map(({ params }) => params.change);
    expect(new Set(changes).size).toBe(2);
    expect(changes[0]).toMatch(/^unpair-/);
  });
});

describe("the end of the window", () => {
  it("ends every program, and says nothing any more", async () => {
    const { computers, host, connect, of, events, logged, waits } = rig();
    await connect(1, 2);
    host.offer = { ...OFFER, until: 9_000 };
    await computers.look();
    const call = told(computers.call(refOf(keyOf(1)), "app.state", {}));
    const [told_, lines] = [events.length, logged.length];
    await computers.end();
    expect(await call).toMatchObject({ kind: "away" });
    expect([of(1).hasEnded, of(2).hasEnded]).toEqual([true, true]);
    expect([of(1).isKilled, of(2).isKilled]).toEqual([false, false]);
    expect([events.length, logged.length]).toEqual([told_, lines]);
    expect(waits()).toBe(0);
  });

  it("ends one that does not end by itself", async () => {
    const { computers, connect, of, pass } = rig();
    await connect(1);
    of(1).isPolite = false;
    const end = watched(computers.end());
    await pass(1_499);
    expect([of(1).isKilled, end.said]).toEqual([false, null]);
    await pass(1);
    expect(of(1).isKilled).toBe(true);
    expect(end.said).not.toBeNull();
  });
});

describe("what is written down", () => {
  it("never holds a key, a code or an address", async () => {
    const { computers, host, of, pass, logged, events } = rig();
    host.computers = [paired(1), paired(2)];
    await computers.look();
    await computers.offer();
    await settle();
    of(1).hello(1);
    of(2).hello(3);
    await settle();
    of(1).exit(6);
    await pass(5_000);
    expect(logged).toContain(`${refOf(keyOf(1))}: connected`);
    expect(logged).toContain(`${refOf(keyOf(2))}: incompatible (identity)`);
    const words = events.flatMap(({ computers }) =>
      computers.map(({ why }) => JSON.stringify(why)),
    );
    for (const secret of ["100.64.", "192.168.", "SECRET", keyOf(1), keyOf(3)])
      expect([...logged, ...words].join("\n")).not.toContain(secret);
  });

  it("is said in the words of the app", () => {
    const reasons: Reason[] = [
      "waiting",
      "address",
      "dropped",
      "late",
      "key",
      "setup",
      "protocol",
      "identity",
    ];
    const all = [
      ...reasons.map((reason) => whyOf(reason, "desk")),
      NOT_PAIRED,
      NO_NETWORK,
      ...[notConnected, notServed, tooMany].map((say) => say("desk")),
    ];
    for (const say of all) expect(tc({ ...say, text: "not known" })).toBe(say.text);
  });
});
