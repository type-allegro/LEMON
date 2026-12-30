// One project over two computers (docs/inside.md section 9.3) with hosts of the test and a clock that
// the test moves: the place there, its news, where a plan lives, and the calls that are carried.
import { describe, expect, it } from "vitest";
import type { PlanCarry, Project } from "../../shared/app.ts";
import type { LemonMethod } from "../../shared/host.ts";
import type { Plan } from "../../shared/plan.ts";
import { tc } from "../../ui/l10n/index.ts";
import { HostError, NobodyError } from "../host/client.ts";
import { sayRefusalsWith } from "../host/refusal.ts";
import type { Clock } from "../update/updates.ts";
import { CARRY_MS, type Answer } from "./carrier.ts";
import type { Whose } from "./connection.ts";
import { OwnHost, type OwnConnection } from "./own.ts";
import { AGAIN_MS, homesOf } from "./shelf.ts";
import { FAR_MS, OWN_WAIT_MS, Together } from "./together.ts";
import { AwayError, PLAN_NOWHERE, notConnected, planAway, planUnsure } from "./words.ts";

const B = "h-bbbbbbbbbbbbbbbb";
const C = "h-cccccccccccccccc";
const SELF = { computer: "h-aaaaaaaaaaaaaaaa", name: "desk" };
const ALL: LemonMethod[] = [
  "app.attach",
  "app.beat",
  "app.state",
  "journal.wait",
  "plan.carried",
  "plan.carry",
  "plan.far",
  "plan.show",
];

async function settle(): Promise<void> {
  for (let n = 0; n < 6; n += 1) await new Promise((done) => setImmediate(done));
}

function testClock() {
  let time = 0;
  let waiting: { at: number; work: () => void }[] = [];
  const clock: Clock = {
    now: () => time,
    later(ms, work) {
      const entry = { at: time + ms, work };
      waiting.push(entry);
      return () => void (waiting = waiting.filter((one) => one !== entry));
    },
  };
  /** Goes on to this many milliseconds later, and does what is due on the way. */
  const pass = async (ms: number) => {
    const until = time + ms;
    await settle();
    for (;;) {
      const next = waiting.filter((one) => one.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      time = Math.max(time, next.at);
      waiting = waiting.filter((one) => one !== next);
      next.work();
      await settle();
    }
    time = until;
  };
  return { clock, pass, waits: () => waiting.length };
}

const project = (id: string, repo: string | null) => ({ id, repo }) as Project;
const callOf = (id: string, repo = "r"): PlanCarry => ({
  id,
  repo,
  tool: "report_progress",
  args: { changes: [{ op: "done", step: id }] },
  from: { agent: "claude-code", conversation: "c-1", title: "Dates" },
});

/** The state of a plan that was reported, or `todo` for the to-do list of a conversation. */
type Shown = Plan["state"] | "todo";
const planOf = (shown: Shown): Partial<Plan> =>
  shown === "todo" ? { state: "active", from: "todo" } : { state: shown, from: "reported" };

type Asked = { method: string; params: Record<string, unknown>; whose?: Whose };

/** A host as far as this goes: its projects, their plans, and the calls that wait there. */
class Host {
  projects: Project[] = [];
  readonly plans = new Map<string, Shown>();
  seq = 1;
  changed: string[] = [];
  private calls: PlanCarry[] = [];
  private ring: () => void = () => undefined;
  readonly answers = new Map<string, Answer>();
  readonly asked: Asked[] = [];
  /** What it says in the place of its own answer, by method. */
  readonly says = new Map<string, (params: Record<string, unknown>) => unknown>();
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  /** One project of the repository `r`, whose plan is in this state. */
  has(id: string, plan?: Shown): this {
    this.projects = [project(id, "r")];
    this.plans.clear();
    if (plan) this.plans.set(id, plan);
    return this;
  }
  /** Something changed in these projects. */
  news(...changed: string[]): void {
    this.seq += 1;
    this.changed = changed;
  }
  /** Agents here call plan tools. A question that waits for calls hears it at once. */
  call(...calls: PlanCarry[]): void {
    this.calls.push(...calls);
    this.ring();
  }
  times(method: string): number {
    return this.asked.filter((one) => one.method === method).length;
  }
  last(method: string): Record<string, unknown> | undefined {
    return this.asked.findLast((one) => one.method === method)?.params;
  }
  /** The places of plans it heard last, by repository. */
  get heard(): unknown {
    return this.last("plan.carry")?.plans;
  }

  async ask(method: string, params: Record<string, unknown>, whose?: Whose): Promise<unknown> {
    this.asked.push({ method, params, ...(whose && { whose }) });
    const say = this.says.get(method);
    if (say) return say(params);
    switch (method) {
      case "app.attach":
      case "app.beat":
        return {};
      case "journal.wait":
        return { seq: this.seq, changed: params.after === this.seq ? [] : this.changed };
      case "app.state":
        return { seq: this.seq, projects: this.projects };
      case "plan.show": {
        const shown = this.plans.get(params.workspace as string);
        return shown ? planOf(shown) : null;
      }
      case "plan.carry": {
        if (this.calls.length === 0 && params.wait)
          await new Promise<void>((done) => {
            const callOff = this.clock.later(params.wait as number, done);
            this.ring = () => (callOff(), done());
          });
        return { calls: this.calls.splice(0) };
      }
      case "plan.carried":
        this.answers.set(params.id as string, params.answer as Answer);
        return {};
      case "plan.far":
        return `done ${String(params.change)}`;
      default:
        throw new Error(`The test's host does not know ${method}.`);
    }
  }
}

function rig() {
  const { clock, pass, waits } = testClock();
  const own = new Host(clock);
  const far = { [B]: new Host(clock), [C]: new Host(clock) };
  const names = new Map([[B, "laptop"]]);
  const away = new Set<string>();
  const ends = new Map<string, (() => void)[]>();
  const news: [string, number][] = [];
  const logged: string[] = [];
  const connections = { open: 0, made: 0, most: 0 };

  /** One request at a time, as a connection of the host has it. */
  const connect = (): OwnConnection => {
    let isBusy = false;
    let isOpen = true;
    let end: () => void = () => undefined;
    const ended = new Promise<never>((_, reject) => {
      end = () => reject(new HostError("internal", "The connection is closed."));
    });
    ended.catch(() => undefined);
    connections.made += 1;
    connections.open += 1;
    connections.most = Math.max(connections.most, connections.open);
    return {
      async call(method, params) {
        expect(isBusy, "a connection serves one request at a time").toBe(false);
        isBusy = true;
        try {
          return await Promise.race([own.ask(method, params), ended]);
        } finally {
          isBusy = false;
        }
      },
      async close() {
        if (isOpen) connections.open -= 1;
        isOpen = false;
        end();
      },
    };
  };

  const together = new Together({
    clock,
    pid: 7,
    version: "0.1.0",
    connect,
    paired: () => names,
    onNews: (ref, seq) => news.push([ref, seq]),
    log: (line) => logged.push(line),
    async ask(ref, method, params, whose) {
      const gone = () => new AwayError(notConnected(names.get(ref) ?? ""));
      if (away.has(ref)) throw gone();
      const lost = new Promise<never>((_, reject) => {
        ends.set(ref, [...(ends.get(ref) ?? []), () => reject(gone())]);
      });
      return Promise.race([far[ref as typeof B].ask(method, params, whose), lost]);
    },
  });
  /** The connection to it ends, and what was asked on it is away. */
  const lose = (ref: string) => {
    away.add(ref);
    together.leave(ref);
    for (const end of ends.get(ref) ?? []) end();
    ends.delete(ref);
  };
  const join = (ref: string, methods: readonly string[] = ALL) => {
    away.delete(ref);
    together.join(ref, new Set(methods));
  };
  const start = (methods: readonly string[] = ALL) =>
    together.ownIs({ self: SELF, methods: new Set(methods) });
  /** Both hosts are there and have been read. */
  const begin = async () => {
    start();
    join(B);
    await pass(OWN_WAIT_MS * 2);
  };
  const present = (more: object = {}) =>
    together.present({ visible: true, focused: true, project: "here", ...more });
  return {
    ...{ together, own, there: far[B], third: far[C], names, news, logged, connections },
    ...{ pass, waits, lose, join, start, begin, present },
  };
}

const refused = (say: { code: string; args: object; text: string }) => ({
  refused: { code: say.code, args: say.args, text: say.text },
});

describe("the window's place at a paired computer", () => {
  it("is held there, and beats once a second", async () => {
    const { there, join, pass } = rig();
    join(B);
    await pass(3_100);
    expect(there.asked.filter(({ method }) => method.startsWith("app.a"))).toEqual([
      {
        method: "app.attach",
        params: { pid: 7, version: "0.1.0", visible: true },
        whose: "round",
      },
    ]);
    expect(there.times("app.beat")).toBe(4);
  });

  it("names the project there that is the repository on screen here, and moves with it", async () => {
    const { own, there, begin, pass, present } = rig();
    own.projects = [project("here", "r"), project("other", "s"), project("alone", null)];
    there.projects = [project("q1", "r"), project("q2", "s"), project("q3", null)];
    present({ focused: false });
    await begin();
    expect(there.last("app.beat")).toEqual({ visible: true, focused: false, project: "q1" });
    const before = there.times("app.beat");
    present({ project: "other" });
    await pass(0);
    // A change does not wait for the next second.
    expect(there.times("app.beat")).toBe(before + 1);
    expect(there.last("app.beat")).toEqual({ visible: true, focused: true, project: "q2" });
    present({ project: "other" });
    await pass(0);
    expect(there.times("app.beat")).toBe(before + 1);
    for (const none of ["alone", "unknown", null]) {
      present({ project: none });
      await pass(0);
      expect(there.last("app.beat")?.project, String(none)).toBeNull();
    }
  });

  it("names none where the other computer does not have the repository", async () => {
    const { own, there, begin, present } = rig();
    own.has("here");
    there.projects = [project("q", "another")];
    present();
    await begin();
    expect(there.last("app.beat")).toEqual({ visible: true, focused: true, project: null });
  });

  it("is taken again when the host does not know it any more, and kept in a crowd", async () => {
    const { there, join, pass } = rig();
    join(B);
    await pass(100);
    there.says.set("app.beat", () => {
      throw new HostError("invalid", "Too many requests on this connection.", true);
    });
    await pass(1_000);
    there.says.delete("app.beat");
    await pass(1_000);
    expect([there.times("app.attach"), there.times("app.beat")]).toEqual([1, 3]);
    there.says.set("app.beat", () => {
      throw new HostError("stale", "No window is attached to this host.", true);
    });
    await pass(1_000);
    there.says.delete("app.beat");
    await pass(1_000);
    expect(there.times("app.attach")).toBe(2);
  });

  it("ends with the connection, and begins again with the next one", async () => {
    const { there, join, lose, pass, waits } = rig();
    join(B);
    await pass(1_500);
    lose(B);
    const count = there.asked.length;
    expect(waits()).toBe(0);
    await pass(10_000);
    expect(there.asked).toHaveLength(count);
    join(B);
    await pass(0);
    expect(there.times("app.attach")).toBe(2);
  });
});

describe("the news of a paired computer", () => {
  it("come at once, then when there are some, and never wait there", async () => {
    const { there, join, news, pass } = rig();
    there.seq = 5;
    join(B);
    await pass(0);
    expect(news).toEqual([[B, 5]]);
    await pass(5_000);
    expect(news).toHaveLength(1);
    expect(there.times("journal.wait")).toBe(1 + 5_000 / FAR_MS);
    there.news("q");
    await pass(FAR_MS);
    expect(news.slice(1)).toEqual([[B, 6]]);
    const asked = there.asked.filter(({ method }) => method === "journal.wait");
    expect(asked[0]).toEqual({
      method: "journal.wait",
      params: { after: 0, timeoutMs: 0 },
      whose: "round",
    });
    expect(asked.every(({ params }) => params.timeoutMs === 0)).toBe(true);
  });

  it("come once more after a gap, also when nothing changed", async () => {
    const { there, join, lose, news, pass } = rig();
    join(B);
    await pass(2_000);
    lose(B);
    await pass(60_000);
    expect(news).toEqual([[B, 1]]);
    join(B);
    await pass(2_000);
    expect(news).toEqual([
      [B, 1],
      [B, 1],
    ]);
    there.news();
    await pass(FAR_MS);
    expect(news.at(-1)).toEqual([B, 2]);
  });

  it("let a round go that the host refuses, and miss nothing", async () => {
    const { there, join, news, logged, pass } = rig();
    join(B);
    await pass(100);
    there.says.set("journal.wait", () => {
      throw new HostError("invalid", "Too many requests on this connection.", true);
    });
    there.news("q");
    await pass(3 * FAR_MS);
    expect(news).toHaveLength(1);
    there.says.delete("journal.wait");
    await pass(FAR_MS);
    expect(news).toEqual([
      [B, 1],
      [B, 2],
    ]);
    expect(logged).toEqual([`${B}: The news from there: invalid.`]);
  });
});

describe("where a plan lives", () => {
  const held = (computer: string | null, counts: boolean | null, repo = "r") => ({
    ...{ computer, repo, counts },
  });

  it("is the computer with the only one that counts", () => {
    const cases: [Parameters<typeof homesOf>[0], [string, string | null][]][] = [
      [[held(null, true), held(B, false)], [["r", null]]],
      [[held(null, false), held(B, true)], [["r", B]]],
      [[held(null, true), held(B, true)], []],
      [[held(null, false), held(B, false)], []],
      // Not read yet.
      [[held(null, null), held(B, true)], []],
      [[held(null, false), held(B, null)], []],
      // Two folders of one repository, each with a plan: nobody can say which of them is meant.
      [[held(null, false), held(B, true), held(B, true)], []],
      [[held(null, false), held(B, true), held(C, true)], []],
    ];
    for (const [said, homes] of cases)
      expect([...homesOf(said)], JSON.stringify(said)).toEqual(homes);
    expect(homesOf([held(null, true), held(B, false), held(null, false, "s"), held(B, true, "s")]))
      .toEqual(new Map([["r", null], ["s", B]])); // prettier-ignore
  });

  const HERE = [{ repo: "r", ...SELF }];
  const THERE = [{ repo: "r", computer: B, name: "laptop" }];
  it.each<[string, Shown | undefined, Shown | undefined, unknown[], unknown[]]>([
    ["only here", "active", undefined, [], HERE],
    ["only there", undefined, "proposed", THERE, []],
    ["finished there", undefined, "done", THERE, []],
    ["on both", "active", "active", [], []],
    ["on none", undefined, undefined, [], []],
    ["there, and here one that is replaced", "replaced", "active", THERE, []],
    ["here, and there one that is replaced", "done", "replaced", [], HERE],
    ["there, and here a to-do list", "todo", "active", THERE, []],
    ["here, and there a to-do list", "active", "todo", [], HERE],
    ["nowhere, with a to-do list on both", "todo", "todo", [], []],
    ["nowhere, with a to-do list alone", undefined, "todo", [], []],
  ])("is told to the host at the other end: %s", async (_, here, far, toOwn, toFar) => {
    const { own, there, begin } = rig();
    own.has("here", here);
    there.has("q", far);
    await begin();
    expect(own.last("plan.carry")).toEqual({ plans: toOwn, wait: OWN_WAIT_MS });
    expect(there.last("plan.carry")).toEqual({ plans: toFar, wait: 0 });
  });

  it("is read again at news of either host, and only then", async () => {
    const { together, own, there, begin, pass } = rig();
    own.has("here");
    there.has("q");
    await begin();
    const count = (host: Host) => [host.times("app.state"), host.times("plan.show")];
    expect([count(own), count(there)]).toEqual([
      [1, 1],
      [1, 1],
    ]);
    await pass(60_000);
    expect([count(own), count(there)]).toEqual([
      [1, 1],
      [1, 1],
    ]);
    there.plans.set("q", "active");
    there.news("q");
    await pass(FAR_MS + OWN_WAIT_MS + 100);
    expect(count(there)).toEqual([2, 2]);
    expect(there.last("app.state")).toEqual({ after: 1 });
    expect(count(own)).toEqual([1, 1]);
    expect(own.heard).toEqual(THERE);
    // News of another project leave the plan as it was read.
    own.news("another");
    together.hear({ changed: ["another"], first: false });
    await pass(0);
    expect(count(own)).toEqual([2, 1]);
    own.plans.set("here", "active");
    together.hear({ changed: ["here"], first: false });
    await pass(OWN_WAIT_MS + 100);
    expect(count(own)).toEqual([3, 2]);
    expect(own.heard).toEqual([]);
  });

  it("is not lost with what could not be read", async () => {
    const { own, there, begin, pass } = rig();
    own.has("here");
    there.has("q", "active");
    for (const host of [own, there])
      host.says.set("plan.show", () => {
        throw new HostError("internal", "The records are busy.", true);
      });
    await begin();
    const before = own.times("plan.show") + there.times("plan.show");
    expect(before).toBe(2);
    own.says.clear();
    there.says.clear();
    await pass(AGAIN_MS + OWN_WAIT_MS);
    expect(own.heard).toEqual(THERE);
  });

  it("is never told to a computer about a third one", async () => {
    const { own, there, third, names, join, begin, pass } = rig();
    names.set(C, "server");
    own.has("here");
    there.has("q");
    third.has("z", "active");
    await begin();
    join(C);
    await pass(OWN_WAIT_MS * 2);
    expect(own.heard).toEqual([{ repo: "r", computer: C, name: "server" }]);
    expect(there.heard).toEqual([]);
    expect(third.heard).toEqual([]);
  });
});

describe("a call of a plan tool", () => {
  it("goes from here to the computer of the plan, and its answer back", async () => {
    const { own, there, begin, pass } = rig();
    own.has("here");
    there.has("q", "active");
    there.says.set("plan.far", () => ({ text: "Stored. 40 %" }));
    await begin();
    const { id, repo, tool, args, from } = callOf("k1");
    own.call(callOf("k1"));
    await pass(OWN_WAIT_MS + 100);
    expect(there.asked.filter(({ method }) => method === "plan.far")).toEqual([
      {
        method: "plan.far",
        params: { repo, tool, args, from: { ...from, ...SELF }, change: id },
        whose: "carrier",
      },
    ]);
    expect([...own.answers]).toEqual([["k1", { result: { text: "Stored. 40 %" } }]]);
    expect(there.answers.size).toBe(0);
  });

  it("goes from there to the plan here, and its answer back", async () => {
    const { own, there, begin, pass } = rig();
    own.has("here", "active");
    there.has("q");
    await begin();
    const { id, repo, tool, args, from } = callOf("k2");
    there.call(callOf("k2"));
    await pass(FAR_MS);
    expect(own.last("plan.far")).toEqual({
      ...{ repo, tool, args, change: id },
      from: { ...from, computer: B, name: "laptop" },
    });
    expect([...there.answers]).toEqual([["k2", { result: "done k2" }]]);
    expect(there.asked.find(({ method }) => method === "plan.carried")?.whose).toBe("carrier");
    expect(own.answers.size).toBe(0);
  });

  it("is refused as the plan's host refuses it, both ways", async () => {
    const coded = ["The step is gone.", true, "plan.refused.gone", { step: "a" }] as const;
    for (const from of ["here", "there"] as const) {
      const { own, there, begin, pass } = rig();
      own.has("here", from === "here" ? undefined : "active");
      there.has("q", from === "here" ? "active" : undefined);
      const [asks, does] = from === "here" ? [own, there] : [there, own];
      does.says.set("plan.far", ({ change }) => {
        if (change === "k1") throw new HostError("stale", ...coded);
        // What is for the agent alone has no code.
        throw new HostError("invalid", "There is no step “b”. Send one of: a.", true);
      });
      await begin();
      asks.call(callOf("k1"), callOf("k2"));
      await pass(OWN_WAIT_MS + 100);
      expect(asks.answers.get("k1"), from).toEqual({
        refused: { code: coded[2], args: coded[3], text: coded[0] },
      });
      expect(asks.answers.get("k2"), from).toMatchObject({
        refused: { text: "There is no step “b”. Send one of: a." },
      });
    }
  });

  it("is refused at once, with the name, while the computer of its plan is away", async () => {
    const { own, there, names, begin, lose, pass } = rig();
    // Another one is paired too, and it is not the one that is named.
    names.set(C, "server");
    own.has("here");
    there.has("q", "active");
    await begin();
    lose(B);
    own.call(callOf("k1"));
    await pass(OWN_WAIT_MS + 100);
    expect(own.answers.get("k1")).toEqual(refused(planAway("laptop")));
    expect(there.times("plan.far")).toBe(0);
  });

  it("is refused in English, whatever the language of the window is", async () => {
    sayRefusalsWith(({ code }) => `한국어 ${code}`);
    try {
      const { own, there, begin, lose, pass } = rig();
      own.has("here");
      there.has("q", "active");
      await begin();
      lose(B);
      own.call(callOf("k1"));
      await pass(OWN_WAIT_MS + 100);
      expect(own.answers.get("k1")).toEqual(refused(planAway("laptop")));
    } finally {
      sayRefusalsWith(null);
    }
  });

  it("is refused also where this window never saw the computer of its plan", async () => {
    const one = rig();
    one.start();
    one.own.call(callOf("k1"));
    await one.pass(100);
    // The only one that is paired.
    expect(one.own.answers.get("k1")).toEqual(refused(planAway("laptop")));
    const two = rig();
    two.names.set(C, "server");
    two.start();
    two.own.call(callOf("k1"));
    await two.pass(100);
    expect(two.own.answers.get("k1")).toEqual(refused(PLAN_NOWHERE));
  });

  it("holds no other one when it is slow", async () => {
    for (const from of ["here", "there"] as const) {
      const { own, there, begin, pass } = rig();
      own.has("here", from === "here" ? undefined : "active");
      there.has("q", from === "here" ? "active" : undefined);
      const [asks, does] = from === "here" ? [own, there] : [there, own];
      let finish: (said: string) => void = () => undefined;
      does.says.set("plan.far", ({ change }) =>
        change === "slow" ? new Promise((done) => (finish = done)) : "quick",
      );
      await begin();
      asks.call(callOf("slow"), callOf("k2"));
      await pass(OWN_WAIT_MS + 100);
      asks.call(callOf("k3"));
      await pass(OWN_WAIT_MS + 100);
      expect([...asks.answers.keys()], from).toEqual(["k2", "k3"]);
      finish("late");
      await pass(0);
      expect(asks.answers.get("slow"), from).toEqual({ result: "late" });
    }
  });

  it("has an answer when the host of its plan has none in time, and only one", async () => {
    const { own, there, begin, pass } = rig();
    own.has("here");
    there.has("q", "active");
    let finish: (said: string) => void = () => undefined;
    there.says.set("plan.far", () => new Promise((done) => (finish = done)));
    await begin();
    own.call(callOf("k1"));
    await pass(CARRY_MS - 1);
    expect(own.answers.size).toBe(0);
    await pass(1);
    expect(own.answers.get("k1")).toEqual(refused(planUnsure("laptop")));
    finish("late");
    await pass(100);
    expect(own.times("plan.carried")).toBe(1);
  });

  it("is given once to the host of its plan while it is on its way", async () => {
    const { own, there, begin, pass } = rig();
    own.has("here");
    there.has("q", "active");
    let finish: (said: string) => void = () => undefined;
    there.says.set("plan.far", () => new Promise((done) => (finish = done)));
    await begin();
    own.call(callOf("k1"));
    await pass(OWN_WAIT_MS + 100);
    own.call(callOf("k1"));
    await pass(OWN_WAIT_MS + 100);
    expect(there.times("plan.far")).toBe(1);
    finish("done");
    await pass(0);
    expect(own.answers.get("k1")).toEqual({ result: "done" });
    // One whose answer was lost is given out again, and the plan's host does it once by its change.
    own.call(callOf("k1"));
    await pass(OWN_WAIT_MS + 100);
    expect(there.times("plan.far")).toBe(2);
  });

  it("is answered when the connection ends or the computer is removed under it", async () => {
    for (const isRemoved of [false, true]) {
      const { together, own, there, names, connections, begin, lose, pass, waits } = rig();
      own.has("here");
      there.has("q", "active");
      there.says.set("plan.far", () => new Promise(() => undefined));
      await begin();
      own.call(callOf("k1"));
      await pass(OWN_WAIT_MS + 100);
      if (isRemoved) names.delete(B);
      lose(B);
      together.arrange();
      await settle();
      expect(own.answers.get("k1"), `removed: ${isRemoved}`).toEqual(refused(planUnsure("laptop")));
      if (!isRemoved) continue;
      // Nothing is paired any more: nothing is asked, waited for or open.
      await pass(OWN_WAIT_MS);
      const count = own.asked.length;
      await pass(60_000);
      expect([own.asked.length, waits(), connections.open]).toEqual([count, 0, 0]);
    }
  });

  it("goes from a paired computer to this one alone, never to a third", async () => {
    const { own, there, third, names, join, begin, pass } = rig();
    names.set(C, "server");
    own.has("here");
    there.has("q");
    third.has("z", "active");
    own.says.set("plan.far", () => {
      throw new HostError("not_found", "There is no plan here.", true);
    });
    await begin();
    join(C);
    await pass(OWN_WAIT_MS * 2);
    there.call(callOf("k1"));
    await pass(FAR_MS + 100);
    expect(third.times("plan.far")).toBe(0);
    expect(there.answers.get("k1")).toMatchObject({ refused: { text: "There is no plan here." } });
  });

  it("says that nothing was stored when the host here is not there", async () => {
    const { own, there, begin, pass } = rig();
    own.has("here", "active");
    there.has("q");
    await begin();
    own.says.set("plan.far", () => {
      throw new NobodyError();
    });
    there.call(callOf("k1"));
    await pass(FAR_MS);
    expect(there.answers.get("k1")).toEqual(refused(planAway("desk")));
  });
});

describe("hosts that do not know this", () => {
  it("are left alone, and nothing is carried to them", async () => {
    const { own, there, news, logged, start, join, pass } = rig();
    own.has("here");
    there.has("q", "active");
    start();
    join(B, ["hello", "changes.list"]);
    await pass(10_000);
    expect(there.asked).toEqual([]);
    expect([news, logged]).toEqual([[], []]);
    expect(own.heard).toEqual([]);
  });

  it("have news without a place, and a place without the carrier", async () => {
    const { own, there, news, start, join, pass, present } = rig();
    own.has("here", "active");
    there.has("q");
    present();
    start();
    join(B, ["journal.wait"]);
    await pass(1_000);
    expect(new Set(there.asked.map(({ method }) => method))).toEqual(new Set(["journal.wait"]));
    expect(news).toHaveLength(1);
    join(B, ["app.attach", "app.beat", "app.state", "journal.wait"]);
    await pass(1_000);
    expect(there.last("app.beat")?.project).toBe("q");
    expect([there.times("plan.carry"), there.times("plan.show")]).toEqual([0, 0]);
  });

  it("can be the one of this computer", async () => {
    const { own, there, start, join, pass } = rig();
    own.has("here");
    there.has("q", "active");
    start(["hello", "app.state", "plan.show"]);
    join(B);
    await pass(5_000);
    expect(own.times("plan.carry")).toBe(0);
    expect(there.times("plan.carry")).toBe(0);
  });
});

describe("the end", () => {
  it("of the host here ends what is carried, and the next one goes on", async () => {
    const { together, own, there, connections, begin, start, pass } = rig();
    own.has("here");
    there.has("q", "active");
    await begin();
    together.ownIs(null);
    await pass(OWN_WAIT_MS);
    const [asked, carried] = [own.asked.length, there.times("plan.carry")];
    await pass(10_000);
    expect([own.asked.length, there.times("plan.carry")]).toEqual([asked, carried]);
    expect(connections.open).toBe(0);
    // The place there does not need it.
    expect(there.times("app.beat")).toBeGreaterThan(10);
    start();
    await pass(OWN_WAIT_MS * 2);
    expect(own.heard).toEqual([{ repo: "r", computer: B, name: "laptop" }]);
  });

  it("of the window ends everything, and answers the agents that wait", async () => {
    const { together, own, there, connections, begin, pass, waits } = rig();
    own.has("here");
    there.has("q", "active");
    there.says.set("plan.far", () => new Promise(() => undefined));
    await begin();
    own.call(callOf("k1"));
    await pass(OWN_WAIT_MS + 100);
    await together.end();
    expect(own.answers.get("k1")).toEqual(refused(planUnsure("laptop")));
    expect(connections.open).toBe(0);
    const count = [own.asked.length, there.asked.length];
    await pass(60_000);
    expect([own.asked.length, there.asked.length]).toEqual(count);
    expect(waits()).toBe(0);
  });

  it("of the window waits a second for a host that takes no answer", async () => {
    const { together, own, there, connections, begin, pass } = rig();
    own.has("here");
    there.has("q", "active");
    there.says.set("plan.far", () => new Promise(() => undefined));
    own.says.set("plan.carried", () => new Promise(() => undefined));
    await begin();
    own.call(callOf("k1"));
    await pass(OWN_WAIT_MS + 100);
    let isOver = false;
    void together.end().then(() => (isOver = true));
    await pass(999);
    expect(isOver).toBe(false);
    await pass(1);
    expect([isOver, connections.open]).toEqual([true, 0]);
  });
});

describe("the connections to the host here", () => {
  it("are one for each request, and two stay open", async () => {
    const { clock } = testClock();
    const host = new Host(clock);
    const lets: (() => void)[] = [];
    host.says.set("plan.far", () => new Promise<void>((done) => lets.push(done)));
    let [made, closed] = [0, 0];
    const own = new OwnHost(() => {
      made += 1;
      return {
        call: (method, params) => host.ask(method, params),
        close: async () => void closed++,
      };
    });
    const ask = () => own.ask("plan.far", {} as never, 1_000);
    const all = [ask(), ask(), ask()];
    expect(made).toBe(3);
    for (const go of lets) go();
    await Promise.all(all);
    expect(closed).toBe(1);
    const next = ask();
    lets.at(-1)!();
    await next;
    expect([made, closed]).toEqual([3, 1]);
    await own.close();
    expect(closed).toBe(3);
  });
});

describe("the sentences for an agent", () => {
  it("are those of the app", () => {
    for (const say of [planAway("desk"), planUnsure("desk"), PLAN_NOWHERE])
      expect(tc({ ...say, text: "not known" })).toBe(say.text);
  });
});
