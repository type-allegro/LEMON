// @vitest-environment jsdom
// One look for the same thing on every page (docs/extension.md section 6.10; design audit 8): the
// headings of the sections of a column, the sentence of an empty section, the color of what passed,
// the buttons of the host notice, and the danger color of Stop. jsdom lays nothing out, so the
// style sheets are read here.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionWindowState } from "../src/shared/messages";
import { HostNotice } from "./HostNotice";
import { sheet, winner } from "./session/cascadeTest";
import { windowFixture } from "./session/fixture";
import { mountSession } from "./session/testHarness";

afterEach(cleanup);

const folder = join(process.cwd(), "extension/webview");
// The order of the bundle: webview.css is linked before the sheets the components import.
const sheets = readdirSync(folder, { recursive: true })
  .map((path) => String(path).replaceAll("\\", "/"))
  .filter((path) => path.endsWith(".css"))
  .sort((a, b) => Number(b === "webview.css") - Number(a === "webview.css") || a.localeCompare(b));
const css = sheet(...sheets.map((path) => `extension/webview/${path}`));

/** What the rules say of `element`, else of the nearest element around it that has a rule. */
function inherited(element: Element, property: string): string | null {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const value = winner(css, at, property, 1600);
    if (value !== null && value !== "inherit") return value;
  }
  return null;
}
const look = (element: Element, ...properties: string[]) =>
  properties.map((property) => winner(css, element, property, 1600)).join(" | ");

describe("P2-3: the headings of a column", () => {
  it("one size, weight and color in the rail, the strip and every other page", () => {
    const { container } = mountSession(windowFixture());
    const strip = container.querySelector(".session-now dt")!;
    const { container: idle } = mountSession(windowFixture("empty"));
    const rail = [...container.parentElement!.querySelectorAll(".session-context :is(h2, h3)")];
    expect(idle.querySelector(".ap-rules-title")).toBeTruthy();
    // TOKENS AND COST has its scope inside, which is tested below.
    expect(rail.map((h) => h.textContent)).toEqual([
      "WHERE IN THE CODE",
      "PLAN",
      "RISK",
      "TOKENS AND COST · this session",
      "CHANGES",
      "WHERE IN THE CODE",
      "Approval rules",
      "RISK SIGNALS",
    ]);
    const others = document.createElement("div");
    others.innerHTML = ["im-sec-h", "rv-sec-h", "lm-sec-h", "rn-box-title"]
      .map((name) => `<h2 class="${name}"></h2>`)
      .join("");
    container.append(others);
    const props = ["font-size", "font-weight", "letter-spacing", "text-transform"];
    const one = look(strip, ...props);
    expect(one).toMatch(/\| 700 \|/);
    for (const heading of [...rail, ...others.children]) {
      expect(`${heading.textContent}: ${look(heading, ...props)}`).toBe(
        `${heading.textContent}: ${one}`,
      );
      expect(inherited(heading, "color")).toBe("var(--vscode-foreground)");
    }
  });

  it("what stands beside a heading is no heading: muted and light", () => {
    const { container } = mountSession(windowFixture());
    const beside = [".lm-plan-count", ".rk-count", ".lm-usage-scope"].map((selector) =>
      container.querySelector(selector),
    );
    expect(beside.map((at) => at?.textContent)).toEqual([
      expect.stringMatching(/^\d of \d done$/),
      expect.stringMatching(/^\d signals?$/),
      "this session",
    ]);
    expect(new Set(beside.map((at) => winner(css, at!, "font-size", 1600))).size).toBe(1);
    for (const at of beside)
      expect(winner(css, at!, "color", 1600)).toMatch(/muted\)$|descriptionForeground/);
    expect(look(beside[2]!, "font-weight", "text-transform")).toBe("400 | none");
  });
});

describe("P2-4: an empty section of the rail", () => {
  it("says so in one size and color", () => {
    const { container } = mountSession(windowFixture("first"));
    const rules = container.querySelector(".ap-rules .ap-none")!;
    const signals = [...container.querySelectorAll(".session-context p.session-meta")];
    expect(signals.length).toBeGreaterThan(0);
    const others = document.createElement("div");
    others.innerHTML = '<p class="lm-plan-empty"></p><p class="lm-usage-note"></p>';
    container.querySelector(".session-context")!.append(others);
    const size = winner(css, signals[0]!, "font-size", 1600);
    expect(size).toBeTruthy();
    for (const at of [rules, ...others.children]) {
      expect(`${at.className}: ${winner(css, at, "font-size", 1600)}`).toBe(
        `${at.className}: ${size}`,
      );
      expect(winner(css, at, "color", 1600)).toMatch(/muted\)$|descriptionForeground/);
    }
  });
});

describe("P2-15: what passed has one green", () => {
  // testing.iconPassed is a mint of 1.89:1 on a light editor: it stands in for the green of an
  // added file only where a theme has none.
  it.each(sheets)("%s: never the mint of the test icons first", (path) => {
    const text = readFileSync(join(folder, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, before] of text.matchAll(/([\s\S]{0,80})var\(\s*--vscode-testing-iconPassed/g))
      expect(before).toMatch(/--vscode-gitDecoration-addedResourceForeground,\s*$/);
  });

  it("the lists of the side bar take the same one", () => {
    const src = join(process.cwd(), "extension/src");
    const icons = readdirSync(src, { recursive: true })
      .map(String)
      .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
      .flatMap(
        (path) =>
          readFileSync(join(src, path), "utf8").match(/ThemeIcon\(\s*"check",[^)]*\)/g) ?? [],
      );
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) expect(icon).toContain('"gitDecoration.addedResourceForeground"');
  });

  it("the icon of FIXED and its word", () => {
    const { container } = mountSession(windowFixture());
    const row = container.querySelector('.lm-step[data-kind="fixed"]')!;
    const green = winner(css, row.querySelector(".lm-step-kind")!, "color", 1600);
    expect(green).toContain("gitDecoration-addedResourceForeground");
    expect(winner(css, row.querySelector(".lm-step-icon")!, "color", 1600)).toBe(green);
  });
});

describe("P2-21: Stop has the danger color while a turn runs, and only then", () => {
  const stopOf = (
    change: (session: NonNullable<SessionWindowState["selected"]>["session"]) => void,
  ) => {
    const state = structuredClone(windowFixture());
    const selected = state.selected!;
    selected.approvals = [];
    change(selected.session);
    const { container } = mountSession(state);
    return [
      ...container.querySelectorAll<HTMLElement>(".session-live-controls :is(summary, button)"),
    ].find((at) => at.querySelector(".codicon-debug-stop"))!;
  };
  const danger = "var(--session-error)";

  it("a turn runs in a session LEMON drives", () => {
    const stop = stopOf((session) => {
      session.state = "running";
      session.control = "driven";
    });
    expect(stop.tagName).toBe("SUMMARY");
    expect(winner(css, stop, "color", 1600)).toBe(danger);
  });

  it("a turn runs in the person's own terminal", () => {
    const stop = stopOf((session) => {
      session.state = "running";
      session.control = "observed";
      session.hooked = true;
      session.process = null;
    });
    expect(stop.tagName).toBe("BUTTON");
    expect(winner(css, stop, "color", 1600)).toBe(danger);
  });

  it("the turn is over: a button as the others", () => {
    const stop = stopOf((session) => {
      session.state = "idle";
      session.control = "driven";
      if (session.process) session.process.state = "idle";
    });
    expect(stop.tagName).toBe("SUMMARY");
    expect(stop.textContent).not.toContain("Alt+X");
    expect(winner(css, stop, "color", 1600)).not.toBe(danger);
    expect(winner(css, stop, "border-color", 1600)).not.toBe("currentColor");
  });
});

describe("P2-28: the two buttons of the host notice", () => {
  const NOW = windowFixture().now;
  const reach = { state: "unreachable", since: NOW, lastReached: NOW, failure: null } as const;
  const props = ["padding", "line-height", "border-radius"];
  it("have one box in the session window and in every tab", () => {
    const { container: tab } = render(
      <HostNotice reach={reach} now={NOW} post={() => undefined} />,
    );
    const { container: window } = render(
      <div className="session-window">
        <HostNotice reach={reach} now={NOW} post={() => undefined} />
      </div>,
    );
    const [here, there] = [tab, window].map((at) =>
      [...at.querySelectorAll(".host-notice-actions button")].map((b) => look(b, ...props)),
    );
    expect(here).toHaveLength(2);
    expect(there).toEqual(here);
    expect(new Set(here).size).toBe(1);
  });
});

describe("P2-25, P2-32: small measures", () => {
  it("the chip of a computer adds no space to the one of the line's dots", () => {
    const chip = document.createElement("span");
    chip.className = "rm-host-chip";
    expect(winner(css, chip, "margin", 1600)).toBe("0px");
  });

  it("the × of an agent in the New Run form is as high as the fields of its row", () => {
    const form = document.createElement("div");
    form.className = "session-run-form";
    form.innerHTML =
      '<div class="rn-form"><div class="rn-form-agent"><label><input></label><button class="rn-btn secondary"></button></div></div>';
    const height = winner(css, form.querySelector("input")!, "height", 1200);
    expect(height).toBeTruthy();
    expect(winner(css, form.querySelector("button")!, "height", 1200)).toBe(height);
    // One field a row (520 px and less): it stands in the row of the label.
    expect(winner(css, form.querySelector("button")!, "height", 500)).toBeNull();
  });
});
