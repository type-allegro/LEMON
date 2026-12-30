// What a step did, as its block at 200 % shows it: only what the host said of it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEvent, Call } from "../../../shared/app.ts";
import { setLanguage } from "../../l10n/index.ts";
import { madeCall } from "../../scene/testing.ts";
import { startData } from "../../state/data.ts";
import { listen } from "../../state/events.ts";
import { keyOf, placeAt } from "../../state/far.ts";
import { computer, fakeBridge } from "../../state/testing.ts";
import { deed } from "../world/testing.ts";
import { changedIn, resultsOf, wantedOf, wentOf, worksOf } from "./work.ts";

beforeEach(() => setLanguage("en"));

const line = (text: string) => ({ code: "event.line", args: { text }, text });
const edit = (id: number, path: string, more: Partial<AppEvent> = {}) =>
  deed(id, "edit", { files: [path], lines: { added: 1, removed: 0 }, ...more });
const step = (more = {}) => ({ id: "a", look: "done" as const, calls: ["claude-code/a"], ...more });

describe("the work of a step", () => {
  it("is its last edit, its newest check and its newest command", () => {
    const work = worksOf([
      ...[edit(1, "x.ts"), deed(2, "check"), deed(3, "run"), edit(4, "y.ts")],
      ...[deed(5, "check", { ok: false }), deed(6, "run", { step: "b" })],
    ]);
    expect(work.get("a")).toMatchObject({ edit: { id: 4 }, check: { id: 5 }, run: { id: 3 } });
    expect(work.get("b")).toMatchObject({ edit: null, check: null, run: { id: 6 } });
  });

  it("has a command that goes on, and nothing of one that was not let through", () => {
    const work = worksOf([
      deed(1, "run", { ok: null, until: null }),
      deed(2, "run", { ok: false, denied: true }),
      deed(3, "check", { step: null }),
    ]);
    expect([...work]).toMatchObject([["a", { check: null, run: { id: 1 } }]]);
  });
});

describe("what is asked for", () => {
  const plain = madeCall("claude-code/a") as Call;

  it("is the file of the last edit, with all the step changed there since the plan was made", () => {
    expect(wantedOf(step(), edit(4, "src/y.ts"), [plain], 100)).toMatchObject({
      ...{ step: "a", path: "src/y.ts", scope: { task: "step:a", since: 100 }, agent: null },
    });
  });

  it("is the version of its agent in a Run", () => {
    const inRun = { ...plain, run: "r-1" } as Call;
    expect(wantedOf(step(), edit(4, "src/y.ts"), [inRun], 100)).toMatchObject({
      ...{ scope: { run: "r-1" }, agent: inRun.agent },
    });
  });

  it("is nothing for an edit of a paired computer: its files are not here", () => {
    const bridge = fakeBridge();
    vi.stubGlobal("window", { lemonade: bridge });
    vi.stubGlobal("lemonade", bridge);
    const stops = [startData(), listen()];
    const NAS = computer("nas", 1);
    bridge.send({
      ...{ type: "computers", computers: [NAS], offer: null },
      self: { computer: "h-00000000000000ff", name: "laptop" },
    });
    const far = keyOf(placeAt(NAS.ref, "far-one"), 4);
    expect(wantedOf(step(), edit(far, "src/y.ts"), [plain], 100)).toBeNull();
    expect(wantedOf(step(), edit(4, "src/y.ts"), [plain], 100)).not.toBeNull();
    stops.forEach((stop) => stop());
    vi.unstubAllGlobals();
  });

  it("is nothing for a step without an edit, and for one that is to do", () => {
    expect(wantedOf(step(), null, [plain], 100)).toBeNull();
    expect(wantedOf(step({ look: "todo" }), edit(4, "y.ts"), [plain], 100)).toBeNull();
  });
});

describe("the lines that changed", () => {
  const text = (...lines: string[]) => lines.join("\n") + "\n";
  const before = text("a", "b", "c", "d", "e", "f", "g", "h", "i", "j");

  it("have two lines around them, and a gap where lines are left out", () => {
    const after = text("a", "B", "c", "d", "e", "f", "g", "h", "i", "J");
    const signs = changedIn({ baseText: before, headText: after }, null);
    expect(signs.map((one) => (one ? one.sign + one.text : null))).toEqual([
      ...[" a", "-b", "+B", " c", " d", null, " h", " i", "-j", "+J"],
    ]);
  });

  it("are those of the agent in a Run", () => {
    const run = {
      parts: [
        { tool: "codex", headText: "b\n" },
        { tool: "claude-code", headText: "c\n" },
      ],
    } as never;
    const found = changedIn({ baseText: "a\n", headText: "x\n", run }, "claude-code");
    expect(found.map((one) => one?.text)).toEqual(["a", "c"]);
  });

  it("are none where nothing changed and where there is no text", () => {
    expect(changedIn({ baseText: before, headText: before }, null)).toEqual([]);
    expect(changedIn({ baseText: null, headText: null }, null)).toEqual([]);
  });
});

describe("how a check or a command went", () => {
  const went = (more: Partial<AppEvent>, kind: "check" | "run" = "check") =>
    wentOf(deed(1, kind, more));

  it("is said with its tests where the host counted them", () => {
    expect(went({ tests: { passed: 53, total: 53 } })).toBe("53 passed");
    expect(went({ ok: false, tests: { passed: 52, total: 53 } })).toBe("Failed, 52 of 53 passed");
  });

  it("is said without them otherwise", () => {
    expect(went({})).toBe("Passed");
    expect(went({}, "run")).toBe("Done");
    expect(went({ ok: false }, "run")).toBe("Failed");
  });

  it("is not made up while it goes on, and where nobody knows it", () => {
    expect(went({ ok: null, until: null })).toBe("Running");
    expect(went({ ok: null })).toBe("Result unknown");
  });
});

describe("the dark box", () => {
  it("has the check and below it the command, as they were typed", () => {
    const work = worksOf([
      deed(1, "run", { text: line("npm run bench") }),
      deed(2, "check", { text: line("npm test") }),
    ]).get("a");
    expect(resultsOf(work)).toEqual([
      { id: 2, words: "npm test", isCommand: true, went: "Passed" },
      { id: 1, words: "npm run bench", isCommand: true, went: "Done" },
    ]);
  });

  it("does not take a sentence about a check for a command", () => {
    const text = { code: "event.check.stopped", args: { command: "npm test" }, text: "" };
    const [result] = resultsOf(worksOf([deed(1, "check", { ok: null, text })]).get("a"));
    expect(result).toMatchObject({ words: "Stopped: npm test", isCommand: false });
  });

  it("is empty for a step without either", () => {
    expect(resultsOf(undefined)).toEqual([]);
  });
});
