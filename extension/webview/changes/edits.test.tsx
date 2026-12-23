// @vitest-environment jsdom
// The detail and the list of the Changes tab (docs/extension.md section 13.1): each edit with its own
// diff, the checks that passed, files of two checkouts, an episode's own numbers under its heading,
// and what the selection can hold.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_REVERT_FILES,
  type ChangeEdit,
  type ChangeFile,
  type ChangeFileDetail,
} from "../../src/shared/changes";
import type { ChangesState, FromWebview } from "../../src/shared/messages";
import { setCatalog } from "../l10n";
import { looseValues } from "../sentence";
import { sheet } from "../session/cascadeTest";
import { ChangesPage } from "./ChangesPage";

afterEach(cleanup);

const catalog = (language: "en" | "ko") =>
  Object.assign(
    {},
    ...["changes", "revert"].map(
      (area) =>
        JSON.parse(
          readFileSync(
            join(process.cwd(), `extension/webview/l10n/${area}.${language}.json`),
            "utf8",
          ),
        ) as Record<string, string>,
    ),
  ) as Record<string, string>;
const css = () =>
  readFileSync(join(process.cwd(), "extension/webview/changes/changes.css"), "utf8");

const NOW = Date.UTC(2026, 11, 18, 14, 15, 0);
const coded = (code: string, args = {}) => ({ code, args, text: code });
const exact = {
  level: "exact" as const,
  percent: null,
  reason: coded("changes.confidence.exactCapture"),
};

function edit(event: number, over: Partial<ChangeEdit> = {}): ChangeEdit {
  return {
    event,
    at: NOW + event * 60_000,
    actor: "claude-code",
    tool: "claude-code",
    session: 10,
    episode: 101,
    number: 1,
    step: null,
    instruction: "Write the orders report",
    via: null,
    confidence: exact,
    added: 1,
    removed: 0,
    version: event,
    revertable: true,
    ...over,
  };
}

const added = (line: number, text: string) => ({
  hunks: [{ start: line, end: line, lines: [{ type: "add" as const, line, text }] }],
  more: 0,
});

function file(path: string, edits: ChangeEdit[], over: Partial<ChangeFile> = {}): ChangeFile {
  return {
    path,
    tree: "",
    status: "modified",
    added: edits.reduce((n, e) => n + e.added, 0),
    removed: edits.reduce((n, e) => n + e.removed, 0),
    base: 1,
    head: 2,
    edits,
    verification: { then: "passed", now: "passed", text: coded("changes.check.passed") },
    confidence: exact,
    revertable: true,
    ...over,
  };
}

function state(files: ChangeFile[], over: Partial<ChangesState> = {}): ChangesState {
  const first = files[0]!;
  return {
    now: NOW,
    host: "local",
    workspace: "ws-1",
    scope: { session: 10 },
    scopes: [{ session: 10 }],
    who: "everyone",
    checks: "any",
    summary: coded("changes.summary.scope", { count: 1, added: 1, removed: 0, workspace: "w" }),
    files,
    groups: [],
    selected: { ...first, baseText: "one\n", headText: "one\nCOMBINED\n" },
    checked: files.map((f) => (f.tree ? `${f.tree}/${f.path}` : f.path)),
    run: null,
    ...over,
  };
}

function show(
  shown: ChangesState,
  language: "en" | "ko" = "en",
  more: Record<string, string> = {},
) {
  setCatalog(language, { ...catalog(language), ...more });
  const sent: FromWebview[] = [];
  const api = {
    postMessage: (m: FromWebview) => sent.push(m),
    getState: () => undefined,
    setState: () => undefined,
  };
  const page = (s: ChangesState) => (
    <ChangesPage language={language} state={s} api={api} subscribe={() => () => undefined} />
  );
  const { rerender } = render(page(shown));
  return { sent, again: (s: ChangesState) => rerender(page(s)) };
}

const blocks = () => [...document.querySelectorAll<HTMLElement>(".ch-edit")];
const rows = () => [...document.querySelectorAll<HTMLElement>(".ch-row")];

describe("a file whose content before the change LEMON never had", () => {
  const never = coded("changes.revertable.noVersion");
  const notes = () => [...document.querySelectorAll(".ch-note")].map((n) => n.textContent);
  const NEVER = "LEMON did not record this file's content before the change.";
  const LARGE = "LEMON keeps only a fingerprint of this file (binary or larger than 2 MiB)";
  const of = (edits: ChangeEdit[], over: Partial<ChangeFile> = {}) => {
    const shown = file("a.ts", edits, { base: null, revertable: never, ...over });
    return state([shown], { selected: { ...shown, baseText: null, headText: "one\ntwo\n" } });
  };

  it("shows no line of it as new, and says why", () => {
    show(
      of([
        edit(1, { revertable: never, diff: null }),
        edit(2, { diff: added(3, "SECOND") }),
        edit(3, { diff: null }),
      ]),
    );
    expect(notes()).toEqual([NEVER, expect.stringContaining(LARGE)]);
    expect(document.querySelector(".ch-diff-box")!.textContent).toContain("SECOND");
    expect(screen.getAllByRole("button", { name: "Revert this edit" })).toHaveLength(2);
  });

  it("says it also over the diff of an older host, and of a deleted file", () => {
    const { again } = show(of([edit(1, { revertable: never })]));
    expect(notes()).toEqual([NEVER]);
    expect(document.querySelector(".ch-diff-box pre, .ch-diff-box .add")).toBeNull();
    again(of([edit(1, { revertable: never })], { status: "deleted" }));
    expect(notes()).toEqual([NEVER]);
    // Of a binary file there is a version before: its content is what is not kept.
    again(of([edit(1, { revertable: never })], { base: 1 }));
    expect(notes()).toEqual([expect.stringContaining(LARGE)]);
  });
});

describe("a file nobody looked at before the command that changed it", () => {
  const notes = () => [...document.querySelectorAll(".ch-note")].map((n) => n.textContent);
  const of = (over: Partial<ChangeFile>) => {
    const shown = file("a.ts", [edit(1, { diff: added(2, "BY THE COMMAND") })], over);
    return state([shown], { selected: { ...shown, baseText: "one\n", headText: "one\ntwo\n" } });
  };

  it("says over its lines that the text before is an assumption, and only then", () => {
    const { again } = show(of({ assumedHead: true }));
    expect(notes()).toEqual([
      "LEMON had not looked at this file before the command, so what was committed before it is shown as the text before. Changes you had not committed look like the command's.",
    ]);
    const box = document.querySelector(".ch-diff-box")!;
    expect(box.firstElementChild!.className).toBe("ch-note");
    expect(box.textContent).toContain("BY THE COMMAND");
    expect(screen.getAllByRole("button", { name: "Revert this edit" })).toHaveLength(1);
    again(of({}));
    expect(notes()).toEqual([]);
  });

  it("says it in Korean", () => {
    show(of({ assumedHead: true }), "ko");
    expect(notes()[0]).toContain("LEMON이 명령 전에 이 파일을 확인하지 못해");
    expect(notes()[0]).toContain("직접 고치고 커밋하지 않은 내용도");
  });
});

describe("each edit with its own diff", () => {
  const withDiffs = (count: number): ChangeFileDetail => ({
    ...file(
      "a.ts",
      Array.from({ length: count }, (_, i) =>
        edit(i + 1, { diff: added(i + 1, `line of edit ${i + 1}`) }),
      ),
    ),
    baseText: "one\n",
    headText: "one\nCOMBINED\n",
  });

  it("puts under each edit the lines that Revert this edit takes away, and no combined diff", () => {
    const { sent } = show(state([file("a.ts", [])], { selected: withDiffs(2) }));
    expect(blocks()).toHaveLength(2);
    const [first, second] = blocks();
    expect(within(first!).getByText("line of edit 1")).toBeTruthy();
    expect(within(first!).queryByText("line of edit 2")).toBeNull();
    expect(within(second!).getByText("line of edit 2")).toBeTruthy();
    expect(screen.queryByText("COMBINED")).toBeNull();
    fireEvent.click(within(second!).getByRole("button", { name: "Revert this edit" }));
    expect(sent.at(-1)).toMatchObject({
      type: "revertPreview",
      target: { kind: "edit", event: 2 },
    });
    // The combined diff is one press away.
    fireEvent.click(screen.getByRole("button", { name: "Open diff editor" }));
    expect(sent.at(-1)).toMatchObject({ type: "showDiff", version: 2 });
  });

  it("says where lines are left out between the places of a diff, as the Revert tab does", () => {
    const place = (line: number) => added(line, `line ${line}`).hunks[0]!;
    const several = { hunks: [{ ...place(1), end: 3 }, place(40)], more: 0 };
    const edits = [edit(1, { diff: several }), edit(2, { diff: added(9, "one place") })];
    const selected = { ...file("a.ts", edits), baseText: "", headText: "" };
    const { again } = show(state([file("a.ts", edits)], { selected }));
    const texts = (block: HTMLElement) =>
      [...block.querySelectorAll(".ch-lines > div")].map((line) => line.textContent);
    expect(texts(blocks()[0]!)).toEqual(["lines 1–3", "1+line 1", "line 40", "40+line 40"]);
    // One place has the heading of its edit and its line numbers.
    expect(texts(blocks()[1]!)).toEqual(["9+one place"]);

    // The combined diff of an older host's file too.
    const long = Array.from({ length: 30 }, (_, i) => `${i}`);
    const combined = {
      ...file("a.ts", [edit(1)]),
      baseText: long.join("\n"),
      headText: ["first", ...long, "last"].join("\n"),
    };
    again(state([file("a.ts", [edit(1)])], { selected: combined }));
    const heads = [...document.querySelectorAll(".ch-place")].map((head) => head.textContent);
    expect(heads).toEqual(["lines 1–3", "lines 30–32"]);
  });

  it("folds the older edits of a file with many, and shows them when asked", () => {
    const many = withDiffs(9);
    const { again } = show(state([file("a.ts", [])], { selected: many }));
    expect(blocks().map((b) => b.querySelector("pre")?.textContent)).toEqual([
      "line of edit 7",
      "line of edit 8",
      "line of edit 9",
    ]);
    const older = screen.getByRole("button", { name: "Show 6 earlier edits" });
    expect(older.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(older);
    expect(blocks()).toHaveLength(9);
    // Another file starts folded.
    again(state([file("a.ts", [])], { selected: { ...many, path: "b.ts" } }));
    expect(blocks()).toHaveLength(3);
  });

  it("says what a block leaves out: lines that are not sent, and a text that is not stored", () => {
    const selected = withDiffs(2);
    selected.edits[0]!.diff = null;
    selected.edits[1]!.diff = { ...added(1, "kept"), more: 40 };
    show(state([file("a.ts", [])], { selected }));
    const [first, second] = blocks();
    expect(first!.textContent).toContain("LEMON keeps only a fingerprint of this file");
    expect(second!.textContent).toContain("40 more lines are not shown here.");
  });

  it("shows the combined diff under the edits when an older host sends no diff of its own", () => {
    const selected = withDiffs(2);
    for (const e of selected.edits) delete e.diff;
    show(state([file("a.ts", [])], { selected }));
    expect(screen.getByText("COMBINED")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Revert this edit" })).toHaveLength(2);
  });
});

describe("the agent's mark in the heading of an edit", () => {
  it("is in the middle of the first line, also when a narrow heading wraps", () => {
    const one = file("a.ts", [edit(1, { diff: added(1, "x") })]);
    show(state([one], { selected: { ...one, baseText: "", headText: "x\n" } }));
    // Its box is as high as one line of the heading and starts with it. In a browser the two
    // middles are 0.5 px apart (rounding); on the text's baseline the mark was 1.5 px too low.
    const box = document.querySelector(".ch-hunk-who > .ch-hunk-mark")!;
    expect(box.querySelector(".ch-mark")?.textContent).toBe("C");
    expect(css()).toMatch(/\.ch-hunk-who \{[^}]*align-items: flex-start;/);
    expect(css()).toMatch(/\.ch-hunk-mark \{[^}]*align-items: center;\s*height: 1lh;/);
  });
});

describe("the words of an agent and of a person", () => {
  const RAW =
    "**Add** a [limits](docs/limits.md) module in `src/limits.ts`, then use it in __main__";
  const PLAIN = "Add a limits module in src/limits.ts, then use it in __main__";
  const step = { id: 5, kind: "progress", text: RAW, provenance: "claim" } as const;
  const shown = (over: Partial<ChangeEdit>, rest: Partial<ChangesState> = {}) => {
    const one = file("a.ts", [edit(1, { diff: added(1, "x"), ...over })], { status: "added" });
    show(state([one], { selected: { ...one, baseText: "", headText: "x\n" }, ...rest }));
    return document.body.textContent ?? "";
  };
  const titles = () =>
    [...document.querySelectorAll(".ch-row [title]")].map((e) => e.getAttribute("title"));

  it("are plain in the heading of an edit and in its row", () => {
    const text = shown({ step });
    expect(text.split(PLAIN)).toHaveLength(3);
    expect(text).not.toMatch(/\*\*|`|\]\(/);
    expect(titles()).toContain(PLAIN);
  });

  it("are plain in the step of the plan a row names", () => {
    const text = shown({}, { editSteps: { 1: { number: 2, text: RAW, kind: "fixed" } } });
    expect(text).toContain(`Step 2: ${PLAIN}, then`);
    expect(text).not.toMatch(/\*\*|`|\]\(/);
  });

  it("are plain in a prompt, and cut only then", () => {
    const text = shown({ instruction: `${RAW}.` }, { scope: { run: "run-1" } });
    // The link's address is no part of the 48 characters.
    expect(text).toContain(`${PLAIN.slice(0, 47)}…`);
    expect(text).toContain(`for your prompt “${PLAIN}”.`);
    expect(text).not.toMatch(/\*\*|`|\]\(/);
    expect(titles()).toContain(`${PLAIN}.`);
  });

  it("are LEMON's own sentence in the person's language where LEMON wrote the step", () => {
    const textCode = {
      code: "steps.editing",
      args: { module: "lib", count: 1, slot: "editing:lib" },
      text: "Changing lib (1 file)",
    };
    const own = { ...step, text: textCode.text, provenance: "inference" as const, textCode };
    const one = file("a.ts", [edit(1, { diff: added(1, "x"), step: own })]);
    const page = state([one], { selected: { ...one, baseText: "", headText: "x\n" } });
    const steps = JSON.parse(
      readFileSync(join(process.cwd(), "extension/webview/l10n/steps.ko.json"), "utf8"),
    ) as Record<string, string>;
    show(page, "ko", steps);
    const text = document.body.textContent ?? "";
    expect(text.split("lib 수정 중 (파일 1개)")).toHaveLength(3);
    expect(text).not.toContain("Changing lib");
  });
});

describe("an edit with no step for a reason", () => {
  const byCommand = (code: string, args: Record<string, string>) => ({
    level: "command" as const,
    percent: null,
    reason: coded(code, args),
  });
  const heading = (over: Partial<ChangeEdit>, language: "en" | "ko" = "en") => {
    const one = file("a.ts", [edit(1, { diff: added(1, "x"), ...over })]);
    show(state([one], { selected: { ...one, baseText: "", headText: "x\n" } }), language);
    const text = blocks()[0]!.querySelector(".ch-hunk-who")!.textContent!;
    cleanup();
    return text;
  };

  it("names the command that made the change", () => {
    const sed = byCommand("confidence.command.tool", { program: "sed" });
    expect(heading({ confidence: sed })).toMatch(/ · By a sed command$/);
    expect(heading({ confidence: sed }, "ko")).toMatch(/ · sed 명령/);
    const line = byCommand("confidence.command.line", { command: "make rates" });
    expect(heading({ confidence: line })).toMatch(/ · make rates$/);
    const found = byCommand("changes.confidence.command", { command: `make ${"x".repeat(90)}` });
    expect(heading({ confidence: found })).toMatch(/ · make x+…$/);
    // A step says more than the command.
    const step = { id: 1, kind: "progress" as const, text: "Update the rates" };
    expect(heading({ confidence: sed, step: { ...step, provenance: "claim" } })).toMatch(
      / · Update the rates$/,
    );
  });

  it("has only its time when no command made it: the prompt stands in its row", () => {
    expect(heading({})).toMatch(/ · Edit 1 · [^·]+$/);
    show(state([file("a.ts", [edit(1)])], { scope: { paths: ["a.ts"] } }));
    expect(rows()[0]!.textContent).toContain("Write the orders report");
  });
});

describe("the checks that passed after the last edit", () => {
  const selected = (checks: ChangeFileDetail["checks"]): ChangeFileDetail => ({
    ...file("a.ts", [edit(1, { diff: added(1, "x") })]),
    baseText: "",
    headText: "x\n",
    checks,
  });
  const why = () => document.querySelector(".ch-d-why")?.textContent ?? "";

  it("are named with the tests that passed", () => {
    show(
      state([file("a.ts", [])], {
        selected: selected([
          { command: "npm test", passed: 43, total: 43 },
          { command: "npm run lint", passed: null, total: null },
        ]),
      }),
    );
    expect(why()).toContain("npm test passed 43 of 43 after its last edit.");
    expect(why()).toContain("npm run lint passed after its last edit.");
    cleanup();
    show(state([file("a.ts", [])], { selected: selected([]) }));
    expect(why()).not.toContain("after its last edit");
  });

  it("read as Korean", () => {
    show(
      state([file("a.ts", [])], {
        selected: selected([{ command: "npm test", passed: 42, total: 43 }]),
      }),
      "ko",
    );
    expect(why()).toContain("마지막 수정 후 npm test가 43개 중 42개 통과했습니다.");
  });

  it.each(["en", "ko"] as const)(
    "are sentences with no gap around their count (%s)",
    (language) => {
      const checks = [{ command: "npm test", passed: 43, total: 43 }];
      show(state([file("a.ts", [])], { selected: selected(checks) }), language);
      const styles = sheet(
        "extension/webview/webview.css",
        "extension/webview/changes/changes.css",
      );
      const row = document.querySelector(".ch-d-why")!;
      expect(row.querySelector(".lm-keep")).not.toBeNull();
      expect(looseValues(row, styles)).toEqual([]);
    },
  );
});

describe("files of two checkouts", () => {
  const main = file("src/a.txt", [edit(1)]);
  const other = file("src/a.txt", [edit(2)], { tree: "../wt", added: 7 });
  const two = (over: Partial<ChangesState> = {}) =>
    state([other, main], {
      groups: [
        {
          title: coded("changes.group.episode", { number: 1, title: "Both", count: 2 }),
          files: ["../wt/src/a.txt", "src/a.txt"],
        },
      ],
      ...over,
    });

  it("are two rows, each with its folder", () => {
    show(two());
    expect(rows()).toHaveLength(2);
    expect(rows()[0]!.textContent).toContain("../wt");
    expect(rows()[1]!.textContent).toContain("main folder");
    expect(rows()[1]!.textContent).not.toContain("../wt");
    // The detail says which of the two it is.
    expect(document.querySelector(".ch-d-head")?.textContent).toContain("../wt");
  });

  it("are selected and unselected one by one", () => {
    const { sent, again } = show(two());
    fireEvent.click(screen.getByRole("checkbox", { name: "Select ../wt/src/a.txt for revert" }));
    expect(sent.at(-1)).toMatchObject({ type: "changes", checked: ["src/a.txt"] });
    again(two({ checked: ["src/a.txt"] }));
    const boxes = screen.getAllByRole<HTMLInputElement>("checkbox");
    expect(boxes.map((b) => b.checked)).toEqual([false, true]);
    expect(screen.getByRole("button", { name: "Revert 1 change…" })).toBeTruthy();
  });

  it("are sent each with its own tree", () => {
    const { sent, again } = show(two());
    fireEvent.click(screen.getByRole("button", { name: "Revert 2 changes…" }));
    expect(sent.at(-1)).toMatchObject({
      type: "revertPreview",
      target: {
        kind: "files",
        session: 10,
        files: [
          { path: "src/a.txt", tree: "../wt" },
          { path: "src/a.txt", tree: "" },
        ],
      },
    });
    again(two({ checked: ["../wt/src/a.txt"] }));
    fireEvent.click(screen.getByRole("button", { name: "Revert 1 change…" }));
    expect(sent.at(-1)).toMatchObject({
      target: { kind: "files", session: 10, paths: ["src/a.txt"], tree: "../wt" },
    });
  });

  it("have no folder label when all files are of one", () => {
    show(state([main, file("src/b.txt", [edit(3)])]));
    expect(document.body.textContent).not.toContain("main folder");
    show(two(), "ko");
    expect(document.body.textContent).toContain("메인 폴더");
  });
});

describe("files of a Run's worktrees", () => {
  const place = "../../roots/001-changes/worktrees";
  const of = (letter: string, session: number) =>
    file(`src/${letter}.ts`, [edit(session, { session, instruction: "Track remaining budget" })], {
      tree: `${place}/${letter}`,
    });
  const run = (agents: { session: number; letter: string }[]) =>
    state([of("a", 11), of("b", 12)], {
      scope: { run: "run-1" },
      run: {
        id: "run-1",
        number: 1,
        state: "working",
        base: { head: "b9e65df0", branch: "main" },
        merge: { state: "pending", commit: null, conflicts: [] },
        agents: agents.map((a) => ({ tool: "claude-code", ...a })),
      } as unknown as ChangesState["run"],
    });
  const both = [
    { session: 11, letter: "a" },
    { session: 12, letter: "b" },
  ];

  it("are named by the letter their row already says, not by the same cut path in each", () => {
    show(run(both));
    expect(rows().map((r) => /worktree [ab]/.exec(r.textContent ?? "")?.[0])).toEqual([
      "worktree a",
      "worktree b",
    ]);
    for (const row of rows()) {
      expect(row.querySelector(".ch-tree")).toBeNull();
      expect(row.textContent).toContain("Track remaining budget");
    }
    const label = document.querySelector<HTMLElement>(".ch-d-head .ch-tree")!;
    expect(label.textContent).toBe("worktree a");
    expect(label.title).toBe(`${place}/a`);
  });

  it("keep their folder when no agent of the Run is known for them", () => {
    show(run([]));
    expect(rows()[1]!.querySelector(".ch-tree")?.textContent).toBe(`${place}/b`);
  });

  it("give up the middle of a long path, never its last folder", () => {
    show(run([]));
    const name = rows()[0]!.querySelector(".ch-tree-name")!;
    expect([...name.children].map((c) => c.textContent)).toEqual([place, "/a"]);
    expect(name.firstElementChild!.className).toBe("ch-tree-dir");
    // A last folder that may shrink by a part of a pixel already gets dots.
    expect(css()).toMatch(/\.ch-tree-name > span \{\s*flex: none;/);
    expect(css()).toMatch(/\.ch-tree-name > \.ch-tree-dir \{\s*flex: 0 1 auto;\s*\}/);
  });
});

describe("a scope of several sessions (RV22)", () => {
  const files = [
    file("src/a.txt", [edit(1), edit(5, { episode: 103, number: 3 })]),
    file("src/b.txt", [edit(2, { session: 11, episode: 102, number: 2 })]),
  ];
  const paths = ["src/a.txt", "src/b.txt"];
  const scopes = [{ since: NOW - 60_000 }, { paths }, { node: "m:src" }];
  const target = (sent: FromWebview[]) => (sent.at(-1) as { target?: unknown }).target;

  it("reverts every edit it lists for the chosen files, not those of the first file's episode", () => {
    for (const scope of scopes) {
      const { sent, again } = show(state(files, { scope }));
      fireEvent.click(screen.getByRole("button", { name: "Revert 2 files…" }));
      expect(target(sent)).toEqual({ kind: "files", scope, paths, tree: "" });
      fireEvent.click(screen.getByRole("button", { name: "Revert file…" }));
      expect(target(sent)).toEqual({ kind: "file", scope, path: "src/a.txt", tree: "" });
      // The filter goes with it: nothing is taken back that the list does not show.
      again(state(files, { scope, who: "claude-code", checked: ["src/b.txt"] }));
      fireEvent.click(screen.getByRole("button", { name: "Revert 1 file…" }));
      expect(target(sent)).toEqual({
        kind: "files",
        scope,
        who: "claude-code",
        paths: ["src/b.txt"],
        tree: "",
      });
      cleanup();
    }
  });

  it("leaves alone what nobody reported, and says so, as a session does", () => {
    const unknown = file("src/c.txt", [], {
      confidence: { level: "unattributed", percent: null, reason: coded("changes.c") },
    });
    const listed = [...files, unknown];
    const shown = (language: "en" | "ko") =>
      show(
        state(listed, {
          scope: { since: NOW },
          checked: paths,
          selected: { ...unknown, baseText: "one\n", headText: "two\n" },
        }),
        language,
      );
    shown("en");
    const box = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Select src/c.txt for revert",
    });
    expect(box.disabled).toBe(true);
    const footer = () => document.querySelector(".ch-footer")?.textContent;
    expect(footer()).toContain(
      "LEMON does not know who changed src/c.txt, so it leaves that alone",
    );
    expect(screen.queryByRole("button", { name: "Revert file…" })).toBeNull();
    cleanup();
    shown("ko");
    expect(footer()).toContain("누가 바꿨는지 알 수 없는 src/c.txt");
  });
});

describe("more files than one revert takes", () => {
  const files = Array.from({ length: MAX_REVERT_FILES + 1 }, (_, i) => file(`f${i}.txt`, []));
  // The page renders every row; the footer is what this test reads.
  const footer = () => document.querySelector<HTMLElement>(".ch-footer")!;

  it("says so and does not offer a button that would do less", () => {
    const main = () => footer().querySelector<HTMLButtonElement>(".ch-btn.primary")!;
    const { again } = show(state(files, { scope: { episode: 101 } }));
    expect(main().textContent).toBe("Revert 5,001 files…");
    expect(main().disabled).toBe(true);
    expect(footer().textContent).toContain(
      "LEMON reverts at most 5,000 selected files at once. Select fewer, or revert everything here.",
    );
    again(state(files, { scope: { episode: 101 }, checked: files.slice(1).map((f) => f.path) }));
    expect(main().textContent).toBe("Revert 5,000 files…");
    expect(main().disabled).toBe(false);
    expect(footer().textContent).not.toContain("at most");
  }, 60_000);
});

describe("a file changed in two episodes of a session", () => {
  const report = file("src/report.js", [
    edit(1, { number: 1, added: 7, removed: 4, step: null }),
    edit(2, { number: 3, episode: 103, added: 3, removed: 5 }),
    edit(3, { number: 3, episode: 103, added: 1, removed: 0 }),
  ]);
  const shown = state([report], {
    groups: [
      {
        title: coded("changes.group.episode", { number: 1, title: "Report", count: 1 }),
        files: ["src/report.js"],
      },
      {
        title: coded("changes.group.episode", { number: 3, title: "Totals", count: 1 }),
        files: ["src/report.js"],
      },
    ],
  });

  it("shows under each heading the edits and lines of that episode", () => {
    show(shown);
    const [first, second] = rows();
    expect(first!.querySelector(".ch-pm")?.textContent).toBe("+7 −4");
    expect(first!.textContent).toContain("Episode #1");
    expect(first!.textContent).toContain("1 edit");
    expect(first!.textContent).not.toContain("1 edits");
    expect(second!.querySelector(".ch-pm")?.textContent).toBe("+4 −5");
    expect(second!.textContent).toContain("Episode #3");
    expect(second!.textContent).toContain("2 edits");
    // The detail is of the file.
    expect(document.querySelector(".ch-d-head")?.textContent).toContain("+11 −9");
  });

  it("counts the rows the list shows, with those of a file that is not the session's", () => {
    const other = file("other.js", [edit(4)]);
    const readme = file("README.md", [], {
      confidence: { ...exact, level: "unattributed" },
      revertable: coded("changes.revertable.noVersion"),
    });
    const groups = [
      { ...shown.groups[0]!, files: ["src/report.js", "other.js"] },
      shown.groups[1]!,
      { title: coded("changes.group.notFromSession"), files: ["README.md"] },
    ];
    const list = state([report, other, readme], { groups });
    const { sent, again } = show({ ...list, checked: ["src/report.js", "other.js"] });
    expect(rows()).toHaveLength(4);
    const footer = () => document.querySelector(".ch-footer")!.textContent;
    expect(footer()).toContain("3 of 4 changes selected");
    // The box of a file's one row is the box of its other row: one revert takes the whole file.
    const button = screen.getByRole("button", { name: "Revert 3 changes…" });
    fireEvent.click(button);
    expect(sent.at(-1)).toMatchObject({
      target: { kind: "files", session: 10, paths: ["src/report.js", "other.js"] },
    });
    again({ ...list, checked: ["other.js"] });
    expect(footer()).toContain("1 of 4 changes selected");
    // An episode's list has no headings: there it counts files.
    again(state([report, other], { scope: { episode: 101 }, checked: ["other.js"] }));
    expect(footer()).toContain("1 of 2 files selected");
  });
});

describe("a long quotation in a row", () => {
  it("gives way, and the count and the confidence stay whole", () => {
    const long = edit(1, { instruction: "Write the orders report ".repeat(20) });
    show(state([file("a.ts", [long])], { scope: { run: "run-1" } }));
    const line = rows()[0]!.querySelector(".ch-instr")!;
    const quote = line.querySelector(".ch-gives")!;
    expect(quote.textContent).toContain("Write the orders report");
    expect(quote.textContent).not.toContain("Exact");
    expect([...line.children].filter((c) => c.classList.contains("ch-gives"))).toHaveLength(1);
    const rule = (selector: string) =>
      new RegExp(`${selector.replace(/[.*>]/g, "\\$&")} [{]([^}]*)[}]`).exec(css())?.[1] ?? "";
    expect(rule(".ch-instr > *")).toContain("flex: none");
    expect(rule(".ch-instr > .ch-gives")).toContain("flex: 0 1 auto");
    expect(rule(".ch-instr > .ch-gives")).toContain("text-overflow: ellipsis");
  });
});

describe("the number of an added or removed line", () => {
  it("has the text color on the tinted line, and stays muted on a plain one", () => {
    // editorLineNumber.foreground is made for the editor's own background: 4.42:1 on a removed
    // line of a light theme. The active line number color is orange in High Contrast.
    expect(css()).toMatch(/\.ch-dl:is\(\.add, \.del\) \.ch-n \{\s*color: inherit;\s*\}/);
    expect(css()).toMatch(/\.ch-dl \.ch-n \{[^}]*color: var\(--vscode-editorLineNumber-foreground/);
  });
});

describe("Korean", () => {
  it("does not call the reader 사용자 or 나", () => {
    show(state([file("a.ts", [edit(1, { actor: "person" })])]), "ko");
    expect(rows()[0]!.textContent).toContain("직접");
    show({ ...state([file("a.ts", [])]), files: [], groups: [], selected: null }, "ko");
    expect(document.body.textContent).toContain("파일이 바뀌면 바로 여기에 표시됩니다.");
    for (const [key, text] of Object.entries(catalog("ko"))) {
      expect(text, key).not.toMatch(/(^|[\s"“(])(나|내|내가|나의)($|[\s"”).,])|사용자/);
    }
  });
});
