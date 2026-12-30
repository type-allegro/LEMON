import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AgentState, Reply } from "../../../shared/bridge.ts";
import { useShell } from "../../state/shell.ts";
import { settle } from "../../state/testing.ts";
import {
  connect,
  disconnect,
  lookAgain,
  makeWritable,
  signIn,
  useConnecting,
} from "./connecting.ts";

const agent = (change: Partial<AgentState> = {}): AgentState => ({
  agent: "codex",
  version: "1.0.0",
  signedIn: "yes",
  connected: "no",
  folders: [],
  trust: "ok",
  ...change,
});

/** Each act waits until the test answers it. */
let open: { action: Action; answer: (reply: Reply) => Promise<void> }[];
const ok = (result: unknown): Reply => ({ ok: true, result });
const no = (message: string): Reply => ({
  ok: false,
  error: { kind: "internal", message, code: null },
});

beforeEach(() => {
  open = [];
  vi.stubGlobal("window", {
    lemonade: {
      act: (action: Action) =>
        new Promise<Reply>((resolve) =>
          open.push({
            action,
            answer: (reply) => {
              resolve(reply);
              return settle();
            },
          }),
        ),
    },
  });
  useConnecting.setState(useConnecting.getInitialState(), true);
  useShell.setState({ agents: [agent()] });
});

describe("connecting", () => {
  it("goes out once, however often it is pressed, and says what is going on", async () => {
    const all = Promise.all([connect(["codex"]), connect(["codex"]), disconnect(["codex"])]);
    expect(open.map(({ action }) => action)).toEqual([{ do: "connect", agents: ["codex"] }]);
    expect(useConnecting.getState().doing).toEqual({ what: "connect", agents: ["codex"] });
    const connected = [agent({ connected: "yes" })];
    await open[0]?.answer(ok({ agents: connected, failed: [] }));
    expect(await all).toEqual([true, false, false]);
    expect(useConnecting.getState().doing).toBeNull();
    expect(useShell.getState().agents).toEqual(connected);
  });

  it("keeps each file that failed until its agent is tried again", async () => {
    const failed = (["codex", "cursor"] as const).map((name) => ({
      agent: name,
      path: `~/.${name}/hooks.json`,
      reason: "Read-only.",
    }));
    const first = connect(["codex", "cursor"]);
    await open[0]?.answer(ok({ agents: [agent({ connected: "part" })], failed }));
    expect(await first).toBe(false);
    expect(useConnecting.getState().failed).toEqual(failed);
    const second = connect(["codex"]);
    expect(useConnecting.getState().failed).toEqual([failed[1]]);
    await open[1]?.answer(ok({ agents: [agent({ connected: "yes" })], failed: [] }));
    expect(await second).toBe(true);
    expect(useConnecting.getState().failed).toEqual([failed[1]]);
  });

  it("says why nothing was done, and forgets it with the next press", async () => {
    const refused = connect(["codex"]);
    await open[0]?.answer(no("It is not installed."));
    expect(await refused).toBe(false);
    expect(useConnecting.getState()).toMatchObject({
      doing: null,
      refused: { agents: ["codex"], message: "It is not installed." },
    });
    void signIn("codex");
    expect(useConnecting.getState().refused).toBeNull();
    await open[1]?.answer(no("No terminal."));
    expect(useConnecting.getState().refused).toEqual({
      agents: ["codex"],
      message: "No terminal.",
    });
  });

  it("keeps the line of a file that is repaired until the answer", async () => {
    const path = "~/.codex/config.toml";
    const failed = [{ agent: "codex" as const, path, reason: "Read-only.", repair: "writable" }];
    void connect(["codex"]);
    await open[0]?.answer(ok({ agents: [agent()], failed }));
    const writing = makeWritable("codex", path);
    expect(open[1]?.action).toEqual({ do: "writable", agent: "codex", path });
    expect(useConnecting.getState()).toMatchObject({ doing: { what: "connect", path }, failed });
    await open[1]?.answer(no("It belongs to somebody else."));
    expect(await writing).toBe(false);
    expect(useConnecting.getState()).toMatchObject({
      ...{ doing: null, failed },
      refused: { agents: ["codex"], message: "It belongs to somebody else." },
    });
    const again = connect(["codex"], path);
    expect(open[2]?.action).toEqual({ do: "connect", agents: ["codex"] });
    expect(useConnecting.getState()).toMatchObject({ failed, refused: null });
    await open[2]?.answer(ok({ agents: [agent({ connected: "yes" })], failed: [] }));
    expect(await again).toBe(true);
    expect(useConnecting.getState().failed).toEqual([]);
  });

  it("does nothing for nobody", async () => {
    expect(await connect([])).toBe(false);
    expect(open).toEqual([]);
  });
});

describe("looking again", () => {
  it("asks once at a time and shows the answer", async () => {
    void lookAgain();
    void lookAgain();
    expect(open).toHaveLength(1);
    expect(useConnecting.getState().looking).toBe(true);
    await open[0]?.answer(ok([agent({ version: "2.0.0" })]));
    expect(useConnecting.getState().looking).toBe(false);
    expect(useShell.getState().agents?.[0]?.version).toBe("2.0.0");
  });

  it("does not put an older answer over what connecting said", async () => {
    void lookAgain();
    const connecting = connect(["codex"]);
    await open[1]?.answer(ok({ agents: [agent({ connected: "yes" })], failed: [] }));
    await connecting;
    await open[0]?.answer(ok([agent({ connected: "no" })]));
    expect(useShell.getState().agents?.[0]?.connected).toBe("yes");
  });
});
