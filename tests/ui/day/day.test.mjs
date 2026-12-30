// The day of all projects (docs/canvas-timeline.md section 13), at the scene `pro-day` of the
// reference: what it shows, where a press leads, and what is left of it without the host.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = async (options, run) => {
  const view = await harness.open({ scene: "pro-day", ...options });
  await view.page.locator(".tl-day-band").first().waitFor();
  await run(view, view.page);
  assert.deepEqual(view.problems, []);
  await view.close();
};
const band = (page, name) => page.locator(".tl-day-band", { hasText: name });
/** What the window shows after the day was left. */
const shown = (page) =>
  page.evaluate(async () => {
    const { project, request } = (await window.harness.app.view()).useView.getState();
    const { page } = (await window.harness.app.timeline()).useTimeline.getState();
    return { project, request, page };
  });
const readable = async (page) => {
  assert.deepEqual(await measure(page, { within: ".tl", quiet: ":disabled" }), []);
  assert.deepEqual(await measureControls(page), []);
};

describe("everything can be read, reached and named", { concurrency: 4 }, () => {
  const WINDOW = { width: 1440, height: 900 };
  for (const [language, theme, size] of [
    ["ko", "dark", WINDOW],
    ["ko", "light", WINDOW],
    ["en", "dark", WINDOW],
    ["en", "light", WINDOW],
    ["en", "dark", { width: 740, height: 700 }],
    ["ko", "light", { width: 1440, height: 420 }],
    ["en", "light", { width: 560, height: 800 }],
    ["ko", "dark", { width: 360, height: 700 }],
  ])
    test(`${language}, ${theme}, ${size.width} × ${size.height}`, () =>
      open({ language, theme, size }, async (_, page) => {
        await readable(page);
        const { width, foot } = await page.evaluate(() => ({
          width: document.querySelector(".tl-day").scrollWidth,
          foot: document.querySelector(".tl-foot").getBoundingClientRect().bottom,
        }));
        assert.ok(width <= size.width, "nothing is wider than the window");
        assert.equal(foot, size.height, "the bar stays at the bottom");
      }));

  test("with long names, and with one row in each project", () =>
    open(
      {
        language: "en",
        size: { width: 1100, height: 800 },
        change({ state, plans }) {
          for (const plan of Object.values(plans)) plan.title = "A plan with a rather long title";
          state.projects[1].name = "a-project-with-a-rather-long-name";
          state.projects[2].above = "work/customers/north";
          state.calls = state.calls.filter(({ id }) => /t1|web-1|api-1/.test(id));
        },
      },
      (_, page) => readable(page),
    ));
});

describe("what the day shows", { concurrency: 4 }, () => {
  test("counts what is below, and has a row for each conversation of today", () =>
    open({ language: "en" }, async (_, page) => {
      assert.deepEqual(await page.locator(".tl-day-sums div").allInnerTexts(), [
        ...["Projects\n3", "Agents\n12", "Waiting\n3"],
      ]);
      assert.equal(await page.locator(".tl-day-row").count(), 12);
      assert.equal(await page.locator(".tl-day-wait").count(), 3);
      assert.match(await band(page, "expense-cli").innerText(), /2 requests\s+Showing now/);
      assert.match(
        await band(page, "shop-web").innerText(),
        /Run npm run migrate\?[^]*paused 3 min/,
      );
      assert.equal(await page.locator('.tl-day-band[aria-current="true"]').count(), 1);
    }));

  test("has a space after the comma of a plan and of a step that waits", () =>
    open({ language: "en" }, async (_, page) => {
      const spaces = await page.locator(".tl-day-comma + span").evaluateAll((all) =>
        all.map((one) => {
          const range = document.createRange();
          const text = document.createTreeWalker(one, NodeFilter.SHOW_TEXT).nextNode();
          range.setStart(text, 0);
          range.setEnd(text, 1);
          return `${text.data[0]}${range.getBoundingClientRect().width > 1}`;
        }),
      );
      assert.deepEqual(spaces, Array(4).fill(" true"));
    }));

  test("has the oldest request of another project, and not one the agent works on without", () =>
    open(
      {
        language: "en",
        change({ state: { requests } }) {
          const asked = requests.find(({ id }) => id === "r-migrate");
          const newer = { ...asked, id: "r-newer", at: asked.at + 60_000 };
          newer.title = { ...asked.title, args: { command: "npm run newer" } };
          requests.unshift(newer, {
            ...newer,
            id: "r-goes-on",
            at: asked.at - 60_000,
            goesOn: true,
          });
        },
      },
      async (_, page) => {
        assert.match(await band(page, "shop-web").innerText(), /npm run migrate/);
        assert.equal(await page.locator(".tl-day-sums dd").last().innerText(), "4");
        await page.getByRole("button", { name: "Open and answer" }).click();
        assert.equal((await shown(page)).request, "r-migrate");
      },
    ));

  test("follows the plan of a project that is not on screen", () =>
    open({ language: "en" }, async (view, page) => {
      const plans = await page.evaluate(() => window.harness.sample.plans);
      const plan = plans["w-notes-api"];
      plan.title = "Another plan";
      plan.percent.value = 71;
      await view.put({}, { "w-notes-api": plan });
      await band(page, "notes-api").getByText("71%").waitFor();
      assert.match(await band(page, "notes-api").innerText(), /Another plan/);
    }));

  test("leaves out a project in which nobody worked today", () =>
    open(
      {
        change({ state, plans }) {
          const DAY = 24 * 60 * 60_000;
          plans["w-notes-api"] = null;
          for (const call of state.calls.filter(({ project }) => project === "w-notes-api"))
            Object.assign(call, {
              called: call.called - DAY,
              ended: { at: call.called, how: "closed" },
            });
          for (const call of state.calls.filter(({ project }) => project === "w-notes-api"))
            call.ended.at -= DAY;
        },
      },
      async (view, page) => {
        assert.equal(await page.locator(".tl-day-band").count(), 2);
        assert.equal(await band(page, "notes-api").count(), 0);
        const asked = (await view.calls("plan.show")).map(({ workspace }) => workspace);
        assert.ok(!asked.includes("w-notes-api"), "its plan is not asked for");
      },
    ));
});

describe("where a press leads", { concurrency: 4 }, () => {
  test("another project opens with its timeline", () =>
    open({}, async (_, page) => {
      await band(page, "notes-api").click();
      await page.locator(".tl-day").waitFor({ state: "detached" });
      assert.deepEqual(await shown(page), { project: "w-notes-api", request: null, page: null });
    }));

  test("the project on screen opens too, with the keys", () =>
    open({}, async (_, page) => {
      await band(page, "expense-cli").focus();
      await page.keyboard.press("Enter");
      await page.locator(".tl-day").waitFor({ state: "detached" });
      assert.equal((await shown(page)).project, "w-expense-cli");
    }));

  test("the keys go from each project to its button and on to the next", () =>
    open({ language: "en" }, async (_, page) => {
      await page.locator(".tl-day-band").first().focus();
      const reached = [];
      for (let i = 0; i < 4; i++) {
        reached.push(await page.evaluate(() => document.activeElement.innerText.split("\n")[0]));
        await page.keyboard.press("Tab");
      }
      assert.deepEqual(reached, ["expense-cli", "notes-api", "shop-web", "Open and answer"]);
    }));

  test("the button of a request opens this request in its project", () =>
    open({ language: "ko" }, async (_, page) => {
      await page.getByRole("button", { name: "열어서 답하기" }).click();
      await page.locator(".tl-day").waitFor({ state: "detached" });
      assert.deepEqual(await shown(page), {
        ...{ project: "w-shop-web", request: "r-migrate", page: null },
      });
    }));

  test("below the name of the project there is the same button", () =>
    open({ language: "en", size: { width: 900, height: 760 } }, async (_, page) => {
      assert.match(await band(page, "shop-web").innerText(), /1 request/);
      await page.getByRole("button", { name: "Open and answer" }).click();
      assert.equal((await shown(page)).request, "r-migrate");
    }));

  test("the bar leads back to the workbench", () =>
    open({ language: "en" }, async (_, page) => {
      await page.getByRole("button", { name: "Back to workbench" }).click();
      await page.locator(".tl-day").waitFor({ state: "detached" });
      assert.deepEqual(await shown(page), { project: "w-expense-cli", request: null, page: null });
    }));
});

test("without the host nothing can be answered, and the view says since when it heard nothing", () =>
  open({ language: "en" }, async (view, page) => {
    const now = () => page.locator(".tl-day-now").innerText();
    assert.equal(await now(), "14:31");
    await view.send({ type: "host", host: { state: "away" } });
    const button = page.getByRole("button", { name: "Open and answer" });
    await page.getByText("No updates since 14:31").waitFor();
    assert.ok(await button.isDisabled());
    // The window goes on, and what it knows does not.
    await page.clock.setFixedTime(await page.evaluate(() => Date.now() + 30 * 60_000));
    await page.waitForTimeout(1200);
    assert.equal(await now(), "14:31");
    assert.match(await band(page, "shop-web").innerText(), /paused 3 min/);
    await readable(page);
    await page.clock.setFixedTime(await page.evaluate(() => Date.now()));
    await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
    await page.getByText("No updates since").waitFor({ state: "detached" });
    assert.ok(await button.isEnabled());
    assert.equal(await now(), "15:01");
  }));
