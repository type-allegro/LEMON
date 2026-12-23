// @vitest-environment jsdom
// The files of a Run in the Changes tab (docs/extension.md section 13.1; RN30 to RN33).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeEdit, ChangeFile, RunFilePart } from "../../src/shared/changes";
import type { CodeRun } from "../../src/shared/coderun";
import type { ChangesState, FromWebview } from "../../src/shared/messages";
import { timeOfDay } from "../../src/shared/time";
import { iconsOffTheirLine } from "../iconRows";
import { setCatalog } from "../l10n";
import { ChangesPage } from "./ChangesPage";
import { cutAtWord } from "./RunFiles";

afterEach(cleanup);

const catalog = (language: "en" | "ko") =>
  Object.assign(
    {},
    ...["changes", "run", "revert"].map(
      (area) =>
        JSON.parse(
          readFileSync(
            join(process.cwd(), `extension/webview/l10n/${area}.${language}.json`),
            "utf8",
          ),
        ) as Record<string, string>,
    ),
  ) as Record<string, string>;

const NOW = Date.UTC(2026, 11, 18, 14, 15, 0);
const exact = {
  level: "exact",
  percent: null,
  reason: { code: "confidence.exact.hook", args: {}, text: "Saved when the tool ran." },
} as ChangeFile["confidence"];

const TOOL = { a: "claude-code", b: "codex" } as const;

function edit(event: number, agent: "a" | "b", change: Partial<ChangeEdit> = {}): ChangeEdit {
  return {
    event,
    at: NOW - 60_000,
    actor: TOOL[agent],
    tool: TOOL[agent],
    session: agent === "a" ? 10 : 11,
    episode: 14,
    number: 1,
    step: null,
    instruction:
      "Print the orders with the newest first and keep the totals at the end of the list",
    via: null,
    confidence: exact,
    added: 1,
    removed: 0,
    version: event,
    agent,
    revertable: true,
    ...change,
  };
}

function part(agent: "a" | "b", taken: RunFilePart["taken"], headText?: string): RunFilePart {
  return {
    agent,
    tool: TOOL[agent],
    status: "modified",
    added: 2,
    removed: 1,
    taken,
    ...(headText === undefined ? {} : { headText }),
  };
}

function fileOf(
  path: string,
  run: NonNullable<ChangeFile["run"]>,
  edits: ChangeEdit[],
  change: Partial<ChangeFile> = {},
): ChangeFile {
  return {
    path,
    tree: "../wt/merge",
    status: "modified",
    added: 3,
    removed: 1,
    base: null,
    head: null,
    edits,
    verification: {
      then: "passed",
      now: "passed",
      text: { code: "changes.check.passed", args: {}, text: "Passed" },
    },
    confidence: edits.length
      ? exact
      : {
          level: "unattributed",
          percent: null,
          reason: {
            code: "changes.confidence.runUnrecorded",
            args: { letters: run.parts.map((p) => p.agent).join(", ") },
            text: "git has this change",
          },
        },
    revertable: {
      code: "changes.revertable.notApplied",
      args: { number: 7 },
      text: "Run #7 is not applied",
    },
    run,
    ...change,
  };
}

/** bin/orders.js by both agents, README.md in Codex's version, dist/app.js without an edit. */
const orders = () =>
  fileOf(
    "bin/orders.js",
    { merged: true, by: null, parts: [part("a", "merged"), part("b", "merged")] },
    [edit(1, "a"), edit(2, "a"), edit(3, "b")],
  );
const readme = () =>
  fileOf(
    "README.md",
    { merged: true, by: "b", parts: [part("a", "none", "of Claude\n"), part("b", "whole")] },
    [edit(4, "a"), edit(5, "b")],
  );
const built = () =>
  fileOf("dist/app.js", { merged: true, by: "a", parts: [part("a", "whole")] }, []);

function stateOf(files: ChangeFile[], change: Partial<CodeRun> = {}, selected = 0): ChangesState {
  const run = {
    id: "run-7",
    number: 7,
    workspace: "ws-1",
    title: "Newest first",
    task: "Newest first",
    base: { head: "b9e65dfffb80", commit: "60b55", dirty: false, digest: "d", branch: "main" },
    agents: [
      { id: "run-7-a", letter: "a", tool: "claude-code", session: 10 },
      { id: "run-7-b", letter: "b", tool: "codex", session: 11 },
    ],
    verify: "npm test",
    state: "verified",
    stage: "approve",
    block: null,
    hold: false,
    interrupted: false,
    merge: {
      state: "merged",
      commit: "abc",
      files: files.length,
      merged: ["a", "b"],
      error: null,
      changes: files.map((f) => ({ path: f.path, status: "M", added: 1, removed: 0 })),
      conflicts: [],
    },
    verification: { passed: true, command: "npm test", exitCode: 0, output: "", at: NOW },
    disposition: null,
    applied: null,
    successor: null,
    notice: null,
    stale: false,
    stalePaths: [],
    ...change,
  } as unknown as CodeRun;
  return {
    now: NOW,
    host: "local",
    workspace: "ws-1",
    scope: { run: "run-7" },
    scopes: [{ run: "run-7" }],
    who: "everyone",
    checks: "any",
    summary: { code: "changes.summary.run", args: {}, text: "Run #7" },
    files,
    groups: [],
    selected: files[selected] ? { ...files[selected], baseText: "a\n", headText: "b\n" } : null,
    checked: files.map((f) => `${f.tree ? `${f.tree}/` : ""}${f.path}`),
    run,
  };
}

function show(state: ChangesState, language: "en" | "ko" = "en") {
  setCatalog(language, catalog(language), catalog("en"));
  const sent: FromWebview[] = [];
  const api = {
    postMessage: (m: FromWebview) => sent.push(m),
    getState: () => undefined,
    setState: () => undefined,
  };
  render(
    <ChangesPage language={language} state={state} api={api} subscribe={() => () => undefined} />,
  );
  return sent;
}

const row = (path: string) => screen.getAllByText(path)[0]!.closest("li")!;
const words = (node: Element | null) => node?.textContent?.replace(/\s+/g, " ") ?? "";
const footer = () => document.querySelector("footer")!;

describe("G8-RUNFIX-1 the files of a Run that is not applied", () => {
  it("P2-1: an agent's mark stands in the middle of the first line of its name", () => {
    show(stateOf([orders(), readme(), built()]));
    expect(document.querySelector(".ch-run-agent .ch-mark")).not.toBeNull();
    expect(iconsOffTheirLine(document.body)).toEqual([]);
  });

  it("counts files, one row each, and names LEMON Run for a file merged from both agents", () => {
    show(stateOf([orders(), readme(), built()]));
    expect(screen.getAllByText("bin/orders.js")).toHaveLength(2); // its row and the detail
    expect(words(row("bin/orders.js"))).toContain("LEMON Run·merged from Claude Code, Codex");
    expect(words(row("bin/orders.js"))).toContain("3 edits");
    expect(words(footer())).toContain("3 of 3 files selected");
  });

  it("says whose version was taken, and leaves the other one's edits out of the row", () => {
    show(stateOf([orders(), readme()]));
    const text = words(row("README.md"));
    expect(text).toContain("Codex·worktree b");
    expect(text).toContain("Not in the merged result: Claude Code");
    expect(text).toContain("1 edit");
    expect(text).not.toContain("Claude Code·worktree");
  });

  it("lists a file without a recorded edit as Unattributed, with its worktree and a check box", () => {
    show(stateOf([orders(), built()]));
    const text = words(row("dist/app.js"));
    expect(text).toContain("Unattributed");
    expect(text).toContain("worktree a");
    expect(text).toContain("git has this change from worktree a, but LEMON recorded no edit");
    const box = within(row("dist/app.js")).getByRole("checkbox", {
      name: "Select dist/app.js to apply",
    }) as HTMLInputElement;
    expect([box.checked, box.disabled]).toEqual([true, false]);
  });

  it("G8-APPLYFIX-1: says what a file without a changed line became, in the row and the detail", () => {
    const turned = { kind: "program", was: "file" } as const;
    const plain = { added: 0, removed: 0 };
    const tool = fileOf(
      "tool.sh",
      {
        merged: true,
        by: null,
        ...turned,
        parts: [{ ...part("a", "merged"), ...plain, ...turned }, part("b", "merged")],
      },
      [],
      plain,
    );
    show(stateOf([tool, orders()]));
    expect(words(row("tool.sh"))).toContain("tool.shcan now be run");
    expect(words(row("bin/orders.js"))).not.toContain("can now be run");
    expect(words(document.querySelector(".ch-d-head"))).toContain("can now be run");
    expect(words(document.querySelector(".ch-parts li"))).toContain("can now be run");
    cleanup();
    show(stateOf([tool]), "ko");
    expect(words(row("tool.sh"))).toContain("이제 실행할 수 있음");
  });

  it("names the worktree of a file a command changed, with the first line of the command", () => {
    const command = "python3 -I - <<'E'\nopen('a','w')\nE";
    const file = fileOf(
      "src/gen.js",
      { merged: true, by: "a", parts: [part("a", "whole")] },
      [edit(6, "a")],
      {
        confidence: {
          level: "command",
          percent: null,
          reason: { code: "confidence.command.line", args: { command }, text: command },
        },
      },
    );
    show(stateOf([file]));
    const text = words(row("src/gen.js"));
    expect(text).toContain("python3 -I - <<'E' …");
    expect(text).toContain("Claude Code·worktree a");
    expect(text).not.toContain("open('a'");
  });

  it("gives the prompt of a Run the time the Run was started, for every file of it", () => {
    const asked = NOW - 240_000;
    const late = fileOf("src/rooms.js", { merged: true, by: "b", parts: [part("b", "whole")] }, [
      edit(7, "b", { at: NOW - 60_000, asked }),
    ]);
    show(stateOf([late]));
    expect(words(row("src/rooms.js"))).toContain(`Prompt ${timeOfDay(asked, "en")} “Print the`);
    cleanup();
    show(stateOf([fileOf("src/rooms.js", late.run!, [edit(7, "b", { at: NOW - 60_000 })])]));
    expect(words(row("src/rooms.js"))).toContain("Prompt “Print the orders");
  });

  it("cuts a long prompt at a word, with an ellipsis", () => {
    show(stateOf([readme()]));
    expect(words(row("README.md"))).toContain(
      "“Print the orders with the newest first and keep the totals…”",
    );
    expect(cutAtWord("one two three", 9)).toBe("one two…");
    expect(cutAtWord("one two three", 13)).toBe("one two three");
    expect(cutAtWord("a".repeat(30), 10)).toBe(`${"a".repeat(10)}…`);
  });

  it("shows in the detail the version that was not taken, without a check box or a revert", () => {
    show(stateOf([readme()]));
    const parts = screen.getByRole("list", { name: "What each agent did in this file" });
    const [claude, codex] = within(parts).getAllByRole("listitem");
    expect(words(claude!)).toContain("not in the merged result");
    expect(words(codex!)).toContain("in the merged result");
    expect(within(claude!).getByText("Show the version of Claude Code")).toBeTruthy();
    expect(words(claude!)).toContain("of Claude");
    expect(within(parts).queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/^Revert/)).toBeNull();
    expect(screen.queryByText(/Cannot revert/)).toBeNull();
    // The edits listed are those the result holds.
    expect(document.querySelectorAll(".ch-hunk")).toHaveLength(1);
  });

  it("says of a change what of it the result holds, and names every agent with a part in it", () => {
    const both = fileOf(
      "src/ledger.js",
      { merged: true, by: null, parts: [part("a", "whole"), part("b", "merged")] },
      [edit(1, "a"), edit(3, "b")],
    );
    show(stateOf([both]));
    const text = words(row("src/ledger.js"));
    expect(text).toContain("LEMON Run·merged from Claude Code, Codex");
    expect(text).toContain("2 edits");
    expect(text).not.toContain("Not in the merged result");
    cleanup();
    const settled = fileOf(
      "src/ledger.js",
      { merged: true, by: null, parts: [part("a", "part", "A\n"), part("b", "part", "B\n")] },
      [edit(1, "a"), edit(3, "b")],
    );
    const said = () => [...document.querySelectorAll(".ch-part-head")].map(words);
    show(stateOf([settled]));
    expect(said().every((line) => line.endsWith("partly in the merged result"))).toBe(true);
    cleanup();
    show(stateOf([settled]), "ko");
    expect(said().every((line) => line.endsWith("일부만 병합 결과에 들어감"))).toBe(true);
    cleanup();
    // One agent, and a fix after the merge: there are no others.
    const fixed = fileOf(
      "src/ledger.js",
      { merged: true, by: null, parts: [part("a", "merged")] },
      [edit(1, "a")],
    );
    show(stateOf([fixed]));
    expect(words(row("src/ledger.js"))).toContain("from Claude Code, changed in the merge");
    expect(said()[0]).toContain("in the merged result, changed further after the merge");
  });

  it("shows each agent's own version before the merge, not the newest as if it were the file", () => {
    const both = fileOf(
      "bin/orders.js",
      {
        merged: false,
        by: null,
        parts: [part("a", "pending", "A\n"), part("b", "pending", "B\n")],
      },
      [edit(1, "a"), edit(3, "b")],
    );
    show(stateOf([both], { state: "running", stage: "work", verification: null }));
    expect(screen.getByText("Not merged yet: each agent's own version stands above.")).toBeTruthy();
    expect(screen.getByText("Show the version of Codex")).toBeTruthy();
    expect(words(row("bin/orders.js"))).toContain("Claude Code·worktree a");
    expect(words(row("bin/orders.js"))).toContain("Codex·worktree b");
  });

  it("says where lines are left out between the places of an agent's own version", () => {
    const base = Array.from({ length: 30 }, (_, i) => `${i}`);
    const own = ["first", ...base, "last"].join("\n");
    const parts = [part("a", "pending", own), part("b", "pending", base.join("\n"))];
    const both = fileOf("bin/orders.js", { merged: false, by: null, parts }, [edit(1, "a")]);
    const state = stateOf([both], { state: "running", stage: "work", verification: null });
    show({ ...state, selected: { ...state.selected!, baseText: base.join("\n") } });
    const heads = [...document.querySelectorAll(".ch-parts .ch-place")];
    expect(heads.map((head) => head.textContent)).toEqual(["lines 1–3", "lines 30–32"]);
  });

  it("applies the Run itself when every file is checked, and says what a smaller choice leaves out", () => {
    const sent = show(stateOf([orders(), readme(), built()]));
    expect(words(footer())).toContain("npm test passed on the merged result");
    fireEvent.click(screen.getByRole("button", { name: "Apply to main…" }));
    expect(sent.at(-1)).toEqual({ type: "runPreview", host: "local", run: "run-7" });
    cleanup();

    const fewer = stateOf([orders(), readme(), built()]);
    fewer.checked = ["../wt/merge/README.md"];
    const again = show(fewer);
    expect(words(footer())).toContain("1 of 3 files selected");
    expect(words(footer())).toContain("2 files of the Run are left out and go with its worktrees");
    fireEvent.click(screen.getByRole("button", { name: "Apply to main…" }));
    expect(again.at(-1)).toMatchObject({ type: "runPreview", files: ["README.md"] });
  });

  it("counts the files a filter hides: they are left out as well", () => {
    const filtered = stateOf([readme()]);
    filtered.who = "codex";
    filtered.run!.merge.changes = ["a", "b", "c"].map((path) => ({
      path,
      status: "M",
      added: 1,
      removed: 0,
    })) as unknown as CodeRun["merge"]["changes"];
    const sent = show(filtered);
    expect(words(footer())).toContain("1 of 3 files selected");
    fireEvent.click(screen.getByRole("button", { name: "Apply to main…" }));
    expect(sent.at(-1)).toMatchObject({ files: ["README.md"] });
  });

  it("names the branch of the Run on the button", () => {
    const state = stateOf([readme()]);
    state.run!.base.branch = "feature/orders";
    show(state);
    expect(screen.getByRole("button", { name: "Apply to feature/orders…" })).toBeTruthy();
  });

  it.each([
    [
      { verify: null, state: "blocked", block: "needsVerify", verification: null },
      /verify command/,
    ],
    [{ stale: true }, /main changed since this Run started: recheck the Run first/],
    [{ state: "blocked", block: "verifyFailed" }, /Apply needs every check to pass/],
  ])("keeps Apply off and says why: %o", (change, why) => {
    show(stateOf([readme()], change as Partial<CodeRun>));
    expect(words(footer())).toMatch(why);
    const apply = screen.getByRole("button", { name: "Apply to main…" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
  });
});

describe("G8-RUNFIX-1 the footer of a Run that ended", () => {
  const applied = { files: ["README.md"], rest: [], at: NOW, change: "c", episode: 15 };
  const inFolder = () => ({ ...readme(), tree: "", revertable: true as const });

  it("offers Revert for an applied Run, and neither Discard nor Apply", () => {
    const sent = show(stateOf([inFolder()], { state: "approved", stage: "apply", applied }));
    expect(screen.queryByRole("button", { name: /Discard Run|Apply to/ })).toBeNull();
    expect(words(footer())).toMatch(/1 of 1 file selected·Applied to main at /);
    expect(words(footer())).not.toContain("Apply needs every check to pass");
    fireEvent.click(screen.getByRole("button", { name: "Revert 1 file…" }));
    expect(sent.at(-1)).toMatchObject({
      type: "revertPreview",
      target: { kind: "files", run: "run-7", paths: ["README.md"], tree: "" },
    });
  });

  it("says how many files an apply left out", () => {
    const rest = ["dist/app.js", "bin/orders.js"];
    show(stateOf([inFolder()], { state: "approved", applied: { ...applied, rest } }));
    expect(words(footer())).toContain("2 files of the Run left out");
  });

  it.each([
    ["rejected", "Rejected. Nothing was applied."],
    ["cancelled", "Cancelled. Nothing was applied."],
    ["superseded", "This Run was rebuilt on the current folder."],
  ])("says that a %s Run applied nothing, with no choice left", (state, said) => {
    const sent = show(stateOf([orders(), readme()], { state, successor: "run-8" }));
    expect(words(footer())).toContain(`2 files·${said}`);
    expect(screen.queryByRole("button", { name: /Discard Run|Apply to|Revert/ })).toBeNull();
    for (const box of screen.getAllByRole("checkbox"))
      expect((box as HTMLInputElement).disabled).toBe(true);
    // Its worktrees are gone: there is no file to open.
    expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
    const open = state === "superseded" ? "Open the new Run" : "Open Run";
    fireEvent.click(screen.getByRole("button", { name: open }));
    expect(sent.at(-1)).toMatchObject({
      type: "openTab",
      tab: "run",
      run: state === "superseded" ? "run-8" : "run-7",
    });
  });

  it("says the same in Korean", () => {
    show(stateOf([inFolder()], { state: "approved", applied }), "ko");
    expect(words(footer())).toContain("main에 적용했습니다");
    cleanup();
    show(stateOf([orders(), readme()]), "ko");
    expect(words(row("bin/orders.js"))).toContain(
      "LEMON 격리 실행·Claude Code, Codex의 변경을 병합함",
    );
    expect(words(row("README.md"))).toContain("병합 결과에 없음: Claude Code");
    expect(screen.getByRole("button", { name: "main에 적용…" })).toBeTruthy();
  });
});
