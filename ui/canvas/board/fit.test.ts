import { describe, expect, it } from "vitest";
import { besideZoom, EDGE } from "./fit.ts";

describe("a pill beside that of the zoom", () => {
  it("begins where the reference has it while the zoom ends before that", () => {
    expect(besideZoom(270, 193)).toBe(270);
    expect(besideZoom(424, 242)).toBe(424);
  });

  it("begins behind a zoom whose words are longer in another language", () => {
    expect(besideZoom(270, 242)).toBe(EDGE + 242 + 12);
    expect(besideZoom(270, 242)).toBeGreaterThan(270);
  });

  it("is where the reference has it before the zoom was measured", () => {
    expect(besideZoom(300, 0)).toBe(300);
  });
});
