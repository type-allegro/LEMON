// @vitest-environment jsdom
// The measure request of the window suites (docs/extension.md section 27.1): how an element is laid
// out, for a rule that holds at every width. jsdom lays nothing out, so the boxes are given here.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MEASURE_ANSWER,
  MEASURE_REQUEST,
  answerAudits,
  type AuditResult,
  type MeasureAnswer,
} from ".";

const result: AuditResult = { texts: 0, ellipsis: 0, findings: [] };
let stop: () => void = () => {};
let answers: MeasureAnswer[] = [];

/** The left and right edges of the elements, by ID. */
const EDGES: Record<string, [number, number]> = {
  page: [0, 200],
  line: [20, 180],
  whole: [20, 90],
  time: [150, 210],
  gone: [0, 0],
};

const start = () => {
  stop = answerAudits(
    (answer) => answers.push(answer as unknown as MeasureAnswer),
    "session",
    () => result,
  );
};
const ask = (selectors: unknown) =>
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: MEASURE_REQUEST, id: "m1", selectors } }),
  );

beforeEach(() => {
  answers = [];
  document.body.dataset.testAudit = "on";
  document.body.innerHTML = `<main id="page"><p id="line" style="overflow-x: hidden"><span id="whole">Local</span><span id="time">6m 12s</span><span id="gone">x</span></p></main>`;
  vi.stubGlobal("requestAnimationFrame", (done: () => void) => {
    done();
    return 1;
  });
  vi.stubGlobal("innerWidth", 200);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const [left, right] = EDGES[this.id] ?? [0, 200];
    return { left, right, width: right - left } as DOMRect;
  });
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("says how much of an element a box around it cuts off, and what is not laid out", () => {
  start();
  ask(["#whole", "#time", "#gone", "#nothing", "((", 7]);
  expect(answers).toEqual([
    {
      type: MEASURE_ANSWER,
      id: "m1",
      width: 200,
      parts: [
        { text: "Local", width: 70, cut: 0, over: 0, below: 0 },
        // The line ends at 180, whatever the page still has room for.
        { text: "6m 12s", width: 60, cut: 30, over: 0, below: 0 },
        null,
        null,
        null,
        null,
      ],
    },
  ]);
  ask("not a list");
  expect(answers[1]).toMatchObject({ width: 200, parts: [] });
});

it("says how much of a list that scrolls lies below what it shows", () => {
  const line = document.querySelector("#line")!;
  vi.spyOn(line, "scrollHeight", "get").mockReturnValue(900);
  vi.spyOn(line, "clientHeight", "get").mockReturnValue(300);
  start();
  line.scrollTop = 150;
  ask(["#line"]);
  line.scrollTop = 600;
  ask(["#line"]);
  expect(answers.map(({ parts }) => parts[0]?.below)).toEqual([450, 0]);
});

it("answers nothing on a page that is not started for a test", () => {
  delete document.body.dataset.testAudit;
  start();
  ask(["#time"]);
  expect(answers).toEqual([]);
});
