// @vitest-environment jsdom
// The Changes tab (docs/extension.md section 13.9: CH7, CH8).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeFile } from "../../src/shared/changes";
import type { CodeRun } from "../../src/shared/coderun";
import type { ChangesState, FromWebview } from "../../src/shared/messages";
import { timeOfDay } from "../../src/shared/time";
import { setCatalog } from "../l10n";
import { iconsOffTheirLine } from "../iconRows";
import { sentence, looseValues } from "../sentence";
import { ChangesPage } from "./ChangesPage";
import { sheet } from "../session/cascadeTest";

afterEach(cleanup);

const enCatalog = JSON.parse(
  readFileSync(join(process.cwd(), "extension/webview/l10n/changes.en.json"), "utf8"),
) as Record<string, string>;
const koCatalog = JSON.parse(
  readFileSync(join(process.cwd(), "extension/webview/l10n/changes.ko.json"), "utf8"),
) as Record<string, string>;

const NOW = Date.UTC(2026, 11, 18, 14, 15, 0);

function makeFile(overrides: Partial<ChangeFile> & { path: string }): ChangeFile {
  return {
    tree: "",
    status: "modified",
    added: 5,
    removed: 1,
    base: 1,
    head: 2,
    edits: [
      {
        event: 101,
        at: NOW - 60_000,
        actor: "claude-code",
        tool: "claude-code",
        session: 10,
        episode: 14,
        number: 14,
        step: {
          id: 1,
          kind: "plan",
          text: "Step 2: add a limits module",
          provenance: "claim",
        },
        instruction: "Add monthly budget limits",
        via: null,
        confidence: {
          level: "exact",
          percent: null,
          reason: {
            code: "changes.confidence.exactCapture",
            args: {},
            text: "The file was captured at the tool call.",
          },
        },
        added: 5,
        removed: 1,
        version: 2,
        revertable: true,
      },
    ],
    verification: {
      then: "passed",
      now: "passed",
      text: { code: "changes.check.passed", args: {}, text: "Passed" },
    },
    confidence: {
      level: "exact",
      percent: null,
      reason: {
        code: "changes.confidence.exactCapture",
        args: {},
        text: "The file was captured at the tool call.",
      },
    },
    revertable: true,
    ...overrides,
  };
}

function episodeState(): ChangesState {
  const limits = makeFile({
    path: "src/budget/limits.ts",
    status: "added",
    added: 52,
    removed: 0,
    base: null,
    head: 11,
  });
  const add = makeFile({
    path: "src/commands/add.ts",
    added: 5,
    removed: 1,
    head: 12,
    verification: {
      then: "stale",
      now: "stale",
      text: { code: "changes.check.stale", args: {}, text: "Not checked since edit" },
    },
  });
  const pkg = makeFile({
    path: "package.json",
    added: 1,
    removed: 0,
    head: 13,
    verification: {
      then: "none",
      now: "none",
      text: { code: "changes.check.none", args: {}, text: "Not checked" },
    },
    confidence: {
      level: "command",
      percent: null,
      reason: {
        code: "changes.confidence.command",
        args: { command: "npm install date-fns@4" },
        text: "Found after a command ran: npm install date-fns@4",
      },
    },
  });
  return {
    now: NOW,
    host: "local",
    workspace: "ws-1",
    scope: { episode: 14 },
    scopes: [{ episode: 14 }, { session: 10 }],
    who: "everyone",
    checks: "any",
    summary: {
      code: "changes.summary.episode",
      args: {
        tool: "Claude Code",
        title: "Add monthly budget limits",
        range: "14:02–14:12",
        count: 3,
        added: 58,
        removed: 1,
        workspace: "expense-cli",
      },
      text: "Claude Code · Add monthly budget limits · 14:02–14:12 · 3 files, +58 −1 · applied directly in expense-cli",
    },
    files: [limits, add, pkg],
    groups: [],
    selected: {
      ...limits,
      baseText: "",
      headText: "export function checkLimit() {\n  return 0;\n}\n",
    },
    checked: ["src/budget/limits.ts", "src/commands/add.ts"],
    run: null,
  };
}

function sessionState(): ChangesState {
  const monthly = makeFile({
    path: "src/report/monthly.ts",
    added: 40,
    removed: 3,
    verification: {
      then: "failed",
      now: "failed",
      text: { code: "changes.check.failed", args: { count: 2 }, text: "2 checks failed" },
    },
  });
  const report = makeFile({
    path: "src/commands/report.ts",
    added: 2,
    removed: 2,
    confidence: {
      level: "likely",
      percent: 82,
      reason: {
        code: "changes.confidence.likelyImported",
        args: {},
        text: "Matched to a reported action.",
      },
    },
  });
  const outside = makeFile({
    path: "README.md",
    added: 6,
    removed: 0,
    edits: [],
    verification: {
      then: "none",
      now: "none",
      text: { code: "changes.check.none", args: {}, text: "Not checked" },
    },
    confidence: {
      level: "unattributed",
      percent: null,
      reason: {
        code: "changes.confidence.outside",
        args: {},
        text: "No agent or save event matches.",
      },
    },
  });
  return {
    now: NOW,
    host: "local",
    workspace: "ws-1",
    scope: { session: 10 },
    scopes: [{ episode: 12 }, { session: 10 }],
    who: "everyone",
    checks: "any",
    summary: {
      code: "changes.summary.session",
      args: {
        tool: "Claude Code",
        title: "Category totals report",
        range: "16:10–16:48",
        episodes: "2 episodes",
        count: 3,
      },
      text: "Claude Code session · Category totals report · 16:10–16:48 · 2 episodes · 3 files",
    },
    files: [monthly, report, outside],
    groups: [
      {
        title: {
          code: "changes.group.episode",
          args: { number: 12, title: "Add a category totals report", count: 2 },
          text: "#12 Add a category totals report · 2 files",
        },
        files: ["src/report/monthly.ts", "src/commands/report.ts"],
      },
      {
        title: {
          code: "changes.group.notFromSession",
          args: {},
          text: "Changed while this session ran, not by it",
        },
        files: ["README.md"],
      },
    ],
    selected: { ...monthly, baseText: "old\n", headText: "new\n" },
    checked: ["src/report/monthly.ts", "src/commands/report.ts"],
    run: null,
  };
}

function runState(): ChangesState {
  const csv = makeFile({
    path: "src/io/csv.ts",
    added: 14,
    removed: 6,
    verification: {
      then: "failed",
      now: "failed",
      text: { code: "changes.check.conflict", args: {}, text: "Conflict" },
    },
  });
  const run: CodeRun = {
    id: "run-7",
    number: 7,
    workspace: "ws-1",
    title: "Fix CSV import dates",
    task: "Fix CSV import dates",
    base: {
      head: "b9e65dfffb80b86509a06a955716e8592425e459",
      commit: "60b55120000000000000000000000000000000",
      dirty: false,
      digest: "d",
      branch: "main",
    },
    agents: [
      { id: "run-7-a", letter: "a", tool: "claude-code", session: 10 },
      { id: "run-7-b", letter: "b", tool: "codex", session: 11 },
    ] as unknown as CodeRun["agents"],
    verify: "npm test",
    state: "conflict",
    stage: "merge",
    block: null,
    hold: false,
    interrupted: false,
    merge: {
      state: "conflict",
      commit: null,
      files: 0,
      merged: ["a"],
      error: null,
      changes: [],
      conflicts: [
        {
          path: "src/io/csv.ts",
          lines: [40, 52],
          agents: ["a", "b"],
          choice: null,
          sides: [],
          resolved: false,
          by: null,
        },
      ],
    },
    verification: null,
    disposition: null,
    applied: null,
    successor: null,
    notice: null,
    confirmedAt: null,
    stale: false,
    stalePaths: [],
    createdAt: NOW - 300_000,
    updatedAt: NOW,
    seq: 1,
    lastEvent: 1,
  };
  return {
    now: NOW,
    host: "local",
    workspace: "ws-1",
    scope: { run: "run-7" },
    scopes: [{ episode: 14 }, { run: "run-7" }, { session: 10 }],
    who: "everyone",
    checks: "any",
    summary: {
      code: "changes.summary.run",
      args: {
        number: 7,
        title: "Fix CSV import dates",
        agents: "Claude Code (worktree a), Codex (worktree b)",
        branch: "main",
        commit: "b9e65df",
        applied: "nothing applied yet",
      },
      text: "Run #7 · Fix CSV import dates",
    },
    files: [csv],
    groups: [],
    selected: { ...csv, baseText: "a\n", headText: "b\n" },
    checked: ["src/io/csv.ts"],
    run,
  };
}

function makeApi(sent: FromWebview[]) {
  return {
    postMessage: (m: FromWebview) => sent.push(m),
    getState: () => undefined,
    setState: () => undefined,
  };
}

describe("ChangesPage (CH7, CH8)", () => {
  it("N4-P2-18: a full stop in the prompt does not double the sentence punctuation", () => {
    setCatalog("en", enCatalog, {});
    const state = episodeState();
    state.selected!.edits[0]!.instruction = "Carry unspent budget into the next month.";
    render(
      <ChangesPage
        language="en"
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(
      screen.getByText(/Created for your prompt “Carry unspent budget into the next month”\./),
    ).toBeTruthy();
    expect(screen.queryByText(/next month\.”\./)).toBeNull();
  });
  it("CH7: renders episode, session (with Unattributed group) and Run scopes matching the mockups", () => {
    setCatalog("en", enCatalog, {});
    const sent: FromWebview[] = [];
    const { rerender } = render(
      <ChangesPage
        language="en"
        state={episodeState()}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.getByRole("heading", { name: "Changes" })).toBeTruthy();
    expect(screen.getByText("Episode #14")).toBeTruthy();
    expect(screen.getByText("src/commands/add.ts")).toBeTruthy();
    expect(screen.getByText("Not checked since edit")).toBeTruthy();
    expect(screen.getByText("npm install date-fns@4")).toBeTruthy();
    expect(screen.getByText("By command")).toBeTruthy();
    expect(screen.getAllByText("Exact").length).toBeGreaterThan(0);
    expect(screen.getByText(sentence("2 of 3 files selected"))).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revert whole episode…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revert 2 files…" })).toBeTruthy();

    rerender(
      <ChangesPage
        language="en"
        state={sessionState()}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.getByText("Not from this session")).toBeTruthy();
    expect(screen.getByText("README.md")).toBeTruthy();
    expect(screen.getByText("Likely, 82%")).toBeTruthy();
    expect(screen.getAllByText("Unattributed").length).toBeGreaterThan(0);
    expect(screen.getByText(/README\.md is not this session's/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revert session…" })).toBeTruthy();

    rerender(
      <ChangesPage
        language="en"
        state={runState()}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.getByText("Run #7")).toBeTruthy();
    expect(screen.getAllByText("Conflict").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Discard Run…" })).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Apply to main…" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText(sentence("Resolve 1 conflict first"))).toBeTruthy();

    // The person resolved the conflict and the merged tree passed: Apply to main is on.
    const resolved = runState();
    const conflict = resolved.run!.merge.conflicts[0]!;
    resolved.run!.merge.conflicts = [{ ...conflict, choice: { agent: "a" }, resolved: true }];
    resolved.run!.merge.state = "merged";
    resolved.run!.state = "verified";
    resolved.run!.verification = {
      passed: true,
      command: "npm test",
      exitCode: 0,
      output: "",
      at: NOW,
    } as NonNullable<CodeRun["verification"]>;
    rerender(
      <ChangesPage
        language="en"
        state={resolved}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.queryByText("Resolve 1 conflict first")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Apply to main…" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("CH8: sends revertPreview with target files, episode, edit and session", () => {
    setCatalog("en", enCatalog, {});
    const sent: FromWebview[] = [];
    const { rerender } = render(
      <ChangesPage
        language="en"
        state={episodeState()}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Revert 2 files…" }));
    expect(sent[0]).toEqual({
      type: "revertPreview",
      host: "local",
      workspace: "ws-1",
      target: {
        kind: "files",
        episode: 14,
        paths: ["src/budget/limits.ts", "src/commands/add.ts"],
        tree: "",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Revert whole episode…" }));
    expect(sent[1]).toEqual({
      type: "revertPreview",
      host: "local",
      workspace: "ws-1",
      target: { kind: "episode", episode: 14 },
    });

    fireEvent.click(screen.getByRole("button", { name: "Revert this edit" }));
    expect(sent[2]).toEqual({
      type: "revertPreview",
      host: "local",
      workspace: "ws-1",
      target: { kind: "edit", event: 101 },
    });

    rerender(
      <ChangesPage
        language="en"
        state={sessionState()}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Revert session…" }));
    expect(sent[3]).toEqual({
      type: "revertPreview",
      host: "local",
      workspace: "ws-1",
      target: { kind: "session", session: 10 },
    });
  });

  it("switches to Korean text without a reload and uses only theme variables in CSS", () => {
    setCatalog("ko", koCatalog, {});
    const sent: FromWebview[] = [];
    render(
      <ChangesPage
        language="ko"
        state={episodeState()}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.getByRole("heading", { name: "변경 사항" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "에피소드 전체 되돌리기…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "파일 2개 되돌리기…" })).toBeTruthy();

    const css = readFileSync(join(process.cwd(), "extension/webview/changes/changes.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/);
  });

  it("offers Revert this edit only for an edit whose revert changes the file, with the reason otherwise", () => {
    const nothing = {
      code: "changes.revertable.nothing",
      args: {},
      text: "This change left the file as it was before, so there is nothing to revert.",
    };
    const state = episodeState();
    const changed = state.selected!.edits[0]!;
    const unchanged = { ...changed, event: 102, added: 0, removed: 0, revertable: nothing };
    state.selected = { ...state.selected!, edits: [unchanged, changed] };
    for (const [language, catalog, reason] of [
      ["en", enCatalog, nothing.text],
      ["ko", koCatalog, "이 변경은 파일을 이전 상태 그대로 두었으므로 되돌릴 것이 없습니다."],
    ] as const) {
      setCatalog(language, catalog, {});
      const sent: FromWebview[] = [];
      render(
        <ChangesPage
          language={language}
          state={state}
          api={makeApi(sent)}
          subscribe={() => () => undefined}
        />,
      );
      const name = catalog["changes.diff.revertEdit"];
      const buttons = screen.getAllByRole("button", { name });
      expect(buttons).toHaveLength(1);
      fireEvent.click(buttons[0]!);
      expect(sent).toEqual([
        {
          type: "revertPreview",
          host: "local",
          workspace: "ws-1",
          target: { kind: "edit", event: 101 },
        },
      ]);
      expect(screen.getByTitle(reason).textContent).toBe("");
      cleanup();
    }
  });
});

describe("the scope control is a radio group", () => {
  // runState shows the Run scope: [episode 14, run-7, session 10], the second checked.
  function shown(sent: FromWebview[] = []) {
    setCatalog("en", enCatalog, {});
    render(
      <ChangesPage
        language="en"
        state={runState()}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    return within(screen.getByRole("radiogroup", { name: "Scope" })).getAllByRole("radio");
  }

  it("has one tab stop and checks the shown scope", () => {
    const radios = shown();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(radios).toHaveLength(3);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
  });

  it.each([
    ["ArrowRight", 2, { session: 10 }],
    ["ArrowLeft", 0, { episode: 14 }],
    ["Home", 0, { episode: 14 }],
    ["End", 2, { session: 10 }],
  ] as const)("%s moves the focus to scope %i and chooses it", (key, to, scope) => {
    const sent: FromWebview[] = [];
    const radios = shown(sent);
    radios[1]!.focus();
    fireEvent.keyDown(radios[1]!, { key });
    expect(document.activeElement).toBe(radios[to]);
    expect(sent.at(-1)).toMatchObject({ type: "changes", scope });
  });
});

describe("G8-PAGEPOL-1 the Changes tab", () => {
  const show = (state: ChangesState) =>
    render(
      <ChangesPage
        language="en"
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  const rowOf = (path: string) =>
    [...document.querySelectorAll(".ch-rows .ch-path")]
      .find((el) => el.textContent === path)!
      .closest("li")!;

  it("P1-9: a row says which step changed the file, after the agent's name", () => {
    setCatalog("en", enCatalog, {});
    show(episodeState());
    const who = rowOf("src/budget/limits.ts").querySelector(".ch-who")!;
    expect(who.textContent).toBe("CClaude Code·Step 2: add a limits module");
    // In an episode every row has the same prompt: the second line does not repeat it.
    expect(rowOf("src/budget/limits.ts").querySelector(".ch-instr")!.textContent).not.toContain(
      "Add monthly budget limits",
    );
  });

  it("P1-9: without a step a session row does not repeat the heading of its episode; an episode leaves the prompt out too", () => {
    setCatalog("en", enCatalog, {});
    const noStep = (state: ChangesState): ChangesState => ({
      ...state,
      files: state.files.map((f) => ({
        ...f,
        edits: f.edits.map((e) => ({ ...e, step: null })),
      })),
    });
    show(noStep(sessionState()));
    // The group heading above the rows already says the prompt of the episode: a row repeating it
    // says nothing (N-P1-9), only a step would.
    expect(document.querySelector(".ch-group-title")!.textContent).toContain("#12");
    expect(rowOf("src/report/monthly.ts").querySelector(".ch-who")!.textContent).toBe(
      "CClaude Code",
    );
    cleanup();
    show(noStep(episodeState()));
    expect(rowOf("src/budget/limits.ts").querySelector(".ch-who")!.textContent).toBe(
      "CClaude Code",
    );
  });

  it("the time beside a prompt is when it was given, not when the file was first edited", () => {
    setCatalog("en", enCatalog, {});
    const [asked, edited] = [NOW - 240_000, NOW - 60_000];
    const since = (change: Partial<ChangeFile["edits"][number]>): ChangesState => {
      const state = episodeState();
      const files = state.files.map((f) => ({
        ...f,
        edits: f.edits.map((e) => ({ ...e, at: edited, ...change })),
      }));
      return { ...state, scope: { since: NOW - 3_600_000 }, files };
    };
    const line = () => rowOf("src/budget/limits.ts").querySelector(".ch-instr")!.textContent!;
    show(since({ asked }));
    expect(line()).toBe(
      `Prompt ${timeOfDay(asked, "en")} “Add monthly budget limits”·1 edit·Exact`,
    );
    cleanup();
    // An older host does not say when: no time is better than that of the edit.
    show(since({}));
    expect(line()).toBe("Prompt “Add monthly budget limits”·1 edit·Exact");
    cleanup();
    // The person's own edit has no prompt.
    show(since({ actor: "person", instruction: null, asked: null }));
    expect(line()).toBe("1 edit·Exact");
    cleanup();
    // Inside one episode the words stand in the heading.
    show({ ...since({ asked }), scope: { episode: 14 } });
    expect(line()).toBe(`Prompt ${timeOfDay(asked, "en")}·1 edit·Exact`);
  });

  it("P1-10: a Run's header writes the branch and short commit the extension gives it", () => {
    setCatalog("en", enCatalog, {});
    show(runState());
    const line = document.querySelector(".ch-summary")!.textContent!;
    expect(line).toContain("merged result against main at b9e65df");
    expect(line).toContain("Claude Code (worktree a), Codex (worktree b)");
    cleanup();
    setCatalog("ko", koCatalog, {});
    show(runState());
    expect(document.querySelector(".ch-summary")!.textContent).toContain(
      "main(b9e65df) 기준 병합 결과",
    );
  });

  it("P2-11: a session that lasted a minute shows one time, and a Run row names its worktree", () => {
    setCatalog("en", enCatalog, {});
    const session = sessionState();
    session.summary = {
      ...session.summary,
      args: { ...session.summary.args, range: "03:31–03:31", episodes: 1 },
    };
    show(session);
    const line = document.querySelector(".ch-summary")!.textContent!;
    expect(line).toContain("03:31 ·");
    expect(line).not.toContain("03:31–03:31");
    cleanup();
    show(runState());
    expect(rowOf("src/io/csv.ts").querySelector(".ch-who")!.textContent).toContain("worktree a");
  });

  it("P2-11: the Exact reason does not talk about hashes", () => {
    expect(enCatalog["confidence.exact.hook"]).not.toMatch(/hash/i);
    expect(koCatalog["confidence.exact.hook"]).not.toMatch(/해시/);
  });
});

describe("G8-PAGEPOL-1 the step of an edit in a Changes row", () => {
  const withSteps = (): ChangesState => {
    const state = episodeState();
    const event = state.files[0]!.edits[0]!.event;
    return {
      ...state,
      editSteps: { [event]: { number: 2, text: "add a limits module", kind: "fixed" } },
    };
  };
  const who = () => document.querySelector(".ch-rows .ch-who")!.textContent;

  it("reads Step 2: add a limits module, then Fixed", () => {
    setCatalog("en", enCatalog, {});
    render(
      <ChangesPage
        language="en"
        state={withSteps()}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(who()).toBe("CClaude Code·Step 2: add a limits module, then Fixed");
  });

  it("reads the same step in Korean", () => {
    setCatalog("ko", koCatalog, {});
    render(
      <ChangesPage
        language="ko"
        state={withSteps()}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(who()).toBe("CClaude Code·2단계: add a limits module, 이어서 해결됨");
  });

  it("leaves out the kind when the step has none, and falls back to the stored step without editSteps", () => {
    setCatalog("en", enCatalog, {});
    const state = withSteps();
    const event = state.files[0]!.edits[0]!.event;
    state.editSteps = { [event]: { number: 3, text: "check the limit on add", kind: null } };
    const { unmount } = render(
      <ChangesPage
        language="en"
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(who()).toBe("CClaude Code·Step 3: check the limit on add");
    unmount();
    render(
      <ChangesPage
        language="en"
        state={episodeState()}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(who()).toBe("CClaude Code·Step 2: add a limits module");
  });
});

describe("G8-PAGEPOL-3 the Changes tab", () => {
  const css = () =>
    readFileSync(join(process.cwd(), "extension/webview/changes/changes.css"), "utf8");
  const mount = () => {
    setCatalog("en", enCatalog, {});
    return render(
      <ChangesPage
        language="en"
        state={runState()}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  };

  it("N-P2-16: the Who and Checks filters are plain selects: their look is the one shared rule of webview.css", () => {
    mount();
    const selects = [...document.querySelectorAll("select.ch-select")];
    expect(selects).toHaveLength(2);
    // No page rule styles a select, so none can win over the shared rule.
    expect(css()).not.toMatch(/[.]ch-select/);
    expect(css()).not.toContain("vscode-dropdown");
  });

  it("P2-11: the main button is marked primary; no page rule sets a button border", () => {
    mount();
    const buttons = [...document.querySelectorAll<HTMLElement>(".ch-btn")];
    expect(buttons.some((b) => b.classList.contains("primary"))).toBe(true);
    expect(buttons.some((b) => b.classList.contains("secondary"))).toBe(true);
    expect(
      buttons.some((b) => b.classList.contains("primary") && b.classList.contains("secondary")),
    ).toBe(false);
    expect(/[.]ch-btn [{][^}]*border:/.test(css())).toBe(false);
    expect(/[.]ch-btn[.]secondary [{][^}]*border-color/.test(css())).toBe(false);
    expect(css()).not.toContain("vscode-high-contrast");
  });
});

describe("G8-PAGEPOL-4 the Changes tab", () => {
  const css = () =>
    readFileSync(join(process.cwd(), "extension/webview/changes/changes.css"), "utf8");
  const show = (next: ChangesState, language: "en" | "ko" = "en") => {
    const sent: FromWebview[] = [];
    setCatalog(language, language === "en" ? enCatalog : koCatalog, {});
    render(
      <ChangesPage
        language={language}
        state={next}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    return sent;
  };
  const emptyOf = (next: ChangesState): ChangesState => ({
    ...next,
    files: [],
    groups: [],
    selected: null,
    checked: [],
  });
  const emptyState = () => document.querySelector<HTMLElement>(".ch-empty-state")!;
  /** npm test failed after the session's newest edit of src/report/monthly.ts. */
  const failing = (exitCode: number | null = 1): ChangesState => ({
    ...sessionState(),
    failedChecks: {
      "src/report/monthly.ts": [
        {
          command: "npm test",
          exitCode,
          output: 'report.test.ts: "expected food (412.50) before rent (380.00)"\n1 failing',
        },
      ],
    },
  });

  it("N3-P1-6: an episode with no file is one empty state, with no list, detail or footer", () => {
    const sent = show(emptyOf(episodeState()));
    expect(emptyState().dataset.empty).toBe("scope");
    expect(within(emptyState()).getByRole("heading").textContent).toBe(
      "This episode has not changed any file.",
    );
    expect(emptyState().textContent).toContain("Reading files changes nothing");
    expect(emptyState().querySelector(".codicon-history")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Changed files" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Selected file diff" })).toBeNull();
    expect(document.querySelector(".ch-footer")).toBeNull();
    expect(screen.queryByText(/Select a file to inspect/)).toBeNull();
    fireEvent.click(within(emptyState()).getByRole("button", { name: "Show on map" }));
    expect(sent.at(-1)).toMatchObject({ type: "openTab", tab: "map", workspace: "ws-1" });
    // The header stays: the scope can still be changed.
    expect(screen.getByRole("radiogroup", { name: "Scope" })).toBeTruthy();
  });

  it("N3-P1-6: a session with no file offers to open the session", () => {
    const sent = show(emptyOf(sessionState()));
    expect(within(emptyState()).getByRole("heading").textContent).toBe(
      "This session has not changed any file yet.",
    );
    fireEvent.click(within(emptyState()).getByRole("button", { name: "Open session" }));
    expect(sent.at(-1)).toEqual({ type: "select", host: "local", session: 10 });
  });

  it("N3-P1-6: a Run with no file names the Run; a filter that hides every file offers to reset it", () => {
    show(emptyOf(runState()));
    expect(within(emptyState()).getByRole("heading").textContent).toBe(
      "Run #7 has not changed any file yet.",
    );
    cleanup();
    const sent = show({ ...emptyOf(episodeState()), who: "codex" });
    expect(emptyState().dataset.empty).toBe("filtered");
    expect(within(emptyState()).getByRole("heading").textContent).toBe(
      "No changed files match these filters.",
    );
    fireEvent.click(within(emptyState()).getByRole("button", { name: "Reset filters" }));
    expect(sent.at(-1)).toMatchObject({ type: "changes", who: "everyone", checks: "any" });
    expect(document.querySelector(".ch-footer")).toBeNull();
  });

  it("N3-P1-6 Korean: the empty session reads as Korean", () => {
    show(emptyOf(sessionState()), "ko");
    expect(within(emptyState()).getByRole("heading").textContent).toBe(
      "이 세션은 아직 아무 파일도 바꾸지 않았습니다.",
    );
    expect(within(emptyState()).getByRole("button").textContent).toBe("세션 열기");
  });

  it("N4-P2-19: an empty session keeps its actor's mark", () => {
    show({ ...emptyOf(sessionState()), summaryActor: "codex" });
    expect(document.querySelector(".ch-summary .ch-mark.actor-codex")?.textContent).toBe("X");
  });

  it("N4-P2-21: the narrow list can grow to show its rows and remains scrollable", () => {
    show(sessionState());
    expect(css()).toMatch(/grid-template-rows: fit-content\(60%\) minmax\(0, 1fr\);/);
    expect(document.querySelector(".ch-rows")?.hasAttribute("data-scroll")).toBe(true);
  });

  it("N3-P1-6: the empty state stands in the middle of the tab", () => {
    expect(css()).toMatch(/[.]ch-body-empty [{][^}]*justify-content: center;/);
    expect(css()).toMatch(/[.]ch-empty-state [{][^}]*align-items: center;/);
  });

  it("N5-P2-12: a row has one failure chip, and the detail names the failed check and shows its last lines", () => {
    show(failing());
    const row = screen.getByRole("button", { name: /src\/report\/monthly\.ts/ }).closest("li")!;
    expect(row.querySelectorAll(".codicon-error")).toHaveLength(1);
    expect(row.querySelector(".ch-chip.err")).toBeTruthy();
    expect(row.querySelector(".ch-who")?.textContent).not.toContain("npm test failed");
    const check = screen.getByRole("region", { name: "npm test" });
    expect(check.textContent).toContain("npm test failed with exit 1 after the last change.");
    expect(check.querySelector("pre")!.textContent).toBe(
      'report.test.ts: "expected food (412.50) before rent (380.00)"\n1 failing',
    );
    expect(check.textContent).toContain("Fact");
    // A row without a failed check names none.
    const other = screen.getByRole("button", { name: /src\/commands\/report\.ts/ }).closest("li")!;
    expect(other.textContent).not.toContain("failed");
  });

  it("N3-P2-27: with no exit code it says failed; Korean follows the command with its particle", () => {
    show(failing(null));
    expect(screen.getByRole("region", { name: "npm test" }).textContent).toContain(
      "npm test failed after the last change.",
    );
    cleanup();
    show(failing(), "ko");
    const check = screen.getByRole("region", { name: "npm test" });
    expect(check.querySelector(".ch-strong")!.textContent).toBe(
      "마지막 변경 후 npm test가 종료 코드 1로 실패했습니다.",
    );
  });

  it("N5-P2-28: an Unattributed row has one subtitle with its source and reason", () => {
    show(sessionState());
    const row = screen.getByText("README.md").closest("li")!;
    expect(row.textContent!.match(/Unattributed/g)).toHaveLength(1);
    expect(row.querySelector(".ch-who")?.textContent).toContain("Not from a recorded session");
    expect(row.querySelector(".ch-instr")).toBeNull();
    expect(within(row).getByText("Unattributed").getAttribute("title")).toContain(
      "No agent or save event matches.",
    );
  });

  it("N-P2-16: every select of the LEMON pages has the one chevron of webview.css, in its own color", () => {
    const shared = readFileSync(join(process.cwd(), "extension/webview/webview.css"), "utf8");
    const block = /\nbody select:not\(\[multiple\]\) [{]([^}]*)[}]/.exec(shared)![1]!;
    expect(block).toContain("appearance: none;");
    expect(block).toContain("padding-right: 24px;");
    expect(block.match(/currentColor/g)).toHaveLength(4);
    expect(block).toContain("background-repeat: no-repeat;");
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|url\(|rgba?\(/i);
    // `body select` is above a page's `.<page> select` (the map's Activity), so its padding cannot
    // put the text under the chevron; the Who and Checks filters have no rule of their own.
    expect(shared.indexOf("\nbody select:not([multiple])")).toBeGreaterThan(
      shared.indexOf("\nselect {"),
    );
    show(runState());
    expect(document.querySelectorAll("select.ch-select")).toHaveLength(2);
  });

  it("N3-P2-29: a disabled checkbox is an empty box with a faint border, not a grey fill", () => {
    // The box itself is that of every page (webview.css, looks.test.ts).
    const rule = /[.]ch-check:disabled [{]([^}]*)[}]/.exec(css())![1]!;
    expect(rule).toContain("background: transparent;");
    expect(rule).toMatch(/border-color: var\(--vscode-disabledForeground/);
  });
});

it("P2-1: an icon or a mark stands in the middle of the first line of its words", () => {
  setCatalog("en", enCatalog, {});
  for (const state of [episodeState(), sessionState(), runState()]) {
    const { container, unmount } = render(
      <ChangesPage
        language="en"
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(iconsOffTheirLine(container)).toEqual([]);
    unmount();
  }
});

it.each(["en", "ko"] as const)("keeps every time and count in one piece (%s)", (language) => {
  setCatalog(language, language === "en" ? enCatalog : koCatalog, {});
  const styles = sheet("extension/webview/webview.css", "extension/webview/changes/changes.css");
  for (const state of [episodeState(), sessionState(), runState()]) {
    const { container, unmount } = render(
      <ChangesPage
        language={language}
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(container.querySelector(".lm-keep")).not.toBeNull();
    expect(looseValues(container, styles)).toEqual([]);
    unmount();
  }
});

it("P2-24: Revert file… stands with Impact in a row of its own", () => {
  setCatalog("en", enCatalog, {});
  render(
    <ChangesPage
      language="en"
      state={episodeState()}
      api={makeApi([])}
      subscribe={() => () => undefined}
    />,
  );
  const groups = document.querySelectorAll(".ch-d-actions .lm-together");
  expect(Array.from(groups, (group) => Array.from(group.children, (b) => b.textContent))).toEqual([
    ["Open file", "Open diff editor"],
    ["Impact", "Revert file…"],
  ]);
});

describe("a tool that sends its events (section 3.1)", () => {
  it.each(["en", "ko"] as const)("is named by its own label in its row (%s)", (language) => {
    setCatalog(language, language === "en" ? enCatalog : koCatalog, {});
    const state = sessionState();
    const file = makeFile({ path: "src/totals.ts" });
    file.edits[0] = { ...file.edits[0]!, actor: "other", tool: "budget-bot" };
    render(
      <ChangesPage
        language={language}
        state={{ ...state, files: [file], groups: [], selected: null }}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(document.querySelector(".ch-who")!.textContent).toContain("budget-bot");
  });
});
