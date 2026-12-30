// `Stay reachable` (docs/desktop.md section 10.9): what the host hears, and a start at sign-in.
import { describe, expect, it } from "vitest";
import type { HostState } from "../../shared/bridge.ts";
import { HostError, NobodyError } from "../host/client.ts";
import type { AskHost } from "./computers.ts";
import { startReachable, tellReachable, type Link } from "./reachable.ts";

const READY = { state: "ready" } as HostState;
const FAILED = { state: "failed", reason: "noHost" } as unknown as HostState;

function rig(state: HostState = READY, why: Error | null = null) {
  const did: unknown[] = [];
  const logged: string[] = [];
  let current = { state: "starting" } as HostState;
  const call: AskHost = async (method, params) => {
    did.push([method, { ...params, change: undefined }]);
    if (why) throw why;
    return { on: true } as never;
  };
  const link: Link = {
    get current() {
      return current;
    },
    present: (presence) => did.push(["present", presence]),
    async start() {
      did.push("start");
      current = state;
    },
    call,
    async close() {
      did.push("close");
    },
  };
  return { link, did, logged, call, log: (line: string) => void logged.push(line) };
}
const HIDDEN = ["present", { visible: false, focused: false, project: null }];
const told = (on: boolean) => ["pair.reachable", { on, change: undefined }];

describe("a start at sign-in", () => {
  it("starts the host, tells it to stay and lets go of it", async () => {
    const { link, did, logged, log } = rig();
    expect(await startReachable(link, log)).toBe(true);
    expect(did).toEqual([HIDDEN, "start", told(true), "close"]);
    expect(logged).toEqual([]);
  });

  it("ends also where no host starts", async () => {
    const { link, did, logged, log } = rig(FAILED);
    expect(await startReachable(link, log)).toBe(false);
    expect(did).toEqual([HIDDEN, "start", "close"]);
    expect(logged).toHaveLength(1);
  });

  it("ends also where the host does not answer", async () => {
    const { link, did, log } = rig(READY, new NobodyError());
    expect(await startReachable(link, log)).toBe(false);
    expect(did.at(-1)).toBe("close");
  });
});

describe("what the host hears of the setting", () => {
  it("is what it says, each time as a change of its own", async () => {
    const changes: unknown[] = [];
    const ask: AskHost = async (_method, params) => {
      changes.push((params as { change: string }).change);
      return {} as never;
    };
    expect(await tellReachable(ask, true, () => undefined)).toBe(true);
    expect(await tellReachable(ask, false, () => undefined)).toBe(true);
    expect(new Set(changes).size).toBe(2);
  });

  it("is no matter for a host from before pairing, unless it is to stay", async () => {
    const { call, logged, log } = rig(READY, new HostError("unsupported", "no", true));
    expect(await tellReachable(call, false, log)).toBe(false);
    expect(logged).toEqual([]);
    expect(await tellReachable(call, true, log)).toBe(false);
    expect(logged).toHaveLength(1);
  });
});
