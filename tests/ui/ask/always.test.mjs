// What `Always allow` asks in the view of a request (docs/inside.md section 6): where the rule counts,
// then what it covers.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { LONG_WORDS, offerLong } from "../sample.ts";
import { button, changed, DEP, isThere, root, sent, STILL, withAsk } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withAsk(harness, options, run);
const scope = (page) =>
  root(page).getByRole("group", { name: "Where the rule counts", exact: true });
const pressed = (page) =>
  scope(page)
    .getByRole("button")
    .evaluateAll((all) => all.map((one) => `${one.innerText}: ${one.ariaPressed}`));
const HERE = ["In this project: true", "In all projects: false"];
const EVERYWHERE = ["In this project: false", "In all projects: true"];
const hasFocus = (locator) => locator.evaluate((one) => one === document.activeElement);
/** The rules the host offers for the request, as they are. */
const offers = async (view) => {
  const requests = await view.page.evaluate(() => window.harness.sample.state.requests);
  return requests.find(({ id }) => id === DEP).offers.map(({ rule }) => rule);
};
const longOffer = changed(DEP, offerLong);

const WHOLE = LONG_WORDS.join(" ");
/** Waits for a tip, and expects this text and no more. */
const hasTip = async (page, text) => {
  await page.locator(".ui-tooltip").waitFor();
  assert.equal(await page.locator(".ui-tooltip").textContent(), text);
};

describe("the menu", { concurrency: 4 }, () => {
  test("it asks where, then what, and opens with this project", () =>
    open({}, async (_view, page) => {
      await button(page, "Always allow").click();
      assert.deepEqual(await pressed(page), HERE);
      assert.ok(await root(page).getByRole("radio").first().isChecked());
      const top = async (locator) => (await locator.boundingBox()).y;
      assert.ok((await top(scope(page))) < (await top(root(page).getByRole("radiogroup"))));
    }));

  for (const [name, everywhere] of [
    ["In this project", false],
    ["In all projects", true],
  ])
    test(`${name}: nothing is sent before Always allow, and then the rule with its scope`, () =>
      open({ change: longOffer }, async (view, page) => {
        const [, second] = await offers(view);
        assert.ok(second && !("everywhere" in second), "two rules are offered");
        await button(page, "Always allow").click();
        await button(page, "In all projects").click();
        await button(page, name).click();
        await root(page).locator(".cd-rule").nth(1).click();
        assert.deepEqual(await pressed(page), everywhere ? EVERYWHERE : HERE);
        assert.ok(await root(page).getByRole("radio").nth(1).isChecked());
        assert.equal((await view.calls("approval.decide")).length, 0);
        await button(page, "Always allow").click();
        assert.deepEqual(await sent(view), {
          ...{ approval: DEP, decision: "allowAlways" },
          rule: everywhere ? { ...second, everywhere: true } : second,
        });
      }));

  test("the keys choose both, Escape leaves the menu alone, and it opens with this project again", () =>
    open({ change: longOffer }, async (view, page) => {
      await button(page, "Always allow").press("Enter");
      assert.ok(await hasFocus(button(page, "Back")));
      await button(page, "In all projects").press("Enter");
      assert.deepEqual(await pressed(page), EVERYWHERE);
      assert.ok(await hasFocus(button(page, "In all projects")));
      await page.keyboard.press("Tab");
      await page.keyboard.press("ArrowDown");
      assert.ok(await root(page).getByRole("radio").nth(1).isChecked());
      await page.keyboard.press("Escape");
      assert.ok(await isThere(page));
      assert.ok(await hasFocus(button(page, "Always allow")));
      await page.keyboard.press("Enter");
      assert.deepEqual(await pressed(page), HERE);
      assert.ok(await root(page).getByRole("radio").first().isChecked());
      assert.equal((await view.calls("approval.decide")).length, 0);
    }));

  for (const width of [1440, 480])
    test(`a long rule stays in the menu and has its whole text as a tip (${width} px)`, () =>
      open({ change: longOffer, size: { width, height: 900 } }, async (_view, page) => {
        await button(page, "Always allow").click();
        const rule = root(page).locator(".cd-rule").first();
        const ends = await rule.evaluate((one) => [
          one.getBoundingClientRect().right,
          one.closest(".tl-ask-rules").getBoundingClientRect().right,
        ]);
        assert.ok(ends[0] < ends[1], ends.join(" and "));
        const cut = rule.locator("[data-tip-cut]");
        assert.ok(await cut.evaluate((one) => one.scrollWidth > one.clientWidth));
        await rule.hover();
        await hasTip(page, WHOLE);
      }));
});

for (const [language, theme] of [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
])
  describe(`the menu measured (${language}, ${theme})`, { concurrency: 2 }, () => {
    for (const size of [
      { width: 1440, height: 900 },
      { width: 480, height: 640 },
    ])
      test(`${size.width} px`, () =>
        open({ language, theme, size, change: longOffer }, async (_view, page) => {
          const [always, everywhere] = {
            en: ["Always allow", "In all projects"],
            ko: ["항상 허용", "모든 프로젝트에서"],
          }[language];
          await button(page, always).click();
          await button(page, everywhere).click();
          await page.waitForTimeout(STILL);
          const within = ".tl-ask-rules";
          assert.deepEqual(await measure(page, { within }), []);
          assert.deepEqual(await measureControls(page, { within }), []);
        }));
  });
