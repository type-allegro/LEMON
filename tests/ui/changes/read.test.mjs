// Every screen of the changes can be read and used with the keyboard alone (docs/desktop.md sections
// 15.4 and 17): in both languages, both themes and a narrow window.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { at } from "../drafts.ts";
import { measure, measureControls } from "../measure.ts";
import { LISTED, settled } from "./table.ts";
import { button, coded, dialog, openSet, windows } from "./window.mjs";

const inWindow = windows();
const NARROW = { width: 480, height: 900 };
const conflict = {
  reason: coded("Codex changed these lines at 14:31."),
  left: { label: coded("#14 left, 14:09"), lines: ["const a = 1;"], start: 3 },
  right: { label: coded("Codex, 14:31"), lines: ["const a = 2;"], start: 3, actor: "codex" },
};
const REFUSED = {
  result: {
    ...{ id: "p", digest: "d", target: LISTED, title: coded(""), ok: false, pause: null },
    ...{ refusal: coded("Refused: Codex changed the same lines later."), also: [] },
    files: [
      {
        ...{ path: "src/a.mjs", tree: "", action: "refused", why: coded("Codex, 14:31"), conflict },
        ...{ current: { sha256: "1", text: "a" }, result: { text: "b" } },
      },
    ],
    ways: [
      { target: LISTED, label: coded("Only the other lines"), effect: coded("Leaves line 3.") },
    ],
  },
};
const dialogShown = (view, control) => dialog(view.page).locator(control).first().waitFor();

/** Each screen: what opens it, and the part that is measured. */
const SCREENS = {
  "a set": { open: (view) => openSet(view, "step:budget", "src/commands/add.mjs") },
  "side by side": {
    open: async (view) => {
      await openSet(view, "step:budget");
      await view.page
        .locator(".pro-centre [role=radio], .pro-centre input[type=radio]")
        .nth(1)
        .click();
      await view.page.locator(".code-pair").first().waitFor();
    },
  },
  "a copy of a Run": {
    address: "pro:ask",
    open: (view) => openSet(view, "step:csv", undefined, { run: "run-csv", letter: "b" }),
  },
  "an earlier time": {
    open: async (view) => {
      await openSet(view, "step:budget");
      await view.pro("showAt", at(866));
      await settled(view);
    },
  },
  "the history of a file": {
    open: async (view) => {
      await view.pro("openHistory", "src/io/store.mjs");
      await settled(view);
    },
  },
  "no changes": {
    address: "pro:empty",
    open: async (view) => {
      await view.pro("chooseTab", "changes");
      await view.page.locator(".pro-centre").waitFor();
    },
  },
  "an undo": {
    within: ".ui-dialog",
    open: async (view) => {
      await view.pro("openDialog", { kind: "undo", target: LISTED });
      await dialogShown(view, ".ui-button-main:enabled");
    },
  },
  "an undo that is refused": {
    within: ".ui-dialog",
    answers: { "revert.preview": REFUSED },
    open: async (view) => {
      await view.pro("openDialog", { kind: "undo", target: LISTED });
      await dialog(view.page).getByText("Codex, 14:31").first().waitFor();
    },
  },
  "a result": {
    address: "pro:apply",
    within: ".ui-dialog",
    open: async (view) => {
      await view.pro("openDialog", { kind: "apply", run: "run-csv" });
      await dialogShown(view, ".ui-button-answer:enabled");
    },
  },
};
/**
 * What the measuring finds, without the ends of long lines side by side: both sides go aside
 * together there, which it cannot know. `endsAreReached` looks at those.
 */
async function found(page, within) {
  const ends = await page
    .locator(".code-half .ui-diff-line > span:last-child")
    .evaluateAll((all) => all.map((one) => one.textContent));
  const isEnd = ({ kind, what }) =>
    ["cut", "covered", "offscreen"].includes(kind) && ends.some((text) => text.includes(what));
  const texts = await measure(page, { within, quiet: ":disabled" });
  const controls = await measureControls(page, { within });
  // It numbers the controls of each part from 0.
  await page
    .locator("[data-numbered]")
    .evaluateAll((all) => all.forEach((one) => one.removeAttribute("data-numbered")));
  return [...texts.filter((one) => !isEnd(one)), ...controls];
}
async function endsAreReached(page) {
  const past = await page.locator(".code-view .ui-virtual").evaluate(async (box) => {
    box.scrollLeft = box.scrollWidth;
    const missed = () =>
      [...box.querySelectorAll(".code-half .ui-diff-line > span:last-child")].flatMap((one) => {
        const range = document.createRange();
        range.selectNodeContents(one);
        const missing = range.getBoundingClientRect().right - one.getBoundingClientRect().right;
        return missing > 1 ? [`${one.textContent}: ${missing}px`] : [];
      });
    // The lines follow the box, on a busy computer some pictures later.
    const until = performance.now() + 3_000;
    while (missed().length > 0 && performance.now() < until)
      await new Promise((done) => requestAnimationFrame(done));
    return missed();
  });
  assert.deepEqual(past, []);
}

/** The parts of the window that are made here. Others measure theirs. */
const PARTS = [".pro-panel-files", ".pro-centre", ".pro-panel-side"];

for (const [name, { open, within, ...options }] of Object.entries(SCREENS))
  describe(name, { concurrency: 4 }, () => {
    for (const [language, theme, size] of [
      ["en", "dark"],
      ["ko", "light"],
      ["en", "light", NARROW],
      ["ko", "dark", NARROW],
    ])
      test(`in ${language}, ${theme}${size ? ", narrow" : ""}`, () =>
        inWindow({ ...options, language, theme, ...(size && { size }) }, async (view, page) => {
          await open(view);
          for (const part of within ? [within] : PARTS) {
            if ((await page.locator(part).count()) === 0) continue;
            assert.deepEqual(await found(page, part), [], part);
          }
          if (name === "side by side") await endsAreReached(page);
        }));
  });

describe("the keyboard", { concurrency: 4 }, () => {
  test("goes into a dialog and back to the button that opened it", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      const undo = button(page, "Undo all…");
      await undo.focus();
      await page.keyboard.press("Enter");
      await dialogShown(view, ".ui-button-main:enabled");
      assert.equal(
        await dialog(page).evaluate((box) => box.contains(document.activeElement)),
        true,
      );
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      // The dialog gives the focus back in the moment after it is gone.
      await page.waitForFunction(() => document.activeElement !== document.body);
      assert.equal(await undo.evaluate((one) => one === document.activeElement), true);
    }));

  test("scrolls the lines", () =>
    inWindow({ size: { width: 1200, height: 560 } }, async (view, page) => {
      await openSet(view, "step:budget");
      const box = page.locator(".code-view .ui-virtual");
      await box.focus();
      await page.keyboard.press("End");
      await page.waitForFunction(
        () => document.querySelector(".code-view .ui-virtual").scrollTop > 100,
      );
    }));
});
