import { describe, expect, it } from "vitest";
import { newer } from "../../state/testing.ts";
import { newerLine, newerOf } from "./newer.ts";

const NONE: ReadonlySet<string> = new Set();
const why = { code: "update.failed.get", args: {}, text: "" };

describe("the line of a newer version", () => {
  it("is not there while none is known", () => {
    expect(newerOf({ state: "none" }, NONE)).toBeNull();
  });

  it("stays away for the version it was closed for, and comes for a newer one", () => {
    const found = newer.found("2.0.0");
    const closed = new Set([newerLine(newer.found("2.0.0") as never)]);
    expect(newerOf(found, NONE)).toBe(found);
    expect(newerOf(found, closed)).toBeNull();
    expect(newerOf(newer.failed("2.0.0", why), closed)).toBeNull();
    const next = newer.found("2.0.1");
    expect(newerOf(next, closed)).toBe(next);
  });

  it("is there while the version is installed, whatever was closed", () => {
    const working = newer.working("2.0.0", "installing", 9, 9);
    expect(newerOf(working, new Set(["newer 2.0.0"]))).toBe(working);
  });
});
