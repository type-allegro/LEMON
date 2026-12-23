// CodeLens and hover text of attribution confidence (docs/extension.md sections 6.9 and 18):
// AT7 and CH10.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { NOW, blameRange, episode, event, session } from "../test/fixtures";
import type { AttributedRange } from "./blame";
import {
  blocksOf,
  commandOf,
  LENS_GAP,
  isEventRange,
  lensesFor,
  outsideCard,
  spacedBlocks,
  stepOf,
  whyCard,
} from "./codelens";
import { type Localizer, MINUTE } from "./format";
import type { Confidence } from "./shared/journal";
import type { Step } from "./shared/session";
import { type Language, translate, translateCoded } from "./shared/l10n";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const bundle = (language: Language) =>
  read(join("l10n", "src", `editor.${language}.json`)) as Record<string, string>;

const localizer = (language: Language): Localizer => {
  const messages = bundle(language);
  return {
    t: (key, args) => translate(messages, bundle("en"), key, args, language),
    coded: (coded) => translateCoded(messages, coded, language),
  };
};
const EN = localizer("en");
const KO = localizer("ko");

const coded = (code: string, args: Record<string, string | number>, text: string) => ({
  code,
  args,
  text,
});
const exact: Confidence = {
  level: "exact",
  percent: null,
  reason: coded(
    "confidence.exact.hook",
    {},
    "LEMON saved a copy of the file right after the agent's call, and this is the change it holds.",
  ),
};
const likely: Confidence = {
  level: "likely",
  percent: 82,
  reason: coded(
    "confidence.likely.computed",
    { content: 0.94, seconds: 9 },
    "94% of the agent's lines are in this change, stored 9 s after its tool call.",
  ),
};
const COMMAND = "node scripts/generate-everything-from-the-schema.mjs --all";
const byLine: Confidence = {
  level: "command",
  percent: null,
  reason: coded("confidence.command.line", { command: COMMAND }, COMMAND),
};
const byTool: Confidence = {
  level: "command",
  percent: null,
  reason: coded("confidence.command.tool", { program: "sed" }, "By a sed command"),
};
const outside: Confidence = {
  level: "unattributed",
  percent: null,
  reason: coded(
    "confidence.unattributed.outside",
    {},
    "LEMON saw this change but not who made it. It happened outside a recorded session, for example in a terminal without shell integration or another program.",
  ),
};

const wire = (over: Partial<AttributedRange> = {}) => blameRange({ at: NOW - 2 * MINUTE, ...over });

const context = (l: Localizer, over = {}) => ({
  uri: vscode.Uri.file("/w/src/retry.ts"),
  workspace: "w1",
  path: "src/retry.ts",
  episode: episode({ id: 1, number: 42 }),
  now: NOW,
  lineCount: 40,
  l,
  ...over,
});

const titles = (confidence: Confidence | null, l = EN, over = {}) => {
  const [block] = blocksOf([wire({ confidence })]);
  return lensesFor(block!, context(l, over)).map((lens) => lens.command?.title);
};

const cardText = (over: Partial<AttributedRange>, l = EN) => {
  const r = wire(over);
  if (!isEventRange(r)) throw new Error("not an event range");
  return whyCard({
    range: r,
    start: r.start,
    end: r.end,
    uriPath: "src/retry.ts",
    workspace: "w1",
    detail: undefined,
    episode: episode({ number: 42 }),
    assumptions: [],
    l,
    now: NOW,
  }).value.replace(/\\/g, "");
};

describe("CodeLens of each confidence (AT7, CH10)", () => {
  it("shows no mark for Exact, and for a block the host sent no confidence for", () => {
    const plain = "● Claude Code · #42 · 2 min ago · ✓ checks passed";
    expect(titles(exact)).toEqual([plain, "Why?", "Diff", "Revert this edit"]);
    expect(titles(null)[0]).toBe(plain);
  });

  it("adds `Likely 82%` after the age", () => {
    expect(titles(likely)[0]).toBe(
      "● Claude Code · #42 · 2 min ago · Likely 82% · ✓ checks passed",
    );
    expect(titles(likely, KO)[0]).toBe("● Claude Code · #42 · 2분 전 · 가능성 82% · ✓ 검사 통과");
  });

  it("names the command: by <command cut to 30 characters>, or `by command` when it has no text", () => {
    const line = titles(byLine)[0] ?? "";
    expect(line).toBe(
      "● Claude Code · #42 · 2 min ago · ✓ checks passed · by node scripts/generate-everyth…",
    );
    // A bare utility has no command line in its reason: the mark says `by command`.
    expect(titles(byTool)[0]).toBe(
      "● Claude Code · #42 · 2 min ago · by command · ✓ checks passed",
    );
    // The command the details found is the one shown, with no second mark.
    expect(titles(byTool, EN, { via: "sed -i s/a/b/ src/a.ts" })[0]).toBe(
      "● Claude Code · #42 · 2 min ago · ✓ checks passed · by sed -i s/a/b/ src/a.ts",
    );
    expect(titles(byLine, KO)[0]).toBe(
      "● Claude Code · #42 · 2분 전 · ✓ 검사 통과 · node scripts/generate-everyth… 명령으로",
    );
    expect(commandOf(byLine)).toBe(COMMAND);
    expect(commandOf(byTool)).toBeUndefined();
    expect(commandOf(likely)).toBeUndefined();
  });

  it("makes an Unattributed block read `Unattributed · changed outside LEMON's view | Diff`", () => {
    const [block] = blocksOf([
      wire({
        confidence: outside,
        unattributed: true,
        event: null,
        session: null,
        episode: null,
        actor: null,
        at: null,
      }),
    ]);
    const lenses = lensesFor(block!, context(EN, { episode: undefined }));
    expect(lenses.map((l) => l.command?.title)).toEqual([
      "Unattributed · changed outside LEMON's view",
      "Diff",
    ]);
    expect(lenses[0]?.command?.tooltip).toContain("LEMON saw this change but not who made it.");
    // No event owns the lines: Diff opens the change LEMON saw outside.
    expect(lenses[1]?.command?.command).toBe("lemon.showOutsideChange");
    expect(
      lensesFor(block!, context(KO, { episode: undefined })).map((l) => l.command?.title),
    ).toEqual(["출처 불명 · LEMON이 볼 수 없는 곳에서 변경됨", "변경 보기"]);
    // A weak match still has its event: Diff shows that event.
    const [weak] = blocksOf([
      wire({
        confidence: {
          ...outside,
          reason: coded("confidence.unattributed.low", { percent: 40 }, ""),
        },
        unattributed: true,
      }),
    ]);
    const weakLenses = lensesFor(weak!, context(EN));
    expect(weakLenses[0]?.command?.title).toBe("Unattributed · changed outside LEMON's view");
    expect(weakLenses[1]?.command?.command).toBe("lemon.showDiff");
  });

  it("keeps blocks of different confidence apart and merges neighbours that share one", () => {
    const blocks = blocksOf([
      wire({ start: 1, end: 3, confidence: exact }),
      wire({ start: 4, end: 5, confidence: exact }),
      wire({ start: 6, end: 8, confidence: likely }),
      wire({ start: 9, end: 9, confidence: { ...likely, percent: 70 } }),
      wire({
        start: 10,
        end: 11,
        confidence: outside,
        unattributed: true,
        event: null,
        session: null,
        episode: null,
        actor: null,
        at: null,
      }),
    ]);
    expect(
      blocks.map((b) => [b.start, b.end, b.confidence?.level, b.confidence?.percent ?? null]),
    ).toEqual([
      [1, 5, "exact", null],
      [6, 8, "likely", 82],
      [9, 9, "likely", 70],
      [10, 11, "unattributed", null],
    ]);
  });

  it("merges adjacent ranges of one episode and keeps the latest edit", () => {
    const blocks = blocksOf([
      wire({ start: 10, end: 12, at: 100, event: 7 }),
      wire({ start: 3, end: 5, at: 50, event: 6 }),
      wire({ start: 6, end: 8, at: 200, event: 9 }),
      wire({ start: 20, end: 21, episode: 2, at: 10 }),
    ]);
    // Lines 9 and 10 lie between the ranges: one lens speaks for 3-12, the newest edit names it.
    expect(blocks.map((b) => [b.start, b.end, b.session, b.episode])).toEqual([
      [3, 12, 1, 1],
      [20, 21, 1, 2],
    ]);
    expect(blocks[0]).toMatchObject({ at: 200, event: 9 });
  });

  it("gives neighbour blocks a few lines apart one lens, with the step sentence of the newest edit", () => {
    const ranges = [
      wire({ start: 1, end: 2, at: NOW - 9 * MINUTE, event: 4 }),
      wire({ start: 5, end: 6, at: NOW - 2 * MINUTE, event: 8 }),
      wire({ start: 9, end: 10, at: NOW - 5 * MINUTE, event: 6 }),
      wire({ start: 13, end: 14, at: NOW - 7 * MINUTE, event: 5 }),
    ];
    const blocks = blocksOf(ranges);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ start: 1, end: 14, at: NOW - 2 * MINUTE, event: 8 });
    const lenses = lensesFor(
      blocks[0]!,
      context(EN, { step: { number: 3, text: "check the limit on add" } }),
    );
    // One group of four lenses at the first line, not four groups down the 14 lines.
    expect(lenses.map((lens) => lens.command?.title)).toEqual([
      "● Claude Code · #42 · 2 min ago · ✓ checks passed · step 3: check the limit on add",
      "Why?",
      "Diff",
      "Revert this edit",
    ]);
    expect(new Set(lenses.map((lens) => lens.range.start.line))).toEqual(new Set([0]));
    expect(lenses[3]?.command?.arguments).toEqual([
      { workspace: "w1", event: 8, path: "src/retry.ts" },
    ]);
  });

  it("keeps blocks apart that are more than LENS_GAP lines apart, or have another writer's lines between", () => {
    const far = blocksOf([wire({ start: 1, end: 2 }), wire({ start: 2 + LENS_GAP + 2, end: 9 })]);
    expect(far.map((b) => [b.start, b.end])).toEqual([
      [1, 2],
      [2 + LENS_GAP + 2, 9],
    ]);
    const near = blocksOf([wire({ start: 1, end: 2 }), wire({ start: 2 + LENS_GAP + 1, end: 9 })]);
    expect(near.map((b) => [b.start, b.end])).toEqual([[1, 9]]);
    const person = blocksOf([
      wire({ start: 1, end: 2 }),
      wire({ start: 3, end: 3, actor: "person", episode: 2, session: 2 }),
      wire({ start: 4, end: 5 }),
    ]);
    expect(person.map((b) => [b.start, b.end, b.actor])).toEqual([
      [1, 2, "claude-code"],
      [3, 3, "person"],
      [4, 5, "claude-code"],
    ]);
  });

  it("keeps the episode and the session of a range apart, as section 22.2 sends them", () => {
    // Episode 9 of session 4: the lens names #42 and opens the episode, never the session.
    const [block] = blocksOf([wire({ session: 4, episode: 9 })]);
    const lenses = lensesFor(block!, context(EN, { episode: episode({ id: 9, number: 42 }) }));
    expect(lenses[0]?.command).toMatchObject({
      command: "lemon.openSessionWindow",
      arguments: [{ selection: { host: "local", session: 4 }, target: { event: 7 } }],
    });
    expect(lenses[2]?.command?.arguments).toEqual([
      { workspace: "w1", event: 7, episode: 9, path: "src/retry.ts" },
    ]);
    // An edit before the session's first instruction has no episode: it is attributed all the
    // same, and its lens opens the session window on its session.
    const before = wire({ session: 4, episode: null });
    expect(isEventRange(before)).toBe(true);
    const [early] = blocksOf([before, wire({ start: 25, end: 26, session: 4, episode: 9 })]);
    expect([early!.start, early!.end, early!.episode]).toEqual([12, 24, null]);
    const earlyLenses = lensesFor(early!, context(EN, { episode: undefined }));
    expect(earlyLenses[0]?.command?.title).toBe("● Claude Code · 2 min ago");
    expect(earlyLenses[0]?.command).toMatchObject({
      command: "lemon.openSessionWindow",
      arguments: [{ selection: { host: "local", session: 4 } }],
    });
    expect(earlyLenses[2]?.command?.arguments).toEqual([
      { workspace: "w1", event: 7, episode: null, path: "src/retry.ts" },
    ]);
  });
});

describe("Why card and hover of each confidence", () => {
  it("shows the Likely computation sentence", () => {
    const text = cardText({ confidence: likely });
    expect(text).toContain(
      "**Confidence** Likely, 82%: 94% of the agent's lines are in this change, stored 9 s after its tool call.",
    );
    expect(cardText({ confidence: likely }, KO)).toContain(
      "**신뢰도** 가능성 82%: 이 변경에 에이전트가 쓴 줄이 94% 들어 있고, 도구 호출 9초 뒤에 저장되었습니다.",
    );
  });

  it("shows Exact with its reason, and By command with the command", () => {
    expect(cardText({ confidence: exact })).toContain(
      "**Confidence** Exact: LEMON saved a copy of the file right after the agent's call, and this is the change it holds.",
    );
    const text = cardText({ confidence: byLine });
    // The command stands once: the row above the confidence says it.
    expect(text).toContain("**Changed by** `" + COMMAND + "`");
    expect(text).toMatch(/\*\*Confidence\*\* By command$/m);
    expect(text.split(COMMAND)).toHaveLength(2);
    expect(cardText({ confidence: byTool })).toContain(
      "**Confidence** By command: By a sed command",
    );
  });

  it("quotes the agent of the session, never its sub-agent", () => {
    const r = wire();
    if (!isEventRange(r)) throw new Error("not an event range");
    const said = (after: number, text: string, subagent?: string) =>
      event({
        seq: r.event + after,
        kind: "message",
        detail: { kind: "message", text, phase: null, ...(subagent ? { subagent } : {}) },
      });
    const card = whyCard({
      range: r,
      start: r.start,
      end: r.end,
      uriPath: "src/retry.ts",
      workspace: "w1",
      detail: {
        episode: episode({ number: 42 }),
        events: [said(1, "The helper found it.", "toolu_task"), said(2, "I raised the limit.")],
        steps: [],
        session: session(),
        decisions: [],
      },
      episode: episode({ number: 42 }),
      assumptions: [],
      l: EN,
      now: NOW,
    }).value;
    expect(card).toContain("**Agent said** I raised the limit");
    expect(card).not.toContain("The helper found it");
  });

  it("shows a line found by its content as Likely 70%", () => {
    const lookup: Confidence = {
      level: "likely",
      percent: 70,
      reason: coded(
        "confidence.likely.lookup",
        {},
        "This line has the same text as a line an agent wrote earlier in this file, so it may have moved here.",
      ),
    };
    const text = cardText({ confidence: lookup, exact: false });
    expect(text).toContain(
      "**Confidence** Likely, 70%: This line has the same text as a line an agent wrote earlier",
    );
    expect(text).not.toContain("Matched by content");
  });

  it("says what Unattributed lines are, in both languages", () => {
    const card = (l: Localizer) =>
      outsideCard({
        start: 3,
        end: 4,
        confidence: outside,
        l,
        uri: vscode.Uri.file("/w/src/a.ts"),
        line: 2,
      }).value.replace(/\\/g, "");
    expect(card(EN)).toContain("**Unattributed** · lines 3–4");
    expect(card(EN)).toContain(
      "LEMON saw this change but not who made it. It happened outside a recorded session, for example in a terminal without shell integration or another program.",
    );
    expect(card(EN)).toContain("[Diff](command:lemon.showOutsideChange?");
    expect(card(KO)).toContain("**출처 불명** · 3–4번 줄");
    expect(card(KO)).toContain("LEMON이 변경은 감지했지만 누가 했는지는 모릅니다.");
  });
});

describe("codelens setting", () => {
  it("CodeLens is on by default", () => {
    expect(manifest.contributes.configuration.properties["lemon.editor.codeLens"].default).toBe(
      true,
    );
  });
});

describe("the step of a lens is the step of a row of Changes (G8-PAGEPOL-1)", () => {
  const plan = {
    id: 1,
    session: 1,
    episode: 14,
    at: NOW - 10 * MINUTE,
    kind: "plan",
    text: "Plan",
    textCode: null,
    provenance: "claim",
    source: "report_step",
    kindBy: "agent",
    status: null,
    items: [
      { text: "Read the importer", status: "completed", source: "agent" },
      { text: "Check the limit on add", status: "in_progress", source: "agent" },
    ],
    events: [],
    supersedes: null,
    seq: 1,
  } as unknown as Step;
  const verify = {
    ...plan,
    id: 2,
    kind: "verify",
    at: NOW - 8 * MINUTE,
    text: "Verified: npm test",
    items: [],
    events: [77],
    seq: 2,
  } as unknown as Step;
  const progress = {
    ...plan,
    id: 3,
    kind: "progress",
    at: NOW - 9 * MINUTE,
    text: "Wrote the check",
    items: [],
    events: [77],
    seq: 3,
  } as unknown as Step;

  it.each([
    { name: "English", l: EN, line: "step 2: Check the limit on add" },
    { name: "Korean", l: KO, line: "2단계: Check the limit on add" },
  ])(
    "names the plan step in progress, not the verify step that lists the edit ($name)",
    ({ l, line }) => {
      const found = stepOf([plan, progress, verify], 14, 77, NOW - 9 * MINUTE + 500, l);
      expect(found).toEqual({ number: 2, text: "Check the limit on add" });
      expect(l.t("editor.lens.step", { ...found! })).toBe(line);
    },
  );

  it("names the step of the plan in force when the edit was made, after a newer plan replaced it (G8-EDITSTEP-1)", () => {
    const newer = {
      ...plan,
      id: 4,
      at: NOW - 5 * MINUTE,
      items: [{ text: "Write the release note", status: "in_progress", source: "agent" }],
      supersedes: 1,
      seq: 4,
    } as unknown as Step;
    const steps = [plan, progress, verify, newer];
    const found = stepOf(steps, 14, 77, NOW - 9 * MINUTE + 500, EN);
    expect(found).toEqual({ number: 2, text: "Check the limit on add" });
    expect(EN.t("editor.lens.step", { ...found! })).toBe("step 2: Check the limit on add");
    expect(stepOf(steps, 14, 78, NOW - 4 * MINUTE, EN)).toEqual({
      number: 1,
      text: "Write the release note",
    });
  });

  it("without a plan it names the work step, never the verify step", () => {
    expect(stepOf([progress, verify], 14, 77, NOW - 9 * MINUTE + 500, EN)).toEqual({
      number: 1,
      text: "Wrote the check",
    });
    expect(stepOf([verify], 14, 77, NOW, EN)).toBeUndefined();
  });

  it("cuts a long sentence to the width of a lens", () => {
    const long = { ...progress, text: "x".repeat(80) } as Step;
    expect(stepOf([long], 14, 77, NOW, EN)!.text.length).toBeLessThanOrEqual(40);
  });
});

describe("one set of lenses for the lines an agent edits now (N5-P1-4)", () => {
  const block = () => blocksOf([wire({ confidence: exact })])[0]!;

  it("joins the Editing sentence to the row, in both languages, and adds no second set", () => {
    const en = lensesFor(block(), context(EN, { editing: "src/retry.ts" }));
    expect(en.map((lens) => lens.command?.title)).toEqual([
      "● Claude Code · #42 · 2 min ago · ✓ checks passed · Editing src/retry.ts",
      "Why?",
      "Diff",
      "Revert this edit",
    ]);
    const ko = lensesFor(block(), context(KO, { editing: "src/retry.ts" }));
    expect(ko.map((lens) => lens.command?.title)).toEqual([
      "● Claude Code · #42 · 2분 전 · ✓ 검사 통과 · src/retry.ts 수정 중",
      "왜?",
      "변경 보기",
      "이 수정 되돌리기",
    ]);
  });

  it("keeps the step, or the command, when one says more than Editing", () => {
    const step = { number: 3, text: "check the limit on add" };
    expect(
      lensesFor(block(), context(EN, { editing: "src/retry.ts", step }))[0]?.command?.title,
    ).toBe("● Claude Code · #42 · 2 min ago · ✓ checks passed · step 3: check the limit on add");
    expect(
      lensesFor(block(), context(EN, { editing: "src/retry.ts", via: "npm run gen" }))[0]?.command
        ?.title,
    ).toBe("● Claude Code · #42 · 2 min ago · ✓ checks passed · by npm run gen");
  });

  it("passes the Diff lens of a desktop edit its stored version", () => {
    const lenses = lensesFor(block(), context(EN, { diffArgs: [41, "w1"] }));
    expect(lenses[2]?.command?.arguments).toEqual([41, "w1"]);
  });

  it("gives the edited block its row, and its neighbours within four lines give way", () => {
    const blocks = blocksOf([
      wire({ start: 1, end: 1, event: 4 }),
      wire({ start: 3, end: 3, actor: "codex", session: 3, episode: 3, event: 7 }),
      wire({ start: 20, end: 20, actor: "person", session: 2, episode: 2, event: 9 }),
    ]);
    expect(blocks.map((b) => b.start)).toEqual([1, 3, 20]);
    expect(spacedBlocks(blocks).map((b) => b.start)).toEqual([1, 20]);
    expect(spacedBlocks(blocks, (b) => b.event === 7).map((b) => b.start)).toEqual([3, 20]);
  });
});
