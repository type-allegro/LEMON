import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentState } from "../../shared/bridge.ts";
import type { Connect } from "../connect/index.ts";
import { AgentWatch } from "./agents.ts";

const agent = (more: Partial<AgentState> = {}): AgentState => ({
  agent: "codex",
  version: "1.0.0",
  signedIn: "yes",
  connected: "yes",
  folders: [],
  trust: "ok",
  ...more,
});

/** Stand-ins for the agents: `now` is what they are. */
function rig(first: Partial<AgentState> = {}, takes = 0) {
  const state = { now: [agent(first)], did: [] as string[] };
  const sent: AgentState[][] = [];
  const lines: string[] = [];
  const did = async <T>(what: string, value: T): Promise<T> => {
    state.did.push(what);
    if (takes) await new Promise((done) => setTimeout(done, takes));
    return value;
  };
  const connect: Connect = {
    agents: () => did("look", state.now),
    needsTrust: () => did("needsTrust", state.now[0]!.trust === "needed"),
    connect: () => did("connect", { agents: state.now, failed: [] }),
    disconnect: () => did("disconnect", { agents: state.now, failed: [] }),
    disconnectAll: () => did("disconnectAll", []),
    keep: () => did("keep", [{ agent: "codex", path: "~/.codex/hooks.json", reason: "busy" }]),
    signIn: () => did("signIn", undefined),
    installPage: () => "",
  };
  const watch = new AgentWatch({
    connect,
    send: (agents) => sent.push(agents),
    log: (line) => lines.push(line),
  });
  return { watch, state, sent, lines };
}
const settle = () => vi.advanceTimersByTimeAsync(10);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the agents the page is told of", () => {
  it("are renewed once at the start, then looked at", async () => {
    const { watch, state, sent, lines } = rig();
    expect(watch.known).toBeNull();
    await watch.start();
    expect(state.did).toEqual(["keep", "look"]);
    expect(sent).toEqual([state.now]);
    expect(watch.known).toEqual(state.now);
    expect(lines).toEqual(["Not renewed: ~/.codex/hooks.json: busy"]);
  });

  it("are looked at and not renewed by a window that is older than another one here", async () => {
    const { watch, state, lines } = rig();
    await watch.start(false);
    expect(state.did).toEqual(["look"]);
    expect(lines).toEqual([]);
  });

  it("are told after each change", async () => {
    const { watch, state, sent } = rig();
    expect((await watch.connect(["codex"])).agents).toEqual(state.now);
    await watch.disconnect(["codex"]);
    expect(sent).toHaveLength(2);
    expect(state.did).toEqual(["connect", "disconnect"]);
  });

  it("are looked at when the window gets the focus while something is missing", async () => {
    for (const [missing, looks] of [
      [{}, 0],
      [{ signedIn: "no" }, 1],
      [{ trust: "needed" }, 1],
      [{ signedIn: "unknown" }, 0],
      [{ version: null, signedIn: "no" }, 0],
    ] as const) {
      const { watch, state } = rig(missing);
      watch.focused();
      await watch.look();
      state.did.length = 0;
      watch.focused();
      await settle();
      expect(state.did.length, JSON.stringify(missing)).toBe(looks);
    }
  });

  it("are looked at once the person trusted the hooks in Codex, whatever has the focus", async () => {
    const { watch, state, sent } = rig({ trust: "needed" });
    await watch.start();
    state.did.length = 0;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(new Set(state.did)).toEqual(new Set(["needsTrust"]));
    expect(sent).toHaveLength(1);
    state.now = [agent()];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(state.did.slice(-2)).toEqual(["needsTrust", "look"]);
    expect(sent.at(-1)).toEqual([agent()]);
    const { length } = state.did;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.did).toHaveLength(length);
  });

  it("are looked at once more when Codex's record cannot be read any more", async () => {
    const { watch, state, sent } = rig({ trust: "needed" });
    await watch.look();
    state.now = [agent({ trust: "unknown" })];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.did).toEqual(["look", "needsTrust", "look"]);
    expect(sent.at(-1)).toEqual(state.now);
  });

  it("are not looked at after the end, also when an answer was under way", async () => {
    for (const at of [500, 3_000, 3_500]) {
      const { watch, state } = rig({ trust: "needed" }, 1_000);
      void watch.look();
      await vi.advanceTimersByTimeAsync(at);
      watch.end();
      // The answer that was under way still comes.
      const { length } = state.did;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state.did, String(at)).toHaveLength(length);
    }
    const { watch, state } = rig({ signedIn: "no" }, 1_000);
    void watch.signIn("codex");
    watch.end();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.did).toEqual(["signIn"]);
  });

  it("are not asked for a trust that nobody waits for", async () => {
    for (const none of [
      {},
      { trust: "unknown" },
      { trust: "needed", connected: "no" },
      { trust: "needed", version: null },
      { trust: "needed", agent: "cursor" },
    ] as const) {
      const { watch, state } = rig(none);
      await watch.look();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state.did, JSON.stringify(none)).toEqual(["look"]);
    }
    const { watch, state } = rig({ trust: "needed" });
    await watch.look();
    watch.end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.did).toEqual(["look"]);
  });

  it("are looked at when a conversation of Codex or Cursor called", async () => {
    const { watch, state } = rig();
    await watch.look();
    watch.called(["claude-code"]);
    watch.called([]);
    await settle();
    expect(state.did).toEqual(["look"]);
    watch.called(["claude-code", "codex"]);
    await settle();
    watch.called(["cursor"]);
    await settle();
    expect(state.did).toEqual(["look", "look", "look"]);
  });

  it("are asked once at a time, and once more for what came meanwhile", async () => {
    const { watch, state, sent } = rig({}, 100);
    const first = watch.look();
    void watch.look();
    void watch.look();
    await vi.advanceTimersByTimeAsync(100);
    await first;
    await vi.advanceTimersByTimeAsync(500);
    expect(state.did).toEqual(["look", "look"]);
    expect(sent).toHaveLength(2);
  });

  it("are looked for after a sign-in until it is there", async () => {
    const { watch, state } = rig({ signedIn: "no" });
    await watch.signIn("codex");
    expect(state.did).toEqual(["signIn"]);
    await vi.advanceTimersByTimeAsync(61_000);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(state.did).toEqual(["signIn", "look", "look"]);
    state.now = [agent()];
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.did).toEqual(["signIn", "look", "look", "look"]);
  });

  it("are not looked for without end", async () => {
    const { watch, state } = rig({ signedIn: "no" });
    await watch.signIn("codex");
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(state.did.length).toBeLessThan(13);
    const { length } = state.did;
    await watch.signIn("codex");
    watch.end();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(state.did).toHaveLength(length + 1);
  });
});
