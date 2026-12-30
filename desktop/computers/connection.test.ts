// The states of the connection to a paired computer (docs/remote.md section 4), without a program, a
// clock or a host.
import { describe, expect, it } from "vitest";
import {
  CALL_MS,
  HELLO_MS,
  MOST_WAITING,
  computerIn,
  isRef,
  newConnection,
  refOf,
  step,
  type Connection,
  type Effect,
  type Heard,
  type Whose,
} from "./connection.ts";

const KEY = "ab".repeat(32);
const REF = refOf(KEY);
const METHODS = ["hello", "app.state", "answer"];

/** One connection, and what was wanted of whoever performs it. */
class Talk {
  state: Connection = newConnection(REF, "win-t", null);
  effects: Effect[] = [];
  private calls = 0;

  hear(event: Heard): Effect[] {
    const { state, effects } = step(this.state, event);
    this.state = state;
    this.effects = effects;
    return effects;
  }
  /** What was written last, to start with or later. */
  private written(): { id: string } {
    const sent = this.effects.filter((effect) => effect.do === "start" || effect.do === "write");
    return JSON.parse(sent.at(-1)!.text) as { id: string };
  }
  line(value: unknown, at = 1): Effect[] {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return this.hear({ is: "line", client: this.state.client, text, at });
  }
  exit(code: number | null): Effect[] {
    return this.hear({ is: "exit", client: this.state.client, code });
  }
  time(): Effect[] {
    return this.hear({ is: "time" });
  }
  call(method = "app.state", params: Record<string, unknown> = {}, whose?: Whose): Effect[] {
    const call = (this.calls += 1);
    return this.hear({ is: "call", call, method, params, ...(whose && { whose }) });
  }
  hello(more: Record<string, unknown> = {}, at = 1): Effect[] {
    const result = { protocol: 1, host: KEY, methods: METHODS, ...more };
    return this.line({ jsonrpc: "2.0", id: this.state.hello, result }, at);
  }
  answer(result: unknown = {}, at = 1): Effect[] {
    return this.line({ jsonrpc: "2.0", id: this.state.asked!.id, result }, at);
  }
  get now(): [string, string | null] {
    return [this.state.phase, this.state.reason];
  }
  get last(): { id: string } {
    return this.written();
  }
}

const connecting = () => {
  const talk = new Talk();
  talk.hear({ is: "paired" });
  return talk;
};
const connected = () => {
  const talk = connecting();
  talk.hello();
  return talk;
};
/** It was connected, and its next client runs. */
const lost = () => {
  const talk = connected();
  talk.exit(6);
  talk.time();
  return talk;
};

const wait = (effects: Effect[]) => effects.find((effect) => effect.do === "time")?.ms;
const refused = (effects: Effect[]) =>
  effects.filter((effect) => effect.do === "refuse").map(({ call, why }) => [call, why]);
const done = (effects: Effect[]) => effects.map((effect) => effect.do);
const texts = (effects: Effect[]) =>
  effects
    .filter((effect) => effect.do === "write")
    .map(({ text }) => JSON.parse(text) as Record<string, unknown>);

describe("the name of a computer", () => {
  it("is made of its key", () => {
    // SHA-256 of 32 zero bytes begins with 66687aadf862bd77.
    expect(refOf("00".repeat(32))).toBe("h-66687aadf862bd77");
    expect(isRef(REF)).toBe(true);
    for (const other of ["h-66687AADF862BD77", "h-1", "../h-66687aadf862bd77", "local", 7, null])
      expect(isRef(other)).toBe(false);
  });

  it("is all that the page can name in the options of a call", () => {
    for (const none of [undefined, null, {}, { computer: undefined }])
      expect(computerIn(none)).toBeNull();
    expect(computerIn({ computer: REF })).toBe(REF);
    for (const bad of [
      "h-66687aadf862bd77",
      [],
      { computer: null },
      { computer: "../../etc/passwd" },
      { computer: `${REF}\n` },
      { computer: REF, program: "/bin/sh" },
      { host: REF },
    ])
      expect(computerIn(bad), JSON.stringify(bad)).toBeUndefined();
  });
});

describe("a connection that is not there yet", () => {
  it("starts a client with a hello, and gives it a minute", () => {
    const talk = new Talk();
    const effects = talk.hear({ is: "paired" });
    expect(effects).toEqual([
      { do: "start", client: 1, text: expect.any(String) },
      { do: "time", ms: HELLO_MS },
    ]);
    expect(talk.last).toEqual({
      jsonrpc: "2.0",
      protocol: 1,
      id: "win-t-1",
      method: "hello",
      params: {},
    });
    expect(talk.now).toEqual(["connecting", null]);
  });

  it("is connected when its host says hello", () => {
    const talk = connecting();
    expect(talk.hello({}, 77)).toEqual([{ do: "time", ms: null }]);
    expect(talk.now).toEqual(["connected", null]);
    expect(talk.state.seen).toBe(77);
  });

  it("does not take a line that is no answer to the hello", () => {
    const talk = connecting();
    for (const line of ["", "no json", "7", "[]", { id: "win-t-9", result: {} }])
      expect(talk.line(line)).toEqual([]);
    expect(talk.now).toEqual(["connecting", null]);
  });

  for (const [code, reason] of [
    [0, "dropped"],
    [2, "waiting"],
    [4, "address"],
    [6, "dropped"],
    [null, "dropped"],
  ] as const)
    it(`tries again after exit ${code}`, () => {
      for (const [talk, phase] of [
        [connecting(), "connecting"],
        [lost(), "lost"],
      ] as const) {
        const effects = talk.exit(code);
        expect(done(effects)).toEqual(["time"]);
        expect(wait(effects)).toBeGreaterThan(0);
        expect(talk.now).toEqual([phase, reason]);
        expect(done(talk.time())).toEqual(["start", "time"]);
      }
    });

  for (const [code, reason] of [
    [1, "setup"],
    [3, "key"],
  ] as const)
    it(`is refused after exit ${code}, and tries no more`, () => {
      for (const talk of [connecting(), lost()]) {
        expect(talk.exit(code)).toEqual([{ do: "time", ms: null }]);
        expect(talk.now).toEqual(["refused", reason]);
      }
    });

  it("waits longer each time, and from the beginning after a hello", () => {
    const talk = connecting();
    const waits = Array.from({ length: 7 }, () => {
      const ms = wait(talk.exit(2));
      talk.time();
      return ms;
    });
    expect(waits).toEqual([500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000]);
    talk.hello();
    expect(wait(talk.exit(6))).toBe(500);
  });

  it("ends a client whose host says nothing for a minute", () => {
    const talk = connecting();
    expect(talk.time()).toEqual([
      { do: "kill", client: 1 },
      { do: "time", ms: 500 },
    ]);
    expect(talk.now).toEqual(["connecting", "late"]);
    // Its end is no news.
    expect(talk.hear({ is: "exit", client: 1, code: null })).toEqual([]);
    expect(wait(talk.effects)).toBeUndefined();
  });

  it("does not work with a host of another protocol, or another host", () => {
    for (const [more, reason] of [
      [{ protocol: 2 }, "protocol"],
      [{ protocol: "1" }, "protocol"],
      [{ methods: undefined }, "protocol"],
      [{ host: "cd".repeat(32) }, "identity"],
      [{ host: undefined }, "identity"],
    ] as const) {
      const talk = connecting();
      expect(done(talk.hello(more))).toEqual(["end", "time"]);
      expect(wait(talk.effects)).toBeNull();
      expect(talk.now).toEqual(["incompatible", reason]);
    }
    const talk = connecting();
    talk.line({ id: talk.state.hello, error: { code: -32000, message: "no", data: {} } });
    expect(talk.now).toEqual(["incompatible", "protocol"]);
  });

  it("refuses every call at once", () => {
    const refusedOne = connecting();
    refusedOne.exit(3);
    for (const talk of [connecting(), lost(), refusedOne])
      expect(talk.call()).toEqual([{ do: "refuse", call: 1, why: "away" }]);
  });
});

describe("a connection that is there", () => {
  it("is lost with its client, whatever the client says", () => {
    for (const [code, reason] of [
      [0, "dropped"],
      [1, "dropped"],
      [2, "waiting"],
      [4, "address"],
      [6, "dropped"],
      [null, "dropped"],
    ] as const) {
      const talk = connected();
      expect(wait(talk.exit(code))).toBe(500);
      expect(talk.now, `exit ${code}`).toEqual(["lost", reason]);
    }
    const talk = connected();
    talk.exit(3);
    expect(talk.now).toEqual(["refused", "key"]);
  });

  it("asks one call at a time, in order", () => {
    const talk = connected();
    const first = talk.call("app.state", { project: "p" });
    expect(texts(first)).toEqual([
      { jsonrpc: "2.0", protocol: 1, id: "win-t-2", method: "app.state", params: { project: "p" } },
    ]);
    expect(wait(first)).toBe(CALL_MS);
    expect(talk.call()).toEqual([]);
    expect(talk.call()).toEqual([]);
    const second = talk.answer({ a: 1 }, 99);
    expect(second[0]).toEqual({ do: "answer", call: 1, reply: { ok: true, result: { a: 1 } } });
    expect(texts(second)).toMatchObject([{ id: "win-t-3" }]);
    // The time counts from the moment it is asked.
    expect(wait(second)).toBe(CALL_MS);
    expect(talk.state.seen).toBe(99);
    talk.answer();
    expect(talk.answer()).toEqual([
      { do: "answer", call: 3, reply: { ok: true, result: {} } },
      { do: "time", ms: null },
    ]);
  });

  it("gives a refusal of the other host to the call", () => {
    const talk = connected();
    talk.call();
    const data = { kind: "stale", coded: { code: "a.b", args: {} } };
    const effects = talk.line({
      id: talk.state.asked!.id,
      error: { code: -32000, message: "m", data },
    });
    expect(effects[0]).toEqual({ do: "answer", call: 1, reply: { ok: false, message: "m", data } });
    expect(talk.now).toEqual(["connected", null]);
  });

  it(`lets ${MOST_WAITING} calls wait behind the one it asks`, () => {
    const talk = connected();
    for (let n = 0; n <= MOST_WAITING; n += 1) expect(refused(talk.call())).toEqual([]);
    expect(refused(talk.call())).toEqual([[MOST_WAITING + 2, "many"]]);
    talk.answer();
    expect(refused(talk.call())).toEqual([]);
  });

  it("does not ask what its host does not serve", () => {
    const talk = connected();
    expect(talk.call("git.push")).toEqual([{ do: "refuse", call: 1, why: "unsupported" }]);
  });

  it("does not ask what cannot be written", () => {
    const talk = connected();
    expect(refused(talk.call("app.state", { n: 1n }))).toEqual([[1, "notJson"]]);
    const text = "a".repeat(16 * 1024 * 1024);
    expect(refused(talk.call("app.state", { text }))).toEqual([[2, "large"]]);
    expect(done(talk.call())).toEqual(["write", "time"]);
  });

  it("ends a client that does not answer a call in time", () => {
    const talk = connected();
    talk.call();
    talk.call();
    expect(talk.time()).toEqual([
      { do: "kill", client: 1 },
      { do: "refuse", call: 1, why: "away" },
      { do: "refuse", call: 2, why: "away" },
      { do: "time", ms: 500 },
    ]);
    expect(talk.now).toEqual(["lost", "late"]);
  });

  it("ends a client that answers something else", () => {
    for (const line of [{ id: "win-t-1", result: {} }, "no json"]) {
      const talk = connected();
      talk.call();
      expect(done(talk.line(line))).toEqual(["kill", "refuse", "time"]);
      expect(talk.now).toEqual(["lost", "dropped"]);
    }
  });

  it("does not hear a client from before", () => {
    const talk = connected();
    talk.exit(6);
    talk.time();
    talk.hello();
    talk.call();
    const text = JSON.stringify({ id: talk.state.asked!.id, result: "old" });
    expect(talk.hear({ is: "line", client: 1, text, at: 1 })).toEqual([]);
    expect(talk.hear({ is: "exit", client: 1, code: 3 })).toEqual([]);
    expect(talk.now).toEqual(["connected", null]);
  });
});

describe("a call that takes long at the own host too", () => {
  const push = { project: "p", change: "c-9" };
  const serves = { methods: [...METHODS, "git.push"] };
  /** Its host serves the push of a project. */
  const connected = () => {
    const talk = connecting();
    talk.hello(serves);
    return talk;
  };

  it("has the time it has there, and the next call its own", () => {
    const talk = connected();
    // A push has 60 s for the remote, and the window waits 75 s for it at the own host.
    expect(wait(talk.call("git.push", push))).toBe(75_000);
    talk.call();
    expect(wait(talk.answer({ pushed: true }))).toBe(CALL_MS);
  });

  it("keeps that time when it is asked again", () => {
    const talk = connected();
    talk.call("git.push", push);
    talk.exit(6);
    talk.time();
    expect(wait(talk.hello(serves))).toBe(75_000);
  });

  it("is lost with its connection when that time has passed", () => {
    const talk = connected();
    talk.call("git.push", push);
    expect(refused(talk.time())).toEqual([[1, "away"]]);
    expect(talk.now).toEqual(["lost", "late"]);
  });
});

describe("a write whose answer was lost", () => {
  const change = { change: "c-1", text: "yes" };

  it("is asked again once, the same, before anything else", () => {
    const talk = connected();
    const [sent] = texts(talk.call("answer", change));
    expect(refused(talk.exit(6))).toEqual([[1, "away"]]);
    talk.time();
    const again = talk.hello();
    expect(texts(again)).toEqual([sent]);
    expect(wait(again)).toBe(CALL_MS);
    // A call waits behind it, and nobody hears its answer a second time.
    expect(talk.call()).toEqual([]);
    const next = talk.answer({ ok: true });
    expect(done(next)).toEqual(["write", "time"]);
    expect(texts(next)).toMatchObject([{ method: "app.state" }]);
  });

  it("is not asked a third time", () => {
    const talk = connected();
    talk.call("answer", change);
    talk.exit(6);
    talk.time();
    talk.hello();
    talk.exit(6);
    talk.time();
    expect(texts(talk.hello())).toEqual([]);
  });

  it("is kept while the computer is away for long", () => {
    const talk = connected();
    talk.call("answer", change);
    talk.time();
    for (let n = 0; n < 5; n += 1) {
      talk.time();
      talk.exit(2);
    }
    talk.time();
    expect(texts(talk.hello())).toMatchObject([{ method: "answer", params: change }]);
  });

  it("is not a read, and not one that was never asked", () => {
    const talk = connected();
    talk.call("app.state");
    talk.call("answer", change);
    expect(refused(talk.exit(6))).toEqual([
      [1, "away"],
      [2, "away"],
    ]);
    talk.time();
    expect(texts(talk.hello())).toEqual([]);
  });
});

describe("pairing anew and letting go", () => {
  it("tries a refused computer from the beginning", () => {
    const talk = connecting();
    talk.exit(3);
    expect(done(talk.hear({ is: "paired" }))).toEqual(["start", "time"]);
    expect(talk.now).toEqual(["connecting", null]);
    expect(wait(talk.exit(2))).toBe(500);
  });

  it("ends the client that still uses the pairing before", () => {
    const talk = connected();
    talk.call();
    const effects = talk.hear({ is: "paired" });
    expect(refused(effects)).toEqual([[1, "away"]]);
    expect(effects).toContainEqual({ do: "kill", client: 1 });
    expect(effects).toContainEqual({ do: "start", client: 2, text: expect.any(String) });
  });

  it("refuses what waits when the computer is let go of", () => {
    const talk = connected();
    talk.call("answer", { change: "c" });
    talk.call();
    const effects = talk.hear({ is: "over" });
    expect(refused(effects)).toEqual([
      [1, "away"],
      [2, "away"],
    ]);
    expect(done(effects).slice(2)).toEqual(["end", "time"]);
    expect(wait(effects)).toBeNull();
    expect(talk.state.unsure).toBeNull();
    expect(talk.exit(0)).toEqual([]);
  });

  it("ends at once a client that waits for its host", () => {
    expect(done(connecting().hear({ is: "over" }))).toEqual(["kill", "time"]);
  });
});

describe("what the main process asks again and again", () => {
  /** The number that each call has in its params, in the order in which they are asked. */
  const order = (talk: Talk, count: number) => {
    const asked: unknown[] = [];
    for (let n = 0; n < count; n += 1)
      asked.push(...texts(talk.answer()).map(({ params }) => (params as { n: number }).n));
    return asked;
  };

  it("waits behind every call of the page and of the carrier", () => {
    const talk = connected();
    talk.call("app.state", { n: 0 }, "round");
    talk.call("app.state", { n: 1 }, "round");
    talk.call("app.state", { n: 2 }, "round");
    talk.call("app.state", { n: 3 });
    talk.call("app.state", { n: 4 }, "carrier");
    talk.call("app.state", { n: 5 });
    // The one that is asked already is all that a call of the page waits for.
    expect(order(talk, 6)).toEqual([3, 4, 5, 1, 2]);
  });

  it("takes no place in the line from the page", () => {
    const talk = connected();
    talk.call("app.state", {}, "round");
    talk.call("app.state", {}, "round");
    for (let n = 0; n < MOST_WAITING; n += 1) expect(refused(talk.call())).toEqual([]);
    expect(refused(talk.call())).toMatchObject([[expect.any(Number), "many"]]);
    expect(refused(talk.call("app.state", {}, "round"))).toEqual([]);
  });

  it("is away with its connection like the others", () => {
    const talk = connected();
    talk.call("app.state", {}, "round");
    talk.call("app.state", {}, "round");
    expect(refused(talk.exit(6))).toEqual([
      [1, "away"],
      [2, "away"],
    ]);
  });
});

describe("a call that an agent waits for", () => {
  it("is not sent again with the next connection: the agent has an answer by then", () => {
    for (const [whose, sent] of [
      ["page", 1],
      ["carrier", 0],
    ] as const) {
      const talk = connected();
      talk.call("answer", { change: "k1" }, whose);
      talk.exit(6);
      talk.time();
      expect(texts(talk.hello()), whose).toHaveLength(sent);
    }
  });
});
