// How answers that are dates are read (docs/canvas-timeline.md section 12).
import { describe, expect, it } from "vitest";
import { setLanguage } from "../l10n/index.ts";
import { asDays } from "./days.ts";

describe("answers that are dates", () => {
  it("are days of their year where the year is the same", () => {
    setLanguage("en");
    expect(asDays(["2026-04-03", "2026-03-04"])).toEqual(["April 3", "March 4"]);
    setLanguage("ko");
    expect(asDays(["2026-04-03", "2026-03-04"])).toEqual(["4월 3일", "3월 4일"]);
  });

  it("stay as they are in different years, among other answers and alone", () => {
    for (const answers of [
      ["2026-04-03", "2025-04-03"],
      ["2026-04-03", "3 April"],
      ["2026-04-03", null],
      ["2026-04-03"],
      ["12.50", "12.5"],
    ])
      expect(asDays(answers)).toBe(answers);
  });
});
