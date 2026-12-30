// The permission mode in the row of allowing (docs/canvas-timeline.md section 13): what the card of the
// request offers and sends (tests/ui/cards/modes.test.mjs), beside the other answers.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { EDITS, OTHER } from "../cards/rare.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import {
  button,
  changed,
  DANGER,
  DEP,
  isGone,
  isThere,
  PAUSE,
  root,
  ROOT,
  row,
  sent,
  withAsk,
} from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withAsk(harness, options, run);
const withModes = (id, ...modes) => changed(id, (request) => (request.modes = modes));
const ALLOW = "Allow, and do not ask for edits";
const LONG = "a-mode-with-a-name-that-is-much-longer-than-its-button";
const answers = (page) =>
  row(page, "If you allow")
    .locator(".tl-ask-buttons button")
    .evaluateAll((all) => all.map((one) => one.firstChild.textContent));

describe("the row of allowing", { concurrency: 4 }, () => {
  test("offers not to be asked for edits, sends the mode, and the workbench is there again", () =>
    open({ change: withModes(DEP, EDITS) }, async (view, page) => {
      assert.deepEqual(await answers(page), ["Allow once", "Always allow", ALLOW]);
      await button(page, ALLOW).click();
      await isGone(page);
      assert.deepEqual(await sent(view), { approval: DEP, decision: "allow", mode: EDITS });
    }));

  test("offers another mode by its name, and two in their order", () =>
    open({ change: withModes(DEP, OTHER, EDITS) }, async (view, page) => {
      assert.deepEqual((await answers(page)).slice(2), [`Allow, and switch to ${OTHER}`, ALLOW]);
      await button(page, `Allow, and switch to ${OTHER}`).click();
      assert.deepEqual(await sent(view), { approval: DEP, decision: "allow", mode: OTHER });
    }));

  test("offers nothing without a mode", () =>
    open({}, async (_view, page) =>
      assert.deepEqual(await answers(page), ["Allow once", "Always allow"]),
    ));

  test("Alt A stays for Allow once, which sends no mode", () =>
    open({ change: withModes(DEP, EDITS) }, async (view, page) => {
      assert.equal(await button(page, ALLOW).getAttribute("aria-keyshortcuts"), null);
      await page.keyboard.press("Alt+a");
      assert.deepEqual(await sent(view), { approval: DEP, decision: "allow" });
    }));

  test("Tab reaches it behind the others and before the denial", () =>
    open({ change: withModes(DEP, EDITS) }, async (_view, page) => {
      await button(page, "Always allow").focus();
      const names = [];
      for (let i = 0; i < 2; i++) {
        await page.keyboard.press("Tab");
        names.push(await page.evaluate(() => document.activeElement.firstChild.textContent));
      }
      assert.deepEqual(names, [ALLOW, "Deny"]);
    }));

  test("a second press while the first one waits does nothing", () =>
    open(
      {
        change: withModes(DEP, EDITS),
        answers: { "approval.decide": { never: true } },
      },
      async (view, page) => {
        await button(page, ALLOW).dblclick();
        await page.waitForTimeout(PAUSE);
        await button(page, ALLOW).dispatchEvent("click");
        await page.keyboard.press("Alt+a");
        assert.deepEqual(await sent(view), { approval: DEP, decision: "allow", mode: EDITS });
        assert.equal(await button(page, ALLOW).getAttribute("aria-busy"), "true");
      },
    ));

  test("a refusal stands below the answers of its row", () =>
    open(
      {
        change: withModes(DEP, EDITS),
        answers: { "approval.decide": { error: { message: "It was answered already." } } },
      },
      async (_view, page) => {
        await button(page, ALLOW).click();
        await row(page, "If you allow").getByText("It was answered already.").waitFor();
        assert.ok(await isThere(page));
      },
    ));

  test("a command that cannot be undone has it as plain as Allow once, without a key", () =>
    open({ scene: "pro-danger", change: withModes(DANGER, EDITS) }, async (view, page) => {
      assert.deepEqual(await answers(page), ["Allow once", ALLOW]);
      assert.equal(await row(page, "If you allow").locator(".kit-btn-yellow").count(), 0);
      await button(page, ALLOW).click();
      assert.deepEqual(await sent(view), { approval: DANGER, decision: "allow", mode: EDITS });
    }));
});

/** What of the answers cannot be read, or lies on something else. */
const wrongWith = (page) =>
  page.evaluate(() => {
    const boxOf = (one) => [one.textContent, one.getBoundingClientRect()];
    const all = [
      ...document.querySelectorAll(".tl-ask-buttons > *, .tl-ask-rows .tl-clip, .tl-ask-name"),
    ];
    const wrong = [...document.querySelectorAll(".tl-ask-buttons > button")]
      .filter((one) => one.scrollWidth > one.clientWidth || one.scrollHeight > one.clientHeight)
      .map((one) => `${one.textContent} is cut`);
    const boxes = all.map(boxOf);
    for (const [i, [name, a]] of boxes.entries())
      for (const [other, b] of boxes.slice(i + 1)) {
        const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (wide > 1 && high > 1) wrong.push(`${name} on ${other}`);
      }
    return wrong;
  });

describe("nothing is cut and nothing lies on another", { concurrency: 4 }, () => {
  for (const language of ["en", "ko"])
    for (const theme of ["light", "dark"])
      for (const [width, height] of [
        [1440, 900],
        [900, 900],
        [480, 640],
      ])
        test(`${width} x ${height}, ${language}, ${theme}`, () =>
          open(
            {
              ...{ language, theme, size: { width, height } },
              change: withModes(DEP, EDITS, OTHER, LONG),
            },
            async (_view, page) => {
              assert.deepEqual(await wrongWith(page), []);
              assert.deepEqual(await measure(page, { within: ROOT, quiet: ":disabled" }), []);
              assert.deepEqual(await measureControls(page, { within: ROOT }), []);
              const wide = await root(page)
                .locator(".tl-ask-view")
                .evaluate((one) => one.scrollWidth - one.clientWidth);
              assert.ok(wide <= 1);
            },
          ));
});
