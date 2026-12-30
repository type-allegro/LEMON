// The forms of the cards that a screen asks for: `one` for the sheet of a narrow window, `shape` for the
// large timeline and for the narrow window of Pro, and `tight` for a low window (SPEC.md 8.3 and
// chapter 12).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { dangerous } from "../asks/states.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { ALL, button, card, change, ended, openCard, sent, STILL, withCards } from "./open.ts";
import { openCards } from "./page.ts";
import { FORMS, openOf, STATES } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const WHICH = "run-csv:src/io/csv.mjs";
const open = (screen, options, run) =>
  withCards(
    harness,
    { ...openOf({ view: "ask", ways: true }, screen), answers: ALL, ...options },
    run,
  );
const ids = (page) =>
  page.locator(".cd-card").evaluateAll((all) => all.map((one) => one.dataset.request));
const boxes = (page, selector = ".cd-card") =>
  page
    .locator(selector)
    .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON()));
const three = (sample) => {
  const [first] = sample.state.requests;
  sample.state.requests.push({ ...first, id: "r-third", at: first.at + 120_000 });
};
const HASHES = { full: "", low: "#tight-low", lowest: "#tight-lowest" };
/** How high each card is with this little height. */
const heights = async (tight, change) => {
  let all;
  await open("timeline", { hash: HASHES[tight], change }, async (_view, page) => {
    all = (await boxes(page)).map(({ height }) => height);
  });
  return all;
};

describe("one", { concurrency: 4 }, () => {
  test("shows the first, then the one the head of the sheet opens, with its keys", () =>
    open("one", {}, async (view, page) => {
      assert.deepEqual(await ids(page), ["r-install"]);
      await openCard(view, WHICH);
      assert.deepEqual(await ids(page), [WHICH]);
      assert.equal(await page.locator(".cd-card .cd-pin > [aria-hidden]").innerText(), "2");
      await openCard(view, "r-install");
      await page.waitForTimeout(STILL);
      await page.keyboard.press("Alt+a");
      assert.equal((await sent(view, "approval.decide")).approval, "r-install");
    }));

  test("has the rows below it, and not the others that wait here", () =>
    open("one", { change: three }, async (view, page) => {
      await change(view, ended("r-install"));
      assert.deepEqual(await ids(page), [WHICH]);
      assert.match(await page.locator(".cd-rest").innerText(), /Allowed in Claude Code/);
      assert.equal(await page.locator(".cd-rows li").count(), 1);
    }));
});

describe("bare", { concurrency: 4 }, () => {
  test("has the two oldest beside each other, 8 px apart, and no rows", () =>
    open("bare", { change: three }, async (view, page) => {
      assert.deepEqual(await ids(page), ["r-install", WHICH]);
      const [first, second] = await boxes(page);
      assert.equal(second.left - first.right, 8);
      assert.equal(second.top, first.top);
      assert.ok(second.height < first.height, "each is as high as it needs");
      await change(view, ended("r-install"));
      assert.deepEqual(await ids(page), [WHICH, "r-third"]);
      assert.equal(await page.locator(".cd-rows").count(), 0);
    }));

  test("has no last line, and the button that shows it large", () =>
    open("bare", {}, async (_view, page) => {
      assert.equal(await page.locator(".cd-foot").count(), 0);
      assert.equal(
        await page
          .locator(".cd-who")
          .getByRole("button", { name: /^(How your answer changes the time|Compare)$/ })
          .count(),
        2,
      );
    }));

  test("Alt A answers the first of the two", () =>
    open("bare", { change: three }, async (view, page) => {
      await page.keyboard.press("Alt+a");
      assert.equal((await sent(view, "approval.decide")).approval, "r-install");
    }));

  test("the way to answer a question in own words stays", () =>
    open("bare", { view: "pick" }, async (_view, page) => {
      const kinds = page.locator('.cd-card[data-kind="question"]');
      for (let i = 0; i < (await kinds.count()); i++)
        assert.equal(await kinds.nth(i).locator(".cd-foot").count(), 1);
    }));
});

describe("low", { concurrency: 4 }, () => {
  test("is the title, the time and the buttons", () =>
    open("low", {}, async (_view, page) => {
      const [first, second] = [0, 1].map((i) => page.locator(".cd-card").nth(i));
      assert.equal(await first.locator("h3").innerText(), "Install date-fns?");
      assert.equal(await page.locator(".cd-command, .cd-foot, .cd-card p").count(), 0);
      assert.deepEqual(await first.locator(".cd-answers button").allInnerTexts(), [
        "Allow once",
        "Always",
        "Deny",
      ]);
      // A screen reader hears whose answer each is.
      assert.equal(await second.locator(".cd-answers button").count(), 2);
      await second.getByRole("button", { name: /^Codex: / }).waitFor();
      for (const { height } of await boxes(page)) assert.ok(height < 100, `${height} high`);
    }));

  test("its buttons answer, and Always and Deny open the whole card", () =>
    open("low", {}, async (view, page) => {
      await button(page, "Deny").click();
      await card(page).getByRole("textbox").waitFor();
      assert.equal(await page.locator(".cd-low").count(), 1);
      await page.keyboard.press("Escape");
      await button(page, "Always").click();
      assert.equal(await page.locator(".cd-low").count(), 1);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelectorAll(".cd-low").length === 2);
      await page.keyboard.press("Alt+a");
      assert.equal((await sent(view, "approval.decide")).approval, "r-install");
    }));

  test("is the whole card where no page has the rest", () =>
    open("low", { hash: "#low" }, async (_view, page) => {
      assert.equal(await page.locator(".cd-low").count(), 0);
      assert.equal(await page.locator(".cd-command").count(), 1);
    }));

  test("a command that cannot be undone stays whole", () =>
    open("low", { change: dangerous }, async (_view, page) => {
      assert.equal(await page.locator(".cd-danger.cd-low").count(), 0);
      assert.equal(await page.locator(".cd-danger .cd-command").count(), 1);
    }));
});

describe("tight", { concurrency: 4 }, () => {
  test("low has the content of a command that cannot be undone side by side, and is lower", async () => {
    const [full] = await heights("full", dangerous);
    const [low] = await heights("low", dangerous);
    assert.ok(low <= full - 20, `${low} instead of ${full}`);
    await open("timeline", { hash: "#tight-low", change: dangerous }, async (_view, page) => {
      const [command] = await boxes(page, ".cd-danger .cd-command");
      const [risk] = await boxes(page, ".cd-danger .cd-beside p");
      assert.ok(risk.left >= command.right, "the risk stands beside the command");
      assert.ok(risk.top < command.bottom && risk.bottom > command.top);
    });
  });

  test("low leaves the other cards as they are", async () => {
    assert.deepEqual(await heights("low"), await heights("full"));
  });

  test("lowest has the title and the time on one line, without the name and the reason", async () => {
    const full = await heights("full");
    const lowest = await heights("lowest");
    lowest.forEach((height, i) => assert.ok(height < full[i], `${height} of ${full[i]}`));
    await open("timeline", { hash: "#tight-lowest" }, async (_view, page) => {
      const first = page.locator(".cd-card").first();
      const [title] = await boxes(page, ".cd-card:first-child h3");
      const [time] = await boxes(page, ".cd-card:first-child .cd-who time");
      assert.ok(time.left >= title.right && time.top < title.bottom && time.bottom > title.top);
      assert.equal(await first.locator("p").count(), 0);
      assert.equal(await first.locator(".cd-command").count(), 1);
      // The name is there for a screen reader alone.
      const name = first.locator(".cd-who .ui-unseen", { hasText: "Claude Code" });
      assert.ok((await name.count()) > 0);
    });
  });

  test("lowest includes what low does", async () => {
    assert.deepEqual((await heights("lowest", dangerous))[0], (await heights("low", dangerous))[0]);
  });
});

test("the forms of the timeline mean nothing in the canvas", () =>
  open("canvas", { hash: "#bare,tight-lowest,ways" }, async (_view, page) => {
    assert.equal(await page.locator(".cd-bare, .cd-tight, .cd-line").count(), 0);
    assert.equal(await page.locator(".cd-foot").count(), 2);
  }));

test("every card says its request and its kind", async () => {
  for (const screen of ["canvas", "timeline", ...FORMS])
    await open(screen, {}, async (_view, page) => {
      const all = await page
        .locator(".cd-card")
        .evaluateAll((some) => some.map(({ dataset }) => [dataset.request, dataset.kind]));
      const both = [
        ["r-install", "tool"],
        [WHICH, "conflict"],
      ];
      assert.deepEqual(all, screen === "one" ? both.slice(0, 1) : both);
    });
});

/** Their way begins in the last line, which these forms do not have: the page beside them has it. */
const NOT_THERE = ["danger-deny (bare)", "pick-own (bare)", "pick-own (low)"];
/** Those whose parts stand elsewhere in one of the forms, and one of each kind. */
const MEASURED = [
  "allow-ways",
  "always",
  "deny",
  "danger",
  "danger-deny",
  "edit",
  "server",
  "questions",
  "question-two",
  "pick",
  "pick-own",
  "plan",
  "plan-return",
  "apply",
  "apply-blocked",
  "cursor",
];
for (const [language, theme] of [
  ["en", "light"],
  ["ko", "dark"],
])
  describe(`measured: ${language}, ${theme}`, { concurrency: 3 }, () => {
    for (const state of STATES.filter(({ name }) => MEASURED.includes(name)))
      for (const screen of FORMS.filter((form) => !NOT_THERE.includes(`${state.name} (${form})`)))
        test(`${state.name} (${screen})`, async () => {
          const view = await openCards(harness, { ...openOf(state, screen), language, theme });
          try {
            await state.before?.(view);
            await view.page.waitForTimeout(STILL);
            const within = ".page-side";
            assert.deepEqual(await measure(view.page, { within, quiet: ":disabled" }), []);
            assert.deepEqual(await measureControls(view.page, { within }), []);
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
  });
