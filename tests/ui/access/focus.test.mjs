// Where the focus is when something else happens than the person pressed (docs/desktop.md sections 7.6,
// 7.12 and 15.4): a request ends under the hands, another one arrives, a row goes away, a layer
// closes. It is never lost, and nothing is answered that the person did not mean.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import * as day from "./events.ts";
import { FUNCTIONS } from "./functions.ts";
import { addressIn, lineIn, stepsIn } from "./line.ts";
import { walker } from "./walker.ts";
import { openShot, WINDOWS } from "./windows.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** `open`: how to open the harness, or the name of a window of the table. */
async function inWindow(open, run) {
  const shot = WINDOWS.find(({ name }) => name === open);
  const view = await (shot ? openShot(harness, shot) : harness.open(open));
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const both = (name, run, open = {}) => {
  for (const address of ["lite:ask", "pro:ask"])
    test(`${name} (${address.split(":")[0]})`, () => inWindow({ address, ...open }, run));
};
const pause = (page, ms = 300) => page.waitForTimeout(ms);
/** What has the focus, in words, and whether it is in the window. */
const focused = (page) =>
  page.evaluate(() => {
    const one = document.activeElement;
    if (!one || one === document.body) return "nothing";
    const marked = document.getElementById(one.getAttribute("aria-activedescendant") ?? "");
    const at = marked ?? one;
    const name = at.getAttribute("aria-label") ?? at.textContent.trim().replace(/\s+/g, " ");
    return `${at.getAttribute("role") ?? at.tagName.toLowerCase()} ${name.slice(0, 60)}`;
  });
const isHeld = async (page, what) =>
  assert.notEqual(await focused(page), "nothing", `the focus is lost after ${what}`);
const byName = (page, role, name, exact = typeof name === "string") =>
  page.getByRole(role, { name, exact }).first();
/** With Tab, until the keys are on a step of the map of Lite. */
async function tabToStep(page) {
  const steps = byName(page, "region", "Plan").getByRole("listitem");
  await steps.first().waitFor({ state: "attached" });
  for (let i = 0; i < 40; i += 1) {
    if (await steps.evaluateAll((all) => all.some((one) => one.contains(document.activeElement))))
      return focused(page);
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab does not come to a step");
}
/** With Tab, as a person comes to it. */
async function tabTo(page, locator) {
  await locator.waitFor();
  for (let i = 0; i < 120; i += 1) {
    if (await locator.evaluate((one) => one === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab does not come to it");
}
const DONE = { result: { ok: true } };
const allow = (page) => byName(page, "button", /^Allow once/);

describe("a request changes while the person is at it", { concurrency: 4 }, () => {
  both("it ends by itself while the focus is on its button", async (view, page) => {
    await tabTo(page, allow(page));
    await day.endRequests(view, [day.INSTALL], "Allowed in Claude Code");
    await day.forgetRequests(view, [day.INSTALL]);
    await pause(page);
    await isHeld(page, "the request ended");
  });

  both("the last one ends by itself while the focus is on its button", async (view, page) => {
    await day.forgetRequests(view, [day.WHICH]);
    await tabTo(page, allow(page));
    await day.endRequests(view, [day.INSTALL], "Allowed in Claude Code");
    await day.forgetRequests(view, [day.INSTALL]);
    await pause(page, 600);
    await isHeld(page, "the last request ended");
  });

  both("it ends by itself while the person writes a reason", async (view, page) => {
    await tabTo(page, byName(page, "button", /^Deny/));
    await page.keyboard.press("Enter");
    await pause(page, 100);
    await page.keyboard.type("Not now");
    await day.endRequests(view, [day.INSTALL], "Allowed in Claude Code");
    await day.forgetRequests(view, [day.INSTALL]);
    await pause(page);
    await isHeld(page, "the request ended");
    assert.deepEqual(await view.calls("approval.decide"), []);
  });

  both(
    "Enter twice within 0.7 s answers one request",
    async (view, page) => {
      await day.bringRequests(view, ["Run the tests?"]);
      await tabTo(page, allow(page));
      await page.keyboard.press("Enter");
      await day.endRequests(view, [day.INSTALL], "Allowed", { how: "allowed", by: "window" });
      await day.forgetRequests(view, [day.INSTALL]);
      await page.keyboard.press("Enter");
      await pause(page, 50);
      await page.keyboard.press("Enter");
      await pause(page, 100);
      const asked = await view.calls("approval.decide");
      assert.equal(asked.length, 1, JSON.stringify(asked));
      assert.deepEqual(await view.calls("coderun.resolve"), []);
      await isHeld(page, "the answer");
    },
    { answers: { "approval.decide": DONE, "coderun.resolve": DONE } },
  );

  both("another one arrives while the person writes a reason", async (view, page) => {
    await tabTo(page, byName(page, "button", /^Deny/));
    await page.keyboard.press("Enter");
    await pause(page, 100);
    await page.keyboard.type("Use the ");
    const at = await focused(page);
    await day.bringRequests(view, ["Run the tests?"]);
    await pause(page);
    assert.equal(await focused(page), at);
    await page.keyboard.type("date module");
    const text = await page.evaluate(() => document.activeElement.value);
    assert.equal(text, "Use the date module");
  });

  both("the row of another request goes away while the keys are on it", async (view, page) => {
    await tabTo(page, byName(page, "button", /^What day is 03\/04\/2026\?/, false));
    await day.endRequests(view, [day.WHICH], "Chosen in Codex", {
      how: "answered",
      by: "terminal",
    });
    await day.forgetRequests(view, [day.WHICH]);
    await pause(page);
    await isHeld(page, "the row went away");
  });
});

describe("something else changes under the hands", { concurrency: 4 }, () => {
  test("a step the keys are on is dropped from the plan", () =>
    inWindow({ address: "lite:ask" }, async (view, page) => {
      const at = await tabToStep(page);
      await day.changeSteps(view, (step) => (at.startsWith(`button ${step.name}`) ? null : step));
      await pause(page, 500);
      await isHeld(page, "the step went away");
    }));

  test("the plan changes and the keys stay on their step", () =>
    inWindow({ address: "lite:ask" }, async (view, page) => {
      const at = await tabToStep(page);
      await day.changeSteps(view, (step) =>
        step.state === "doing" ? { ...step, now: "Else" } : step,
      );
      await pause(page, 500);
      assert.equal(await focused(page), at);
    }));

  test("the host is back while the focus is on the button that starts it", () =>
    inWindow("lite-stopped", async (view, page) => {
      await tabTo(page, byName(page, "button", "Start again"));
      await page.keyboard.press("Enter");
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await pause(page);
      await isHeld(page, "the line about the host went away");
    }));

  test("the focused row of a long list leaves the drawn part and comes back", () =>
    inWindow({ address: "pro:far" }, async (_view, page) => {
      const tree = byName(page, "tree", "Files");
      await tabTo(page, tree);
      for (let i = 0; i < 3; i += 1) await page.keyboard.press("ArrowDown");
      const at = await focused(page);
      const scroll = (to) =>
        tree.evaluate((one, to) => {
          const all = [one, ...one.querySelectorAll("*")];
          for (let up = one.parentElement; up; up = up.parentElement) all.push(up);
          const box = all.find((each) => each.scrollHeight > each.clientHeight + 40);
          const was = box.scrollTop;
          box.scrollTop = to ?? box.scrollHeight;
          return was;
        }, to);
      const was = await scroll(null);
      await pause(page, 150);
      await isHeld(page, "the row was scrolled away");
      await scroll(was);
      await pause(page, 150);
      assert.equal(await focused(page), at);
      await scroll(null);
      await pause(page, 150);
      // The next arrow goes on from where the keys are, and that is brought back into view.
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowDown");
      await pause(page, 150);
      assert.equal(await focused(page), at);
    }));
});

describe("a layer gives the focus back to what opened it", { concurrency: 4 }, () => {
  const LAYERS = [
    ["the menu of the projects", "pro:ask", ["button", /^Project: /], "menu"],
    ["the menu of the branches", "pro:ask", ["button", /^Branch: /], "menu"],
    ["the filter of the files", "pro:ask", ["button", "Filter the files"], "menu"],
    ["more for the files", "pro:ask", ["button", "More for the files"], "menu"],
    ["what is always allowed", "lite:ask", ["button", "Always"], "menu"],
    ["the settings", "lite:ask", ["button", "Settings"], "dialog"],
    ["the settings in Pro", "pro:ask", ["button", "Settings"], "dialog"],
  ];
  for (const [name, address, [role, called], layer] of LAYERS)
    test(name, () =>
      inWindow({ address }, async (_view, page) => {
        const button = byName(page, role, called);
        await tabTo(page, button);
        await page.keyboard.press("Enter");
        await page.getByRole(layer).first().waitFor();
        await pause(page, 100);
        await page.keyboard.press("Escape");
        await page.getByRole(layer).first().waitFor({ state: "detached" });
        await pause(page, 100);
        assert.ok(await button.evaluate((one) => one === document.activeElement));
      }),
    );

  for (const keys of ["Control+k", "Control+n", "Control+,"])
    test(`what ${keys} opens`, () =>
      inWindow({ address: "pro:ask" }, async (_view, page) => {
        const button = byName(page, "button", /^Deny/);
        await tabTo(page, button);
        await page.keyboard.press(keys);
        const layer = page.getByRole("dialog").first();
        await layer.waitFor();
        await pause(page, 100);
        await page.keyboard.press("Escape");
        await layer.waitFor({ state: "detached" });
        await pause(page, 100);
        assert.ok(await button.evaluate((one) => one === document.activeElement));
      }));

  test("Escape in a menu inside a dialog closes the menu alone", () =>
    inWindow({ address: "pro:ask" }, async (_view, page) => {
      await page.keyboard.press("Control+n");
      const dialog = page.getByRole("dialog", { name: "New task" });
      await dialog.waitFor();
      const agent = byName(page, "button", "Claude Code");
      await tabTo(page, agent);
      await page.keyboard.press("Enter");
      await page.getByRole("menu").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      await pause(page, 100);
      assert.ok(await dialog.isVisible());
      assert.ok(await agent.evaluate((one) => one === document.activeElement));
    }));
});

describe("a letter that is still being composed does nothing else", { concurrency: 4 }, () => {
  /** A key as an input method sends it. Chromium marks the first one only with the number 229. */
  const compose = (page, key, isComposing) =>
    page.evaluate(
      ({ key, isComposing }) => {
        const press = {
          key,
          code: key,
          isComposing,
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        };
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", press));
      },
      { key, isComposing },
    );
  for (const [sign, isComposing] of [
    ["isComposing", true],
    ["key code 229", false],
  ]) {
    both(`Enter and Escape in the reason, ${sign}`, async (view, page) => {
      await view.answer("approval.decide", DONE);
      await tabTo(page, byName(page, "button", /^Deny/));
      await page.keyboard.press("Enter");
      await pause(page, 100);
      await page.keyboard.type("Not now");
      const at = await focused(page);
      await compose(page, "Enter", isComposing);
      await compose(page, "Escape", isComposing);
      await pause(page, 100);
      assert.deepEqual(await view.calls("approval.decide"), []);
      assert.equal(await focused(page), at);
    });

    test(`Enter in the finder, ${sign}`, () =>
      inWindow({ address: "pro:ask" }, async (_view, page) => {
        await page.keyboard.press("Control+k");
        await page.getByRole("dialog").waitFor();
        await page.keyboard.type("store");
        await pause(page);
        for (const key of ["Enter", "ArrowDown", "Escape"]) await compose(page, key, isComposing);
        await pause(page, 100);
        assert.ok(await page.getByRole("dialog").isVisible());
      }));

    test(`Escape in the text of a new task, ${sign}`, () =>
      inWindow({ address: "pro:ask" }, async (_view, page) => {
        await page.keyboard.press("Control+n");
        await page.getByRole("dialog").waitFor();
        await page.keyboard.press("Tab");
        await page.getByRole("dialog").getByRole("textbox").first().focus();
        await page.keyboard.type("May");
        await compose(page, "Escape", isComposing);
        await pause(page, 100);
        assert.ok(await page.getByRole("dialog").isVisible());
      }));

    test(`Enter in the words of an own answer, ${sign}`, () =>
      inWindow("lite-question", async (view, page) => {
        await view.answer("approval.decide", DONE);
        await view.answer("question.answer", DONE);
        await tabTo(page, page.getByRole("textbox").first());
        await page.keyboard.type("May");
        await compose(page, "Enter", isComposing);
        await pause(page, 100);
        const sent = [
          ...(await view.calls("approval.decide")),
          ...(await view.calls("question.answer")),
        ];
        assert.deepEqual(sent, []);
      }));
  }
});

describe("a list in which an entry is marked has no ring of its own", { concurrency: 4 }, () => {
  /** One line for each of them: the tree, the map, the events, what changed since then, the licenses. */
  const LISTS = [
    "Select a file",
    "Go from file to file on the map",
    "Go to an event of the list",
    "Go to a file that changed since then",
    "Read a license",
  ];
  for (const name of LISTS)
    test(name, async () => {
      const line = FUNCTIONS.find((one) => one.name === name);
      assert.ok(line, `functions.ts has no line ${name}`);
      const { way, end } = lineIn(line, false);
      await inWindow({ ...line.open, address: addressIn(line, "pro") }, async (view) => {
        const walk = await walker(view, end);
        await walk.go(stepsIn(way, false));
        assert.deepEqual(
          walk.wrong.filter(({ what }) => what === "wholeRing").map(({ at }) => at),
          [],
        );
      });
    });
});
