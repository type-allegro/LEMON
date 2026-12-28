import { describe, expect, it } from "vitest";
import { Reloads } from "./reloads.ts";

describe("a page that crashed", () => {
  it("is loaded again at once, three times a minute", () => {
    const reloads = new Reloads();
    expect([0, 100, 200].map((now) => reloads.crashed(now))).toEqual([0, 0, 0]);
    expect(reloads.crashed(300)).toBe(59_700);
    // It was loaded at 60,000 and crashed again: the second of the minute was at 100.
    expect(reloads.crashed(60_050)).toBe(50);
    expect(reloads.crashed(300_000)).toBe(0);
  });
});
