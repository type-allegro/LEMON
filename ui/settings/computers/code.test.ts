import { describe, expect, it } from "vitest";
import { missingIn, readCode, shownCode } from "./code.ts";

describe("a code as it is shown", () => {
  it("stands in capitals, in two groups of four", () => {
    expect(shownCode("K7QM4XTR")).toBe("K7QM 4XTR");
    expect(shownCode("k7qm4xtr")).toBe("K7QM 4XTR");
  });

  it("is read back as it was given", () => {
    expect(readCode(shownCode("K7QM4XTR"))).toBe("K7QM4XTR");
  });
});

describe("a code as it is typed", () => {
  it.each(["K7QM4XTR", "k7qm4xtr", "K7QM 4XTR", " k7qm-4xtr ", "K7-QM 4X-TR", "k7qm\u00a04xtr\t"])(
    "%j is the same one",
    (typed) => expect(readCode(typed)).toBe("K7QM4XTR"),
  );
});

describe("what is missing before it is asked", () => {
  const ADDRESS = "100.64.1.7:47110";

  it("is the address first, then the code", () => {
    expect(missingIn("", "")).toBe("address");
    expect(missingIn("  ", "K7QM4XTR")).toBe("address");
    expect(missingIn(ADDRESS, "")).toBe("code");
    expect(missingIn(ADDRESS, " - ")).toBe("code");
  });

  it("is a letter for a code that is too short, too long or has other signs", () => {
    for (const code of ["K7QM4XT", "K7QM4XTR2", "K7QM.4XT", "K7QM4XT가"])
      expect(missingIn(ADDRESS, code), code).toBe("letters");
  });

  it("is nothing for eight letters and digits", () => {
    expect(missingIn(ADDRESS, "k7qm-4xtr")).toBeNull();
  });
});
