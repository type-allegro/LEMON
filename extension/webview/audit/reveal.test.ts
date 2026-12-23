// @vitest-environment jsdom
// The reveal request of the window suites (docs/extension.md section 27.1): a scene whose subject is
// below the fold brings it into view, as a person who scrolls there does, on a page started in test
// mode for the screenshots and on no other page.
import { afterEach, expect, it, vi } from "vitest";
import { REVEAL_ANSWER, REVEAL_REQUEST, answerAudits } from ".";

let stop: () => void = () => {};
afterEach(() => {
  stop();
  delete document.body.dataset.testAudit;
  document.body.innerHTML = "";
});

/** Asks a page with a button `#start` to reveal each selector; the answers and what was revealed. */
function reveal(...selectors: unknown[]) {
  document.body.innerHTML = `<button id="start">Start</button>`;
  const revealed: unknown[] = [];
  const into = vi.fn(function (this: Element, options: unknown) {
    revealed.push([this.id, options]);
  });
  document.querySelector("#start")!.scrollIntoView = into as Element["scrollIntoView"];
  const answers: unknown[] = [];
  stop = answerAudits(
    (answer) => answers.push(answer),
    "session",
    () => ({ texts: 0, ellipsis: 0, findings: [] }),
  );
  for (const [index, selector] of selectors.entries())
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: REVEAL_REQUEST, id: `r${index}`, selector } }),
    );
  return { answers, revealed };
}

it("scrolls no further than the element needs, and says whether there was one", () => {
  document.body.dataset.testAudit = "on";
  const { answers, revealed } = reveal("#start", "#gone", "((");
  expect(revealed).toEqual([["start", { block: "nearest" }]]);
  expect(answers).toEqual([
    { type: REVEAL_ANSWER, id: "r0", found: true },
    { type: REVEAL_ANSWER, id: "r1", found: false },
    { type: REVEAL_ANSWER, id: "r2", found: false },
  ]);
});

it("does nothing on a page that is not started for a test", () => {
  expect(reveal("#start")).toEqual({ answers: [], revealed: [] });
});
