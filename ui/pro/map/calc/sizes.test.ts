import { describe, expect, it } from "vitest";
import { CHAR, shorten, textWidth } from "./sizes.ts";

describe("shorten", () => {
  it("leaves a name that fits", () => {
    expect(shorten("store.mjs", 9 * CHAR.name)).toBe("store.mjs");
  });
  it("cuts the middle, so that the beginning and the extension stay", () => {
    const cut = shorten("checkout-summary-with-taxes.component.tsx", 120);
    expect(cut).toMatch(/^checkout.*….*\.tsx$/);
    expect(textWidth(cut)).toBeLessThanOrEqual(120);
  });
  it("counts Korean characters as wider than others", () => {
    expect(textWidth("가계부")).toBeGreaterThan(textWidth("abc") * 1.5);
    const cut = shorten("가계부-월별-합계-정리.tsx", 90);
    expect(textWidth(cut)).toBeLessThanOrEqual(90);
    expect(cut.endsWith(".tsx")).toBe(true);
  });
  it("never answers more than fits, down to a single sign", () => {
    for (let width = 0; width < 200; width += 7) {
      const cut = shorten("a-long-name-of-a-file.test.ts", width);
      expect(cut === "…" || textWidth(cut) <= width).toBe(true);
    }
  });
});
