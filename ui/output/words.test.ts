// The line above an output, and an output as text.
import { afterEach, describe, expect, it } from "vitest";
import type { Output } from "../../shared/app.ts";
import { setLanguage } from "../l10n/index.ts";
import { lineOf, plainOf, tookText } from "./words.ts";

afterEach(() => setLanguage("en"));

const output = (more: Partial<Output> = {}): Output => ({
  ...{ command: "npm test", text: "ok\n", before: 0, exit: 0, took: 12_000 },
  ...more,
});

describe("how long a command ran", () => {
  it("is told in the unit that fits", () => {
    const times = [0, 40, 400, 2_000, 9_940, 9_990, 12_400, 59_400, 59_600, 200_000, 3_900_000];
    expect(times.map(tookText)).toEqual([
      ...["Ran 0.1 s", "Ran 0.1 s", "Ran 0.4 s", "Ran 2 s", "Ran 9.9 s", "Ran 10 s"],
      ...["Ran 12 s", "Ran 59 s", "Ran 1 min 0 s", "Ran 3 min 20 s", "Ran 1 h 5 min"],
    ]);
    setLanguage("ko");
    expect([400, 12_400, 200_000, 3_900_000].map(tookText)).toEqual([
      ...["0.4초 실행", "12초 실행", "3분 20초 실행", "1시간 5분 실행"],
    ]);
  });
});

describe("the line above an output", () => {
  it("has what the record has", () => {
    expect(lineOf(output({ exit: 1 }), false)).toEqual(["Exit 1", "Ran 12 s"]);
    expect(lineOf(output({ exit: null, took: null }), false)).toEqual([]);
    expect(lineOf(output({ before: 1_200_000 }), false)).toEqual([
      ...["Exit 0", "Ran 12 s", "The first 1.2 MB are not shown"],
    ]);
    setLanguage("ko");
    expect(lineOf(output({ exit: 1, before: 1_200_000 }), false)).toEqual([
      ...["종료 코드 1", "12초 실행", "앞부분 1.2 MB는 표시하지 않습니다"],
    ]);
  });

  it("writes a code as it is", () => {
    expect(lineOf(output({ exit: 3221225477, took: null }), false)).toEqual(["Exit 3221225477"]);
    expect(lineOf(output({ exit: -1, took: null }), false)).toEqual(["Exit -1"]);
  });

  it("says that a command still runs, until the record has its end", () => {
    const running = output({ exit: null, took: null });
    expect(lineOf(running, true)).toEqual(["Still running"]);
    expect(lineOf({ ...running, text: null }, true)).toEqual(["Still running"]);
    expect(lineOf(output(), true)).toEqual(["Exit 0", "Ran 12 s"]);
  });

  it("says that there is no output, and that nothing was written", () => {
    const none = { command: null, text: null, exit: null, took: null };
    expect(lineOf(output(none), false)).toEqual(["The record has no output"]);
    expect(lineOf(output({ text: "" }), false)).toEqual(["Exit 0", "Ran 12 s", "It wrote nothing"]);
    expect(lineOf(output({ text: " \n\n" }), false)).toHaveLength(3);
  });
});

describe("an output as text", () => {
  it("keeps its lines and the room before them", () => {
    expect(plainOf("  a\r\n\tb\n\nc\n\n")).toBe("  a\n\tb\n\nc");
  });

  it("has no command of a terminal in it", () => {
    expect(plainOf("\x1b[31m✗\x1b[0m two \x1b[1;32mok\x1b[39m\x07")).toBe("✗ two ok");
    expect(plainOf("\x1b]0;title\x07a \x1b]8;;https://x.test\x1b\\link\x1b]8;;\x1b\\ b")).toBe(
      "a link b",
    );
    expect(plainOf("\x1b(Ba\x1b[2K\x1b[1Gb\x00")).toBe("ab");
  });

  it("has a line that was written anew once", () => {
    expect(plainOf("10%\r50%\r100%\ndone")).toBe("100%\ndone");
    expect(plainOf("100%\r")).toBe("100%");
  });

  it("keeps the rest where a command of the terminal has no end", () => {
    expect(plainOf("\x1b]0;a title\nand more")).toBe("0;a title\nand more");
  });

  it("takes no longer for one long line", () => {
    const long = "a".repeat(256 * 1024);
    expect(plainOf(long)).toHaveLength(long.length);
    expect(plainOf(`${long}${"\r".repeat(256 * 1024)}b`)).toBe("b");
  });

  it("leaves what looks like markup or a link as it was written", () => {
    const text = '<b onclick="x()">a</b> https://example.test [b](c)';
    expect(plainOf(text)).toBe(text);
  });
});
