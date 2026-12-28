import { describe, expect, it } from "vitest";
import { run } from "./run";

describe("run", () => {
  it("formats", () => {
    expect(run(null, { verbose: true })).toContain("true");
  });
});
