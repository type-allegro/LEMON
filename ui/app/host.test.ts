import { describe, expect, it } from "vitest";
import type { Bridge } from "../contract";
import type { BridgeReply } from "../remote";
import { asHostError, createHost } from "./host";

function bridge(reply: BridgeReply | Promise<BridgeReply>, seen: unknown[] = []): Bridge {
  return {
    call: (...args) => {
      seen.push(args);
      return Promise.resolve(reply);
    },
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: () => {},
  };
}

describe("host client", () => {
  it("returns the result and passes the host option through", async () => {
    const seen: unknown[] = [];
    const host = createHost(bridge({ ok: true, result: { activeRuns: 0, links: [] } }, seen));
    expect(await host.call("host.status", {}, { host: "h-0123456789abcdef" })).toEqual({
      activeRuns: 0,
      links: [],
    });
    expect(seen).toEqual([["host.status", {}, { host: "h-0123456789abcdef" }]]);
  });

  it("throws an Error with the kind and data of a refused request", async () => {
    const data = { host: "local" as const, state: "lost" as const };
    const host = createHost(
      bridge({ ok: false, error: { message: "The host is away.", kind: "away", data } }),
    );
    const error = await host.call("project.list", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(asHostError(error)).toMatchObject({ message: "The host is away.", kind: "away", data });
  });

  it("maps an unknown kind, a thrown bridge and a missing reply to internal", async () => {
    const odd = { ok: false, error: { message: "x", kind: "weird" } } as unknown as BridgeReply;
    expect(
      asHostError(
        await createHost(bridge(odd))
          .call("hello", {})
          .catch((e) => e),
      ).kind,
    ).toBe("internal");
    const thrown = createHost(bridge(Promise.reject(new Error("gone"))));
    expect(asHostError(await thrown.call("hello", {}).catch((e) => e))).toMatchObject({
      message: "gone",
      kind: "internal",
    });
    const empty = createHost(bridge(undefined as unknown as BridgeReply));
    expect(asHostError(await empty.call("hello", {}).catch((e) => e)).kind).toBe("internal");
  });
});
