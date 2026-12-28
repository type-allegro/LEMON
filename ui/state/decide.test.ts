// An answer of the person goes out once (sections 7.12, 12.8 and 14.1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decide, PRESS_MS, useDecisions } from "./decide.ts";
import { listen } from "./events.ts";
import { useShell } from "./shell.ts";
import { fakeBridge, settle, type FakeBridge } from "./testing.ts";

let bridge: FakeBridge;
let stop = () => {};
/** Each test begins long after the last press of the one before. */
let since = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.advanceTimersByTime((since += 1_000_000));
  useShell.setState(useShell.getInitialState(), true);
  useDecisions.setState({}, true);
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stop = listen();
  bridge.host("ready");
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

const allow = (key: string) => decide(key, "approval.decide", { approval: key, decision: "allow" });
const last = () => {
  const asked = bridge.asked.at(-1);
  if (!asked) throw new Error("nothing was sent");
  return asked;
};

describe("a decision", () => {
  it("is sent with a change of its own", async () => {
    void allow("a");
    await last().answer({});
    vi.advanceTimersByTime(PRESS_MS);
    void allow("b");
    const [first, second] = bridge.asked.map((asked) => asked.params.change);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toMatch(/^[0-9a-f-]{36}$/);
    expect(first).not.toBe(second);
  });

  it("does nothing when it is pressed again within 0.7 s", async () => {
    const sent = allow("a");
    expect(await allow("a")).toBeNull();
    await last().answer({});
    expect(await sent).toEqual({ answer: {} });
    vi.advanceTimersByTime(PRESS_MS - 1);
    expect(await allow("a")).toBeNull();
    expect(bridge.asked).toHaveLength(1);
  });

  it("does not answer the next card with the second half of a double click", async () => {
    void allow("a");
    await last().answer({});
    vi.advanceTimersByTime(200);
    expect(await allow("b")).toBeNull();
    vi.advanceTimersByTime(PRESS_MS);
    void allow("b");
    expect(bridge.asked).toHaveLength(2);
  });

  it("waits for its answer however long that takes", async () => {
    void allow("a");
    vi.advanceTimersByTime(60_000);
    expect(useDecisions.getState().a?.state).toBe("sending");
    expect(await allow("a")).toBeNull();
    expect(bridge.asked).toHaveLength(1);
  });

  it("that is refused shows the sentence of the host and can be made again", async () => {
    const sent = allow("a");
    await last().refuse("conflict", "Allowed in Claude Code.");
    expect(await sent).toBeNull();
    expect(useDecisions.getState().a).toMatchObject({
      state: "refused",
      problem: { message: "Allowed in Claude Code." },
    });
    const before = last().params.change;
    vi.advanceTimersByTime(PRESS_MS);
    void allow("a");
    expect(useDecisions.getState().a?.state).toBe("sending");
    expect(last().params.change).not.toBe(before);
  });

  it("whose answer was lost goes out again as the same change, so it counts once", async () => {
    void allow("a");
    await last().refuse("internal", "The connection to LEMON’s background program is closed.");
    const before = last().params.change;
    vi.advanceTimersByTime(PRESS_MS);
    void allow("a");
    expect(last().params.change).toBe(before);
    await last().refuse("internal", "The connection to LEMON’s background program is closed.");
    vi.advanceTimersByTime(PRESS_MS);
    void decide("a", "approval.decide", { approval: "a", decision: "deny" });
    expect(last().params.change).not.toBe(before);
  });

  it("names its change as the method does: `command` for work started in the app", async () => {
    void decide("run", "coderun.approve", { run: "r", digest: "d" });
    const { change, command, ...others } = last().params;
    expect(command).toMatch(/^[0-9a-f-]{36}$/);
    expect(change).toBeUndefined();
    expect(others).toEqual({ run: "r", digest: "d" });
    await last().refuse("internal", "The connection to LEMON’s background program is closed.");
    vi.advanceTimersByTime(PRESS_MS);
    void decide("run", "coderun.approve", { run: "r", digest: "d" });
    expect(last().params.command).toBe(command);

    vi.advanceTimersByTime(PRESS_MS);
    void allow("a");
    expect(last().params.change).toMatch(/^[0-9a-f-]{36}$/);
    expect(last().params).not.toHaveProperty("command");
  });

  it("is not sent while the host is away", async () => {
    bridge.host("away");
    expect(await allow("a")).toBeNull();
    expect(bridge.asked).toHaveLength(0);
    bridge.host("ready");
    void allow("a");
    await settle();
    expect(bridge.asked).toHaveLength(1);
  });
});
