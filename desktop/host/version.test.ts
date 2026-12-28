import { describe, expect, it } from "vitest";
import { compareVersions } from "./version.ts";

describe("compareVersions", () => {
  it("follows the order of semantic versions", () => {
    const order = [
      "0.1.0-alpha",
      "0.1.0-alpha.1",
      "0.1.0-alpha.beta",
      "0.1.0-beta",
      "0.1.0-beta.2",
      "0.1.0-beta.11",
      "0.1.0-rc.1",
      "0.1.0",
      "0.1.1",
      "0.2.0-beta.0",
      "0.10.0",
      "1.0.0",
    ];
    for (const [i, a] of order.entries())
      for (const [j, b] of order.entries())
        expect(Math.sign(compareVersions(a, b)), `${a} ${b}`).toBe(Math.sign(i - j));
  });

  it("takes build metadata for nothing and an unknown text for the oldest", () => {
    expect(compareVersions("1.0.0+a", "1.0.0+b")).toBe(0);
    expect(compareVersions("", "0.0.1")).toBeLessThan(0);
    expect(compareVersions("0.0.1", "what")).toBeGreaterThan(0);
    expect(compareVersions("x", "y")).toBe(0);
  });
});
