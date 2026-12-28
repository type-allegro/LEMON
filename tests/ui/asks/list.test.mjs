// The requests as a list (docs/desktop.md sections 7.8, 7.12, 10.4 and 15.4): which one is open, what
// stays when others come and go, and where the focus is.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { openAsks } from "./page.ts";
import { asideAway } from "./states.ts";
import { inTerminal } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const TAKEN = { result: {} };
const withAsks = async (options, run) => {
  const view = await openAsks(harness, {
    answers: { "approval.decide": TAKEN, "coderun.resolve": TAKEN },
    ...options,
  });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const open = (page) => page.locator(".asks-card").getAttribute("data-request");
const waitOpen = (page, id) => page.locator(`.asks-card[data-request="${id}"]`).waitFor();
const rows = (page) =>
  page
    .locator(".asks-row [data-request]")
    .evaluateAll((all) => all.map((one) => one.dataset.request));
const requestsOf = (page) => page.evaluate(() => window.harness.sample.state.requests);
/** Changes the requests as the host does, with the news of it, and waits until they are there. */
const change = async (view, make) => {
  const requests = make(await requestsOf(view.page));
  await view.put({ requests });
  await view.page.waitForFunction(
    (seq) => window.harness.log.filter(({ method }) => method === "app.state").length >= seq,
    1,
  );
  await view.page.waitForTimeout(50);
};
const ended =
  (id, text = "Allowed in Claude Code") =>
  (all) =>
    all.map((one) =>
      one.id === id
        ? {
            ...one,
            state: "ended",
            can: [],
            ended: {
              at: one.at,
              how: "allowed",
              by: "terminal",
              text: { code: "x", args: {}, text },
            },
          }
        : one,
    );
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

describe("the open one", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    test(`is the oldest; a press on a row opens that one and closes the first (${mode})`, () =>
      withAsks({ address: `${mode}:ask` }, async (_view, page) => {
        assert.equal(await open(page), "r-install");
        assert.deepEqual(await rows(page), [WHICH]);
        await page.locator("button.asks-row").click();
        await waitOpen(page, WHICH);
        assert.deepEqual(await rows(page), ["r-install"]);
        await page.waitForFunction(
          (which) => document.activeElement?.dataset.request === which,
          WHICH,
        );
      }));

  test("ends: it says how as a row, and the next one opens without taking the focus", () =>
    withAsks({}, async (view, page) => {
      await page.locator("#map").focus();
      await change(view, ended("r-install"));
      await waitOpen(page, WHICH);
      const row = page.locator(".asks-rest");
      assert.match(await row.innerText(), /Install date-fns\?\s+Allowed in Claude Code/);
      assert.equal(await row.locator("button").count(), 0);
      assert.equal(await focused(page), "map");
      await change(view, without("r-install"));
      assert.equal(await row.count(), 0);
    }));

  test("stays the same one, at the same place, when new ones come", () =>
    withAsks({}, async (view, page) => {
      const allow = page.locator(".asks-foot button").first();
      const before = await allow.boundingBox();
      await change(view, newer(12));
      assert.equal(await page.locator("button.asks-row").count(), 13);
      assert.deepEqual(await allow.boundingBox(), before);
      assert.equal(await open(page), "r-install");
      // They scroll below the card, whose buttons stay.
      await page.locator("button.asks-row").last().scrollIntoViewIfNeeded();
      assert.deepEqual(await allow.boundingBox(), before);
    }));

  test("stays while the person types, also when an older one appears", () =>
    withAsks({}, async (view, page) => {
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Use No");
      await change(view, (all) => [{ ...all[0], id: "r-older", at: all[0].at - 60_000 }, ...all]);
      assert.equal(await open(page), "r-install");
      await page.keyboard.type("de");
      assert.equal(await page.getByRole("textbox").inputValue(), "Use Node");
    }));
});

describe("the terminal", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    test(`a request that waits there has no buttons and says so (${mode})`, () =>
      withAsks({ address: `${mode}:terminal`, change: inTerminal }, async (_view, page) => {
        assert.equal(await page.locator(".asks button").count(), 0);
        assert.ok(await page.getByText("Waiting in Codex").isVisible());
        assert.ok(await page.getByText("Allowed in Claude Code").isVisible());
      }));

  test("a sub-agent is named with its agent", () =>
    withAsks(
      {
        change: (sample) => {
          sample.state.requests[0].subagent = "Explore";
        },
      },
      async (view, page) => {
        assert.equal(
          await page.locator(".asks-card .asks-who").innerText(),
          "Claude Code, Explore",
        );
        await change(view, ([first, ...others]) => [{ ...first, subagent: "" }, ...others]);
        await page.getByText("Claude Code, sub-agent").waitFor();
      },
    ));
});

describe("a request of another project", { concurrency: 4 }, () => {
  const saysOf = async (page, places) => {
    await page.locator(places).first().waitFor();
    const all = await page.locator(places).allInnerTexts();
    return all.map((text) => text.replace(/\s+/g, " "));
  };
  const inShop = (sample) => {
    for (const one of sample.state.requests) one.project = "w-shop-web";
    sample.state.requests[0].subagent = "Explore";
  };
  for (const mode of ["lite", "pro"])
    test(`names it on its card and in its row, and not one of the project on screen (${mode})`, () =>
      withAsks({ address: `${mode}:ask`, change: inShop }, async (view, page) => {
        assert.deepEqual(await saysOf(page, ".asks-who"), [
          "Project shop-web Claude Code, Explore",
          "Project shop-web Codex, Claude Code",
        ]);
        await change(view, (all) => all.map((one) => ({ ...one, project: "w-expense-cli" })));
        await page.waitForFunction(() => document.querySelector(".asks-project") === null);
      }));

  test("a short name is whole beside the longest words of an instruction", () => {
    const words = "Recurring expenses that come back every second month, with a reminder before it";
    const change = (sample) => {
      const [first] = sample.state.requests;
      Object.assign(first, {
        project: "w-shop-web",
        title: { ...first.title, args: { title: words } },
      });
      sample.state.requests.push({ ...first, id: "r-other", at: first.at + 1 });
    };
    return withAsks({ address: "lite:apply", change }, async (_view, page) => {
      const names = page.locator(".asks-project > .ui-cut");
      await names.first().waitFor();
      const each = await names.evaluateAll((all) =>
        all.map((one) => [one.textContent, one.scrollWidth <= one.clientWidth]),
      );
      assert.deepEqual(each, [
        ["shop-web", true],
        ["shop-web", true],
      ]);
      // The words give way instead.
      const cut = await page
        .locator(".asks-who > .ui-cut")
        .evaluateAll((all) =>
          all.map((one) => [one.textContent, one.scrollWidth > one.clientWidth]),
        );
      assert.deepEqual(cut, [
        [words, true],
        [words, true],
      ]);
    });
  });

  test("one that waits in the terminal names it too", () =>
    withAsks(
      {
        address: "lite:terminal",
        change: (sample) => {
          inTerminal(sample);
          inShop(sample);
        },
      },
      async (_view, page) => {
        const names = await saysOf(page, ".asks-rest .asks-project");
        assert.deepEqual([...new Set(names)], ["Project shop-web"]);
      },
    ));
});

describe("what was typed", { concurrency: 4 }, () => {
  test("stays when the panel closes and when the mode changes, and goes with its request", () =>
    withAsks({}, async (view, page) => {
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
      await page.locator(".page-pro").waitFor();
      assert.equal(await field.inputValue(), "Use Node");
      await change(view, without("r-install"));
      await waitOpen(page, WHICH);
      const typed = await page.evaluate(() => Object.keys(window.useView.getState().typed));
      assert.deepEqual(
        typed.filter((name) => name.includes("r-install")),
        [],
      );
    }));

  test("stays with each request when another one is opened", () =>
    withAsks({}, async (_view, page) => {
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Use Node");
      await page.locator("button.asks-row").click();
      await waitOpen(page, WHICH);
      await page.getByRole("textbox").fill("Neither");
      await page.locator("button.asks-row").click();
      await waitOpen(page, "r-install");
      assert.equal(await page.getByRole("textbox").inputValue(), "Use Node");
      await page.locator("button.asks-row").click();
      assert.equal(await page.getByRole("textbox").inputValue(), "Neither");
    }));
});

describe("a question that only the terminal has", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    test(`is a line without buttons, below the open one (${mode})`, () =>
      withAsks({ address: `${mode}:ask`, change: asideAway }, async (view, page) => {
        assert.equal(await open(page), "r-install");
        const line = page.locator(".asks-rest").first();
        assert.match(await line.innerText(), /report of all months[^]*Waiting in Codex/);
        assert.equal(await line.locator("button").count(), 0);
        // The daemon has the conversation again: it is the oldest that can be answered here.
        await change(view, (all) =>
          all.map((one) =>
            one.id === "r-aside" ? { ...one, where: "both", can: ["answer"] } : one,
          ),
        );
        await waitOpen(page, "r-aside");
        assert.deepEqual(await rows(page), ["r-install", WHICH]);
      }));
});

describe("the focus after an answer", { concurrency: 4 }, () => {
  test("goes to the next card when the host says the request is over, then to the map", () =>
    withAsks({}, async (view, page) => {
      await page.getByRole("button", { name: "Allow once" }).press("Enter");
      await change(view, ended("r-install", "Allowed"));
      await waitOpen(page, WHICH);
      await page.waitForFunction(
        (which) => document.activeElement?.dataset.request === which,
        WHICH,
      );
      await page.waitForTimeout(750);
      await page.getByRole("button", { name: "Choose 3 April" }).press("Enter");
      await change(view, () => []);
      await page.waitForFunction(() => document.activeElement?.id === "map");
    }));

  test("stays where the person went meanwhile", () =>
    withAsks({}, async (view, page) => {
      await page.getByRole("button", { name: "Allow once" }).press("Enter");
      await page.getByRole("radio", { name: "Lite" }).focus();
      await change(view, ended("r-install", "Allowed"));
      await waitOpen(page, WHICH);
      await page.waitForTimeout(100);
      assert.equal(
        await page.evaluate(() => document.activeElement?.role ?? document.activeElement?.type),
        "radio",
      );
    }));

  test("a screen reader hears a new request once, with its agent and title", () =>
    withAsks({}, async (view, page) => {
      await page.evaluate(() => {
        window.heard = [];
        new MutationObserver((all) => {
          for (const { target, addedNodes } of all)
            for (const node of addedNodes)
              if (target.closest?.("[aria-live], [role=status], [role=alert]"))
                window.heard.push(node.textContent);
        }).observe(document.body, { childList: true, subtree: true });
      });
      await change(view, newer());
      await page.waitForTimeout(300);
      const heard = await page.evaluate(() =>
        window.heard.filter((text) => text.includes("Another one")),
      );
      assert.equal(heard.length, 1);
      assert.match(heard[0], /Claude Code.*Another one 0/);
    }));
});
