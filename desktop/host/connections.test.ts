import { describe, expect, it } from "vitest";
import type { HostClient } from "./client.ts";
import { Connections, roadOf } from "./connections.ts";

function rig() {
  const made: { reads: boolean; calls: [string, number | undefined][]; closed: boolean }[] = [];
  const connections = new Connections((reads) => {
    const client = { reads, calls: [] as [string, number | undefined][], closed: false };
    made.push(client);
    return {
      // The map never answers here.
      call: (method: string, _params: unknown, limit?: number) => {
        client.calls.push([method, limit]);
        return method === "flow.graph" ? new Promise(() => {}) : Promise.resolve(method);
      },
      close: async () => void (client.closed = true),
    } as unknown as HostClient;
  });
  return { connections, made };
}

describe("the connections of the window", () => {
  it("has a road for each kind of request", () => {
    expect(roadOf("approval.decide")).toBe("quick");
    expect(roadOf("app.state")).toBe("quick");
    expect(roadOf("flow.graph")).toBe("map");
    expect(roadOf("revert.apply")).toBe("long");
    expect(roadOf("app.stop")).toBe("long");
    expect(roadOf("session.send")).toBe("session");
    expect(roadOf("session.list")).toBe("quick");
    expect(roadOf("toString")).toBe("quick");
  });

  it("answers the person while the map is worked out", async () => {
    const { connections, made } = rig();
    void connections.call("flow.graph", {});
    expect(await connections.call("approval.decide", {})).toBe("approval.decide");
    expect(await connections.call("question.answer", {})).toBe("question.answer");
    expect(made.map(({ reads, calls }) => [reads, calls.length])).toEqual([
      [true, 1],
      [false, 2],
    ]);
  });

  it("gives what can take long the time for it", async () => {
    const { connections, made } = rig();
    await connections.call("revert.apply", {});
    await connections.call("app.state", {});
    await connections.call("app.state", {}, 500);
    expect(made[0]?.calls).toEqual([["revert.apply", 75_000]]);
    expect(made[1]?.calls).toEqual([
      ["app.state", undefined],
      ["app.state", 500],
    ]);
  });

  it("closes all of them and opens none after it", async () => {
    const { connections, made } = rig();
    await connections.call("app.state", {});
    await connections.call("session.start", {});
    await connections.close();
    expect(made.map(({ closed }) => closed)).toEqual([true, true]);
    await expect(connections.call("app.state", {})).rejects.toThrow("closed");
    expect(made).toHaveLength(2);
  });
});
