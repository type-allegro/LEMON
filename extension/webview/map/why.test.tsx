// @vitest-environment jsdom
// The WHY section of the map's side panel (docs/extension.md section 12.8) says a step and a prompt
// in plain words, as the session window does: their Markdown stood there as it was written.
import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setCatalog } from "../l10n";
import { MapTabPage } from "./MapTabPage";
import { budgetNodeResult, makeApi, makeBus, makeTabState } from "./testFixtures";

afterEach(cleanup);

/** The page has every catalog; the fixture's own holds the map's texts, not those of the steps. */
const texts = () =>
  Object.assign(
    {},
    ...["map", "impact", "steps"].map((name) =>
      JSON.parse(readFileSync(`extension/webview/l10n/${name}.en.json`, "utf8")),
    ),
  ) as Record<string, string>;

describe("WHY says a step in plain words", () => {
  it.each([
    [
      "the agent's words",
      { text: "**Fix** the `checkLimit` in [limits.ts](src/budget/limits.ts)", textCode: null },
    ],
    [
      "the words in a sentence of LEMON",
      {
        text: "You said: “**Fix** the `checkLimit` in [limits.ts](src/budget/limits.ts)”",
        textCode: {
          code: "steps.fact.said",
          args: { text: "**Fix** the `checkLimit` in [limits.ts](src/budget/limits.ts)" },
          text: "",
        },
      },
    ],
  ])("%s", (_, words) => {
    const result = budgetNodeResult();
    result.why.steps = [{ ...result.why.steps[0]!, ...words }];
    result.why.episodes[0]!.title = "warn me when `add` goes over its **monthly** limit";
    setCatalog("en", texts(), {});
    render(
      <MapTabPage
        language="en"
        state={makeTabState({ selected: result.node.id, node: result })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const said = document.querySelector(".lm-panel")!.textContent!;
    expect(said).toContain("Fix the checkLimit in limits.ts");
    expect(said).toContain("warn me when add goes over its monthly limit");
    expect(said).not.toMatch(/\*\*|`|\]\(/);
  });
});

describe("WHY says a message that opened its episode once, as the timeline does", () => {
  const message = "Raise the retry limit to 9";
  /** The panel's sentences for a message of which the host also has the fact `You said: …`. */
  function said(instruction: number | null, other = false) {
    const result = budgetNodeResult();
    const step = result.why.steps[0]!;
    const fact = {
      ...step,
      id: 901,
      events: [90],
      text: `You said: ${message}`,
      textCode: { code: "steps.fact.said", args: { text: message }, text: "" },
    };
    result.why.steps = [fact, { ...step, id: 902, text: "Wait longer between tries" }];
    result.why.episodes = [
      { ...result.why.episodes[0]!, instruction, via: "steer", title: other ? "Tidy" : message },
    ];
    setCatalog("en", texts(), {});
    render(
      <MapTabPage
        language="en"
        state={makeTabState({ selected: result.node.id, node: result })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const why = [...document.querySelectorAll(".lm-panel .lm-p-sec")].find((section) =>
      section.querySelector(".codicon-question"),
    )!;
    return [...why.querySelectorAll("p.lm-small")].map((row) => row.textContent);
  }

  it("leaves out the fact of the instruction, and keeps the step under it", () => {
    expect(said(90)).toEqual(["Wait longer between tries", `Your prompt: “${message}”`]);
  });

  it("keeps the fact of a message sent while the episode ran: nothing else says it", () => {
    expect(said(12, true)).toEqual([
      `You said: ${message}`,
      "Wait longer between tries",
      "Your prompt: “Tidy”",
    ]);
  });
});
