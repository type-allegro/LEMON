// @vitest-environment jsdom
// F43: the Symbol level of the Impact tab starts at what the change touched (docs/extension.md
// section 12.9, Start): the button, `From`, the title and the sentences.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowImpact, ImpactSymbol } from "../../src/shared/flow";
import type { FromWebview, ImpactState } from "../../src/shared/messages";
import { setCatalog } from "../l10n";
import { ImpactPage } from "./ImpactPage";

afterEach(cleanup);

const LEDGER = "src/ledger.js";
const total: ImpactSymbol = { path: LEDGER, symbol: "total", kind: "function" };
const count: ImpactSymbol = { path: LEDGER, symbol: "count", kind: "function" };
const rate: ImpactSymbol = { path: LEDGER, symbol: "RATE", kind: "value" };
const report: ImpactSymbol = { path: "src/report.js", symbol: "report", kind: "function" };

const change = (path: string, symbol: ImpactSymbol | null): FlowImpact["chain"][number] => ({
  path,
  symbol: symbol?.symbol ?? null,
  ...(symbol?.kind ? { kind: symbol.kind } : {}),
  how: { code: "flow.impact.how.change", args: { symbol: symbol?.symbol ?? path }, text: "x" },
  entry: false,
});

const uses = (path: string, to: string, entry = false): FlowImpact["chain"][number] => ({
  path,
  symbol: null,
  how: { code: "flow.impact.how.uses", args: { symbol: "total", path: to, to }, text: "x" },
  entry,
});

/** What the host answers for `starts`; without any it is the picture of the file. */
function impactOf(starts: ImpactSymbol[], over: Partial<FlowImpact> = {}): FlowImpact {
  const [first, ...others] = starts;
  return {
    level: first ? "symbol" : "file",
    start: first ? { ...first } : { path: LEDGER, symbol: null },
    ...(others.length > 0 ? { alsoStarts: others } : {}),
    chain: [
      ...(first ? starts.map((s) => change(s.path, s)) : [change(LEDGER, null)]),
      uses("src/cli.js", LEDGER, true),
    ],
    files: [{ path: "src/cli.js", distance: 1 }],
    modules: [{ node: "m:src/", distance: 0 }],
    tests: [],
    decisions: [],
    episodes: [],
    entries: ["src/cli.js"],
    commands: [],
    inferences: [],
    run: [],
    notReached: [],
    depth: 5,
    changedSymbols: starts,
    ...over,
  };
}

const stateOf = (impact: FlowImpact, over: Partial<ImpactState> = {}): ImpactState => ({
  now: Date.UTC(2026, 11, 23),
  host: "local",
  workspace: "ws-1",
  from: [{ path: LEDGER, symbol: null }],
  asked: { paths: [LEDGER] },
  impact,
  ...over,
});

function show(state: ImpactState, language: "en" | "ko" = "en"): FromWebview[] {
  cleanup();
  const catalog = (name: string) =>
    JSON.parse(
      readFileSync(join(process.cwd(), `extension/webview/l10n/${name}.${language}.json`), "utf8"),
    ) as Record<string, string>;
  setCatalog(language, { ...catalog("map"), ...catalog("impact") }, {});
  const sent: FromWebview[] = [];
  render(
    <ImpactPage
      language={language}
      state={state}
      api={{
        postMessage: (m) => sent.push(m),
        getState: () => undefined,
        setState: () => undefined,
      }}
      subscribe={() => () => undefined}
    />,
  );
  return sent;
}

const symbolButton = () => screen.getAllByRole<HTMLButtonElement>("radio")[0]!;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const summary = () => document.querySelector(".im-sum")!.textContent;
const from = () => screen.getByRole<HTMLSelectElement>("combobox");
const options = () => [...from().options].map((o) => o.textContent);
const pick = (label: string) => {
  const option = [...from().options].find((o) => o.textContent === label);
  fireEvent.change(from(), { target: { value: option!.value } });
};
const asks = (over: object) => ({
  type: "impact",
  host: "local",
  workspace: "ws-1",
  paths: [LEDGER],
  ...over,
});

describe("F43: the Symbol button", () => {
  it("asks for what changed, with no name, when the tab shows the file", () => {
    const sent = show(stateOf(impactOf([], { changedSymbols: [total, count] })));
    expect(symbolButton().disabled).toBe(false);
    expect(symbolButton().title).toBe("");
    fireEvent.click(symbolButton());
    expect(sent).toEqual([asks({ level: "symbol" })]);
  });

  it("goes back to the symbol that was picked before the tab showed the file", () => {
    const sent = show(
      stateOf(impactOf([], { changedSymbols: [] }), {
        asked: { paths: [LEDGER], symbols: ["count"] },
      }),
    );
    fireEvent.click(symbolButton());
    expect(sent).toEqual([asks({ symbols: ["count"], level: "symbol" })]);
  });

  it("asks for all files the tab is about", () => {
    const paths = [LEDGER, "src/report.js"];
    const sent = show(
      stateOf(impactOf([], { changedSymbols: [total, report] }), { asked: { paths } }),
    );
    fireEvent.click(symbolButton());
    fireEvent.click(screen.getByRole("radio", { name: "Module" }));
    expect(sent).toEqual([asks({ paths, level: "symbol" }), asks({ paths, level: "module" })]);
  });

  it("is off without a symbol to start at, and its title says why", () => {
    const off = (over: Partial<FlowImpact>, language: "en" | "ko" = "en", paths = [LEDGER]) => {
      const sent = show(stateOf(impactOf([], over), { asked: { paths } }), language);
      expect(symbolButton().disabled).toBe(true);
      fireEvent.click(symbolButton());
      expect(sent).toEqual([]);
      return symbolButton().title;
    };
    expect(off({})).toBe("No recorded change touched a definition of this file.");
    expect(off({}, "ko")).toMatch(/[가-힣]/);
    expect(off({}, "en", [LEDGER, "src/report.js"])).toBe(
      "No recorded change touched a definition of these files.",
    );
    // The walk starts from the newest change alone: an older one can have touched a definition.
    const by = { episode: 6, number: 14, actor: "claude-code", tool: "claude-code", at: 1 };
    const changedBy = [by] as FlowImpact["changedBy"];
    expect(off({ changedBy })).toBe(
      "The change this starts from touched no definition of this file.",
    );
    expect(off({ changedBy }, "ko")).toBe("기준이 된 변경은 이 파일의 정의를 바꾸지 않았습니다.");
    expect(off({ changedBy }, "en", [LEDGER, "src/report.js"])).toBe(
      "The change this starts from touched no definition of these files.",
    );
    expect(off({ noDefinitions: true, changedBy })).toBe(
      "LEMON reads no definitions in this file.",
    );
    expect(off({ noDefinitions: true })).toBe("LEMON reads no definitions in this file.");
    expect(off({ noDefinitions: true }, "ko")).toMatch(/[가-힣]/);
    // A host from before the field: nobody knows, and the tab does not say that nothing changed.
    const older = off({ changedSymbols: undefined });
    expect(older).toBe("The LEMON host of this folder is older and does not say what changed.");
    // The arrow keys pass it.
    const file = screen.getByRole("radio", { name: "File" });
    file.focus();
    fireEvent.keyDown(file, { key: "ArrowLeft" });
    expect(document.activeElement?.textContent).toBe("Module");
  });
});

describe("F43: From", () => {
  it("lists the changed symbols below their file, and all of them together", () => {
    const state = stateOf(impactOf([total, count]), {
      from: [
        { path: LEDGER, symbol: null },
        { path: LEDGER, symbol: "total" },
        { path: LEDGER, symbol: "count" },
        { path: "src/cli.js", symbol: null },
      ],
    });
    const sent = show(state);
    expect(options()).toEqual([
      "From: src/ledger.js",
      "From: src/ledger.js · 2 changed symbols",
      "From: src/ledger.js · total",
      "From: src/ledger.js · count",
      "From: src/cli.js",
    ]);
    expect(from().selectedOptions[0]!.textContent).toBe("From: src/ledger.js · 2 changed symbols");
    pick("From: src/ledger.js · count");
    pick("From: src/ledger.js");
    expect(sent).toEqual([asks({ symbols: ["count"], level: "symbol" }), asks({ level: "file" })]);

    const one = show({ ...state, impact: impactOf([count], { changedSymbols: [total, count] }) });
    expect(from().selectedOptions[0]!.textContent).toBe("From: src/ledger.js · count");
    pick("From: src/ledger.js · 2 changed symbols");
    expect(one).toEqual([asks({ level: "symbol" })]);

    show(state, "ko");
    expect(options()[1]).toBe("기준: src/ledger.js · 바뀐 심볼 2개");
  });

  it("has no entry for all when one changed", () => {
    show(
      stateOf(impactOf([total]), {
        from: [
          { path: LEDGER, symbol: null },
          { path: LEDGER, symbol: "total" },
        ],
      }),
    );
    expect(options()).toEqual(["From: src/ledger.js", "From: src/ledger.js · total"]);
    expect(from().selectedOptions[0]!.textContent).toBe("From: src/ledger.js · total");
  });

  it("names the files of the entry for all when they are several", () => {
    const paths = [LEDGER, "src/report.js"];
    const state = stateOf(impactOf([total, report]), { asked: { paths } });
    const sent = show({
      ...state,
      from: [
        { path: LEDGER, symbol: null },
        { path: LEDGER, symbol: "total" },
        { path: "src/report.js", symbol: null },
        { path: "src/report.js", symbol: "report" },
      ],
    });
    expect(options()[0]).toBe("From: Several files · 2 changed symbols");
    pick("From: src/report.js · report");
    expect(sent).toEqual([
      asks({ paths: ["src/report.js"], symbols: ["report"], level: "symbol" }),
    ]);
  });
});

describe("F43: what the impact is of", () => {
  const tests = (code: string, args: Record<string, string | number>): FlowImpact["tests"] => [
    {
      path: "test/ledger.test.js",
      covers: { code, args, text: "x" },
      result: { code: "flow.impact.result.notRun", args: {}, text: "x" },
    },
  ];
  /** Without an entry point, so that the summary says what the tests do. */
  const apart = (starts: ImpactSymbol[], covers: FlowImpact["tests"]) =>
    impactOf(starts, {
      chain: [...starts.map((s) => change(s.path, s)), uses("src/store.js", LEDGER)],
      files: [{ path: "src/store.js", distance: 1 }],
      entries: [],
      tests: covers,
    });

  it("is one symbol by its name", () => {
    show(stateOf(apart([total], tests("flow.impact.covers.calls", { count: 1, symbol: "total" }))));
    expect(heading()).toBe("Impact of total()");
    expect(summary()).toBe(
      "A change here can reach 1 file. No entry point reached. 1 test calls total.",
    );
  });

  it("is several symbols by their number and their file", () => {
    const covers = tests("flow.impact.covers.changed", { count: 3, symbols: 2 });
    const state = stateOf(apart([total, count, rate], covers));
    show(state);
    expect(heading()).toBe("Impact of 3 changed symbols of src/ledger.js");
    expect(summary()).toBe(
      "A change here can reach 1 file. No entry point reached. 1 test reaches 3 changed symbols of src/ledger.js.",
    );
    expect(document.querySelector(".im-tests")!.textContent).toContain(
      "uses 2 changed symbols in 3 places",
    );
    // Not all of them are functions, so the sentence under the graph does not say `calls`.
    expect(document.querySelector(".im-up")!.textContent).toBe(
      "Read upwards: from the change to what uses it",
    );
    show(state, "ko");
    expect(heading()).toBe("src/ledger.js에서 바뀐 심볼 3개의 영향 범위");
    expect(summary()).toContain("테스트 1개가 src/ledger.js에서 바뀐 심볼 3개에 닿습니다.");
    // Every changed node stands at the bottom, each by its name.
    const layer = [...document.querySelectorAll(".im-layer")].at(-1)!;
    expect(
      [...layer.querySelectorAll(":scope .im-node-btn > .mono")].map((n) => n.textContent),
    ).toEqual(["total()", "count()", "RATE"]);

    show(stateOf(apart([total, count], covers)));
    expect(document.querySelector(".im-up")!.textContent).toBe(
      "Read upwards: from the change to what calls it",
    );
  });

  it("counts all that changed when the list is cut", () => {
    show(stateOf(apart([total, count], []), {}));
    show(
      stateOf(
        impactOf([total, count], {
          alsoStarts: Array.from({ length: 119 }, () => count),
          changedTotal: 120,
        }),
      ),
    );
    expect(heading()).toBe("Impact of 120 changed symbols of src/ledger.js");
    expect(options()).toContain("From: src/ledger.js · 120 changed symbols");
  });

  it("is several files by their number", () => {
    show(stateOf(apart([total, report], []), { asked: { paths: [LEDGER, "src/report.js"] } }));
    expect(heading()).toBe("Impact of 2 changed symbols of several files");
    show(stateOf(apart([total, report], [])), "ko");
    expect(heading()).toBe("여러 파일에서 바뀐 심볼 2개의 영향 범위");
  });

  it("does not say that nothing is reached when its own file uses it", () => {
    const own: FlowImpact["chain"][number] = {
      path: LEDGER,
      symbol: "total",
      kind: "function",
      how: {
        code: "flow.impact.how.calls",
        args: { caller: "total", symbol: "cents", path: LEDGER, to: LEDGER },
        text: "x",
      },
      entry: true,
    };
    const cents: ImpactSymbol = { path: LEDGER, symbol: "cents", kind: "function" };
    const state = stateOf(
      impactOf([cents], {
        chain: [{ ...change(LEDGER, cents), entry: true }, own],
        files: [],
      }),
    );
    show(state);
    expect(summary()).toBe("A change here can reach 1 other place in its own file.");
    show(state, "ko");
    expect(summary()).toBe("여기를 바꾸면 같은 파일의 다른 곳 1곳에 영향이 갈 수 있습니다.");
  });
});

it("draws a test file that is an entry point as a test (12.9)", () => {
  const path = "test/ledger.test.js";
  const state = stateOf(
    impactOf([total], {
      chain: [change(LEDGER, total), uses(path, LEDGER, true)],
      files: [],
      entries: [path],
      tests: [
        {
          path,
          covers: {
            code: "flow.impact.covers.calls",
            args: { count: 1, symbol: "total" },
            text: "x",
          },
          result: { code: "flow.impact.result.notRun", args: {}, text: "x" },
        },
      ],
    }),
  );
  show(state);
  const graph = screen.getByRole("region", { name: "Reached backwards through the flow" });
  const node = within(graph).getByRole("button", { name: /ledger.test.js/ });
  expect(within(node).getByText("Test")).toBeTruthy();
  expect(within(node).queryByText("Entry")).toBeNull();
  expect(node.className).not.toContain("entry");
  expect(node.querySelector(".codicon-beaker")).toBeTruthy();
  // Nothing a person starts is reached, and the sentence says what the test does.
  expect(summary()).toBe("No entry point reached. 1 test calls total.");
});
