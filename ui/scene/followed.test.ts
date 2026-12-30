import { describe, expect, it } from "vitest";
import { followedOf, unfollowedOf } from "./followed.ts";

const call = (id: string, called: number, ended: number | null = null, origin = "called") => ({
  id,
  origin: origin as "called" | "app",
  called,
  ended: ended === null ? null : { at: ended, how: "closed" as const },
});

describe("the conversation that is followed", () => {
  it("is the one called first of those that are there", () => {
    const calls = [
      call("a", 3),
      call("b", 1),
      call("c", 2),
      call("d", 0, 9),
      call("e", 0, null, "app"),
    ];
    expect(followedOf(calls)?.id).toBe("b");
  });

  it("stays the same when one more calls", () => {
    const calls = [call("a", 1), call("b", 2)];
    expect(followedOf([...calls, call("c", 5)])?.id).toBe("a");
  });

  it("is the one that ended last once all have", () => {
    expect(followedOf([call("a", 5, 7), call("b", 1, 9)])?.id).toBe("b");
  });

  it("is none where nothing was called", () => {
    expect(followedOf([])).toBeNull();
    expect(followedOf([call("e", 1, null, "app")])).toBeNull();
  });

  it("gives way to the work that was started in the app, also when that has ended", () => {
    expect(unfollowedOf([])).toBe("none");
    expect(unfollowedOf([call("e", 1, null, "app")])).toBe("app");
    expect(unfollowedOf([call("e", 1, 4, "app")])).toBe("app");
  });
});
