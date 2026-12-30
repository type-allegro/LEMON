// The permission mode that goes with an allow (docs/desktop.md sections 7.3 and 7.5): a request offers
// what Claude Code suggests with it and nothing else, beside the one main answer, and sends the name as
// it came.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openAsks } from "../asks/page.ts";
import { dangerous } from "../asks/states.ts";
import { inCursor } from "../asks/table.ts";
import { openHarness } from "../harness.ts";
import { ALL, button, card, PAUSE, PLACES, sent, STILL, withCards } from "./open.ts";
import { all, EDITS, OTHER, withModes } from "./rare.ts";
import { FORMS, openOf } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withCards(harness, options, run);
const everywhere = (name, run) => {
  for (const [place, { mode, hash }] of Object.entries(PLACES))
    test(`${name} (${place})`, () => run({ address: `${mode}:ask`, hash }, mode));
};
const ALLOW = "Allow, and do not ask for edits";
const START = "Start, and do not ask for edits";
/** What the answers of the card say, without their keys. */
const answers = (page) =>
  card(page)
    .locator(".cd-answers button")
    .evaluateAll((all) => all.map((one) => one.firstChild.textContent));
const allowed = (mode) => ({ approval: "r-install", decision: "allow", ...(mode && { mode }) });
/** The one button with a ground of its own, which the eye finds first. */
const main = (page) =>
  card(page)
    .locator(".cd-answers button:is(.ui-button-answer, .ui-button-main)")
    .evaluateAll((all) => all.map((one) => one.firstChild.textContent));

describe("a request that suggests a mode", { concurrency: 4 }, () => {
  everywhere("offers not to be asked for edits, and sends the mode with the allow", (at) =>
    open({ ...at, change: withModes(EDITS) }, async (view, page) => {
      assert.deepEqual(await answers(page), ["Allow once", "Always", "Deny", ALLOW]);
      assert.deepEqual(await main(page), ["Allow once"]);
      await button(page, ALLOW).click();
      assert.deepEqual(await sent(view, "approval.decide"), allowed(EDITS));
    }),
  );

  everywhere("offers another mode by its name", (at) =>
    open({ ...at, change: withModes(OTHER) }, async (view, page) => {
      await button(page, `Allow, and switch to ${OTHER}`).click();
      assert.deepEqual(await sent(view, "approval.decide"), allowed(OTHER));
    }),
  );

  everywhere("offers two modes in the order they came, each with an answer of its own", (at) =>
    open({ ...at, change: withModes("plan", EDITS) }, async (view, page) => {
      assert.deepEqual((await answers(page)).slice(-2), ["Allow, and switch to plan", ALLOW]);
      await button(page, "Allow, and switch to plan").click();
      assert.deepEqual(await sent(view, "approval.decide"), allowed("plan"));
    }),
  );

  everywhere("offers nothing without a mode, and Allow once sends none", (at) =>
    open(at, async (view, page) => {
      assert.deepEqual(await answers(page), ["Allow once", "Always", "Deny"]);
      await button(page, /^Allow once/).click();
      assert.deepEqual(await sent(view, "approval.decide"), allowed());
    }),
  );

  test("a host that does not know of modes offers none", () =>
    open(
      {
        address: "lite:ask",
        change: ({ state }) => state.requests.forEach((one) => delete one.modes),
      },
      async (_view, page) =>
        assert.deepEqual(await answers(page), ["Allow once", "Always", "Deny"]),
    ));

  everywhere("the keys stay those of Allow once and Deny", (at) =>
    open({ ...at, change: withModes(EDITS) }, async (view, page) => {
      assert.equal(await button(page, /^Allow once/).getAttribute("aria-keyshortcuts"), "Alt+A");
      assert.equal(await button(page, ALLOW).getAttribute("aria-keyshortcuts"), null);
      await page.keyboard.press("Alt+a");
      assert.deepEqual(await sent(view, "approval.decide"), allowed());
    }),
  );

  everywhere("it is sent once, and only its own button turns", (at) =>
    open(
      {
        ...at,
        change: withModes(EDITS),
        answers: { ...ALL, "approval.decide": { never: true } },
      },
      async (view, page) => {
        await button(page, ALLOW).dblclick();
        await page.waitForTimeout(PAUSE);
        await button(page, ALLOW).dispatchEvent("click");
        await page.keyboard.press("Alt+a");
        assert.deepEqual(await sent(view, "approval.decide"), allowed(EDITS));
        assert.equal(await button(page, ALLOW).getAttribute("aria-busy"), "true");
        assert.ok(await button(page, /^Allow once/).isDisabled());
      },
    ),
  );

  test("a refusal stands on the card, and the mode can be chosen again", () =>
    open(
      {
        address: "lite:ask",
        change: withModes(EDITS),
        answers: { ...ALL, "approval.decide": { error: { message: "It was answered already." } } },
      },
      async (_view, page) => {
        await button(page, ALLOW).click();
        await card(page).getByRole("alert").getByText("It was answered already.").waitFor();
        await page.waitForTimeout(PAUSE);
        assert.ok(await button(page, ALLOW).isEnabled());
      },
    ));

  everywhere("what cannot be undone has it among the others, and Deny stays the first", (at) =>
    open({ ...at, change: all(dangerous, withModes(EDITS)) }, async (view, page) => {
      assert.deepEqual(await answers(page), ["Deny", "Allow once", ALLOW]);
      assert.deepEqual(await main(page), ["Deny"]);
      await page.keyboard.press("Alt+a");
      assert.equal((await view.calls("approval.decide")).length, 0);
    }),
  );

  test("a request that cannot be allowed here offers none", () =>
    open(
      {
        address: "lite:ask",
        change: all(inCursor, ({ state }) => (state.requests[0].modes = [EDITS])),
      },
      async (_view, page) => assert.deepEqual(await answers(page), ["Go on in Cursor", "Deny"]),
    ));

  for (const screen of FORMS)
    test(`it is on the card of the form ${screen} too`, () =>
      open({ ...openOf({ view: "ask" }, screen), change: withModes(EDITS) }, async (view, page) => {
        await button(page, ALLOW).click();
        assert.deepEqual(await sent(view, "approval.decide"), allowed(EDITS));
      }));
});

describe("the start of a plan", { concurrency: 4 }, () => {
  const started = (mode) => ({ approval: "r-plan", decision: "allow", ...(mode && { mode }) });
  for (const [place, { mode, hash }] of Object.entries(PLACES)) {
    const at = { address: `${mode}:plan`, hash, change: withModes(EDITS) };
    test(`has two buttons, and each sends its own (${place})`, async () => {
      await open(at, async (view, page) => {
        assert.deepEqual(await main(page), ["Start"]);
        await button(page, START).click();
        assert.deepEqual(await sent(view, "approval.decide"), started(EDITS));
      });
      await open(at, async (view, page) => {
        await button(page, /^Start(Alt A)?$/).click();
        assert.deepEqual(await sent(view, "approval.decide"), started());
      });
      await open(at, async (view, page) => {
        // A key is not held back as a click is until the card can be answered.
        await button(page, /^Start(Alt A)?$/).click({ trial: true });
        await page.keyboard.press("Alt+a");
        assert.deepEqual(await sent(view, "approval.decide"), started());
      });
    });

    test(`names another mode, and has one button without any (${place})`, async () => {
      await open({ ...at, change: withModes(OTHER) }, async (view, page) => {
        await button(page, `Start, and switch to ${OTHER}`).click();
        assert.deepEqual(await sent(view, "approval.decide"), started(OTHER));
      });
      await open({ ...at, change: undefined }, async (_view, page) =>
        assert.deepEqual(await answers(page), ["Start", "Send back with a reason"]),
      );
    });
  }
});

describe("where it stands", { concurrency: 4 }, () => {
  const boxes = (page) =>
    card(page)
      .locator(".cd-answers button")
      .evaluateAll((all) =>
        all.map((one) => {
          const { left, right, top, bottom } = one.getBoundingClientRect();
          return { left, right, top, bottom, cut: one.scrollWidth - one.clientWidth };
        }),
      );
  for (const language of ["en", "ko"])
    for (const screen of ["canvas", "wide", "timeline", ...FORMS])
      for (const size of [undefined, { width: 480, height: 640 }])
        test(`below the others and as wide as the card lets it (${language}, ${screen}${size ? ", narrow" : ""})`, () =>
          open(
            {
              ...openOf({ view: "ask" }, screen),
              ...(size && { size }),
              language,
              // A name as long as an agent likes.
              change: withModes(EDITS, "a-mode-with-a-name-that-is-much-longer-than-its-button"),
            },
            async (_view, page) => {
              const all = await boxes(page);
              const [first] = all;
              const inside = await card(page).evaluate((one) => {
                const { left, right } = one.getBoundingClientRect();
                return { left, right };
              });
              for (const { left, right, cut } of all) {
                assert.ok(left >= inside.left && right <= inside.right, "it leaves the card");
                assert.ok(cut <= 0, "its words are cut");
              }
              for (const { top } of all.slice(-2)) assert.ok(top >= first.bottom);
            },
          ));
});

describe("the map and the workbench", { concurrency: 4 }, () => {
  const sentBy = async (options, name) => {
    const view = await openAsks(harness, { answers: ALL, ...options });
    try {
      await view.page.waitForTimeout(STILL);
      await view.page.locator(".asks").getByRole("button", { name, exact: true }).click();
      const params = await sent(view, "approval.decide");
      assert.deepEqual(view.problems, []);
      return params;
    } finally {
      await view.close();
    }
  };
  for (const mode of ["lite", "pro"]) {
    test(`a request and a plan offer it there too (${mode})`, async () => {
      const change = withModes(EDITS);
      assert.deepEqual(await sentBy({ address: `${mode}:ask`, change }, ALLOW), allowed(EDITS));
      assert.deepEqual(await sentBy({ address: `${mode}:plan`, change }, START), {
        ...{ approval: "r-plan", decision: "allow", mode: EDITS },
      });
    });
    test(`and another one by its name (${mode})`, async () => {
      assert.deepEqual(
        await sentBy(
          { address: `${mode}:ask`, change: withModes(OTHER) },
          `Allow, and switch to ${OTHER}`,
        ),
        allowed(OTHER),
      );
    });
  }
});
