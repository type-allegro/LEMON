// @vitest-environment jsdom
// The Impact tab (docs/extension.md sections 12.9 and 13.4).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Coded } from "../../src/shared/journal";
import type { FromWebview, ImpactState } from "../../src/shared/messages";
import { timeOfDay } from "../../src/shared/time";
import { setCatalog } from "../l10n";
import { iconsOffTheirLine } from "../iconRows";
import { sentence, looseValues } from "../sentence";
import { ImpactPage } from "./ImpactPage";
import { sheet } from "../session/cascadeTest";

afterEach(cleanup);

const enCatalog = JSON.parse(
  readFileSync(join(process.cwd(), "extension/webview/l10n/impact.en.json"), "utf8"),
) as Record<string, string>;
const koCatalog = JSON.parse(
  readFileSync(join(process.cwd(), "extension/webview/l10n/impact.ko.json"), "utf8"),
) as Record<string, string>;

const mapEnCatalog = JSON.parse(
  readFileSync(join(process.cwd(), "extension/webview/l10n/map.en.json"), "utf8"),
) as Record<string, string>;
const mapKoCatalog = JSON.parse(
  readFileSync(join(process.cwd(), "extension/webview/l10n/map.ko.json"), "utf8"),
) as Record<string, string>;

type ChainNode = ImpactState["impact"]["chain"][number];

const state: ImpactState = {
  now: Date.UTC(2026, 11, 18, 14, 20, 0),
  host: "local",
  workspace: "ws-1",
  from: [
    { path: "src/budget/limits.ts", symbol: "checkLimit" },
    { path: "src/commands/add.ts", symbol: "addExpense" },
  ],
  impact: {
    level: "symbol",
    start: { path: "src/budget/limits.ts", symbol: "checkLimit", kind: "function" },
    chain: [
      {
        path: "src/budget/limits.ts",
        symbol: "checkLimit",
        kind: "function",
        how: {
          code: "flow.impact.how.change",
          args: { symbol: "checkLimit" },
          text: "The change: checkLimit",
        },
        entry: false,
      },
      {
        path: "src/commands/add.ts",
        symbol: "addExpense",
        kind: "function",
        how: {
          code: "flow.impact.how.calls",
          args: { caller: "addExpense", symbol: "checkLimit" },
          text: "addExpense() calls checkLimit",
        },
        entry: false,
      },
      {
        path: "bin/cli.ts",
        symbol: null,
        how: {
          code: "flow.impact.how.imports",
          args: { path: "src/commands/add.ts" },
          text: "imports src/commands/add.ts",
        },
        entry: true,
      },
    ],
    files: [
      { path: "src/commands/add.ts", distance: 1 },
      { path: "bin/cli.ts", distance: 2 },
    ],
    modules: [{ node: "m:src/commands", distance: 1 }],
    tests: [
      {
        path: "test/budget.test.ts",
        covers: {
          code: "flow.impact.covers.calls",
          args: { count: 9, symbol: "checkLimit" },
          text: "calls checkLimit in 9 places",
        },
        result: {
          code: "flow.impact.result.passed",
          args: { time: "04:20" },
          text: "passed at 04:20, after the last change",
        },
      },
      {
        path: "test/cli.test.ts",
        covers: {
          code: "flow.impact.covers.reaches",
          args: { count: 2, path: "src/budget/limits.ts" },
          text: "reaches src/budget/limits.ts through 2 files",
        },
        result: {
          code: "flow.impact.result.notRun",
          args: {},
          text: "not run since the change",
        },
      },
    ],
    decisions: [5],
    episodes: [14],
    entries: ["bin/cli.ts"],
    commands: [
      { name: "expense add", entry: "bin/cli.ts", framework: "commander" },
      { name: "expense import", entry: "bin/cli.ts", framework: "commander" },
    ],
    inferences: [
      {
        code: "flow.impact.inference.commandRuns",
        args: { command: "expense add", symbol: "checkLimit" },
        text: "Typing expense add runs checkLimit.",
      },
    ],
    run: ["npm test -- budget cli"],
    notReached: ["src/commands/list.ts"],
    depth: 5,
  },
};

function makeApi(sent: FromWebview[]) {
  return {
    postMessage: (m: FromWebview) => sent.push(m),
    getState: () => undefined,
    setState: () => undefined,
  };
}

describe("ImpactPage", () => {
  it("renders chain, commands, tests, decisions, inferences and sends runTests, impact and openTab", () => {
    setCatalog("en", enCatalog, {});
    const sent: FromWebview[] = [];
    render(
      <ImpactPage
        language="en"
        state={state}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );

    expect(screen.getByRole("heading", { name: "Impact of checkLimit()" })).toBeTruthy();
    expect(screen.getByText("expense add")).toBeTruthy();
    expect(screen.getByText("expense import")).toBeTruthy();
    expect(screen.getByText("Typing expense add runs checkLimit.")).toBeTruthy();
    expect(screen.getByText("src/commands/list.ts")).toBeTruthy();
    expect(screen.getByText("test/budget.test.ts")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Run 2 related tests" }));
    expect(sent[0]).toEqual({
      type: "runTests",
      host: "local",
      workspace: "ws-1",
      commands: ["npm test -- budget cli"],
    });

    fireEvent.click(screen.getByRole("radio", { name: "File" }));
    expect(sent[1]).toEqual({
      type: "impact",
      host: "local",
      workspace: "ws-1",
      paths: ["src/budget/limits.ts"],
      symbols: ["checkLimit"],
      level: "file",
    });

    fireEvent.click(screen.getByRole("button", { name: "Open in Changes" }));
    expect(sent[2]).toEqual({
      type: "openTab",
      tab: "changes",
      host: "local",
      workspace: "ws-1",
      scope: { episode: 14 },
    });

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(sent[3]).toEqual({
      type: "decide",
      host: "local",
      workspace: "ws-1",
      action: "confirm",
      id: 5,
    });
  });

  it("renders Korean text and uses only theme variables in CSS", () => {
    setCatalog("ko", koCatalog, {});
    const sent: FromWebview[] = [];
    render(
      <ImpactPage
        language="ko"
        state={state}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.getByRole("heading", { name: "checkLimit()의 영향 범위" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "관련 테스트 2개 실행" })).toBeTruthy();

    const css = readFileSync(join(process.cwd(), "extension/webview/impact/impact.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/);
  });
});

describe("the level control is a radio group", () => {
  function shown(level: "symbol" | "file" | "module", sent: FromWebview[] = []) {
    setCatalog("en", enCatalog, {});
    render(
      <ImpactPage
        language="en"
        state={{ ...state, impact: { ...state.impact!, level } }}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    return within(screen.getByRole("radiogroup", { name: "Impact level" })).getAllByRole("radio");
  }

  it("has one tab stop and checks the shown level", () => {
    const radios = shown("symbol");
    expect(screen.queryByRole("tab")).toBeNull();
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    cleanup();
    expect(shown("module").map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
  });

  it.each([
    ["symbol", "ArrowRight", "file"],
    ["file", "ArrowDown", "module"],
    ["module", "ArrowRight", "symbol"],
    ["file", "ArrowLeft", "symbol"],
    ["symbol", "ArrowLeft", "module"],
    ["file", "Home", "symbol"],
    ["file", "End", "module"],
  ] as const)("from %s, %s asks for %s and moves the focus there", (from, key, to) => {
    const sent: FromWebview[] = [];
    const radios = shown(from, sent);
    const at = ["symbol", "file", "module"].indexOf(from);
    radios[at]!.focus();
    fireEvent.keyDown(radios[at]!, { key });
    expect(sent.at(-1)).toMatchObject({ type: "impact", level: to });
    expect(document.activeElement).toBe(radios[["symbol", "file", "module"].indexOf(to)]);
  });

  it("ignores other keys", () => {
    const sent: FromWebview[] = [];
    const radios = shown("file", sent);
    radios[1]!.focus();
    fireEvent.keyDown(radios[1]!, { key: "a" });
    fireEvent.keyDown(radios[1]!, { key: "ArrowRight", ctrlKey: true });
    expect(sent).toEqual([]);
  });
});

describe("G8-PAGEPOL-1 the Impact tab", () => {
  const show = (next: ImpactState, language: "en" | "ko" = "en") => {
    setCatalog(language, language === "en" ? enCatalog : koCatalog, {});
    return render(
      <ImpactPage
        language={language}
        state={next}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  };
  /** A change that only a test reaches: no entry point, no command, no decision. */
  const testOnly = (): ImpactState => ({
    ...state,
    impact: {
      ...state.impact,
      chain: [
        state.impact.chain[0]!,
        {
          path: "test/budget.test.ts",
          symbol: null,
          how: {
            code: "flow.impact.how.calls",
            args: { caller: "test", symbol: "checkLimit" },
            text: "test() calls checkLimit",
          },
          entry: false,
        },
      ],
      files: [{ path: "test/budget.test.ts", distance: 1 }],
      modules: [],
      tests: [state.impact.tests[0]!],
      decisions: [],
      episodes: [],
      entries: [],
      commands: [],
      inferences: [],
      notReached: [],
    },
  });

  it("P1-13: with no entry point it says so, names the test apart and leaves the zeros out", () => {
    show(testOnly());
    expect(document.querySelector(".im-sum")!.textContent).toBe(
      "A change here can reach 1 file. No entry point reached. 1 test calls checkLimit.",
    );
    expect(document.querySelector(".im-sum")!.textContent).not.toMatch(/\b0\b/);
    expect(screen.getByText("Read upwards: from the change to what calls it")).toBeTruthy();
    // The test file is drawn as a test, not as a file or an entry.
    const graph = screen.getByRole("region", { name: "Reached backwards through the flow" });
    const node = within(graph).getByRole("button", { name: /test.budget.test.ts/ });
    expect(node.querySelector(".codicon-beaker")).toBeTruthy();
    expect(node.querySelector(".codicon-file")).toBeNull();
    expect(node.className).not.toContain("entry");
    expect(within(node).getByText("Test")).toBeTruthy();
    expect(within(node).queryByText("Entry")).toBeNull();
  });

  it("denies nothing while an import that is not drawn may use the change", () => {
    const alone = testOnly();
    alone.impact.chain = [alone.impact.chain[0]!];
    alone.impact.files = [];
    alone.impact.tests = [];
    const text = () => document.querySelector(".im-root")!.textContent!;
    show(alone);
    expect(text()).toContain("No entry point reached.");
    expect(text()).toContain("No test files cover this change yet.");
    expect(text()).not.toContain("could not draw");
    cleanup();
    alone.impact.maybe = ["web/src/App.tsx", "web/src/main.tsx"];
    show(alone);
    expect(document.querySelector(".im-sum")!.textContent).toBe(
      "LEMON could not draw every import, so it does not know all that a change here reaches.",
    );
    expect(document.querySelector(".im-not")!.textContent).toBe(
      "May be reached, through an import LEMON could not draw:web/src/App.tsx, web/src/main.tsx",
    );
    expect(text()).toContain(
      "LEMON found no test file that covers this change, but it could not draw every import.",
    );
    expect(text()).not.toMatch(/No entry point reached|reaches nothing else|No test files cover/);
    expect(text()).not.toContain("No other files import this change");
    cleanup();
    // An entry point that is itself the change: nothing says that nothing else is reached.
    alone.impact.chain = [{ ...alone.impact.chain[0]!, entry: true }];
    show(alone);
    expect(text()).not.toContain("reaches nothing else");
    cleanup();
    // What is reached is still said, and a long list is cut.
    const some = testOnly();
    some.impact.maybe = Array.from({ length: 10 }, (_, i) => `src/f${i}.ts`);
    show(some, "ko");
    expect(document.querySelector(".im-sum")!.textContent).toBe(
      "여기를 바꾸면 파일 1개에 영향이 갈 수 있습니다. 테스트 1개가 checkLimit를 호출합니다. LEMON이 그리지 못한 import가 있어, 여기를 바꾸면 어디까지 닿는지 모두 알지는 못합니다.",
    );
    expect(document.querySelector(".im-not")!.textContent).toMatch(/src\/f7\.ts 외 2개$/);
  });

  it("P1-13: when an entry is reached the sentence lists what was reached, in one list", () => {
    show(state);
    expect(document.querySelector(".im-sum")!.textContent).toBe(
      "A change here can reach 2 commands people type, 2 files, 2 tests and 1 decision.",
    );
    expect(screen.getByText("Read upwards: from the change to the entry point")).toBeTruthy();
  });

  it("P1-13: one test says calls, several say call; Korean reads as a sentence", () => {
    show(testOnly());
    cleanup();
    const two = testOnly();
    two.impact.tests = [
      state.impact.tests[0]!,
      { ...state.impact.tests[0]!, path: "test/other.test.ts" },
    ];
    show(two);
    expect(document.querySelector(".im-sum")!.textContent).toContain("2 tests call checkLimit.");
    cleanup();
    show(testOnly(), "ko");
    const text = document.querySelector(".im-sum")!.textContent!;
    expect(text).toContain("진입점까지는 닿지 않습니다.");
    expect(text).toContain("테스트 1개가 checkLimit를 호출합니다.");
    expect(text).not.toMatch(/ 0개/);
  });
});

describe("G8-PAGEPOL-1 WHAT CHANGED IT", () => {
  const withBy = (): ImpactState => ({
    ...state,
    impact: {
      ...state.impact,
      episodes: [6],
      changedBy: [
        {
          episode: 6,
          number: 14,
          actor: "claude-code",
          tool: "claude-code",
          at: Date.UTC(2026, 11, 18, 5, 12, 0),
          step: {
            kind: "fixed",
            text: "month key in local time",
            textCode: null,
            provenance: "claim",
          },
        },
      ],
    },
  });
  const items = () =>
    [...document.querySelectorAll(".im-side section")].at(-1)!.querySelectorAll("li");

  it("says the step in plain words, without its Markdown", () => {
    setCatalog("en", enCatalog, {});
    const model = withBy();
    model.impact.changedBy![0]!.step!.text = "**month key** in `local` time, see [dates](a.md)";
    render(
      <ImpactPage
        language="en"
        state={model}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(items()[0]!.textContent).toContain("month key in local time, see dates");
    expect(items()[0]!.textContent).not.toMatch(/\*\*|`|\]\(/);
  });

  it("names the agent, the episode number and the step, not the episode's ID", () => {
    setCatalog("en", enCatalog, {});
    render(
      <ImpactPage
        language="en"
        state={withBy()}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    const li = items()[0]!;
    expect(li.textContent).toContain("Claude Code #14");
    expect(li.textContent).toContain("Fixed: month key in local time");
    expect(li.textContent).not.toMatch(/Episode #?6/);
    expect(li.querySelector(".mark.actor-claude-code")).toBeTruthy();
  });

  it("says it in Korean, opens the episode by its ID, and keeps the old line for an older host", () => {
    setCatalog("ko", koCatalog, {});
    const sent: FromWebview[] = [];
    const { unmount } = render(
      <ImpactPage
        language="ko"
        state={withBy()}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(items()[0]!.textContent).toContain("해결됨: month key in local time");
    fireEvent.click(within(items()[0]!).getByRole("button"));
    expect(sent.at(-1)).toMatchObject({ type: "openTab", tab: "changes", scope: { episode: 6 } });
    unmount();
    setCatalog("en", enCatalog, {});
    const old = withBy();
    delete old.impact.changedBy;
    render(
      <ImpactPage language="en" state={old} api={makeApi([])} subscribe={() => () => undefined} />,
    );
    // By its ID, which has no "#": that is the number of an episode (section 3.1).
    expect(items()[0]!.textContent).toContain("Episode 6");
  });
});

describe("G8-DESIGN-8 P2-12: the words of the side column", () => {
  const show = (over: Partial<ImpactState["impact"] & object>) => {
    setCatalog("en", enCatalog, {});
    render(
      <ImpactPage
        language="en"
        state={{ ...state, impact: { ...state.impact!, ...over } }}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  };

  it("without a test there is nothing to run: the sentence stands alone", () => {
    show({ tests: [], run: [] });
    expect(screen.queryByRole("button", { name: /related test/ })).toBeNull();
    expect(document.querySelector(".im-side section")!.textContent).not.toMatch(
      /Run \d|LEMON terminal/,
    );
    cleanup();
    show({});
    expect(screen.getByRole("button", { name: "Run 2 related tests" })).toBeTruthy();
    expect(document.querySelector(".im-side section")!.textContent).toContain("LEMON terminal");
  });
});

describe("the words of a step in WHAT CHANGED IT", () => {
  const RAW = "**Add** a [limits](docs/limits.md) module in `src/limits.ts`";
  const PLAIN = "Add a limits module in src/limits.ts";
  const item = (
    over: Partial<ImpactState>,
    textCode: Coded | null = null,
    more: Record<string, string> = {},
  ) => {
    setCatalog("en", { ...enCatalog, ...more }, {});
    const by = {
      episode: 6,
      number: 14,
      actor: "claude-code" as const,
      tool: "claude-code",
      at: Date.UTC(2026, 11, 18, 5, 12, 0),
      step: { kind: "fixed", text: RAW, textCode, provenance: "claim" },
    };
    const shown = {
      ...state,
      impact: { ...state.impact, episodes: [6], changedBy: [by] },
      ...over,
    };
    render(
      <ImpactPage
        language="en"
        state={shown}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    return [...document.querySelectorAll(".im-side section")].at(-1)!.querySelector("li")!
      .textContent;
  };

  it("are plain, from the extension's steps and from the host's", () => {
    const steps = { 6: { number: 2, text: RAW, kind: "fixed" as const } };
    expect(item({ changedSteps: steps })).toContain(`Step 2: ${PLAIN}`);
    cleanup();
    expect(item({})).toContain(`Fixed: ${PLAIN}`);
    cleanup();
    // LEMON's own sentence with the agent's words in it.
    const stepCatalog = JSON.parse(
      readFileSync(join(process.cwd(), "extension/webview/l10n/steps.en.json"), "utf8"),
    ) as Record<string, string>;
    const coded = { code: "steps.fact.said", args: { text: RAW }, text: `You said: ${RAW}` };
    expect(item({}, coded, stepCatalog)).toContain(`Fixed: You said: ${PLAIN}`);
  });

  it("say no kind where it tells nothing: a step of its progress (G8-DESIGN-8 P2-12)", () => {
    const by = {
      episode: 6,
      number: 14,
      actor: "codex" as const,
      tool: "codex",
      at: Date.UTC(2026, 11, 18, 5, 12, 0),
      step: { kind: "progress", text: "Raise the limit", textCode: null, provenance: "claim" },
    };
    const text = item({ impact: { ...state.impact!, episodes: [6], changedBy: [by] } });
    expect(text).toContain("Raise the limit");
    expect(text).not.toContain("Progress");
  });
});

describe("G8-PAGEPOL-3 the Impact tab", () => {
  const css = () =>
    readFileSync(join(process.cwd(), "extension/webview/impact/impact.css"), "utf8");
  const mount = () => {
    setCatalog("en", enCatalog, {});
    return render(
      <ImpactPage
        language="en"
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  };

  it("N-P2-29: one level is chosen, in the look every level and scope has (G8-DESIGN-7 P2-14)", () => {
    mount();
    const radios = screen.getAllByRole("radio");
    const chosen = radios.filter((radio) => radio.getAttribute("aria-checked") === "true");
    expect(chosen).toHaveLength(1);
    for (const radio of radios) expect(radio.querySelector(".codicon-check")).toBeNull();
    // The look is the shared rule of webview.css alone (extension/webview/segmented.test.tsx).
    expect(css()).not.toContain("im-seg");
  });

  it("N-P2-30: a command is code on a fill, with no border that would pass for a button's", () => {
    mount();
    expect(document.querySelector(".im-code")).toBeTruthy();
    const rule = /[.]im-code [{]([^}]*)[}]/.exec(css())![1]!;
    expect(rule).toContain("font-family: var(--vscode-editor-font-family");
    expect(rule).toContain("border: 0");
  });

  it("the chain and the side panel are regions to scroll: a line at their edge is not cut off", () => {
    // The audit of the frames asks for the mark (docs/design/beta/audit.mjs).
    mount();
    for (const region of [".im-graph", ".im-side"])
      expect(document.querySelector(region)?.hasAttribute("data-scroll"), region).toBe(true);
  });

  it("N-P2-16: the From picker is a plain select: its look is the shared rule of webview.css", () => {
    mount();
    expect(document.querySelector("select.im-from")).toBeTruthy();
    expect(/[.]im-from [{][^}]*(appearance|background|border)/.test(css())).toBe(false);
  });
});

describe("G8-PAGEPOL-4 the Impact tab", () => {
  const css = () =>
    readFileSync(join(process.cwd(), "extension/webview/impact/impact.css"), "utf8");
  const show = (next: ImpactState, language: "en" | "ko" = "en") => {
    setCatalog(language, language === "en" ? enCatalog : koCatalog, {});
    return render(
      <ImpactPage
        language={language}
        state={next}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  };
  /** Episode #14 changed the start; the host stored the session's step of that moment, its Next. */
  const withBy = (changedSteps?: ImpactState["changedSteps"]): ImpactState => ({
    ...state,
    ...(changedSteps ? { changedSteps } : {}),
    impact: {
      ...state.impact,
      episodes: [6],
      changedBy: [
        {
          episode: 6,
          number: 14,
          actor: "claude-code",
          tool: "claude-code",
          at: Date.UTC(2026, 11, 18, 5, 12, 0),
          step: {
            kind: "next",
            text: "Test that a limit is checked.",
            textCode: null,
            provenance: "claim",
          },
        },
      ],
    },
  });
  const changedItem = () =>
    [...document.querySelectorAll(".im-side section")].at(-1)!.querySelector("li")!;
  /** A module-level chain with no entry: src/budget is imported by src/commands. */
  const moduleLevel = (): ImpactState => ({
    ...state,
    impact: {
      ...state.impact,
      level: "module",
      start: { path: "src/budget", symbol: null },
      chain: [
        {
          path: "src/budget",
          symbol: null,
          how: { code: "flow.impact.how.change", args: { symbol: "src/budget" }, text: "x" },
          entry: false,
        },
        {
          path: "src/commands",
          symbol: null,
          how: {
            code: "flow.impact.how.importsModule",
            args: { module: "src/budget" },
            text: "imports src/budget",
          },
          entry: false,
        },
      ],
      entries: [],
      commands: [],
      tests: [],
    },
  });

  it("P2-13: WHAT CHANGED IT names the step of the edit, as Changes does, not the session's next step", () => {
    show(withBy({ 6: { number: 2, text: "add a limits module", kind: "fixed" } }));
    expect(changedItem().textContent).toContain("Step 2: add a limits module, then Fixed");
    expect(changedItem().textContent).not.toContain("Test that a limit is checked.");
    expect(changedItem().textContent).not.toContain("Next");
    cleanup();
    show(withBy({ 6: { number: 3, text: "wire the limit into add", kind: null } }));
    expect(changedItem().textContent).toContain("Step 3: wire the limit into add");
    expect(changedItem().textContent).not.toContain(", then");
  });

  it("N4-P2-22 and 23: the link sits under the step and the changed node names who and when", () => {
    const model = withBy({ 6: { number: 2, text: "add a limits module", kind: "fixed" } });
    show(model);
    expect(changedItem().classList.contains("im-changed-item")).toBe(true);
    expect(changedItem().lastElementChild?.className).toBe("im-changed-actions");
    const node = document.querySelector(".im-node.changed")!;
    const by = model.impact.changedBy![0]!;
    expect(node.textContent).toContain(`Claude Code #14 · ${timeOfDay(by.at, "en")}`);
    expect(node.textContent).not.toContain("The change:");
    expect(
      readFileSync(join(process.cwd(), "extension/webview/impact/impact.css"), "utf8"),
    ).toMatch(/\.im-list li\.im-changed-item \{[^}]*flex-direction: column;/);
  });

  it("N4-P2-25: a module scope names the changed module, though From names a file", () => {
    const model = moduleLevel();
    model.impact.start.path = "src/budget/limits.ts";
    model.impact.modules = [
      { node: "m:src/budget/", distance: 0 },
      { node: "m:src/commands/", distance: 1 },
    ];
    show(model);
    expect(screen.getByRole("heading", { name: "Impact of the src/budget module" })).toBeTruthy();
    expect(document.querySelector(".im-sum")?.textContent).toContain("1 module");
    expect(document.querySelector(".im-node.changed")?.textContent).toContain("src/budget");
  });

  it.each(["file", "symbol"] as const)(
    "N5-P2-13: test and importer of the same %s are siblings with their own edges",
    (level) => {
      const target = state.impact.chain[0]!;
      const how = {
        code: "flow.impact.how.imports",
        args: { path: target.path, to: target.path },
        text: `imports ${target.path}`,
      };
      show({
        ...state,
        impact: {
          ...state.impact,
          level,
          chain: [
            target,
            { ...state.impact.chain[1]!, how },
            { path: "test/budget.test.ts", symbol: null, how, entry: false },
          ],
          files: [{ path: "src/commands/add.ts", distance: 1 }],
          entries: [],
          commands: [],
        },
      });
      const graph = screen.getByRole("region", { name: "Reached backwards through the flow" });
      const importer = within(graph).getByRole("button", { name: /src\/commands\/add.ts/ });
      const test = within(graph).getByRole("button", { name: /test\/budget.test.ts/ });
      expect(importer.parentElement).toBe(test.parentElement);
      expect(importer.parentElement?.classList.contains("im-layer")).toBe(true);
      expect(
        [...document.querySelectorAll(".im-edge")].map((edge) => [
          edge.getAttribute("data-from"),
          edge.getAttribute("data-to"),
        ]),
      ).toEqual([
        ["1", "0"],
        ["2", "0"],
      ]);
    },
  );

  it("N3-P2-25: a passed check uses the shared local time", () => {
    const model = withBy();
    model.impact = {
      ...model.impact,
      tests: [
        {
          ...model.impact.tests[0]!,
          result: {
            code: "flow.impact.result.passed",
            args: { time: model.now },
            text: "",
          },
        },
      ],
    };
    show(model);
    expect(
      screen.getByText(
        sentence(new RegExp(`passed at ${timeOfDay(model.now, "en")}, after the last change`)),
      ),
    ).toBeTruthy();
  });

  it("a test has the mark the map gives its file: a failure stays one after a change (section 12.7)", () => {
    const model = withBy();
    const result = (code: string, args = {}) => ({
      ...model.impact.tests[0]!,
      path: `test/${code}.test.ts`,
      result: { code: `flow.impact.result.${code}`, args: { time: model.now, ...args }, text: "" },
    });
    const changed = { path: "src/money.ts" };
    const tests = [
      result("passed"),
      result("passedApart", changed),
      result("failed"),
      result("failedBefore", changed),
      result("stale", changed),
      result("notRun"),
    ];
    model.impact = { ...model.impact, tests };
    show(model);
    const items = [...document.querySelectorAll(".im-tests li")];
    const marks = items.map((item) => item.querySelector(".codicon")!.classList[1]);
    const [pass, error, history] = ["codicon-pass", "codicon-error", "codicon-history"];
    expect(marks).toEqual([pass, pass, error, error, history, history]);
    const time = timeOfDay(model.now, "en");
    const says = (at: number) => items[at]!.querySelector("p")!.textContent;
    expect(says(1)).toContain(
      `passed at ${time}; it does not use src/money.ts, which changed since`,
    );
    expect(says(3)).toContain(`failed at ${time}, before src/money.ts changed`);
  });

  it("P2-13: an episode the extension found no step for has no step line; without changedSteps the host's stays", () => {
    show(withBy({}));
    expect(changedItem().textContent).toContain("Claude Code #14");
    expect(changedItem().querySelector(".im-muted")).toBeNull();
    cleanup();
    show(withBy());
    expect(changedItem().textContent).toContain("Next: Test that a limit is checked.");
  });

  it("P2-13 Korean: the step reads in Korean order", () => {
    show(withBy({ 6: { number: 2, text: "add a limits module", kind: "fixed" } }), "ko");
    expect(changedItem().textContent).toContain("2단계: add a limits module, 이어서 해결됨");
  });

  it("N3-P2-31: a module is drawn as the map draws it, and what reaches it imports it", () => {
    show(moduleLevel());
    const nodes = [...document.querySelectorAll(".im-node-btn")];
    expect(nodes).toHaveLength(2);
    // Read upwards: the importing module on top, the changed one at the bottom.
    expect(nodes[0]!.textContent).toContain("src/commands");
    expect(nodes[0]!.querySelector(".codicon-folder")).toBeTruthy();
    expect(nodes[1]!.querySelector(".codicon-edit")).toBeTruthy();
    expect(document.querySelector(".im-node-btn .codicon-file")).toBeNull();
    expect(screen.getByText("Read upwards: from the change to what imports it")).toBeTruthy();
    expect(screen.queryByText("Read upwards: from the change to what calls it")).toBeNull();
    cleanup();
    show(moduleLevel(), "ko");
    expect(
      screen.getByText("아래에서 위로 읽기: 변경된 곳에서 그곳을 import하는 쪽까지"),
    ).toBeTruthy();
  });

  it("N3-P2-31: at file level a file keeps its file icon and the line says imports", () => {
    const file: ImpactState = {
      ...state,
      impact: {
        ...state.impact,
        level: "file",
        start: { path: "src/budget/limits.ts", symbol: null },
        chain: [
          { ...state.impact.chain[0]!, symbol: null },
          {
            path: "src/commands/add.ts",
            symbol: null,
            how: {
              code: "flow.impact.how.imports",
              args: { path: "src/budget/limits.ts" },
              text: "imports src/budget/limits.ts",
            },
            entry: false,
          },
        ],
        entries: [],
        commands: [],
        tests: [],
      },
    };
    show(file);
    expect(document.querySelectorAll(".im-node-btn .codicon-file")).toHaveLength(1);
    expect(screen.getByText("Read upwards: from the change to what imports it")).toBeTruthy();
  });

  it("N3-P1-8: Run related tests has a whole 1 px border and the High Contrast primary ring", () => {
    const button = /\n[.]im-btn [{]([^}]*)[}]/.exec(css())![1]!;
    expect(button).toMatch(
      /border: 1px solid var\(--vscode-button-border, var\(--vscode-contrastBorder, transparent\)\);/,
    );
    expect(css()).toMatch(
      /[.]im-btn:not\(:disabled\) [{]\s*box-shadow: 0 0 0 2px var\(--vscode-contrastActiveBorder, transparent\);/,
    );
    expect(css()).toMatch(/[.]im-btn:not\(:disabled\):focus-visible [{][^}]*outline-offset: 3px;/);
  });
});

describe("G8-SUBFIX-1 the Impact tab", () => {
  const show = (next: ImpactState, language: "en" | "ko" = "en") => {
    cleanup();
    setCatalog(
      language,
      language === "en" ? { ...mapEnCatalog, ...enCatalog } : { ...mapKoCatalog, ...koCatalog },
      {},
    );
    render(
      <ImpactPage
        language={language}
        state={next}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  };
  const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
  const summary = () => document.querySelector(".im-sum")!.textContent;
  const [change, caller] = state.impact.chain as [ChainNode, ChainNode];

  /** `symbol` is what changed, and `user` of the same kind uses it. */
  const chainOf = (symbol: string, user: string, kind?: ChainNode["kind"]): ImpactState => ({
    ...state,
    impact: {
      ...state.impact,
      start: { path: change.path, symbol, ...(kind ? { kind } : {}) },
      chain: [
        { ...change, symbol, kind, how: { ...change.how, args: { symbol } } },
        {
          ...caller,
          symbol: user,
          kind,
          how: {
            code: "flow.impact.how.calls",
            args: { caller: user, symbol, to: change.path },
            text: `${user} calls ${symbol}`,
          },
        },
      ],
    },
  });
  /** The name and the sentence of each node, the change last; the change has no sentence. */
  const nodes = () =>
    [...document.querySelectorAll(".im-node-btn")].map((node) => [
      node.querySelector(":scope > .mono")?.textContent ?? null,
      node.querySelector(".im-muted")?.textContent ?? null,
    ]);

  it("F35: writes () after a function only, in the title, the nodes and the sentences", () => {
    show(chainOf("checkLimit", "addExpense", "function"));
    expect(heading()).toBe("Impact of checkLimit()");
    expect(nodes()).toEqual([
      ["addExpense()", "addExpense() calls checkLimit"],
      ["checkLimit()", null],
    ]);
    show(chainOf("checkLimit", "addExpense", "function"), "ko");
    expect(heading()).toBe("checkLimit()의 영향 범위");
    expect(nodes()).toEqual([
      ["addExpense()", "addExpense()에서 checkLimit 호출"],
      ["checkLimit()", null],
    ]);
    // Any other symbol, and one of an older host that does not say what it is, is its name.
    for (const kind of ["value", "class", "interface", "type", undefined] as const) {
      show(chainOf("limit", "ok", kind));
      expect(heading(), kind).toBe("Impact of limit");
      expect(nodes(), kind).toEqual([
        ["ok", "ok calls limit"],
        ["limit", null],
      ]);
      show(chainOf("limit", "ok", kind), "ko");
      expect(heading(), kind).toBe("limit의 영향 범위");
      expect(nodes(), kind).toEqual([
        ["ok", "ok에서 limit 호출"],
        ["limit", null],
      ]);
    }
  });

  it("F37: says uses of what is not a function, in each sentence of the tab", () => {
    /** As the host sends it: `calls` in the codes only when a function is the change. */
    const used = (kind: ChainNode["kind"], called: boolean): ImpactState => {
      const of = chainOf("MAX", "add", "function");
      const test = state.impact.tests[0]!;
      return {
        ...of,
        impact: {
          ...of.impact,
          start: { path: change.path, symbol: "MAX", ...(kind ? { kind } : {}) },
          chain: of.impact.chain.map((node, index) =>
            index === 0
              ? { ...node, kind }
              : {
                  ...node,
                  how: {
                    ...node.how,
                    code: called ? "flow.impact.how.calls" : "flow.impact.how.usedIn",
                  },
                },
          ),
          tests: [
            {
              ...test,
              covers: {
                code: called ? "flow.impact.covers.calls" : "flow.impact.covers.uses",
                args: { count: 2, symbol: "MAX" },
                text: "x",
              },
            },
          ],
          entries: [],
          commands: [],
          inferences: [
            {
              code: called
                ? "flow.impact.inference.commandRuns"
                : "flow.impact.inference.commandUses",
              args: { command: "lim add", symbol: "MAX" },
              text: "x",
            },
          ],
        },
      };
    };
    const texts = () => document.querySelector(".im-root")!.textContent!;
    const upwards = () => document.querySelector(".im-up")!.textContent;
    show(used("function", true));
    expect(texts()).toContain("add() calls MAX");
    expect(texts()).toContain("calls MAX in 2 places");
    expect(summary()).toContain("1 test calls MAX.");
    expect(texts()).toContain("Typing lim add runs MAX.");
    expect(upwards()).toBe("Read upwards: from the change to what calls it");
    for (const kind of ["value", "type", "class", "interface", undefined] as const) {
      show(used(kind, false));
      expect(texts(), kind).toContain("add() uses MAX");
      expect(texts(), kind).toContain("uses MAX in 2 places");
      expect(summary(), kind).toContain("1 test uses MAX.");
      expect(texts(), kind).toContain("Typing lim add uses MAX.");
      expect(upwards(), kind).toBe("Read upwards: from the change to what uses it");
      expect(texts().replace("imports and calls", ""), kind).not.toMatch(/\bcalls?\b/);
      show(used(kind, false), "ko");
      expect(texts(), kind).toContain("add()에서 MAX 사용");
      expect(texts(), kind).toContain("2곳에서 MAX 사용");
      expect(summary(), kind).toContain("테스트 1개가 MAX를 사용합니다.");
      expect(texts(), kind).toContain("lim add를 입력하면 MAX가 사용됩니다.");
      expect(upwards(), kind).toBe("아래에서 위로 읽기: 변경된 곳에서 그곳을 사용하는 쪽까지");
      expect(texts().replace("import와 호출", ""), kind).not.toContain("호출");
    }
  });

  /** A change nothing was found to use. */
  const unused = (
    totalSources?: number,
    over: Partial<ImpactState["impact"]> = {},
  ): ImpactState => ({
    ...state,
    impact: {
      ...state.impact,
      ...(totalSources ? { totalSources } : {}),
      chain: [change],
      files: [],
      modules: [],
      tests: [],
      decisions: [],
      episodes: [],
      entries: [],
      commands: [],
      inferences: [],
      notReached: ["src/commands/list.ts"],
      ...over,
    },
  });
  /** What the tab denies: the summary, the empty graph, the label of the files not reached, the tests. */
  const denied = () => [
    summary(),
    document.querySelector(".im-graph .im-empty p")?.textContent ?? null,
    document.querySelector(".im-not .im-strong")?.textContent ?? null,
    document.querySelector(".im-side section .im-empty p")?.textContent ?? null,
  ];

  it("F36: says of what it found nothing in when the folder has more files than LEMON read", () => {
    show(unused(61_204));
    expect(denied()).toEqual([
      "No entry point reached in the source files LEMON read. This workspace has 61,204 source files; the map shows 50,000.",
      null,
      "Not reached in the source files LEMON read:",
      "No test file LEMON read covers this change yet.",
    ]);
    show(unused(61_204, { chain: [{ ...change, entry: true }] }));
    expect(summary()).toBe(
      "A change here reaches nothing else in the source files LEMON read. This workspace has 61,204 source files; the map shows 50,000.",
    );
    show(unused(61_204, { chain: [] }));
    expect(denied()[1]).toBe("No other file LEMON read imports this change within depth 5.");
    show(unused(61_204, { maybe: ["src/far.ts"] }));
    expect(denied()[3]).toBe(
      "LEMON found no test file that covers this change in the source files it read, and it could not draw every import.",
    );
    // What it did find is found in the files it read, too.
    show({ ...state, impact: { ...state.impact, totalSources: 61_204 } });
    expect(summary()).toBe(
      "A change here can reach 2 commands people type, 2 files, 2 tests and 1 decision. This workspace has 61,204 source files; the map shows 50,000.",
    );

    show(unused(61_204), "ko");
    expect(denied()).toEqual([
      "LEMON이 읽은 소스 파일 안에서는 진입점까지 닿지 않습니다. 이 작업 영역에는 소스 파일이 61,204개 있습니다. 맵에는 50,000개만 표시됩니다.",
      null,
      "LEMON이 읽은 소스 파일 안에서는 닿지 않음:",
      "LEMON이 읽은 소스 파일 중에는 이 변경을 다루는 테스트 파일이 아직 없습니다.",
    ]);
    show(unused(61_204, { chain: [{ ...change, entry: true }] }), "ko");
    expect(summary()).toBe(
      "LEMON이 읽은 소스 파일 안에서는 이곳의 변경이 다른 곳에 닿지 않습니다. 이 작업 영역에는 소스 파일이 61,204개 있습니다. 맵에는 50,000개만 표시됩니다.",
    );
    show(unused(61_204, { chain: [] }), "ko");
    expect(denied()[1]).toBe(
      "LEMON이 읽은 소스 파일 중에는 깊이 5 안에서 이 변경을 import하는 다른 파일이 없습니다.",
    );
    show(unused(61_204, { maybe: ["src/far.ts"] }), "ko");
    expect(denied()[3]).toBe(
      "LEMON이 읽은 소스 파일 중에서는 이 변경을 다루는 테스트 파일을 찾지 못했고, LEMON이 그리지 못한 import도 있습니다.",
    );
  });

  it("F36: says what it said when LEMON read every file", () => {
    show(unused());
    expect(denied()).toEqual([
      "No entry point reached.",
      null,
      "Not reached:",
      "No test files cover this change yet.",
    ]);
    show(unused(undefined, { chain: [] }));
    expect(denied()[1]).toBe("No other files import this change within depth 5.");
    show(unused(undefined, { chain: [{ ...change, entry: true }] }), "ko");
    expect(denied()).toEqual([
      "이곳의 변경은 다른 곳에 닿지 않습니다.",
      null,
      "닿지 않음:",
      "이 변경을 다루는 테스트 파일이 아직 없습니다.",
    ]);
  });
});

it("P2-1: an icon stands in the middle of the first line of its words, under the graph too", () => {
  setCatalog("en", enCatalog, {});
  const { container } = render(
    <ImpactPage language="en" state={state} api={makeApi([])} subscribe={() => () => undefined} />,
  );
  expect(iconsOffTheirLine(container)).toEqual([]);
});

it.each(["en", "ko"] as const)("keeps every time and count in one piece (%s)", (language) => {
  setCatalog(language, language === "en" ? enCatalog : koCatalog, {});
  const styles = sheet("extension/webview/webview.css", "extension/webview/impact/impact.css");
  const { container } = render(
    <ImpactPage
      language={language}
      state={state}
      api={makeApi([])}
      subscribe={() => () => undefined}
    />,
  );
  expect(container.querySelector(".lm-keep")).not.toBeNull();
  expect(looseValues(container, styles)).toEqual([]);
});

describe("a tool that sends its events (section 3.1)", () => {
  it.each(["en", "ko"] as const)("is named by its own label where it changed (%s)", (language) => {
    setCatalog(language, language === "en" ? enCatalog : koCatalog, {});
    const by = {
      episode: 6,
      number: 14,
      actor: "other",
      tool: "budget-bot",
      at: Date.UTC(2026, 11, 18, 5, 12, 0),
      step: null,
    };
    const noted = {
      id: 31,
      number: 2,
      key: "rounding",
      value: "half even",
      status: "assumption" as const,
      actor: "other",
      tool: "budget-bot",
      session: 9,
      episode: 14,
    };
    render(
      <ImpactPage
        language={language}
        state={{
          ...state,
          impact: {
            ...state.impact,
            episodes: [6],
            changedBy: [by],
            decisions: [31],
            decisionDetails: [noted],
          },
        }}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    const side = [...document.querySelectorAll(".im-side section")].map((s) => s.textContent);
    expect(side.at(-1)).toContain("budget-bot");
    expect(document.querySelector(".im-decision")!.textContent).toContain("budget-bot");
    expect(document.querySelector(".im-by-who")!.textContent).toContain("budget-bot");
  });
});
