// The cards as a list: one for each request of the project, the numbers by age, which one the keys
// answer, the moment in which nothing counts, what stays when others come and go, and where the focus is
// (docs/desktop.md sections 7.8, 7.12, 10.4 and 15.4; docs/canvas-timeline.md section 5; SPEC.md
// chapters 5, 7.2 and 9).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { asideAway, resultToo } from "../asks/states.ts";
import { inTerminal } from "../asks/table.ts";
import {
  button,
  card,
  change,
  ended,
  isFocused,
  openCard,
  PAUSE,
  sent,
  STILL,
  withCards,
} from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withCards(harness, { address: "lite:ask", ...options }, run);
const shown = (page) =>
  page.locator(".cd-card").evaluateAll((all) => all.map((one) => one.dataset.request));
const waitOpen = (page, id) => page.locator(`.cd-card[data-request="${id}"]`).waitFor();
const rows = (page) =>
  page
    .locator(".cd-row [data-request]")
    .evaluateAll((all) => all.map((one) => one.dataset.request));
const pins = (page) =>
  page.locator(".cd-pin > [aria-hidden]").evaluateAll((all) => all.map((one) => one.textContent));
const without = (id) => (all) => all.filter((one) => one.id !== id);
const newer =
  (count = 1) =>
  (all) => [
    ...all,
    ...Array.from({ length: count }, (_, i) => ({
      ...all[0],
      id: `r-new-${i}`,
      at: Math.max(...all.map(({ at }) => at)) + i + 1,
      title: { code: "x", args: {}, text: `Another one ${i}` },
    })),
  ];
/** The second request of the sample, named as the host names it. */
const WHICH = "run-csv:src/io/csv.mjs";
const focused = (page) =>
  page.evaluate(() => document.activeElement?.dataset.request ?? document.activeElement?.id ?? "");

/** The first request of the sample, as often as there are names: each can be allowed. */
const alike =
  (...ids) =>
  (sample) => {
    const [first] = sample.state.requests;
    sample.state.requests = ids.map((id, i) => ({ ...first, id, at: first.at + i * 1_000 }));
  };
const cardOf = (page, id) => page.locator(`.cd-card[data-request="${id}"]`);

describe("the cards", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    test(`stand below each other from the oldest, on the canvas each with its number (${mode})`, () =>
      open({ address: `${mode}:ask` }, async (_view, page) => {
        assert.deepEqual(await shown(page), ["r-install", WHICH]);
        // The number is that of the pin on the map, and the timeline has no pins.
        assert.deepEqual(await pins(page), mode === "lite" ? ["1", "2"] : []);
        assert.deepEqual(await rows(page), []);
        const [first, second] = await page
          .locator(".cd-card")
          .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON()));
        assert.equal(second.top - first.bottom, mode === "lite" ? 12 : 8);
      }));

  test("one ends: it says how as a row, the numbers begin at 1 again, and the focus stays", () =>
    open({}, async (view, page) => {
      await page.locator("#map").focus();
      await change(view, ended("r-install"));
      assert.deepEqual(await shown(page), [WHICH]);
      const row = page.locator(".cd-rest");
      assert.match(await row.innerText(), /Install date-fns\?\s+Allowed in Claude Code/);
      assert.equal(await row.locator("button").count(), 0);
      assert.deepEqual(await pins(page), ["1"]);
      assert.equal(await focused(page), "map");
      await change(view, without("r-install"));
      assert.equal(await row.count(), 0);
    }));

  test("new ones come below, and the first stays where it is", () =>
    open({}, async (view, page) => {
      const allow = button(page, "Allow once");
      const before = await allow.boundingBox();
      await change(view, newer(12));
      assert.equal(await page.locator(".cd-card").count(), 14);
      assert.deepEqual(await allow.boundingBox(), before);
    }));

  test("an older one comes above, is 1, and leaves what the person types as it is", () =>
    open({}, async (view, page) => {
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Use No");
      await change(view, (all) => [{ ...all[0], id: "r-older", at: all[0].at - 60_000 }, ...all]);
      assert.deepEqual(await shown(page), ["r-older", "r-install", WHICH]);
      assert.deepEqual(await pins(page), ["1", "2", "3"]);
      await page.keyboard.type("de");
      const field = cardOf(page, "r-install").getByRole("textbox");
      assert.equal(await field.inputValue(), "Use Node");
      assert.equal(await page.getByRole("textbox").count(), 1);
    }));

  test("one stands alone in the wide panel, with the lines of those that ended", () =>
    open({ hash: "#wide" }, async (view, page) => {
      assert.deepEqual(await shown(page), ["r-install"]);
      assert.deepEqual(await rows(page), []);
      await openCard(view, WHICH);
      assert.deepEqual(await shown(page), [WHICH]);
      assert.deepEqual(await pins(page), ["2"]);
      await change(view, ended("r-install"));
      assert.match(await page.locator(".cd-rest").innerText(), /Allowed in Claude Code/);
    }));

  test("each is answered by its own buttons", () =>
    open({ change: alike("r-1", "r-2", "r-3") }, async (view, page) => {
      await cardOf(page, "r-2").getByRole("button", { name: "Allow once" }).click();
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-2",
        decision: "allow",
      });
    }));

  test("the one that is opened on the map comes into view", () =>
    open({ size: { width: 1440, height: 420 } }, async (view, page) => {
      await openCard(view, WHICH);
      const [panel, low] = await page.evaluate(
        (id) =>
          [".page-side", `.cd-card[data-request="${id}"]`].map(
            (one) => document.querySelector(one).getBoundingClientRect().bottom,
          ),
        WHICH,
      );
      assert.ok(low <= panel + 1, `the card ends at ${low}, the panel at ${panel}`);
    }));

  test("a card that is only in part in view does not cover what it asks with its buttons", () =>
    open({ size: { width: 1440, height: 460 } }, async (_view, page) => {
      assert.equal(await page.locator(".cd-card[data-tall]").count(), 0);
      const second = cardOf(page, WHICH);
      const place = (selector) =>
        second
          .locator(selector)
          .first()
          .evaluate((one) => one.getBoundingClientRect().top);
      assert.ok((await place(".cd-end")) > (await place(".cd-picks")));
    }));
});

describe("Alt A and Alt D", { concurrency: 4 }, () => {
  /** The cards whose buttons name a key. */
  const keyed = (page) =>
    page
      .locator(".cd-card:has([aria-keyshortcuts])")
      .evaluateAll((all) => all.map((one) => one.dataset.request));
  for (const mode of ["lite", "pro"])
    test(`answer the first card, also when another was opened last (${mode})`, () =>
      open({ address: `${mode}:ask`, change: alike("r-1", "r-2", "r-3") }, async (view, page) => {
        await openCard(view, "r-3");
        assert.deepEqual(await keyed(page), ["r-1"]);
        await page.keyboard.press("Alt+d");
        assert.equal(await cardOf(page, "r-1").getByRole("textbox").count(), 1);
        assert.equal(await page.getByRole("textbox").count(), 1);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Alt+a");
        assert.equal((await sent(view, "approval.decide")).approval, "r-1");
      }));

  test("answer the wide card, whichever it is", () =>
    open({ hash: "#wide", change: alike("r-1", "r-2", "r-3") }, async (view, page) => {
      await openCard(view, "r-2");
      await page.waitForTimeout(STILL);
      assert.deepEqual(await keyed(page), ["r-2"]);
      await page.keyboard.press("Alt+a");
      assert.equal((await sent(view, "approval.decide")).approval, "r-2");
    }));

  test("do nothing when the first card has none, and do not answer the one below", () =>
    open(
      {
        change: (sample) => {
          const [first, second] = sample.state.requests;
          sample.state.requests = [{ ...second, at: first.at - 1_000 }, first];
        },
      },
      async (view, page) => {
        assert.deepEqual(await shown(page), [WHICH, "r-install"]);
        await page.keyboard.press("Alt+a");
        await page.keyboard.press("Alt+d");
        await page.waitForTimeout(100);
        assert.equal((await view.calls("approval.decide")).length, 0);
        assert.equal(await page.getByRole("textbox").count(), 0);
      },
    ));

  test("a field that is open on a card below does not take Alt D from the first", () =>
    open({ change: alike("r-1", "r-2") }, async (_view, page) => {
      await cardOf(page, "r-2").getByRole("button", { name: "Deny" }).click();
      await page.locator("#map").focus();
      await page.keyboard.press("Alt+d");
      await isFocused(page, '.cd-card[data-request="r-1"] textarea');
      // Escape closes them one by one.
      await page.locator("#map").focus();
      await page.keyboard.press("Escape");
      assert.equal(await page.getByRole("textbox").count(), 1);
      await page.keyboard.press("Escape");
      assert.equal(await page.getByRole("textbox").count(), 0);
    }));
});

describe("for 0.42 s after it came to its place", { concurrency: 4 }, () => {
  // Of the same kind, so the keys mean something on both.
  const two = alike("r-install", "r-second");
  const APPEARS = {
    "it comes on screen": (view) =>
      view.page.evaluate(async () => {
        window.usePage.setState({ panel: false });
        await new Promise((resolve) => setTimeout(resolve, 60));
        window.usePage.setState({ panel: true });
      }),
    "a new request appears": (view) => change(view, newer()),
    "the one before it ended": (view) => change(view, ended("r-install")),
  };
  for (const mode of ["lite", "pro"])
    for (const [when, appear] of Object.entries(APPEARS))
      test(`no button and no key answers a card: ${when} (${mode})`, () =>
        open({ address: `${mode}:ask`, change: two }, async (view, page) => {
          await page.evaluate(() => {
            // Presses on every card for as long as the buttons are off, and counts them.
            const key = (name) => {
              const code = `Key${name.toUpperCase()}`;
              const init = { key: name, code, altKey: true, bubbles: true, cancelable: true };
              document.body.dispatchEvent(new KeyboardEvent("keydown", init));
            };
            window.presses = 0;
            window.apart = false;
            window.beat = setInterval(() => {
              const all = [...document.querySelectorAll(".cd-answers button")];
              if (all.length === 0 || !all.some((one) => one.disabled)) return;
              window.presses++;
              // None is on while another is off.
              if (!all.every((one) => one.disabled)) window.apart = true;
              key("a");
              key("d");
              for (const one of all) one.click();
            }, 20);
          });
          await appear(view);
          await page.waitForTimeout(STILL);
          const presses = await page.evaluate(() => {
            clearInterval(window.beat);
            return window.presses;
          });
          assert.ok(presses > 5, `only ${presses} presses`);
          assert.equal(await page.evaluate(() => window.apart), false);
          assert.equal((await view.calls("approval.decide")).length, 0);
          assert.equal(await page.getByRole("textbox").count(), 0);
          await page.keyboard.press("Alt+a");
          assert.equal((await sent(view, "approval.decide")).decision, "allow");
        }));

  test("the buttons are off for that long and no longer", () =>
    open({}, async (view, page) => {
      await page.evaluate(() => {
        window.spans = [];
        let since = null;
        new MutationObserver(() => {
          const isOff = document.querySelector(".cd-answers button")?.disabled === true;
          if (isOff && since === null) since = performance.now();
          if (!isOff && since !== null) {
            window.spans.push(performance.now() - since);
            since = null;
          }
        }).observe(document.querySelector(".cd"), {
          attributes: true,
          childList: true,
          subtree: true,
        });
      });
      await change(view, newer());
      await page.waitForFunction(() => window.spans.length === 1);
      const [span] = await page.evaluate(() => window.spans);
      assert.ok(span > 400 && span < 700, `${span} ms`);
    }));

  test("the fields for a reason and for a rule do not send either", () =>
    open({}, async (view, page) => {
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Use Node");
      await change(view, newer());
      await page.keyboard.press("Enter");
      assert.ok(await button(page, "Deny with a reason").isDisabled());
      // The way back is no answer.
      assert.ok(await button(page, "Back").isEnabled());
      assert.equal((await view.calls("approval.decide")).length, 0);
      await page.waitForTimeout(STILL);
      await page.keyboard.press("Enter");
      assert.equal((await sent(view, "approval.decide")).reason, "Use Node");
    }));
});

describe("the agent itself", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    test(`a request that waits there has no buttons and says so (${mode})`, () =>
      open({ address: `${mode}:ask`, change: inTerminal }, async (_view, page) => {
        assert.equal(await page.locator(".cd button").count(), 0);
        assert.ok(await page.getByText("Waiting in Codex").isVisible());
        assert.ok(await page.getByText("Allowed in Claude Code").isVisible());
        // It waits for the person all the same, so it has its number. The other one ended.
        assert.deepEqual(await pins(page), mode === "lite" ? ["1"] : []);
      }));

  test("a question that only it can take stays below the cards", () =>
    open({ change: asideAway }, async (_view, page) => {
      assert.ok(!(await shown(page)).includes("r-aside"));
      assert.match(await page.locator(".cd-rest").innerText(), /Waiting in Codex/);
    }));

  test("a sub-agent is named with its agent", () =>
    open(
      {
        change: (sample) => {
          sample.state.requests[0].subagent = "Explore";
        },
      },
      async (view, page) => {
        assert.match(await card(page).locator(".cd-who").innerText(), /Claude Code, Explore/);
        await change(view, ([first, ...others]) => [{ ...first, subagent: "" }, ...others]);
        await page.getByText("Claude Code, sub-agent").waitFor();
      },
    ));
});

describe("a request of another project", { concurrency: 4 }, () => {
  const ofShop = (request) => ({ ...request, project: "w-shop-web" });
  for (const mode of ["lite", "pro"])
    test(`is not drawn, not counted and not answered, also when it was opened (${mode})`, () =>
      open(
        {
          address: `${mode}:ask`,
          change: ({ state }) => {
            const [first] = state.requests;
            state.requests.push({ ...ofShop(first), id: "r-shop", at: first.at - 1_000 });
          },
        },
        async (view, page) => {
          await page.evaluate(() => window.useView.getState().openRequest("r-shop"));
          assert.deepEqual(await shown(page), ["r-install", WHICH]);
          assert.deepEqual(await rows(page), []);
          assert.deepEqual(await pins(page), mode === "lite" ? ["1", "2"] : []);
          // None is left here: the focus and the keys have nothing to go to.
          await change(view, (all) => all.map(ofShop));
          await page.locator(".cd-card").first().waitFor({ state: "detached" });
          assert.equal(await page.locator(".cd-rows").count(), 0);
          await page.waitForTimeout(STILL);
          await page.keyboard.press("Alt+a");
          await page.waitForTimeout(100);
          assert.equal((await view.calls("approval.decide")).length, 0);
        },
      ));
});

describe("a result that was put off", { concurrency: 4 }, () => {
  test("is a row until a press opens it again", () =>
    open({ change: resultToo }, async (_view, page) => {
      const apply = page.locator('.cd-card[data-kind="apply"]');
      const id = await apply.getAttribute("data-request");
      await apply.getByRole("button", { name: "Later" }).click();
      await apply.waitFor({ state: "detached" });
      assert.deepEqual(await rows(page), [id]);
      await page.locator("button.cd-row").click();
      await apply.waitFor();
      assert.deepEqual(await rows(page), []);
      await isFocused(page, '.cd-card[data-kind="apply"]');
    }));
});

describe("what was typed", { concurrency: 4 }, () => {
  test("stays when the panel closes and when the mode changes, and goes with its request", () =>
    open({}, async (view, page) => {
      const field = page.getByRole("textbox");
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Use Node");
      await page.evaluate(() => window.usePage.setState({ panel: false }));
      assert.equal(await field.count(), 0);
      await page.evaluate(() => window.usePage.setState({ panel: true }));
      assert.equal(await field.inputValue(), "Use Node");
      // It is there again, but nobody pressed anything.
      assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "TEXTAREA");
      await page.getByRole("radio", { name: "Pro" }).click();
      await page.locator(".kit-pro .cd-card").first().waitFor();
      assert.equal(await field.inputValue(), "Use Node");
      await change(view, without("r-install"));
      await waitOpen(page, WHICH);
      const typed = await page.evaluate(() => Object.keys(window.useView.getState().typed));
      assert.deepEqual(
        typed.filter((name) => name.includes("r-install")),
        [],
      );
    }));

  test("stays with each request when the wide panel goes from one to the next", () =>
    open({ hash: "#wide" }, async (view, page) => {
      const field = page.getByRole("textbox");
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Use Node");
      await openCard(view, WHICH);
      await button(page, "Neither, write my own").click();
      await field.fill("Neither");
      await openCard(view, "r-install");
      assert.equal(await field.inputValue(), "Use Node");
      await openCard(view, WHICH);
      assert.equal(await field.inputValue(), "Neither");
      // Both are there when the cards stand below each other again.
      await page.evaluate(() => window.usePage.setState({ wide: false }));
      await page.waitForFunction(() => document.querySelectorAll(".cd-card textarea").length === 2);
    }));
});

describe("the focus", { concurrency: 4 }, () => {
  const answer = async (view, page) => {
    await button(page, "Allow once").press("Enter");
    await change(view, ended("r-install", "Allowed"));
  };
  test("goes on to the next card, and to the map when nothing is left", () =>
    open({}, async (view, page) => {
      await answer(view, page);
      await isFocused(page, `.cd-card[data-request="${WHICH}"]`);
      await page.waitForTimeout(PAUSE);
      await button(page, /3 April/).press("Enter");
      await change(view, () => []);
      await isFocused(page, "#map");
    }));

  test("goes on to the card that takes the place, and from the last to the one above", () =>
    open({ change: alike("r-1", "r-2", "r-3") }, async (view, page) => {
      const allow = (id) => cardOf(page, id).getByRole("button", { name: "Allow once" });
      await allow("r-2").press("Enter");
      await change(view, ended("r-2", "Allowed"));
      await isFocused(page, '.cd-card[data-request="r-3"]');
      await page.waitForTimeout(PAUSE);
      await allow("r-3").press("Enter");
      await change(view, ended("r-3", "Allowed"));
      await isFocused(page, '.cd-card[data-request="r-1"]');
    }));

  test("stays where the person went meanwhile", () =>
    open({}, async (view, page) => {
      await button(page, "Allow once").press("Enter");
      await page.getByRole("radio", { name: "Lite" }).focus();
      await change(view, ended("r-install", "Allowed"));
      await waitOpen(page, WHICH);
      await page.waitForTimeout(100);
      assert.equal(
        await page.evaluate(() => document.activeElement?.role ?? document.activeElement?.type),
        "radio",
      );
    }));

  test("stays on the card when the host refuses the answer", () =>
    open(
      { answers: { "approval.decide": { error: { message: "It was answered already." } } } },
      async (view, page) => {
        await button(page, "Allow once").press("Enter");
        await page.getByRole("alert").waitFor();
        await isFocused(page, ".cd-card .ui-button-answer");
        // It ends elsewhere later: no press of the person took it away.
        await page.locator("#map").focus();
        await change(view, ended("r-install", "Allowed"));
        await waitOpen(page, WHICH);
        assert.equal(await focused(page), "map");
      },
    ));
});
