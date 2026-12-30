// What each answer of the view of a request sends, read from the log of the made-up host: what its card
// sends (tests/ui/cards/answers.test.mjs), once, and then the workbench is there again.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import {
  button,
  changed,
  choose,
  DANGER,
  DEP,
  ended,
  field,
  isGone,
  isThere,
  PAUSE,
  root,
  row,
  sent,
  STILL,
  withAsk,
} from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withAsk(harness, options, run);
const isFocused = (locator) => locator.evaluate((one) => one === document.activeElement);
/** The host never answers: what was sent stays on its way. */
const never = { answers: { "approval.decide": { never: true } } };
/** A second rule, wider than the first one. */
const twoRules = changed(DEP, (request) => {
  const [first] = request.offers;
  request.offers = [
    first,
    {
      text: { code: "ask.offer.command", args: { words: "npm" }, text: "npm …" },
      rule: { ...first.rule, match: { commandPrefix: ["npm"] } },
    },
  ];
});

describe("an answer", { concurrency: 6 }, () => {
  test("Allow once, and the workbench is there again", () =>
    open({}, async (view, page) => {
      await button(page, "Allow once").click();
      await isGone(page);
      await page.locator(".tl-board").first().waitFor();
      assert.deepEqual(await sent(view), { approval: DEP, decision: "allow" });
    }));

  test("Allow once with Alt A, once however often it is pressed", () =>
    open(never, async (view, page) => {
      await page.keyboard.press("Alt+a");
      await page.keyboard.press("Alt+a");
      await button(page, "Allow once").dispatchEvent("click");
      await page.waitForTimeout(PAUSE);
      await page.keyboard.press("Alt+a");
      await button(page, "Allow once").dispatchEvent("click");
      assert.deepEqual(await sent(view), { approval: DEP, decision: "allow" });
      // It turns while its answer is on its way, and nothing else can be pressed.
      assert.equal(await button(page, "Allow once").getAttribute("aria-busy"), "true");
      for (const name of ["Always allow", "Deny"]) assert.ok(await button(page, name).isDisabled());
      assert.ok(await isThere(page));
    }));

  test("Deny without a reason sends none, once however often it is pressed", () =>
    open(never, async (view, page) => {
      await button(page, "Deny").dblclick();
      await page.waitForTimeout(PAUSE);
      await button(page, "Deny").dispatchEvent("click");
      assert.deepEqual(await sent(view), { approval: DEP, decision: "deny" });
    }));

  test("Alt D puts the focus into the field, and Enter sends the reason", () =>
    open({}, async (view, page) => {
      await page.keyboard.press("Alt+d");
      assert.ok(await isFocused(field(page)));
      await page.keyboard.type("  Without a new package ");
      assert.equal((await view.calls("approval.decide")).length, 0);
      await page.keyboard.press("Enter");
      await isGone(page);
      assert.deepEqual(await sent(view), {
        ...{ approval: DEP, decision: "deny" },
        reason: "Without a new package",
      });
    }));

  test("a written reason goes with a press on Deny", () =>
    open({}, async (view, page) => {
      await field(page).fill("Not now");
      await button(page, "Deny").click();
      await isGone(page);
      assert.deepEqual(await sent(view), { approval: DEP, decision: "deny", reason: "Not now" });
    }));

  test("Always allow shows the rules of the host first, and sends the chosen one as it is", () =>
    open({ change: twoRules }, async (view, page) => {
      await button(page, "Always allow").click();
      const rules = row(page, "If you allow").getByRole("radio");
      assert.equal(await rules.count(), 2);
      // The narrowest at first.
      assert.ok(await rules.first().isChecked());
      assert.equal(await button(page, "Allow once").count(), 0);
      assert.equal((await view.calls("approval.decide")).length, 0);
      await root(page).getByText("npm …", { exact: true }).click();
      await page.waitForTimeout(PAUSE);
      await button(page, "Always allow").click();
      await isGone(page);
      assert.deepEqual(await sent(view), {
        ...{ approval: DEP, decision: "allowAlways" },
        rule: {
          ...{ match: { commandPrefix: ["npm"] }, agent: "*", session: null },
          risk: ["dependencies"],
        },
      });
    }));

  test("Always allow with the narrowest rule, once however often it is pressed", () =>
    open({ change: twoRules, ...never }, async (view, page) => {
      await button(page, "Always allow").click();
      await button(page, "Always allow").dblclick();
      await page.waitForTimeout(PAUSE);
      await button(page, "Always allow").dispatchEvent("click");
      const { decision, rule } = await sent(view);
      assert.equal(decision, "allowAlways");
      assert.deepEqual(rule.match, { commandPrefix: ["npm", "install"] });
      assert.ok(await button(page, "Back").isDisabled());
    }));

  test("the first moment of the view answers nothing", () =>
    open({}, async (view, page) => {
      await choose(page, { page: null });
      await isGone(page);
      // Pressed as soon as the button is there, in the page itself: a press from here may come later.
      await page.evaluate(() => {
        new MutationObserver((_, observer) => {
          const allow = document.querySelector(".tl-ask-buttons button");
          if (!allow) return;
          observer.disconnect();
          allow.click();
          window.wasPressed = allow.getAttribute("aria-disabled");
        }).observe(document.body, { childList: true, subtree: true });
      });
      await choose(page, { page: "ask" });
      await page.waitForFunction(() => window.wasPressed !== undefined);
      assert.equal(await page.evaluate(() => window.wasPressed), "true");
      await page.waitForTimeout(STILL);
      assert.equal((await view.calls("approval.decide")).length, 0);
      await button(page, "Allow once").click();
      await isGone(page);
      assert.deepEqual(await sent(view), { approval: DEP, decision: "allow" });
    }));

  test("the view says why the host did not take it, and the same can be sent again", () =>
    open(
      {
        answers: {
          "approval.decide": {
            error: { kind: "conflict", code: "test.no", message: "This was changed", detail: null },
          },
        },
      },
      async (view, page) => {
        const before = await button(page, "Deny").boundingBox();
        await button(page, "Deny").click();
        const why = row(page, "If you deny").getByRole("alert");
        await why.waitFor();
        assert.ok((await why.innerText()).trim().length > 0);
        assert.deepEqual(await button(page, "Deny").boundingBox(), before);
        assert.ok(await isThere(page));
        await view.answer("approval.decide", { result: {} });
        await page.waitForTimeout(PAUSE);
        await button(page, "Allow once").click();
        await isGone(page);
        assert.equal((await view.calls("approval.decide")).length, 2);
      },
    ));

  test("only what the request can be answered with is there", () =>
    open(
      { change: changed(DEP, (request) => (request.can = ["pass", "deny", "terminal"])) },
      async (view, page) => {
        const names = await root(page)
          .locator(".tl-ask-answers")
          .getByRole("button")
          .allInnerTexts();
        assert.deepEqual(
          names.map((name) => name.split("\n")[0].trim()),
          ["Go on in Cursor", "Deny"],
        );
        await page.keyboard.press("Alt+a");
        assert.equal((await view.calls("approval.decide")).length, 0);
        await button(page, "Go on in Cursor").click();
        await isGone(page);
        assert.deepEqual(await sent(view), { approval: DEP, decision: "terminal" });
      },
    ));

  test("no key and no rule allows what cannot be undone", () =>
    open(
      {
        scene: "pro-danger",
        change: changed(DANGER, (request) => {
          request.can = ["allow", "always", "deny"];
          request.offers = [
            {
              text: { code: "ask.offer.command", args: { words: "rm" }, text: "rm …" },
              rule: { match: { commandPrefix: ["rm"] }, agent: "*", session: null, risk: [] },
            },
          ];
        }),
      },
      async (view, page) => {
        assert.equal(await button(page, "Always allow").count(), 0);
        await page.keyboard.press("Alt+a");
        // The key of the denial goes to its reason here too.
        await page.keyboard.press("Alt+d");
        assert.ok(await isFocused(field(page)));
        assert.equal((await view.calls("approval.decide")).length, 0);
        await button(page, "Allow once").click();
        await isGone(page);
        assert.deepEqual(await sent(view), { approval: DANGER, decision: "allow" });
      },
    ));
});

describe("the view closes", { concurrency: 4 }, () => {
  test("when somebody else answered, and nothing is sent", () =>
    open({}, async (view, page) => {
      await ended(view);
      await isGone(page);
      await page.locator(".tl-board").first().waitFor();
      assert.equal((await view.calls("approval.decide")).length, 0);
    }));

  test("when the request is not there any more", () =>
    open({}, async (view, page) => {
      await view.put({ requests: [] });
      await isGone(page);
    }));

  test("without a request, such as one that ended before", () =>
    open({}, async (_view, page) => {
      await choose(page, { page: null });
      await isGone(page);
      await choose(page, { page: "ask", request: "r-gone" });
      await page.waitForTimeout(100);
      await isGone(page);
      await page.locator(".tl-board").first().waitFor();
    }));

  test("after an answer, and the focus is on the next card", () =>
    open({}, async (view, page) => {
      await button(page, "Allow once").press("Enter");
      await isGone(page);
      const isOnNext = () => {
        const { request } = document.activeElement?.closest(".cd-card")?.dataset ?? {};
        return request !== undefined && request !== "r-dep";
      };
      await page.waitForFunction(isOnNext);
      // The news of it comes after the answer.
      await ended(view);
      await page.waitForTimeout(150);
      assert.ok(await page.evaluate(isOnNext));
    }));
});
