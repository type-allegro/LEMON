// @vitest-environment jsdom
// The audit request of the e2e screenshots (docs/extension.md section 6.14 W15): a webview answers
// `test.audit` with the audit of its own document, two frames later, and ignores everything else.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditPage } from "../../../docs/design/beta/audit.mjs";
import {
  AUDIT_ANSWER,
  AUDIT_REQUEST,
  CLICK_ANSWER,
  CLICK_REQUEST,
  answerAudits,
  type AuditAnswer,
  type AuditResult,
} from ".";

const result: AuditResult = {
  texts: 3,
  ellipsis: 1,
  findings: [{ kind: "contrast", ratio: 2.1, need: 4.5, text: "Approve", at: "div.card > button" }],
};

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

const send = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data }));
const frames = (n: number) =>
  new Promise<void>((resolve) => {
    const next = (left: number) =>
      left === 0 ? resolve() : requestAnimationFrame(() => next(left - 1));
    next(n);
  });

describe("answerAudits", () => {
  // The extension writes the marker only in test mode for the screenshots (window/page.ts).
  beforeEach(() => {
    document.body.dataset.testAudit = "on";
  });

  it("does not listen on a page without the test marker, as every shipped page", async () => {
    delete document.body.dataset.testAudit;
    const answers: AuditAnswer[] = [];
    let audited = 0;
    stop = answerAudits(
      (answer) => answers.push(answer),
      "run",
      () => {
        audited += 1;
        return result;
      },
    );
    send({ type: AUDIT_REQUEST, id: "run-apply-light-en.1" });
    await frames(3);
    expect(answers).toEqual([]);
    expect(audited).toBe(0);
  });

  it("answers a request with the audit of the page, its view and language, after two frames", async () => {
    document.documentElement.lang = "ko";
    const answers: AuditAnswer[] = [];
    let audited = 0;
    stop = answerAudits(
      (answer) => answers.push(answer),
      "changes",
      () => {
        audited += 1;
        return result;
      },
    );
    send({ type: AUDIT_REQUEST, id: "changes-run-hc-ko.1" });
    expect(audited).toBe(0);
    await frames(1);
    expect(answers).toEqual([]);
    await frames(2);
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({
      type: AUDIT_ANSWER,
      id: "changes-run-hc-ko.1",
      view: "changes",
      lang: "ko",
      busy: false,
      texts: 3,
      ellipsis: 1,
      findings: result.findings,
    });
    expect(typeof answers[0]?.width).toBe("number");
    expect(audited).toBe(1);
  });

  it("says when the page shows a loading state", async () => {
    const answers: AuditAnswer[] = [];
    stop = answerAudits(
      (answer) => answers.push(answer),
      "map",
      () => result,
    );
    const spinner = document.createElement("p");
    spinner.setAttribute("aria-busy", "true");
    document.body.append(spinner);
    send({ type: AUDIT_REQUEST, id: "busy" });
    await frames(3);
    spinner.remove();
    send({ type: AUDIT_REQUEST, id: "idle" });
    await frames(3);
    expect(answers.map((a) => [a.id, a.busy])).toEqual([
      ["busy", true],
      ["idle", false],
    ]);
  });

  it("ignores the extension's other messages and a request without a valid id", async () => {
    const answers: AuditAnswer[] = [];
    stop = answerAudits(
      (answer) => answers.push(answer),
      "session",
      () => result,
    );
    send({ type: "state", rev: 3, state: {} });
    send({ type: "init", language: "en" });
    send({ type: AUDIT_REQUEST });
    send({ type: AUDIT_REQUEST, id: 7 });
    send({ type: AUDIT_REQUEST, id: "has space" });
    send({ type: AUDIT_REQUEST, id: "x".repeat(101) });
    send(null);
    send("test.audit");
    await frames(3);
    expect(answers).toEqual([]);
  });

  it("clicks the first match of a selector and says whether there was one", async () => {
    const answers: unknown[] = [];
    stop = answerAudits(
      (answer) => answers.push(answer),
      "session",
      () => result,
    );
    const clicks: string[] = [];
    document.body.innerHTML =
      '<button id="one">One</button><button class="b">B1</button><button class="b">B2</button>';
    for (const button of document.querySelectorAll("button")) {
      button.addEventListener("click", () => clicks.push(button.textContent ?? ""));
    }
    send({ type: CLICK_REQUEST, id: "c1", selector: "button.b" });
    send({ type: CLICK_REQUEST, id: "c2", selector: "#missing" });
    send({ type: CLICK_REQUEST, id: "c3", selector: "((" });
    send({ type: CLICK_REQUEST, id: "c4" });
    send({ type: CLICK_REQUEST, selector: "#one" });
    expect(clicks).toEqual(["B1"]);
    expect(answers).toEqual([
      { type: CLICK_ANSWER, id: "c1", found: true },
      { type: CLICK_ANSWER, id: "c2", found: false },
      { type: CLICK_ANSWER, id: "c3", found: false },
      { type: CLICK_ANSWER, id: "c4", found: false },
    ]);
    document.body.innerHTML = "";
  });

  it("does not click on a page without the test marker", () => {
    delete document.body.dataset.testAudit;
    const answers: unknown[] = [];
    stop = answerAudits(
      (answer) => answers.push(answer),
      "session",
      () => result,
    );
    let clicked = 0;
    document.body.innerHTML = "<button>Go</button>";
    document.querySelector("button")?.addEventListener("click", () => (clicked += 1));
    send({ type: CLICK_REQUEST, id: "c1", selector: "button" });
    expect(clicked).toBe(0);
    expect(answers).toEqual([]);
    document.body.innerHTML = "";
  });

  it("stops answering once stopped", async () => {
    const answers: AuditAnswer[] = [];
    const off = answerAudits(
      (answer) => answers.push(answer),
      "run",
      () => result,
    );
    off();
    send({ type: AUDIT_REQUEST, id: "a" });
    await frames(3);
    expect(answers).toEqual([]);
  });
});

/**
 * A layout for jsdom, which has none: each element's box from `boxes`, else its own CSS size.
 * `above` are painted over the rest (a z-index), whatever their place in the document.
 */
function layOut(
  boxes: Map<Element, [number, number, number, number]>,
  lines = new Map<Element, [number, number, number, number]>(),
  above: Element[] = [],
): () => void {
  const rect = (left: number, top: number, width: number, height: number) => ({
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  });
  type Box = ReturnType<typeof rect>;
  const boxOf = (el: Element): Box => {
    const box = boxes.get(el);
    if (box) return rect(...box);
    const style = getComputedStyle(el);
    const parent: Box = el.parentElement ? boxOf(el.parentElement) : rect(0, 0, 0, 0);
    return rect(
      parent.left,
      parent.top,
      parseFloat(style.width) || 0,
      parseFloat(style.height) || 0,
    );
  };
  const saved = {
    box: Element.prototype.getBoundingClientRect,
    rects: Range.prototype.getClientRects,
    hit: document.elementFromPoint,
  };
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return boxOf(this) as DOMRect;
  };
  // A line of text is its element's box unless `lines` gives it (text that runs past its box).
  Range.prototype.getClientRects = function (this: Range) {
    const el = this.startContainer.parentElement;
    const line = el ? lines.get(el) : undefined;
    return (line ? [rect(...line)] : el ? [boxOf(el)] : []) as unknown as DOMRectList;
  };
  // The deepest element whose box holds the point, as the browser's hit test; an element painted
  // above the rest is hit first.
  const holds = (el: Element, x: number, y: number) => {
    const r = boxOf(el);
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  };
  document.elementFromPoint = (x: number, y: number) => {
    for (const top of above) {
      if (!holds(top, x, y)) continue;
      let hit: Element = top;
      for (const el of top.querySelectorAll("*")) if (holds(el, x, y)) hit = el;
      return hit;
    }
    let hit: Element | null = null;
    for (const el of document.body.querySelectorAll("*")) if (holds(el, x, y)) hit = el;
    return hit;
  };
  return () => {
    Element.prototype.getBoundingClientRect = saved.box;
    Range.prototype.getClientRects = saved.rects;
    document.elementFromPoint = saved.hit;
  };
}

describe("auditPage and visually hidden text", () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  /** A stage row of the Run tab with the stylesheet's own sr-only rule, and a 14 px count badge. */
  function stage(): { label: Element; hidden: Element; badge: Element } {
    const css = document.createElement("style");
    css.textContent = readFileSync("extension/webview/runs/runs.css", "utf8");
    document.head.append(css);
    document.body.innerHTML =
      '<ol><li class="rn-stage"><span class="label">Merge</span>' +
      '<span class="rn-visually-hidden">done</span>' +
      '<span class="badge" style="overflow: hidden; display: inline-block">3</span></li></ol>';
    const label = document.querySelector(".label")!;
    const hidden = document.querySelector(".rn-visually-hidden")!;
    const badge = document.querySelector(".badge")!;
    restore = layOut(
      new Map<Element, [number, number, number, number]>([
        [document.querySelector("ol")!, [0, 0, 300, 20]],
        [document.querySelector("li")!, [0, 0, 300, 20]],
        [label, [10, 2, 40, 16]],
        [badge, [60, 3, 14, 14]],
      ]),
    );
    return { label, hidden, badge };
  }

  it("does not audit a 1 px sr-only span: the row's text and the badge are audited, the stage mark is not", () => {
    const { hidden } = stage();
    expect(getComputedStyle(hidden).width).toBe("1px");
    const audit = auditPage();
    // Merge and 3 are shown; done is read aloud only.
    expect(audit.texts).toBe(2);
    expect(audit.findings.filter((f) => f.text.includes("done"))).toEqual([]);
  });

  it("audits a small visible badge, and a 1 px box that shows its overflow", () => {
    const { hidden } = stage();
    // The same 1 px box without overflow: hidden and clip shows its text: it is audited again.
    (hidden as HTMLElement).style.overflow = "visible";
    (hidden as HTMLElement).style.clip = "auto";
    const audit = auditPage();
    expect(audit.texts).toBe(3);
  });

  it("does not audit text under an element clipped by clip-path: inset(50%)", () => {
    const { badge } = stage();
    (badge as HTMLElement).style.clipPath = "inset(50%)";
    expect(auditPage().texts).toBe(1);
  });
});

describe("auditPage and text over text", () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
    document.body.innerHTML = "";
  });

  /** A map node: a 60 px title whose text is 120 px long, then an Entry badge at 70 px. */
  function node(titleStyle: string) {
    document.body.innerHTML =
      '<div class="node"><span class="title" style="' +
      titleStyle +
      '">packages/app/index.js</span><span class="chip">Entry</span></div>';
    const title = document.querySelector(".title")!;
    restore = layOut(
      new Map<Element, [number, number, number, number]>([
        [document.querySelector(".node")!, [0, 0, 200, 24]],
        [title, [4, 4, 60, 16]],
        [document.querySelector(".chip")!, [70, 4, 40, 16]],
      ]),
      new Map<Element, [number, number, number, number]>([[title, [4, 4, 120, 16]]]),
    );
  }

  it("does not count the part of an ellipsized title that its box cuts off as over the badge", () => {
    node("overflow: hidden; text-overflow: ellipsis; white-space: nowrap");
    const audit = auditPage();
    expect(audit.findings.filter((f) => f.kind === "overlap")).toEqual([]);
    expect(audit.ellipsis).toBe(1);
  });

  it("reports a title that runs over the badge when nothing cuts it off", () => {
    node("white-space: nowrap; overflow: visible");
    const overlaps = auditPage().findings.filter((f) => f.kind === "overlap");
    expect(overlaps.map((f) => f.text)).toEqual(["packages/app/index.js / Entry"]);
  });
});

describe("auditPage and text behind an opaque element", () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
    document.body.innerHTML = "";
  });

  const overlaps = () =>
    auditPage()
      .findings.filter((f) => f.kind === "overlap")
      .map((f) => f.text);

  /** Two labels: the second starts 10 px down, over the first one's lower part. */
  function labels(cover: string) {
    document.body.innerHTML =
      '<div class="stage"><span class="a">Limits reset monthly</span>' +
      `<span class="b" style="background-color: ${cover}">Read 5 files</span></div>`;
    restore = layOut(
      new Map<Element, [number, number, number, number]>([
        [document.querySelector(".stage")!, [0, 0, 300, 60]],
        [document.querySelector(".a")!, [0, 0, 100, 16]],
        [document.querySelector(".b")!, [40, 10, 100, 16]],
      ]),
    );
  }

  it("keeps two labels drawn over each other with no cover a finding", () => {
    labels("rgba(0, 0, 0, 0)");
    expect(overlaps()).toEqual(["Limits reset monthly / Read 5 files"]);
  });

  it("keeps a finding under a translucent cover (alpha below 1)", () => {
    labels("rgba(18, 19, 20, 0.6)");
    expect(overlaps()).toEqual(["Limits reset monthly / Read 5 files"]);
  });

  it("keeps a finding under an opaque label in the flow: only a sticky or fixed layer covers by design", () => {
    labels("rgb(18, 19, 20)");
    expect(overlaps()).toEqual(["Limits reset monthly / Read 5 files"]);
  });

  /**
   * The session timeline scrolled: a sticky prompt line with the timeline's opaque background is
   * painted over the rows (z-index), and a row's line is `rowTop` px down the 24 px tall line.
   */
  function sticky(rowTop: number, background = "rgb(18, 19, 20)") {
    document.body.innerHTML =
      '<div class="timeline"><details open class="episode">' +
      `<summary style="position: sticky; background-color: ${background}"><span>Your prompt at 11:02 PM</span></summary>` +
      '<div class="row"><span class="text">Read 5 files: ledger.ts, money.ts</span></div>' +
      "</details></div>";
    const summary = document.querySelector("summary")!;
    restore = layOut(
      new Map<Element, [number, number, number, number]>([
        [document.querySelector(".timeline")!, [0, 0, 300, 200]],
        [document.querySelector(".episode")!, [0, 0, 300, 200]],
        [summary, [0, 0, 300, 24]],
        [summary.querySelector("span")!, [45, 3, 160, 18]],
        [document.querySelector(".row")!, [0, rowTop, 300, 18]],
        [document.querySelector(".text")!, [0, rowTop, 300, 18]],
      ]),
      undefined,
      [summary],
    );
  }

  it("does not report a row partly behind an opaque sticky line: only its shown part is compared", () => {
    // The row's top 8 px are behind the line, its center is shown.
    sticky(16);
    expect(auditPage().texts).toBe(2);
    expect(overlaps()).toEqual([]);
  });

  it("reports the same row when the line over it is not opaque", () => {
    sticky(16, "rgba(18, 19, 20, 0.9)");
    expect(overlaps()).toEqual(["Your prompt at 11:02 PM / Read 5 files: ledger.ts, money.ts"]);
  });

  it("still skips a line wholly behind the sticky line, as one whose center is covered", () => {
    sticky(3);
    expect(auditPage().texts).toBe(1);
    expect(overlaps()).toEqual([]);
  });
});

describe("auditPage and text a box cuts off", () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
    document.body.innerHTML = "";
  });

  type Rect = [left: number, top: number, width: number, height: number];
  /** The texts the audit reports as cut off in a page of boxes, and how many end in an ellipsis. */
  function cut(html: string, boxes: Record<string, Rect>, lines: Record<string, Rect> = {}) {
    restore?.();
    document.body.innerHTML = html;
    const of = (all: Record<string, Rect>) =>
      new Map(Object.entries(all).map(([css, box]) => [document.querySelector(css)!, box]));
    restore = layOut(of(boxes), of(lines));
    const { findings, ellipsis } = auditPage();
    return { cut: findings.filter((f) => f.kind === "clipped").map((f) => f.text), ellipsis };
  }

  const DOWN = "overflow-x: hidden; overflow-y: auto";
  const HIDDEN = "overflow: hidden";
  // A line of 16 px whose lower part is under the fold of a region 100 px high.
  const FOLD: Rect = [0, 90, 80, 16];

  it("leaves a line at the fold of a region to scroll, and reports it where the mark is missing", () => {
    const page = (mark: string) => `<main ${mark} style="${DOWN}"><p>Row</p></main>`;
    const boxes = { main: [0, 0, 200, 100] as Rect, p: FOLD };
    expect(cut(page("data-scroll"), boxes)).toEqual({ cut: [], ellipsis: 0 });
    expect(cut(page(""), boxes).cut).toEqual(["Row"]);
  });

  it("reports a text a region cuts off sideways when it scrolls only downwards", () => {
    const page = (style: string) => `<main data-scroll style="${style}"><p>Long name</p></main>`;
    const boxes = { main: [0, 0, 200, 100] as Rect, p: [150, 10, 90, 16] as Rect };
    expect(cut(page(DOWN), boxes).cut).toEqual(["Long name"]);
    expect(cut(page("overflow: auto"), boxes).cut).toEqual([]);
    // And the other way round: a line of code may run on to the right, not under the lower edge.
    const sideways = "overflow-x: auto; overflow-y: hidden";
    expect(cut(page(sideways), boxes).cut).toEqual([]);
    expect(cut(page(sideways), { ...boxes, p: FOLD }).cut).toEqual(["Long name"]);
  });

  it("leaves what a canvas scrolls away by a bar of its own, along that axis alone", () => {
    const page = (bars: string, mark = 'data-scroll="both"') =>
      `<main ${mark} style="${HIDDEN}"><p>retry.ts</p>${bars}</main>`;
    const across = '<div data-axis="x"></div>';
    const down = '<div data-axis="y"></div>';
    const main: Rect = [0, 0, 200, 100];
    // A box the canvas was moved past at its left edge, and one under its lower edge.
    const left = { main, p: [-30, 10, 90, 16] as Rect };
    const under = { main, p: FOLD };
    expect(cut(page(across), left).cut).toEqual([]);
    expect(cut(page(down), under).cut).toEqual([]);
    // Without the bar nobody can get there, and the mark alone does not say so.
    for (const [bars, boxes] of [
      ["", left],
      [down, left],
      [across, under],
    ] as const)
      expect(cut(page(bars), boxes).cut).toEqual(["retry.ts"]);
    expect(cut(page(across, ""), left).cut).toEqual(["retry.ts"]);
    // A bar deeper in belongs to another box.
    expect(cut(page(`<div>${across}</div>`), left).cut).toEqual(["retry.ts"]);
  });

  it("reports a text that a box inside a region cuts off", () => {
    expect(
      cut(
        `<main data-scroll style="overflow: auto"><div style="${HIDDEN}"><p>src/retry.ts</p></div></main>`,
        { main: [0, 0, 200, 100], div: [0, 10, 60, 16], p: [0, 10, 90, 16] },
      ).cut,
    ).toEqual(["src/retry.ts"]);
  });

  it("reports a text that a box around a region cuts off, not one the region has scrolled away", () => {
    const page = `<div style="${HIDDEN}"><main data-scroll style="${DOWN}"><p>Row</p></main></div>`;
    // The region is 100 px high in a box of 60: its rows under 60 px cannot be scrolled to.
    const boxes = { div: [0, 0, 200, 60] as Rect, main: [0, 0, 200, 100] as Rect };
    expect(cut(page, { ...boxes, p: [0, 50, 80, 16] }).cut).toEqual(["Row"]);
    expect(cut(page, { ...boxes, p: [0, 20, 80, 16] }).cut).toEqual([]);
    // A region that fits its box: what is under its fold is not cut off by the box as well.
    expect(cut(page, { div: [0, 0, 200, 100], main: [0, 0, 200, 100], p: FOLD }).cut).toEqual([]);
  });

  it("does not take a menu over the page, or a box placed elsewhere, for one its ancestors cut", () => {
    const page = (position: string) =>
      `<div style="${HIDDEN}"><main data-scroll style="${DOWN}; position: ${position}"><p>Item</p></main></div>`;
    const boxes = {
      div: [0, 0, 200, 60] as Rect,
      main: [0, 0, 200, 100] as Rect,
      p: [0, 50, 80, 16] as Rect,
    };
    expect(cut(page("static"), boxes).cut).toEqual(["Item"]);
    expect(cut(page("fixed"), boxes).cut).toEqual([]);
    expect(cut(page("absolute"), boxes).cut).toEqual([]);
  });

  it("leaves a text that ends in an ellipsis or a clamp, in a region or not", () => {
    const clamp = `display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; ${HIDDEN}`;
    for (const mark of ["data-scroll", ""]) {
      const page = (style: string) =>
        `<main ${mark} style="overflow: auto"><p style="${style}">A long text</p></main>`;
      const boxes = { main: [0, 0, 200, 100] as Rect, p: [0, 10, 60, 32] as Rect };
      expect(
        cut(page(`text-overflow: ellipsis; ${HIDDEN}`), boxes, { p: [0, 10, 90, 16] }),
        mark,
      ).toEqual({ cut: [], ellipsis: 1 });
      expect(cut(page(clamp), boxes, { p: [0, 10, 60, 48] }), mark).toEqual({
        cut: [],
        ellipsis: 1,
      });
      // A clamp says what it leaves out below; a word it cuts off sideways has no ellipsis.
      expect(cut(page(clamp), boxes, { p: [0, 10, 90, 16] }).cut, mark).toEqual(["A long text"]);
    }
  });

  // `.session-live-meta` cut the time of the header (`6m 1.`): its text has `text-overflow: ellipsis`
  // and room for all of it, and the line around it hid the rest without a sign.
  it("reports a text that a box around it cuts, whatever its own style says about an ellipsis", () => {
    const own = `display: block; text-overflow: ellipsis; ${HIDDEN}`;
    const page = (line: string) =>
      `<p style="${HIDDEN}; ${line}"><span style="${own}">240h 59m</span></p>`;
    const whole: Record<string, Rect> = { p: [0, 0, 60, 16], span: [20, 0, 70, 16] };
    expect(cut(page(""), whole).cut).toEqual(["240h 59m"]);
    // An ellipsis of the line does not reach into a box of its own inside it.
    expect(cut(page("text-overflow: ellipsis"), whole).cut).toEqual(["240h 59m"]);
    // Shrunk to the line, the text ends in its own ellipsis.
    const shrunk: Record<string, Rect> = { p: [0, 0, 60, 16], span: [20, 0, 40, 16] };
    expect(cut(page(""), shrunk, { span: [20, 0, 70, 16] })).toEqual({ cut: [], ellipsis: 1 });
    // The ellipsis itself is outside the line.
    const outside: Record<string, Rect> = { p: [0, 0, 60, 16], span: [20, 0, 50, 16] };
    expect(cut(page(""), outside, { span: [20, 0, 70, 16] }).cut).toEqual(["240h 59m"]);
  });

  it("knows which box draws the ellipsis: the one whose own lines run over", () => {
    const boxes = { p: [0, 0, 60, 16] as Rect, span: [0, 0, 90, 16] as Rect };
    const page = (outer: string, inner: string) =>
      `<p style="text-overflow: ellipsis; ${HIDDEN}; ${outer}"><span style="${inner}">A long name</span></p>`;
    expect(cut(page("", ""), boxes)).toEqual({ cut: [], ellipsis: 1 });
    expect(cut(page("", "display: inline-block"), boxes)).toEqual({ cut: [], ellipsis: 1 });
    for (const [outer, inner] of [
      ["", "display: block"],
      ["display: flex", "display: block"],
    ] as const)
      expect(cut(page(outer, inner), boxes).cut, `${outer} ${inner}`).toEqual(["A long name"]);
    // A text right in a flex row is a box of its own, too.
    const row = `<p style="display: flex; text-overflow: ellipsis; ${HIDDEN}">A long name</p>`;
    expect(cut(row, { p: boxes.p }, { p: boxes.span }).cut).toEqual(["A long name"]);
  });

  it("looks at every box around a text, not only at the first that hides its overflow", () => {
    const page = `<main style="${HIDDEN}"><div style="${HIDDEN}"><p>src/retry.ts</p></div></main>`;
    const boxes = { main: [0, 0, 60, 100] as Rect, div: [0, 0, 120, 100] as Rect };
    expect(cut(page, { ...boxes, p: [0, 10, 90, 16] }).cut).toEqual(["src/retry.ts"]);
    expect(cut(page, { ...boxes, p: [0, 10, 50, 16] }).cut).toEqual([]);
  });

  it("leaves a row half scrolled away at the fold of a region inside a region, and at the outer fold", () => {
    const page = (outer: string) =>
      `<main ${outer} style="${DOWN}"><pre data-scroll style="${DOWN}"><code>Row</code></pre></main>`;
    const inner = { main: [0, 0, 200, 100] as Rect, pre: [0, 10, 200, 40] as Rect };
    const outer = { main: [0, 0, 200, 100] as Rect, pre: [0, 60, 200, 80] as Rect };
    expect(cut(page("data-scroll"), { ...inner, code: [0, 42, 80, 16] }).cut).toEqual([]);
    expect(cut(page("data-scroll"), { ...outer, code: FOLD }).cut).toEqual([]);
    // The outer box needs a mark of its own.
    expect(cut(page(""), { ...outer, code: FOLD }).cut).toEqual(["Row"]);
  });
});

describe("auditPage and a closed select", () => {
  let restore: (() => void) | null = null;
  beforeEach(() => {
    restore = layOut(new Map(), new Map());
  });
  afterEach(() => {
    restore?.();
    restore = null;
    document.body.innerHTML = "";
  });

  it("reports a choice that is cut, unless it ends in an ellipsis", () => {
    const found = (style: string) => {
      document.body.innerHTML = `<select style="border: 1px solid; ${style}"><option>~/customers/northwind/expense-cli</option></select>`;
      Object.defineProperties(document.querySelector("select")!, {
        clientWidth: { value: 126 },
        scrollWidth: { value: 240 },
      });
      return auditPage().findings.map((f) => f.kind);
    };
    expect(found("")).toEqual(["overflow"]);
    expect(found("text-overflow: ellipsis")).toEqual([]);
  });
});

describe("auditPage and a region that scrolls sideways", () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
    document.body.innerHTML = "";
  });

  type Rect = [left: number, top: number, width: number, height: number];
  /** The findings of a region 200 px wide whose content is `wide` px wide. */
  function sideways(html: string, wide: number, boxes: Record<string, Rect>) {
    document.body.innerHTML = html;
    const main = document.querySelector("main")!;
    Object.defineProperties(main, {
      clientWidth: { value: 200 },
      scrollWidth: { value: wide },
    });
    restore = layOut(
      new Map(Object.entries(boxes).map(([css, box]) => [document.querySelector(css)!, box])),
      new Map(),
    );
    return auditPage().findings;
  }
  // A step whose command is one unbroken name, in a row that is as wide as that name.
  const page = (mark: string, style: string) =>
    `<main ${mark} style="${style}"><p>Row</p><div class="facts"><code>${"x".repeat(80)}</code></div></main>`;
  const boxes: Record<string, Rect> = {
    main: [0, 0, 200, 100],
    p: [0, 0, 80, 16],
    ".facts": [0, 20, 520, 16],
    code: [0, 20, 520, 16],
  };

  it("reports a list that scrolls sideways, with the widest child that makes it", () => {
    for (const [mark, style] of [
      ["data-scroll", "overflow: auto"],
      // The other axis scrolls too, unless it says otherwise.
      ["data-scroll", "overflow-x: auto; overflow-y: auto"],
      ["", "overflow: auto"],
    ] as const)
      expect(
        sideways(page(mark, style), 520, boxes).filter((f) => f.kind === "sideways"),
        `${mark} ${style}`,
      ).toEqual([
        { kind: "sideways", text: "x".repeat(60), at: "main", by: "main > div.facts > code" },
      ]);
  });

  it("leaves a list that fits, and a box of code lines, which says it scrolls both ways", () => {
    const fits = { ...boxes, ".facts": [0, 20, 200, 16] as Rect, code: [0, 20, 190, 16] as Rect };
    expect(sideways(page("data-scroll", "overflow: auto"), 200, fits)).toEqual([]);
    restore?.();
    expect(sideways(page('data-scroll="both"', "overflow: auto"), 520, boxes)).toEqual([]);
  });

  it("does not report each text of such a list as cut off as well", () => {
    expect(sideways(page("data-scroll", "overflow: auto"), 520, boxes).map((f) => f.kind)).toEqual([
      "sideways",
    ]);
  });
});
