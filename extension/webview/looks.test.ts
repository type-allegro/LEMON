// One look for one control across the webviews (docs/extension.md section 6.5; G8-DESIGN-7 P2-13,
// P2-14 and P2-18): the segmented control of the map, Impact and Changes, the search field of the
// map in the session window, and the agent's badge.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(join(process.cwd(), "extension/webview", path), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
/** Every rule of a sheet as its selector and its declarations. */
const rules = (css: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.replace(/\s+/g, " ").trim(),
    body: m[2]!.replace(/\s+/g, " ").trim(),
  }));

const shared = rules(read("webview.css"));
const pages = ["map/map.css", "impact/impact.css", "changes/changes.css"];
const SEGMENTS = ".lm-seg-btn, .im-seg-btn, .ch-seg-btn";

describe("P2-14: the levels of the map and Impact and the scopes of Changes are one control", () => {
  it("has its rules in webview.css, for all three at once, and none on a page of its own", () => {
    expect(shared.some((r) => r.selector === ":is(.lm-seg, .im-seg, .ch-seg)")).toBe(true);
    expect(shared.some((r) => r.selector === `:is(${SEGMENTS})`)).toBe(true);
    for (const page of pages) expect(read(page), page).not.toMatch(/-seg\b/);
  });

  it("shows the chosen segment in the theme's look of a chosen option, not as a primary button", () => {
    const chosen = shared.find((r) => r.selector === `:is(${SEGMENTS})[aria-checked="true"]`)!;
    expect(chosen.body).toContain("background: var(--vscode-inputOption-activeBackground");
    expect(chosen.body).toContain("color: var(--vscode-inputOption-activeForeground");
    // High Contrast has no fill: the border alone says it, so it is never transparent.
    expect(chosen.body).toContain("--vscode-inputOption-activeBorder");
    expect(chosen.body).toContain("var(--vscode-focusBorder)");
    expect(chosen.body).not.toContain("--vscode-button-");
  });

  it("carries no check on any of the three", () => {
    for (const page of ["map/Toolbar.tsx", "impact/ImpactPage.tsx", "changes/ChangesPage.tsx"]) {
      const source = read(page);
      const at = source.search(/className="(lm|im|ch)-seg"/);
      expect(at, page).toBeGreaterThan(0);
      expect(source.slice(at, source.indexOf("</div>", at)), page).not.toContain("codicon-check");
    }
  });
});

describe("P2-13: the map's search field has one border in the session window", () => {
  it("is left out of the window's rule for its own fields", () => {
    const bordered = shared.filter(
      (r) => r.selector.startsWith(".session-window :is(input") && r.body.includes("border:"),
    );
    expect(bordered).toHaveLength(1);
    expect(bordered[0]!.selector).toContain("input:where(:not(.lm-find-input))");
  });

  it("does not outrank the rules the pages have for their own fields", () => {
    // `.session-filter-search input { border: 0 }`, the composer's, the approval's and the Run
    // form's have one class and one element: the window's rule, before them, has no more.
    const rule = shared.find(
      (r) => r.selector.startsWith(".session-window :is(input") && r.body.includes("border:"),
    )!;
    const weighed = rule.selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "");
    expect(weighed).toBe(".session-window :is(input, textarea)");
  });
});

describe("P2-18: the agent's badge is outlined on every page", () => {
  const badge = [
    ["webview.css", ".session-window .mark"],
    ["impact/impact.css", ".im-root .mark"],
    ["revert/revert.css", ".rv-root .mark"],
    ["runs/runs.css", ".rn-tool-icon.mark"],
    ["map/map.css", ".lm-mark"],
  ] as const;
  it.each(badge)("%s: %s", (sheet, selector) => {
    const rule = rules(read(sheet)).find((r) => r.selector === selector);
    expect(rule, selector).toBeDefined();
    expect(rule!.body).toMatch(
      /background: color-mix\(in srgb, var\(--(lm-)?actor\) 26%, var\(--vscode-editor-background\)\)/,
    );
    expect(rule!.body).toContain("color: var(--vscode-foreground)");
    expect(rule!.body).toMatch(/border(-color)?: (1px solid )?var\(--(lm-)?actor\)/);
  });
});

describe("Changes: a low window never cuts the lines of a diff", () => {
  it("keeps the box as tall as its lines, so the column around it scrolls", () => {
    // Hidden overflow lets a child of a flex column shrink to nothing: at 600 px a diff of 60 lines
    // hid 40 of them, with no scroll bar.
    const css = readFileSync(join(process.cwd(), "extension/webview/changes/changes.css"), "utf8");
    expect(/\n\.ch-diff-box \{([^}]*)\}/.exec(css)![1]).toContain("flex: none;");
  });
});

describe("no card, row or notice has a thick colored edge on one side", () => {
  // Its color stands in its icon and its thin border; 2 px beside a changed line of code is a gutter.
  const sheets = readdirSync(join(process.cwd(), "extension/webview"), { recursive: true })
    .map((path) => String(path).replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".css"));
  const THICK =
    /border-(left|right|top|inline-start|inline-end)(-width)?: ([3-9]|\d\d+)px|inset -?[3-9]px 0/;

  it.each(sheets)("%s", (path) => {
    const drawn = rules(read(path)).filter((r) => THICK.test(r.body));
    // The legend draws the agent's path as the line it is on the map.
    expect(drawn.map((r) => r.selector).filter((s) => s !== ".lm-lg-line")).toEqual([]);
  });

  it("sees one", () => {
    expect(THICK.test("border: 1px solid red; border-left-width: 3px;")).toBe(true);
    expect(THICK.test("border-inline-start: 2px solid red;")).toBe(false);
  });
});

describe("G8-DESIGN-8 P1-A: every page has the checkbox of VS Code", () => {
  const sheets = readdirSync(join(process.cwd(), "extension/webview"), {
    recursive: true,
    encoding: "utf8",
  })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".css"));
  const BOX = 'body input[type="checkbox"]:where(:not(.lm-toggle *))';

  it("has its box and its mark in webview.css, in the colors the theme gives a checkbox", () => {
    const box = shared.find((r) => r.selector === BOX)!;
    expect(box.body).toContain("appearance: none");
    for (const color of ["border", "background", "foreground"])
      expect(box.body).toContain(`var(--vscode-checkbox-${color}`);
    expect(shared.find((r) => r.selector === `${BOX}:checked::before`)!.body).toContain("codicon");
    expect(shared.some((r) => r.selector === `${BOX}:focus-visible`)).toBe(true);
  });

  it("is colored by no page of its own: `accent-color` leaves the mark to the browser", () => {
    const own = sheets.flatMap((sheet) =>
      rules(read(sheet))
        .filter((r) => r.body.includes("accent-color") && !/progress/.test(r.selector))
        .map((r) => `${sheet}: ${r.selector}`),
    );
    expect(own).toEqual([]);
  });
});

describe("G8-DESIGN-8 P1-B: a drop-down is as wide as the words of its choice", () => {
  it("asks for more than the rounded width of its words", () => {
    const select = shared.find((r) => r.selector === "select")!;
    expect(select.body).toMatch(/width: calc-size\(auto, size \+ 4px\)/);
    expect(select.body).toContain("max-width: 100%");
  });
});
