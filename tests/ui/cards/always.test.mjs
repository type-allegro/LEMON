// What `Always` asks on a card of the canvas and the timeline (docs/inside.md section 6): where the
// rule counts, then what it covers.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { LONG_WORDS, offerLong } from "../sample.ts";
import { button, card, isFocused, PLACES, sent, STILL, withCards } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withCards(harness, options, run);
const scope = (page, name = "Where the rule counts") =>
  card(page).getByRole("group", { name, exact: true });
const pressed = (page) =>
  scope(page)
    .getByRole("button")
    .evaluateAll((all) => all.map((one) => `${one.innerText}: ${one.ariaPressed}`));
const HERE = ["In this project: true", "In all projects: false"];
const EVERYWHERE = ["In this project: false", "In all projects: true"];
/** The rule as the host offers it for `npm install …`. */
const OFFERED = {
  match: { commandPrefix: ["npm", "install"] },
  agent: "*",
  session: null,
  risk: ["dependencies"],
};
const longOffer = ({ state }) => offerLong(state.requests.find(({ id }) => id === "r-install"));

const WHOLE = LONG_WORDS.join(" ");
/** Waits for a tip, and expects this text and no more. */
const hasTip = async (page, text) => {
  await page.locator(".ui-tooltip").waitFor();
  assert.equal(await page.locator(".ui-tooltip").textContent(), text);
};
/** Longer than a tip takes to come. */
const TIP_MS = 900;

describe("the menu", { concurrency: 4 }, () => {
  for (const [place, { mode, hash }] of Object.entries(PLACES)) {
    const at = { address: `${mode}:ask`, hash };

    test(`it asks where, then what, and opens with this project (${place})`, () =>
      open(at, async (_view, page) => {
        await button(page, "Always").click();
        assert.deepEqual(await pressed(page), HERE);
        const text = await card(page).innerText();
        const order = [
          "In this project",
          "In all projects",
          "Requests in expense-cli",
          "npm install …",
        ];
        const places = order.map((one) => text.indexOf(one));
        assert.ok(!places.includes(-1), text);
        assert.deepEqual(
          places,
          places.toSorted((a, b) => a - b),
        );
      }));

    test(`the scope leaves the menu open and goes with the rule (${place})`, () =>
      open(at, async (view, page) => {
        await button(page, "Always").click();
        await card(page).getByText("npm install …").click();
        await button(page, "In all projects").click();
        assert.deepEqual(await pressed(page), EVERYWHERE);
        await card(page).getByText("Requests in any project").waitFor();
        assert.ok(await card(page).getByRole("radio").nth(1).isChecked(), "the rule stays chosen");
        assert.equal((await view.calls("approval.decide")).length, 0);
        await button(page, "Always allow").click();
        assert.deepEqual(await sent(view, "approval.decide"), {
          ...{ approval: "r-install", decision: "allowAlways" },
          rule: { ...OFFERED, everywhere: true },
        });
      }));

    test(`for this project the rule goes as the host offered it (${place})`, () =>
      open(at, async (view, page) => {
        await button(page, "Always").click();
        await button(page, "In all projects").click();
        await card(page).getByText("npm install …").click();
        await button(page, "In this project").click();
        await button(page, "Always allow").click();
        assert.deepEqual(await sent(view, "approval.decide"), {
          ...{ approval: "r-install", decision: "allowAlways" },
          rule: OFFERED,
        });
      }));

    test(`the keys choose both, and it opens with this project again (${place})`, () =>
      open(at, async (view, page) => {
        await button(page, "Always").press("Enter");
        await isFocused(page, ".cd-card button:not([aria-pressed])");
        await button(page, "In all projects").press("Space");
        assert.deepEqual(await pressed(page), EVERYWHERE);
        assert.ok(await button(page, "In all projects").evaluate((one) => one.matches(":focus")));
        await page.keyboard.press("Tab");
        assert.ok(
          await card(page)
            .getByRole("radio")
            .first()
            .evaluate((one) => one.matches(":focus")),
        );
        await page.keyboard.press("ArrowDown");
        assert.ok(await card(page).getByRole("radio").nth(1).isChecked());
        await page.keyboard.press("Escape");
        assert.equal(await card(page).getByRole("radio").count(), 0);
        await button(page, "Always").press("Enter");
        assert.deepEqual(await pressed(page), HERE);
        assert.ok(await card(page).getByRole("radio").first().isChecked());
        assert.equal((await view.calls("approval.decide")).length, 0);
      }));
  }

  test("a screen reader hears what is asked, and the rules with where they count", () =>
    open({ address: "lite:ask" }, async (_view, page) => {
      await button(page, "Always").click();
      const rules = (name) => card(page).getByRole("radiogroup", { name, exact: true });
      await rules("Requests in expense-cli that match this rule are allowed right away.").waitFor();
      await button(page, "In all projects").click();
      await rules("Requests in any project that match this rule are allowed right away.").waitFor();
    }));

  test("a long rule stays on one line and has its whole text as a tip", async () => {
    // The page of the cards has no tips: this one is the canvas of the app.
    const change = ({ state }) => offerLong(state.requests.find(({ offers }) => offers.length > 0));
    const view = await harness.open({ scene: "lite-now", change });
    const { page } = view;
    try {
      await page.waitForTimeout(STILL);
      await button(page, "Always").click();
      const rule = card(page).locator(".cd-rule").first();
      const cut = rule.locator("[data-tip-cut]");
      assert.ok(await cut.evaluate((one) => one.scrollWidth > one.clientWidth));
      assert.equal(await cut.evaluate((one) => getComputedStyle(one).textOverflow), "ellipsis");
      assert.ok(
        await rule.evaluate(
          (one) =>
            one.getBoundingClientRect().right <= one.parentElement.getBoundingClientRect().right,
        ),
      );
      // The mark is a part of the line too, and so are the keys on it.
      await rule.getByRole("radio").hover();
      await hasTip(page, WHOLE);
      await card(page).locator(".cd-rule").nth(1).hover();
      await page.waitForTimeout(TIP_MS);
      assert.equal(await page.locator(".ui-tooltip").count(), 0, "a short one has no tip");
      await button(page, "In all projects").press("Tab");
      await hasTip(page, WHOLE);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  });
});

for (const [language, theme] of [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
])
  describe(`the menu measured (${language}, ${theme})`, { concurrency: 4 }, () => {
    for (const [name, where] of Object.entries({
      canvas: { address: "lite:ask" },
      "wide canvas": { address: "lite:ask", hash: "#wide" },
      timeline: { address: "pro:ask" },
      "canvas in the narrowest window": {
        ...{ address: "lite:ask", hash: "#one", size: { width: 480, height: 640 } },
      },
    }))
      test(name, () =>
        open({ ...where, language, theme, change: longOffer }, async (_view, page) => {
          const words = { en: ["Always", "In all projects"], ko: ["항상", "모든 프로젝트에서"] };
          await button(page, words[language][0]).click();
          await button(page, words[language][1]).click();
          await page.waitForTimeout(STILL);
          const within = ".page-side";
          assert.deepEqual(await measure(page, { within }), []);
          assert.deepEqual(await measureControls(page, { within }), []);
        }),
      );
  });
