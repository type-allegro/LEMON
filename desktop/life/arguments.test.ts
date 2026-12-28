import { describe, expect, it } from "vitest";
import { callId, calledOf, readArguments, wordOf, wordsForNext } from "./arguments.ts";

describe("the words the program is started with", () => {
  it("name the conversation that called and when", () => {
    const id = "claude-code/0b1c-2d";
    for (const words of [
      ["--call", `${id}@1700`],
      [`--call=${id}@1700`],
      ["--no-sandbox", ".", "--call", `${id}@1700`],
    ])
      expect(readArguments(words, 1800)).toEqual({ to: "open", call: { id, at: 1700 } });
    expect(readArguments(["--call", id], 1800).call).toEqual({ id, at: 1800 });
  });

  it("open the window without one when it is nonsense", () => {
    for (const words of [
      [],
      ["--call"],
      ["--call", "--no-sandbox"],
      ["--call", "claude-code"],
      ["--call", "vim/1"],
      ["--call", "codex/../../etc"],
      ["--call", "codex/.hidden"],
      ["--call", "codex/a b"],
      ["--call", `codex/${"a".repeat(129)}`],
      ["--call=", "codex/1"],
      ["--call", "codex/1@"],
      ["--call", "codex/1@soon"],
      ["--call", "codex/1@1700@1800"],
      ["--what", "codex/1"],
    ])
      expect(readArguments(words), words.join(" ")).toEqual({ to: "open", call: null });
  });

  it("ask for one thing without a window", () => {
    expect(readArguments(["--version"]).to).toBe("version");
    expect(readArguments(["--no-sandbox", "/app", "--disconnect"]).to).toBe("disconnect");
    expect(readArguments(["--quit"]).to).toBe("quit");
    expect(readArguments(["quit"]).to).toBe("open");
  });

  it("go to the next program without the call of this one", () => {
    const call = { id: "codex/2", at: 1700 };
    for (const [own, kept] of [
      // As the launcher of an installed program starts it without Chromium's sandbox.
      [["--no-sandbox"], ["--no-sandbox"]],
      [["--no-sandbox", "--call", "codex/1@1600"], ["--no-sandbox"]],
      [
        ["--no-sandbox", "/app", "--call=codex/1", "--lang=ko"],
        ["--no-sandbox", "/app", "--lang=ko"],
      ],
      [["--call"], []],
      [[], []],
    ] as const) {
      expect(wordsForNext(own, null)).toEqual(kept);
      expect(wordsForNext(own, call)).toEqual([...kept, "--call", "codex/2@1700"]);
      expect(readArguments(wordsForNext(own, call))).toEqual({ to: "open", call });
    }
  });

  it("are not taken from a value that is no text", () => {
    for (const value of [null, undefined, 7, {}, ["codex/1"]]) {
      expect(callId(value)).toBeNull();
      expect(calledOf(value)).toBeNull();
    }
    expect(calledOf(wordOf({ id: "codex/1", at: 1700 }))).toEqual({ id: "codex/1", at: 1700 });
  });
});
