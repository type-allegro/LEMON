import { afterEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../l10n/index.ts";
import { project } from "../../state/testing.ts";
import { rowsOf, sizeText } from "./sizes.ts";

afterEach(() => setLanguage("en"));

describe("a size", () => {
  it("is a short number with its unit", () => {
    expect(sizeText(0)).toBe("0 KB");
    expect(sizeText(1)).toBe("1 KB");
    expect(sizeText(48_200_000)).toBe("48 MB");
    expect(sizeText(1_940_000)).toBe("1.9 MB");
    expect(sizeText(999_960)).toBe("1 MB");
    expect(sizeText(3_250_000_000)).toBe("3.3 GB");
    expect(sizeText(12_345_000_000_000)).toBe("12,345 GB");
    setLanguage("ko");
    expect(sizeText(48_200_000)).toBe("48 MB");
  });
});

describe("the rows of the records", () => {
  const storage = {
    bytes: 100,
    projects: [
      { id: "gone-1", bytes: 5 },
      { id: "two", bytes: 20 },
      { id: "one", bytes: 10 },
      { id: "gone-2", bytes: 7 },
    ],
  };

  it("stand as in the menu of the projects, the newest call first", () => {
    const projects = [project("one", { called: 1 }), project("two", { called: 2, name: "Shop" })];
    expect(rowsOf(storage, projects)).toEqual([
      { id: "two", name: "Shop", above: null, bytes: 20, projects: ["two"] },
      { id: "one", name: "one", above: null, bytes: 10, projects: ["one"] },
      { id: "", name: null, above: null, bytes: 12, projects: ["gone-1", "gone-2"] },
    ]);
  });

  it("have no line for projects nobody removed from the list", () => {
    const projects = ["one", "two", "gone-1", "gone-2"].map((id) => project(id));
    expect(rowsOf(storage, projects).every(({ name }) => name !== null)).toBe(true);
  });

  it("leave out a project without records", () => {
    expect(rowsOf({ bytes: 0, projects: [] }, [project("one")])).toEqual([]);
  });
});
