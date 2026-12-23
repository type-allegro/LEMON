// @vitest-environment jsdom
// The Impact tab after design audit 7 (docs/extension.md section 12.9): its arrows are there on the
// first open.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FromWebview, ImpactState } from "../../src/shared/messages";
import { setCatalog } from "../l10n";
import { ImpactPage } from "./ImpactPage";

const catalog = (language: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/impact.${language}.json`), "utf8"),
  ) as Record<string, string>;

const coded = (code: string, args: Record<string, unknown>, text: string) =>
  ({ code, args, text }) as ImpactState["impact"]["chain"][number]["how"];

const state: ImpactState = {
  now: Date.UTC(2026, 11, 18, 14, 20, 0),
  host: "local",
  workspace: "ws-1",
  from: [{ path: "src/budget/limits.ts", symbol: "checkLimit" }],
  impact: {
    level: "symbol",
    start: { path: "src/budget/limits.ts", symbol: "checkLimit" },
    chain: [
      {
        path: "src/budget/limits.ts",
        symbol: "checkLimit",
        how: coded("flow.impact.how.change", { symbol: "checkLimit" }, "The change: checkLimit"),
        entry: false,
      },
      {
        path: "src/commands/add.ts",
        symbol: "addExpense",
        how: coded(
          "flow.impact.how.calls",
          { caller: "addExpense", symbol: "checkLimit" },
          "addExpense() calls checkLimit",
        ),
        entry: false,
      },
      {
        path: "bin/cli.ts",
        symbol: null,
        how: coded(
          "flow.impact.how.imports",
          { path: "src/commands/add.ts" },
          "imports src/commands/add.ts",
        ),
        entry: true,
      },
    ],
    files: [
      { path: "src/commands/add.ts", distance: 1 },
      { path: "bin/cli.ts", distance: 2 },
    ],
    modules: [{ node: "m:src/commands", distance: 1 }],
    tests: [],
    decisions: [],
    episodes: [],
    entries: ["bin/cli.ts"],
    commands: [],
    inferences: [],
    run: [],
    notReached: [],
    depth: 5,
  },
};

const sent: FromWebview[] = [];
const page = (model: ImpactState, language: "en" | "ko" = "en") => {
  setCatalog(language, catalog(language), {});
  sent.length = 0;
  return (
    <ImpactPage
      language={language}
      state={model}
      api={{
        postMessage: (message) => sent.push(message),
        getState: () => undefined,
        setState: () => undefined,
      }}
      subscribe={() => () => undefined}
    />
  );
};

/** jsdom lays nothing out: each node of the graph stands 100 px under the one before it. */
function layOut(): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const index = this instanceof HTMLElement ? this.dataset.graphNode : undefined;
    return index === undefined
      ? new DOMRect(0, 0, 600, 600)
      : new DOMRect(100, 100 * (3 - Number(index)), 200, 40);
  });
}

beforeEach(() => {
  if (typeof globalThis.DOMRect === "undefined")
    vi.stubGlobal(
      "DOMRect",
      class {
        constructor(
          readonly left: number,
          readonly top: number,
          readonly width: number,
          readonly height: number,
        ) {}
        get right() {
          return this.left + this.width;
        }
        get bottom() {
          return this.top + this.height;
        }
      },
    );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("P1-1: the arrows of Impact on the first open", () => {
  const lines = () =>
    [...document.querySelectorAll(".im-edge")].map((edge) => edge.getAttribute("d"));

  it("draws a line for every relation when the page is mounted once", () => {
    layOut();
    render(page(state));
    expect(lines()).toHaveLength(2);
    for (const d of lines()) expect(d).toMatch(/^M [\d.]+ [\d.]+ V [\d.]+ H [\d.]+ V [\d.]+$/);
  });

  it("draws them again for the graph of another start", () => {
    layOut();
    const { rerender } = render(page(state));
    rerender(
      page({ ...state, impact: { ...state.impact, chain: state.impact.chain.slice(0, 2) } }),
    );
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(/^M /);
  });
});

describe("the arrows of Impact in a narrow editor (G8-FIRSTFIX-1, impact-narrow-*)", () => {
  it("ends each arrow at the boxes it joins after the layout changed from wide to narrow", () => {
    // Wide: boxes 200 px wide in a graph of 600. Narrow: 120 px in 300, the text on more lines, so
    // every box stands lower. The boxes report the change through their ResizeObserver.
    let narrow = false;
    const box = (index: number) =>
      narrow
        ? new DOMRect(90, 150 * (2 - index), 120, 90)
        : new DOMRect(200, 100 * (2 - index), 200, 40);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const index = this instanceof HTMLElement ? this.dataset.graphNode : undefined;
      return index === undefined ? new DOMRect(0, 0, narrow ? 300 : 600, 600) : box(Number(index));
    });
    const observed = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly run: () => void) {}
        observe(element: Element) {
          observed.set(element, this.run);
        }
        disconnect() {}
      },
    );
    const { container } = render(page(state));
    const ends = () =>
      [...container.querySelectorAll<SVGPathElement>(".im-edge")].map((edge) => {
        const m = /^M (\S+) (\S+) V \S+ H (\S+) V (\S+)$/.exec(edge.getAttribute("d") ?? "")!;
        return m && { from: [Number(m[1]), Number(m[2])], to: [Number(m[3]), Number(m[4])] };
      });
    const joined = () =>
      [...container.querySelectorAll<SVGPathElement>(".im-edge")].map((edge) => {
        const from = box(Number(edge.dataset.from));
        const to = box(Number(edge.dataset.to));
        return {
          from: [from.left + from.width / 2, from.bottom],
          to: [to.left + to.width / 2, to.top - 5],
        };
      });
    expect(ends()).toEqual(joined());
    const wide = ends();
    narrow = true;
    const graph = container.querySelector(".im-network")!;
    expect(observed.has(graph)).toBe(true);
    act(() => observed.get(graph)!());
    expect(ends()).toEqual(joined());
    expect(ends()).not.toEqual(wide);
  });
});

describe("B13-2: the person can read the decision they are asked to confirm", () => {
  const withDecisions = (details: boolean): ImpactState => ({
    ...state,
    impact: {
      ...state.impact,
      decisions: [5, 6, 9],
      ...(details
        ? {
            decisionDetails: [
              {
                id: 5,
                number: 4,
                key: "budget",
                value: "Limits reset on the 1st of each month, local time.",
                status: "assumption",
                actor: "claude-code",
                tool: "claude-code",
                session: 3,
                episode: 14,
              },
              {
                id: 6,
                number: 7,
                key: "import",
                value: "Import skips rows it cannot read and keeps going.",
                status: "decided",
                actor: "person",
                tool: null,
                session: null,
                episode: null,
              },
              {
                id: 9,
                number: 8,
                key: "rounding",
                value: "Amounts are whole cents.",
                status: "confirmed",
                actor: "codex",
                tool: "codex",
                session: 4,
                episode: 15,
              },
            ],
          }
        : {}),
    },
  });
  const items = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>(".im-decision")].map((li) => ({
      chip: li.querySelector(".im-chip")!.textContent,
      dashed: li.querySelector(".im-chip")!.classList.contains("im-chip-assumption"),
      body: li.querySelector(".im-decision-body > span")!.textContent,
      by: li.querySelector(".im-decision-by > span")!.textContent,
      buttons: [...li.querySelectorAll("button")].map((b) => b.textContent),
    }));

  // What the decision is about stands before its value, as the map says it: a value alone, such as
  // `3`, said nothing (G8-DESIGN-8 P2-12).
  it("shows text, provenance and author, and Confirm and Change… only on an assumption", () => {
    const { container } = render(page(withDecisions(true)));
    expect(items(container)).toEqual([
      {
        chip: "Assumption",
        dashed: true,
        body: "budget: Limits reset on the 1st of each month, local time.",
        by: "Claude Code #14",
        buttons: ["Confirm", "Change…"],
      },
      {
        chip: "Decision",
        dashed: false,
        body: "import: Import skips rows it cannot read and keeps going.",
        by: "You",
        buttons: [],
      },
      {
        chip: "Decision",
        dashed: false,
        body: "rounding: Amounts are whole cents.",
        by: "Codex #15, confirmed",
        buttons: [],
      },
    ]);
    // A screen reader hears what a button confirms.
    const confirm = container.querySelector<HTMLButtonElement>(".im-decision button")!;
    const said = container.querySelector(`[id="${confirm.getAttribute("aria-describedby")}"]`);
    expect(said?.textContent).toBe("budget: Limits reset on the 1st of each month, local time.");
    confirm.click();
    expect(sent).toEqual([
      { type: "decide", host: "local", workspace: "ws-1", action: "confirm", id: 5 },
    ]);
  });

  it("cuts a long text after three lines, with its key and all of it in the title", () => {
    const { container } = render(page(withDecisions(true)));
    const texts = [...container.querySelectorAll<HTMLElement>(".im-decision-text")];
    expect(texts.map((e) => e.title)).toEqual([
      "budget: Limits reset on the 1st of each month, local time.",
      "import: Import skips rows it cannot read and keeps going.",
      "rounding: Amounts are whole cents.",
    ]);
    const css = readFileSync(join(process.cwd(), "extension/webview/impact/impact.css"), "utf8");
    expect(/\n\.im-decision-text \{([^}]*)\}/.exec(css)?.[1]).toContain("-webkit-line-clamp: 3;");
  });

  it("says the same in Korean", () => {
    const { container } = render(page(withDecisions(true), "ko"));
    expect(items(container).map((i) => [i.chip, i.by])).toEqual([
      ["가정", "Claude Code #14"],
      ["결정", "직접"],
      ["결정", "Codex #15, 확정됨"],
    ]);
  });

  it("keeps the line of the ID with both buttons on an older host", () => {
    const { container } = render(page(withDecisions(false)));
    expect(container.querySelector(".im-decision")).toBeNull();
    const buttons = [...container.querySelectorAll(".im-list button")].map((b) => b.textContent);
    expect(container.textContent).toContain("Decision 5");
    expect(buttons).toEqual(["Confirm", "Change…", "Confirm", "Change…", "Confirm", "Change…"]);
  });
});

describe("P2-17 and K6-3: the lines that say where Impact walks from", () => {
  const at = (level: ImpactState["impact"]["level"], language: "en" | "ko") => {
    const { container } = render(page({ ...state, impact: { ...state.impact, level } }, language));
    return container.querySelector(".im-head")!.textContent!;
  };

  it.each(["symbol", "file", "module"] as const)("says `from the change` on the %s level", (l) => {
    expect(at(l, "en")).toContain("backwards from the change to the entry point");
    cleanup();
    const ko = at(l, "ko");
    expect(ko).toContain("바뀐 곳에서 진입점까지");
    expect(ko).not.toContain("심볼에서");
  });

  it("names the commands in Korean without calling the person a user", () => {
    const { container } = render(
      page(
        {
          ...state,
          impact: {
            ...state.impact,
            commands: [{ name: "expense add", entry: "bin/cli.ts", framework: "commander" }],
          },
        },
        "ko",
      ),
    );
    expect(container.textContent).toContain("이 변경에 닿는 명령:");
    expect(container.textContent).not.toContain("사용자");
  });
});
