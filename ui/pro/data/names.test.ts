import { describe, expect, it } from "vitest";
import { nameFrom, titleFrom } from "./names.ts";

describe("the name of a task", () => {
  it("is the first line of its instruction as it is read", () => {
    expect(nameFrom("Group `expense list` by month.")).toBe("Group expense list by month");
    expect(nameFrom("\n\n## Build **the** import\n\nIt reads files.")).toBe("Build the import");
    expect(nameFrom("가져오기를 `csv.mjs`에 넣어 줘.")).toBe("가져오기를 csv.mjs에 넣어 줘");
  });

  it("keeps what is no mark", () => {
    expect(nameFrom("Wait and see...")).toBe("Wait and see...");
    expect(nameFrom("Why does a * b fail?")).toBe("Why does a * b fail?");
    expect(nameFrom("Rename snake_case_names")).toBe("Rename snake_case_names");
    expect(nameFrom("#1 is wrong")).toBe("#1 is wrong");
    expect(nameFrom(".")).toBe(".");
    expect(nameFrom("")).toBe("");
  });
});

describe("the title of a new task", () => {
  it("is its name, as long as the host takes one", () => {
    expect(titleFrom("Sort the `list` by date.")).toBe("Sort the list by date");
    expect(titleFrom("날짜를 고쳐 줘 ".repeat(40))).toBe(
      "날짜를 고쳐 줘 ".repeat(40).slice(0, 200).trim(),
    );
    // A letter of two halves counts once, there as here.
    expect(titleFrom("🍋".repeat(300))).toBe("🍋".repeat(200));
  });

  it("has nothing in it that only a terminal reads", () => {
    expect(titleFrom("Why \u001b[31mfailed\u001b[0m\tthe build?")).toBe(
      "Why [31mfailed[0m\tthe build?",
    );
  });
});
