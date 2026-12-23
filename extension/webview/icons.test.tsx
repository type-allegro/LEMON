// @vitest-environment jsdom
// An icon stands in the middle of the first line of its words, in every row of every page
// (docs/extension.md section 6.10; design audit 8 P2-1). One rule of webview.css gives a codicon a
// baseline its middle fits, so a row only says `align-items: baseline`; no sheet moves an icon by
// hand. jsdom lays nothing out: the sheets are read, and the rows are the rendered ones.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { RunState } from "../src/shared/messages";
import { pageApi, useCatalog } from "./hostNoticeTest";
import { iconsOffTheirLine, sheets } from "./iconRows";
import {
  appliedState,
  conflictState,
  runningState,
  staleState,
  verifiedState,
} from "./runs/fixtures";
import { RunPage } from "./runs/RunPage";
import { splitSelectors } from "./session/cascadeTest";
import { windowFixture } from "./session/fixture";
import { mountSession } from "./session/testHarness";

afterEach(cleanup);

const folder = join(process.cwd(), "extension/webview");
const rulesOf = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.replace(/\s+/g, " ").trim(),
    body: m[2]!.replace(/\s+/g, " ").trim(),
  }));
const read = (path: string) => rulesOf(readFileSync(join(folder, path), "utf8"));

const ICON = '.codicon[class*="codicon-"]';

/** The last compound of a selector: what the rule styles. */
const subject = (selector: string) => selector.split(/\s*[>+~]\s*|\s+(?![^(]*\))/).at(-1)!;
/** A codicon or an agent's mark, by the names the pages give them; not a button or a box of one. */
const isIcon = (selector: string) => {
  const name = subject(selector);
  if (/::(before|after)$/.test(name)) return false;
  return /\.codicon|\.(lm-step|lm-step-mark|ap|rk|host-notice)-?icon\b|\.lm-step-mark\b|\.(lm-|ch-)?mark\b/.test(
    name,
  );
};
/** Moves a box up or down against the words beside it. */
const MOVES =
  /(?:^|; )(?:top|bottom|vertical-align|align-self|margin-top|margin-block(?:-start)?|padding-top|padding-block(?:-start)?|translate): (?!0(?:px)?;|auto;)/;

describe("P2-1: an icon stands in the middle of the first line of its words", () => {
  it("has one rule, for the codicons of every page", () => {
    const shared = read("webview.css");
    const box = shared.find((r) => r.selector === ICON);
    expect(box?.body).toContain("display: inline-flex;");
    expect(box?.body).toContain("align-items: center;");
    // The line of the text runs through the middle of the box: the box's baseline is the lower end
    // of a strut that starts at its top, half the icon and the half height of a letter long.
    const strut = shared.find((r) => r.selector === `${ICON}::after`);
    expect(strut?.body).toContain('content: "";');
    expect(strut?.body).toContain("align-self: baseline;");
    expect(strut?.body).toMatch(
      /height: calc\(0\.5em \+ var\(--beside, var\(--vscode-font-size, 13px\)\) \* 0\.3\d\)/,
    );
  });

  it.each(sheets)("%s moves no icon by hand", (path) => {
    const moved = read(path).filter(
      (r) => splitSelectors(r.selector).some(isIcon) && MOVES.test(r.body),
    );
    expect(moved.map((r) => `${r.selector} { ${r.body} }`)).toEqual([]);
  });

  it("sees an icon that is moved", () => {
    expect(isIcon(".session-events > li > .codicon")).toBe(true);
    expect(isIcon(".ap-icon")).toBe(true);
    expect(isIcon(".session-live-identity > .mark")).toBe(true);
    expect(isIcon(".lm-icon-btn")).toBe(false);
    expect(isIcon(".rm-state .codicon-pass + span")).toBe(false);
    expect(MOVES.test("position: relative; top: 2px;")).toBe(true);
    expect(MOVES.test("color: red; margin-top: 2px;")).toBe(true);
    expect(MOVES.test("margin-top: 0; color: red;")).toBe(false);
    expect(MOVES.test("vertical-align: text-bottom;")).toBe(true);
  });
});

describe("P2-1: the rows with an icon and words that can wrap", () => {
  it.each(["live", "first", "empty"] as const)("session window: %s", (view) => {
    expect(iconsOffTheirLine(mountSession(windowFixture(view)).container)).toEqual([]);
  });

  const runs: [string, () => RunState][] = [
    ["running", runningState],
    ["conflict", conflictState],
    ["verified", verifiedState],
    ["base moved", staleState],
    ["applied", appliedState],
  ];
  it.each(runs)("Run tab: %s", (_, state) => {
    useCatalog();
    const { container } = render(
      <RunPage state={state()} api={pageApi()} language="en" subscribe={() => () => undefined} />,
    );
    expect(iconsOffTheirLine(container)).toEqual([]);
  });
});
