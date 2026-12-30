// The timeline of a project nobody called (SPEC.md chapter 10), at the scene `pro-before` of the
// reference: how to call from each agent, and the way to the settings while none can.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = async (options, run) => {
  const view = await harness.open({ scene: "pro-before", ...options });
  await view.page.locator(".tl-before").waitFor();
  await run(view, view.page);
  assert.deepEqual(view.problems, []);
  await view.close();
};
const without =
  (...agents) =>
  (sample) => {
    for (const one of sample.agents) if (agents.includes(one.agent)) one.connected = "no";
  };
const readable = async (page) => {
  assert.deepEqual(await measure(page, { within: ".tl" }), []);
  assert.deepEqual(await measureControls(page), []);
};
const ALL = ["claude-code", "codex", "cursor"];

describe("everything can be read, reached and named", { concurrency: 4 }, () => {
  const WINDOW = { width: 1440, height: 900 };
  for (const [language, theme, size, change] of [
    ["ko", "dark", WINDOW],
    ["ko", "light", WINDOW],
    ["en", "dark", WINDOW],
    ["en", "light", WINDOW],
    ["en", "light", { width: 740, height: 700 }, without("codex")],
    ["ko", "dark", { width: 360, height: 700 }],
    ["en", "dark", { width: 480, height: 900 }, without(...ALL)],
  ])
    test(`${language}, ${theme}, ${size.width} wide${change ? ", not connected" : ""}`, () =>
      open({ language, theme, size, change }, (_, page) => readable(page)));

  test("in a low window the ways to call are scrolled to", () =>
    open({ language: "en", size: { width: 1440, height: 330 } }, async (_, page) => {
      const button = page.getByRole("button", { name: "Copy $lemon app" });
      await button.scrollIntoViewIfNeeded();
      const { y, height } = await button.boundingBox();
      assert.ok(y > 44 && y + height <= 330);
    }));
});

test("a press on the words of an agent copies them", () =>
  open({ language: "en" }, async (view, page) => {
    assert.deepEqual(await page.locator(".tl-before li").allInnerTexts(), [
      ...["Claude Code\n/lemon app", "Codex\n$lemon app"],
    ]);
    await page.getByRole("button", { name: "Copy $lemon app" }).click();
    await page.getByRole("button", { name: "Copy /lemon app" }).click();
    const copied = (await view.acts("copy")).map(({ text }) => text);
    assert.deepEqual(copied, ["$lemon app", "/lemon app"]);
  }));

test("an agent that is not connected has the way to the settings in the place of its words", () =>
  open({ language: "en", change: without("codex") }, async (_, page) => {
    await page.getByRole("button", { name: "Connect Codex" }).click();
    await page.getByRole("dialog").waitFor();
  }));

test("without a connected agent the screen says so and leads to the settings", () =>
  open({ language: "ko", change: without(...ALL) }, async (_, page) => {
    await page.getByRole("heading", { name: "연결된 에이전트가 없습니다" }).waitFor();
    assert.equal(await page.locator(".tl-before li").count(), 0);
    await page.getByRole("button", { name: "에이전트 연결" }).click();
    await page.getByRole("dialog").waitFor();
  }));

test("a window without a project, as after a new installation, says how to call too", async () => {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 424, height: 800 },
  ]) {
    const view = await harness.open({
      address: "pro:first",
      settings: { screens: { lite: "canvas", pro: "timeline" } },
      language: "en",
      size,
      // The sample of the drafts has requests of projects it does not list there.
      change: (sample) => void (sample.state.requests = []),
    });
    await view.page.locator(".tl-before").waitFor();
    assert.deepEqual(await view.page.locator(".tl-before li").allInnerTexts(), [
      ...["Claude Code\n/lemon app", "Codex\n$lemon app"],
    ]);
    // No tabs and no status row, as for a project nobody called.
    assert.equal(await view.page.locator(".tl-tabs, .tl-tabs-below, .tl-sbar").count(), 0);
    await readable(view.page);
    assert.deepEqual(view.problems, []);
    await view.close();
  }
});

test("the first call of a conversation begins the timeline", () =>
  open({}, async (view, page) => {
    const call = {
      ...{ id: "codex/new", project: "w-expense-cli", origin: "called", run: null, agent: "codex" },
      ...{ conversation: "new", session: 1, title: "New", state: "working" },
      ...{
        called: await page.evaluate(() => Date.now()),
        ended: null,
        resume: null,
        reading: null,
        reach: { by: "hooks", send: "tool", why: null, hold: null },
      },
    };
    await view.put({ calls: [call] });
    await page.locator(".tl-before").waitFor({ state: "detached" });
  }));
