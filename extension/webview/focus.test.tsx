// @vitest-environment jsdom
// The keyboard focus is seen on every control, in the dark, the light and the high contrast theme
// (docs/extension.md section 6.10; design audit 8 P2-2). A ring on the line of a border of the same
// weight, or on a fill, takes the place of that line and is not seen; a chosen row drawn as the
// focused one looks focused. jsdom lays nothing out, so the rules are read here.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { sheet, splitSelectors, winner } from "./session/cascadeTest";
import { windowFixture } from "./session/fixture";
import { mountSession } from "./session/testHarness";

afterEach(cleanup);

const folder = join(process.cwd(), "extension/webview");
const sheets = readdirSync(folder, { recursive: true })
  .map((path) => String(path).replaceAll("\\", "/"))
  .filter((path) => path.endsWith(".css"))
  .sort();
const rulesOf = (path: string) =>
  [
    ...readFileSync(join(folder, path), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/([^{}]+)\{([^{}]*)\}/g),
  ].map((m) => ({
    selector: m[1]!.replace(/\s+/g, " ").trim(),
    body: m[2]!.replace(/\s+/g, " ").trim(),
  }));

/** The rules of the focus as if every element had it, for `winner`. */
function focused(): CSSStyleSheet {
  const css = sheet(...sheets.map((path) => `extension/webview/${path}`));
  const kept = [...css.cssRules]
    .filter((rule) => rule instanceof CSSStyleRule && rule.selectorText.includes(":focus-visible"))
    .map((rule) => rule.cssText.replaceAll(":focus-visible", ":not(.no-focus)"));
  const style = document.createElement("style");
  style.textContent = kept.join("\n");
  document.head.append(style);
  const result = style.sheet!;
  style.remove();
  return result;
}

describe("P2-2: the ring of the focus stands beside a control's own line", () => {
  const css = focused();
  const offset = (element: Element) =>
    parseFloat(winner(css, element, "outline-offset", 1200) ?? "0");

  it.each(["live", "empty"] as const)(
    "session window, %s: outside every button and field",
    (view) => {
      const { container } = mountSession(windowFixture(view));
      // Rows, links and menu items have no line of their own; a text field in a box of its own hands
      // the focus to the box.
      const controls = [
        ...container.querySelectorAll("button, .session-popup > summary, select"),
      ].filter((at) => !at.matches(".link, .session-row, [role='menuitem'], [tabindex='-1']"));
      expect(controls.length).toBeGreaterThan(10);
      expect(
        controls
          .filter((at) => offset(at) < 1)
          .map((at) => `${at.className || at.tagName}: ${at.textContent!.trim()}`),
      ).toEqual([]);
    },
  );

  it("the chosen segment of the composer and its neighbour: over the one beside it", () => {
    const { container } = mountSession(windowFixture());
    const chosen = container.querySelector(
      '.session-segments [role="radio"][aria-checked="true"]',
    )!;
    expect(offset(chosen)).toBeGreaterThanOrEqual(1);
    for (const segment of container.querySelectorAll('.session-segments [role="radio"]'))
      expect(Number(winner(css, segment, "z-index", 1200))).toBeGreaterThan(1);
  });

  it("the chosen session: inside the row's own line", () => {
    const { container } = mountSession(windowFixture());
    const row = container.querySelector(".session-row[aria-current]")!;
    expect(offset(row)).toBeLessThanOrEqual(-3);
  });
});

describe("P2-2: what is chosen does not look focused", () => {
  it.each(sheets)("%s: a chosen row has no ring of the focus at rest", (path) => {
    const chosen = rulesOf(path).filter((rule) =>
      splitSelectors(rule.selector).some((s) =>
        /(\.sel|\[aria-(current|selected)[^\]]*\])$/.test(s),
      ),
    );
    expect(
      chosen.filter((r) => /focusBorder|focusOutline/.test(r.body)).map((r) => r.selector),
    ).toEqual([]);
  });

  it("is dotted in High Contrast, where no fill says it, in every list", () => {
    const rule = (path: string, selector: string) =>
      rulesOf(path)
        .filter((r) => r.selector === selector)
        .map((r) => r.body)
        .join(" ");
    expect(
      rule(
        "webview.css",
        "body:is(.vscode-high-contrast, .vscode-high-contrast-light) .session-row[aria-current]",
      ),
    ).toContain("border-style: dotted");
    for (const [path, row] of [
      ["changes/changes.css", ".ch-row.sel"],
      ["revert/revert.css", ".rv-item-btn.sel"],
    ] as const)
      expect(rule(path, row), row).toContain(
        "outline: 1px dotted var(--vscode-contrastActiveBorder, transparent)",
      );
    // The list of the Revert tab cuts what stands outside it: its rows have the ring inside.
    expect(rule("revert/revert.css", ".rv-item-btn:focus-visible")).toContain(
      "outline-offset: -1px",
    );
    expect(rule("revert/revert.css", ".rv-item-btn.sel:focus-visible")).toContain(
      "outline-offset: -4px",
    );
  });
});
