import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { NOW, blameRange, decision, episode, event, session } from "../test/fixtures";
import type { AttributedRange } from "./blame";
import { blocksOf, isEventRange } from "./codelens";
import { firstSentence } from "./codelens";
import { commandLink, escapeMd, gutterOf, lensesFor, whyCard } from "./editor";
import { type Localizer, MINUTE } from "./format";
import { translate, translateCoded } from "./shared/l10n";

const messages = Object.assign(
  {},
  ...["editor", "title"].map((area) =>
    JSON.parse(
      readFileSync(join(process.cwd(), "extension", "l10n", "src", `${area}.en.json`), "utf8"),
    ),
  ),
) as Record<string, string>;
const l: Localizer = {
  t: (key, args) => translate(messages, {}, key, args, "en"),
  coded: (coded) => translateCoded(messages, coded, "en"),
};
const groupBlocks = blocksOf;

const wire = (over: Partial<AttributedRange> = {}): AttributedRange =>
  blameRange({ at: NOW - 2 * MINUTE, ...over });
const range = (over: Partial<AttributedRange> = {}) => {
  const r = wire(over);
  if (!isEventRange(r)) throw new Error("not an event range");
  return r;
};

const context = (over = {}) => ({
  uri: vscode.Uri.file("/w/src/retry.ts"),
  workspace: "w1",
  path: "src/retry.ts",
  episode: episode({ id: 1, number: 42 }),
  now: NOW,
  lineCount: 40,
  l,
  ...over,
});

describe("CodeLens", () => {
  it("makes four lenses above the block: the sentence, Why?, Diff and Revert this edit", () => {
    const [block] = groupBlocks([range()]);
    const lenses = lensesFor(block!, context());
    expect(lenses.map((l) => l.command?.title)).toEqual([
      "● Claude Code · #42 · 2 min ago · ✓ checks passed",
      "Why?",
      "Diff",
      "Revert this edit",
    ]);
    expect(lenses.every((l) => l.range.start.line === 11)).toBe(true);
    // It opens the window where the edit is, in its episode (section 6.4).
    expect(lenses[0]?.command).toMatchObject({
      command: "lemon.openSessionWindow",
      arguments: [{ selection: { host: "local" }, target: { event: 7 } }],
    });
    expect(lenses[2]?.command).toMatchObject({
      command: "lemon.showDiff",
      arguments: [{ workspace: "w1", event: 7, episode: 1, path: "src/retry.ts" }],
    });
    // Revert opens the revert preview of that edit; it does not apply it (section 13.5).
    expect(lenses[3]?.command).toMatchObject({
      command: "lemon.revertEdit",
      arguments: [{ workspace: "w1", event: 7, path: "src/retry.ts" }],
    });
  });

  it("puts `step <k>: <step>` last, after the time and the check, and `by <command>` in its place for a command", () => {
    const [block] = groupBlocks([range()]);
    const step = { number: 3, text: "check the limit on add" };
    expect(lensesFor(block!, context({ step }))[0]?.command?.title).toBe(
      "● Claude Code · #42 · 2 min ago · ✓ checks passed · step 3: check the limit on add",
    );
    expect(lensesFor(block!, context({ step, via: "sed -i s/a/b/ a.ts" }))[0]?.command?.title).toBe(
      "● Claude Code · #42 · 2 min ago · ✓ checks passed · by sed -i s/a/b/ a.ts",
    );
  });

  it("has no Revert lens for lines no event owns", () => {
    const [block] = groupBlocks([range()]);
    expect(lensesFor({ ...block!, event: null }, context()).map((l) => l.command?.title)).toEqual([
      "● Claude Code · #42 · 2 min ago · ✓ checks passed",
      "Why?",
      "Diff",
    ]);
  });

  it("omits verification for a person and names an unknown episode", () => {
    const [block] = groupBlocks([range({ actor: "person" })]);
    const person = lensesFor(block!, context({ episode: episode({ actor: "person", number: 5 }) }));
    expect(person[0]?.command?.title).toBe("● You · #5 · 2 min ago");
    const unknown = lensesFor(block!, context({ episode: undefined }));
    expect(unknown[0]?.command?.title).toBe("● You · episode 1 · 2 min ago");
  });

  it("labels failed, stale and unverified episodes", () => {
    const [block] = groupBlocks([range()]);
    const title = (state: "failed" | "stale" | "none") =>
      lensesFor(block!, context({ episode: episode({ verification: { state, checks: [] } }) }))[0]
        ?.command?.title;
    expect(title("failed")).toContain("✕ checks failed");
    expect(title("stale")).toContain("checks outdated");
    expect(title("none")).toContain("not verified");
  });

  it("cuts a long step to 40 characters in the lens and says it whole in the tooltip (N4-P2-38)", () => {
    const [block] = groupBlocks([range()]);
    const full = "check the limit on add before it is written to the ledger file";
    const step = { number: 3, text: full.slice(0, 39) + "…", full };
    const [lens] = lensesFor(block!, context({ step }));
    expect(lens?.command?.title).toBe(
      "● Claude Code · #42 · 2 min ago · ✓ checks passed · step 3: check the limit on add before it is wri…",
    );
    expect(lens?.command?.tooltip).toBe(`step 3: ${full}
Open the episode that wrote these lines`);
    // The time and the check come before the words that the editor's width may cut.
    expect(lens?.command?.title.indexOf("2 min ago")).toBeLessThan(
      lens?.command?.title.indexOf("step 3") ?? 0,
    );
  });

  it("says by <command> for lines a command changed, the command cut to 30 characters", () => {
    const [block] = groupBlocks([range()]);
    const short = lensesFor(block!, context({ via: "sed -i s/a/b/ src/a.ts" }));
    expect(short[0]?.command?.title).toBe(
      "● Claude Code · #42 · 2 min ago · ✓ checks passed · by sed -i s/a/b/ src/a.ts",
    );
    const command = "node scripts/generate-everything-from-the-schema.mjs --all";
    const long = lensesFor(block!, context({ via: command }))[0]?.command?.title ?? "";
    const by = long.split(" · ").at(-1) ?? "";
    expect(by).toBe("by node scripts/generate-everyth…");
    expect(by.slice(3).length).toBe(30);
    // The command is the last words of the lens, so a narrow editor cuts it and not the time.
    expect(long.startsWith("● Claude Code · #42 · 2 min ago · ")).toBe(true);
    // The tooltip says the command whole (N4-P2-38).
    expect(lensesFor(block!, context({ via: command }))[0]?.command?.tooltip).toBe(
      `by ${command}
Open the episode that wrote these lines`,
    );
    // The other two lenses do not change.
    expect(lensesFor(block!, context({ via: command })).map((l) => l.command?.title)).toEqual([
      long,
      "Why?",
      "Diff",
      "Revert this edit",
    ]);
    // Without a command the lens is as before.
    expect(lensesFor(block!, context({ via: undefined }))[0]?.command?.title).toBe(
      "● Claude Code · #42 · 2 min ago · ✓ checks passed",
    );
  });

  it("keeps the lens inside the document", () => {
    const [block] = groupBlocks([range({ start: 90, end: 95 })]);
    expect(lensesFor(block!, context({ lineCount: 10 }))[0]?.range.start.line).toBe(9);
  });
});

describe("Why card", () => {
  const events = [
    event({
      seq: 1,
      kind: "prompt",
      detail: { kind: "prompt", text: "Find the *cause* and fix it.", via: "agent-ui" },
    }),
    event({
      seq: 7,
      kind: "edit",
      detail: { kind: "edit", path: "src/retry.ts", added: 1, removed: 0, version: 70 },
    }),
    event({
      seq: 9,
      kind: "message",
      detail: { kind: "message", text: "The mock answers late.", phase: "final" },
    }),
  ];
  const detail = (extra = {}) => ({
    episode: episode(),
    session: session(),
    events,
    decisions: [],
    steps: [],
    ...extra,
  });

  it("shows prompt, agent message, assumptions, verification and links", () => {
    const r = range();
    const md = whyCard({
      range: r,
      start: r.start,
      end: r.end,
      l,
      uriPath: "src/retry.ts",
      workspace: "w1",
      detail: detail(),
      episode: episode({
        number: 42,
        verification: {
          state: "passed",
          checks: [{ command: "npm test", exitCode: 0, failed: false, at: NOW, event: 8 }],
        },
      }),
      assumptions: [decision({ id: 3 })],
    });
    const text = md.value;
    expect(text).toContain("**Why did this change?** · lines 12–24");
    expect(text).toContain("#42 Fix flaky checkout test");
    expect(text).toContain('**You asked** "Find the \\*cause\\* and fix it\\."');
    expect(text).toContain("**Agent said** The mock answers late\\.");
    expect(text).toContain(
      "**Assumed** ⚠ retry limit: 3 \\(not confirmed\\)".replace("\\(", "(").replace("\\)", ")"),
    );
    expect(text).toContain("**Verified** ✓ checks passed · ✓ npm test");
    expect(text).toContain(
      `[Open episode](${commandLink("lemon.openSessionWindow", {
        selection: { host: "local", session: r.session! },
        target: { event: 7 },
      })})`,
    );
    expect(text).toContain(commandLink("lemon.confirmDecision", { workspace: "w1", id: 3 }));
    expect(text).toContain(
      commandLink("lemon.showDiff", {
        workspace: "w1",
        event: 7,
        episode: 1,
        path: "src/retry.ts",
      }),
    );
    expect(md.isTrusted).toEqual({
      enabledCommands: [
        "lemon.openSessionWindow",
        "lemon.showDiff",
        "lemon.confirmDecision",
        "lemon.revertEdit",
      ],
    });
    // The hover offers Revert this edit: the same preview as the lens.
    expect(text).toContain(
      `[Revert this edit](${commandLink("lemon.revertEdit", { workspace: "w1", event: 7, path: "src/retry.ts" })})`,
    );
  });

  it("names the episode once for the person's own episode: `#2 Your edits`, not `· You`", () => {
    const r = range({ actor: "person" });
    const card = (actor: "person" | "claude-code") =>
      whyCard({
        range: { ...r, actor },
        start: r.start,
        end: r.end,
        l,
        uriPath: "src/retry.ts",
        workspace: "w1",
        detail: undefined,
        episode: episode({ number: 2, title: "Your edits", actor }),
        assumptions: [],
      }).value;
    expect(card("person")).toMatch(/\*\*Episode\*\* #2 Your edits · [^·\n]*(ago|now)/);
    expect(card("person")).not.toContain("· You");
    expect(card("claude-code")).toMatch(/\*\*Episode\*\* #2 Your edits · Claude Code · /);
  });

  it("says Changed by <command> for lines a command changed, and nothing otherwise", () => {
    const r = range();
    const input = {
      range: r,
      start: r.start,
      end: r.end,
      l,
      uriPath: "src/retry.ts",
      workspace: "w1",
      detail: detail(),
      episode: episode(),
      assumptions: [],
    };
    const text = whyCard({ ...input, via: "sed -i s/a/b/ src/retry.ts" }).value;
    expect(text).toContain("**Changed by** `sed -i s/a/b/ src/retry.ts`");
    expect(text.indexOf("Changed by")).toBeLessThan(text.indexOf("You asked"));
    expect(whyCard(input).value).not.toContain("Changed by");
    // A command cannot break out of the code span or add lines.
    const nasty = whyCard({ ...input, via: "echo `x`\n[a](command:evil)" }).value;
    expect(nasty).toContain("**Changed by** `echo 'x' [a](command:evil)`");
  });

  it("says when lines were matched by content and works without detail", () => {
    const r = range({ exact: false, start: 5, end: 5 });
    const text = whyCard({
      range: r,
      start: r.start,
      end: r.end,
      l,
      uriPath: "a.ts",
      workspace: "w1",
      detail: undefined,
      episode: undefined,
      assumptions: [],
    }).value;
    expect(text).toContain("line 5");
    expect(text).toContain("Matched by content");
    expect(text).not.toContain("You asked");
  });

  it("says that the sub-agent was asked, not the person, in a sub-agent's episode", () => {
    const r = range();
    const text = whyCard({
      range: r,
      start: r.start,
      end: r.end,
      l,
      uriPath: "src/retry.ts",
      workspace: "w1",
      detail: detail(),
      episode: episode({ subagent: true }),
      assumptions: [],
    }).value;
    expect(text).toContain('**The sub-agent was asked** "Find the \\*cause\\* and fix it\\."');
    expect(text).not.toContain("You asked");
  });

  it("keeps its links in the first row and one sentence of a long reply", () => {
    const r = range();
    const reply =
      "`node bin/orders.js report --format csv` now prints CSV with a header row, and `npm test` passes all 14 tests. I didn't edit the test files.\n\n- **Code:** the CSV writing is in its own file.\n- **Amounts:** written as `12.50`.";
    const text = whyCard({
      range: r,
      start: r.start,
      end: r.end,
      l,
      uriPath: "src/csv.js",
      workspace: "w1",
      detail: detail({
        events: [
          events[0],
          event({
            seq: 9,
            kind: "message",
            detail: { kind: "message", text: reply, phase: "final" },
          }),
        ],
      }),
      episode: episode({ number: 3 }),
      assumptions: [],
    }).value;
    const rows = text.split("\n").filter((row) => row !== "");
    // VS Code shows 250 px of a hover: seven rows of 22 px and the space between its paragraphs.
    expect(rows.length).toBeLessThanOrEqual(7);
    expect(rows[0]).toContain("Why did this change?");
    expect(rows[0]).toContain("[Open episode](");
    expect(rows[0]).toContain("[Show diff](");
    expect(rows[0]).toContain("[Revert this edit](");
    expect(text.replace(/\\/g, "")).toContain(
      "**Agent said** node bin/orders.js report --format csv now prints CSV with a header row, and npm test passes all 14 tests.",
    );
    expect(text).not.toContain("Amounts");
  });

  it("names the step the agent was on and who says so", () => {
    const r = range();
    const step = (over: object) => ({
      id: 1,
      session: 1,
      episode: r.episode ?? 1,
      at: r.at - 1000,
      kind: "plan" as const,
      text: "Fix the retry",
      textCode: null,
      provenance: "claim" as const,
      source: "report_step",
      kindBy: "agent" as const,
      status: null,
      items: [
        { text: "Find the cause", status: "completed" as const, source: "report_step" },
        { text: "Wait for the *mock*", status: "in_progress" as const, source: "report_step" },
      ],
      events: [],
      supersedes: null,
      seq: 5,
      ...over,
    });
    const card = (steps: ReturnType<typeof step>[]) =>
      whyCard({
        range: r,
        start: r.start,
        end: r.end,
        l,
        uriPath: "src/retry.ts",
        workspace: "w1",
        detail: detail(),
        episode: episode(),
        steps,
        assumptions: [],
      }).value;
    expect(card([step({})])).toContain("**Step** 2: Wait for the \\*mock\\* · _Agent claim_");
    const inferred = step({
      kind: "progress",
      text: "Changing src",
      provenance: "inference",
      items: [],
      events: [r.event],
    });
    expect(card([inferred])).toContain("**Step** 1: Changing src · _LEMON inference_");
    expect(card([])).not.toContain("**Step**");
  });

  it("takes the first sentence of a message without its Markdown", () => {
    expect(firstSentence("## Summary\n\nI fixed `src/**` and **README.md** v1.5 now. More.")).toBe(
      "I fixed src/** and README.md v1.5 now.",
    );
    expect(firstSentence("- **Done:** see [the notes](docs/a.md), e.g. the first\n- more")).toBe(
      "Done: see the notes, e.g. the first",
    );
    expect(firstSentence("> The *old* __Read this__ of `a_b` in src/**/x_y.ts, ~~gone~~. B.")).toBe(
      "The old Read this of a_b in src/**/x_y.ts, gone.",
    );
    expect(firstSentence("1. [x] **Checks**: all ran. More")).toBe("Checks: all ran.");
    expect(firstSentence("```sh\nnpm test\n```\nAll tests pass!")).toBe("All tests pass!");
    expect(firstSentence("검사가 모두 통과했습니다. 다음은 없습니다.")).toBe(
      "검사가 모두 통과했습니다.",
    );
    expect(firstSentence("## Only a heading")).toBe("Only a heading");
    expect(firstSentence("x".repeat(300))).toHaveLength(200);
    expect(firstSentence("  \n")).toBe("");
  });

  // The messages of `a_line_that_announces_something_says_what` in host/src/steps/classify.rs: the
  // card and the steps say the same of one message.
  it.each([
    [
      "I added this line above the first line of `src/report.js`:\n\n```js\n// Exports summary(ledger).\n```\n\nNothing else changed.",
      "I added this line above the first line of src/report.js: // Exports summary(ledger).",
    ],
    [
      "I added this function:\n```js\nfunction cents(n) {\n  return n;\n}\n```",
      "I added this function: function cents(n) { …",
    ],
    [
      "I made two changes:\n\n- Rewrote total() so it adds whole cents\n- Added a test\n\nDone.",
      "I made two changes: Rewrote total() so it adds whole cents …",
    ],
    [
      "**What changed:**\n1. `total()` adds whole cents. It rounds once.\n2. A test.",
      "What changed: total() adds whole cents.",
    ],
    [
      "Here is why:\n\nThe cache was stale. It kept old limits.",
      "Here is why: The cache was stale.",
    ],
    ["One file changed:\n- src/a.js", "One file changed: src/a.js"],
    ["Results:\n\n| Test | Time |\n|---|---|\n| a | 1 s |", "Results"],
    ["I will now run this:", "I will now run this"],
    ["변경한 파일은 다음과 같습니다：\n- src/a.js", "변경한 파일은 다음과 같습니다： src/a.js"],
    ["```sh\nnpm test\n```", "npm test"],
    ["#5 is fixed.", "#5 is fixed."],
    [
      "In `src/cli.js`, the comment will go just below the `#!` line. The rest stays.",
      "In src/cli.js, the comment will go just below the #! line.",
    ],
  ])("a line that announces something says what: %s", (message, said) => {
    expect(firstSentence(message)).toBe(said);
  });

  it("escapes Markdown in text from agents", () => {
    expect(escapeMd("[x](command:evil) <b>\n`code`")).toBe(
      "\\[x\\]\\(command:evil\\) \\<b\\> \\`code\\`",
    );
  });
});

describe("gutter", () => {
  it("is solid for Exact, dotted for Likely and By command, and none for Unattributed", () => {
    const conf = (level: "exact" | "likely" | "command" | "unattributed") => ({
      level,
      percent: level === "likely" ? 82 : null,
      reason: { code: "x.y", args: {}, text: "" },
    });
    expect(gutterOf(wire())).toEqual({ actor: "claude-code", style: "solid" });
    expect(gutterOf(wire({ confidence: conf("exact") }))).toEqual({
      actor: "claude-code",
      style: "solid",
    });
    expect(gutterOf(wire({ confidence: conf("likely") }))?.style).toBe("dotted");
    expect(gutterOf(wire({ confidence: conf("command") }))?.style).toBe("dotted");
    expect(gutterOf(wire({ confidence: conf("unattributed"), event: null, actor: null }))).toBe(
      undefined,
    );
  });
});
