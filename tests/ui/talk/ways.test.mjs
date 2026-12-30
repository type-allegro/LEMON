// The ways to the tab `Conversation` (docs/inside.md section 3): `Ctrl L`, the status row, `Message` at a
// step and the foot of a narrow window, from wherever the person is. And that nothing in the timeline
// copies words for an agent any more.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { settled, withBench } from "../bench/open.ts";
import { time } from "../story/engine.ts";
import { chosen, CLAUDE, CODEX, COPY_B, NARROW, openTalk } from "./scenes.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
const open = (options, run) =>
  withBench(harness, { scene: "pro-now", language: "en", theme: "dark", ...options }, run);
/** The conversation of the tab, once it is there. */
const talkOf = async (page) => {
  const field = page.locator(".tl-talk [data-say]");
  await field.waitFor({ state: "attached" });
  return field.getAttribute("data-say");
};
const focusOn = (page) => page.evaluate(() => document.activeElement.className);

describe("Ctrl L", AT_ONCE, () => {
  /** What the person has on screen, by what is chosen in the timeline. */
  const FROM = {
    "the workbench": {},
    "the large timeline": { wide: true },
    "the page of a step": { page: "step", step: "b2" },
    "the view of a changed plan": { page: "drift" },
    "the tab of the changes": { tab: "changes" },
    "the tab of the flow": { tab: "flow" },
    "an earlier moment": { at: time(30), from: time(0) },
  };
  for (const [name, change] of Object.entries(FROM))
    test(`leads from ${name} to the conversation that is followed`, () =>
      open({}, async (view, page) => {
        await chosen(view, { call: CODEX, ...change });
        await settled(view);
        await page.keyboard.press("Control+l");
        assert.equal(await talkOf(page), CLAUDE);
        const now = await chosen(view);
        assert.deepEqual(
          [now.tab, now.page, now.wide, now.at, now.playing, now.right, now.call],
          ["time", null, false, null, false, "talk", null],
        );
        assert.equal(await page.locator(".tl-bench .tl-right .tl-talk").count(), 1);
        // The person is about to write: the caret is in the field of that conversation.
        await page.waitForFunction(() =>
          document.activeElement.matches(".tl-talk [data-say] textarea"),
        );
      }));

  test("gives the focus to the messages of a conversation that takes none", () =>
    open(
      {
        change: ({ state }) => {
          const followed = state.calls.find(({ id }) => id === CLAUDE);
          followed.reach = { by: "none", send: "never", why: null, hold: null };
        },
      },
      async (view, page) => {
        await page.keyboard.press("Control+l");
        assert.equal(await talkOf(page), CLAUDE);
        assert.equal(await page.locator(".tl-talk [data-say] textarea").count(), 0);
        await page.waitForFunction(() => document.activeElement.closest(".tl-talk"));
        assert.equal(await focusOn(page), "tl-talk-list");
      },
    ));

  test("puts the caret into the field, also from another field", () =>
    open({}, async (view, page) => {
      await chosen(view, { right: "talk" });
      await page.locator(".tl-talk [data-say] textarea").waitFor();
      await page.evaluate(() => {
        const other = document.createElement("input");
        document.querySelector(".tl-viewer").append(other);
        other.focus();
      });
      await page.keyboard.press("Control+l");
      await page.waitForFunction(() => document.activeElement.matches("[data-say] textarea"));
      // A press that does not ask for it leaves the caret alone.
      await page.locator(".tl-sbar").getByRole("button").first().click();
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "BUTTON");
    }));

  test("does nothing in a project nobody called yet", () =>
    open({ scene: "pro-before" }, async (view, page) => {
      await page.keyboard.press("Control+l");
      assert.equal((await chosen(view)).right, "turn");
      assert.equal(await page.locator(".tl-talk").count(), 0);
    }));
});

describe("the other ways", AT_ONCE, () => {
  test("a conversation of the status row opens its own", () =>
    open({}, async (view, page) => {
      const agents = page
        .locator(".tl-sbar")
        .getByRole("button", { name: /^(Claude|Codex|Cursor) / });
      const names = await agents.allInnerTexts();
      assert.equal(names.length, 3);
      await agents.nth(1).click();
      assert.match(await talkOf(page), /^codex\//);
      await agents.nth(2).click();
      await page.locator('.tl-talk [data-say^="cursor/"]').waitFor({ state: "attached" });
      // From a view that lies over the workbench as well.
      await chosen(view, { page: null, tab: "changes" });
      await agents.nth(1).click();
      assert.match(await talkOf(page), /^codex\//);
      assert.deepEqual(await view.acts("copy"), []);
    }));

  test("the tab of a step has `Message`, which opens the conversation of the step", () =>
    open({}, async (view, page) => {
      await chosen(view, { right: "step", step: "c2" });
      await page.getByRole("button", { name: "Message", exact: true }).click();
      assert.equal(await talkOf(page), COPY_B);
      // A step nobody began has none to write to.
      const { steps } = await page.evaluate(() => {
        const [plan] = Object.values(window.harness.sample.plans).filter(Boolean);
        return {
          steps: plan.steps.filter(({ owners }) => owners.length === 0).map(({ id }) => id),
        };
      });
      if (steps.length > 0) {
        await chosen(view, { right: "step", step: steps[0] });
        await page.locator(".tl-sinfo").waitFor();
        assert.equal(await page.getByRole("button", { name: "Message", exact: true }).count(), 0);
      }
    }));

  test("is not there at an earlier moment, whose column tells of that moment", () =>
    open({}, async (view, page) => {
      await chosen(view, { right: "talk", at: time(30) });
      await page.locator(".tl-right .tl-rw").waitFor();
      assert.equal(await page.locator(".tl-talk").count(), 0);
      assert.equal(await page.getByRole("tab", { name: "Conversation" }).count(), 0);
      await chosen(view, { at: null });
      await page.locator(".tl-talk").waitFor();
    }));
});

describe("a narrow window", AT_ONCE, () => {
  const foot = (page) => page.locator(".tl-tabs-below");
  const inNarrow = (options, run) => open({ size: NARROW, ...options }, run);

  for (const [language, name] of [
    ["en", "Conversation"],
    ["ko", "대화"],
  ])
    test(`has it as a view of its own, reached from its foot, in ${language}`, () =>
      inNarrow({ language }, async (view, page) => {
        const entry = foot(page).getByRole("button", { name, exact: true });
        await entry.click();
        await page.locator("main.tl-talk-page .tl-talk").waitFor();
        assert.equal((await chosen(view)).page, "talk");
        assert.equal(await entry.getAttribute("aria-current"), "page");
        assert.equal(await foot(page).locator("[aria-current]").count(), 1);
        // Every name of the foot stands inside the window, in one line.
        const boxes = await foot(page)
          .getByRole("button")
          .evaluateAll((all) =>
            all.map((one) => {
              const range = document.createRange();
              range.selectNodeContents(one);
              const { left, right } = range.getBoundingClientRect();
              return { left, right, lines: one.scrollHeight <= one.clientHeight };
            }),
          );
        assert.equal(boxes.length, 5);
        boxes.forEach(({ left, right, lines }, i) => {
          assert.ok(left >= 0 && right <= NARROW.width && lines, JSON.stringify(boxes[i]));
          if (i > 0) assert.ok(left > boxes[i - 1].right, "names lie on each other");
        });
        // One of the tabs leads out of it.
        await foot(page).getByRole("button").first().click();
        await page.locator(".tl-n").waitFor();
        assert.equal((await chosen(view)).page, null);
      }));

  test("has Ctrl L and Esc", () =>
    inNarrow({}, async (view, page) => {
      await page.keyboard.press("Control+l");
      assert.equal(await talkOf(page), CLAUDE);
      await page.waitForFunction(() => document.activeElement.matches("[data-say] textarea"));
      // Escape leaves the field first, and then the view.
      await page.keyboard.press("Escape");
      assert.equal(await focusOn(page), "tl-talk-list");
      await page.keyboard.press("Escape");
      await page.locator(".tl-n").waitFor();
      assert.equal((await chosen(view)).page, null);
    }));

  test("has no way to it at an earlier moment", () =>
    inNarrow({}, async (view, page) => {
      await chosen(view, { at: time(30) });
      await settled(view);
      assert.equal(await foot(page).getByRole("button").count(), 4);
    }));

  test("shows the tab when it gets wide, with the same conversation", async () => {
    const view = await openTalk(harness, { at: "codex", size: NARROW });
    try {
      const { page } = view;
      await page.setViewportSize({ width: 1200, height: 800 });
      await page.locator(".tl-right .tl-talk").waitFor();
      assert.equal(await talkOf(page), CODEX);
      assert.equal((await chosen(view)).page, null);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  });
});

test("no part of the timeline copies words for an agent", () => {
  const folder = "ui/timeline";
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => join(folder, name).replaceAll("\\", "/"));
  assert.ok(files.length > 50);
  const copies = files.filter((name) =>
    /kit\/say\.ts|base\/copy\.ts|do: "copy"|navigator\.clipboard/.test(readFileSync(name, "utf8")),
  );
  // Before a project is called LEMON knows no conversation it could send the words to.
  assert.deepEqual(copies, ["ui/timeline/before/Before.tsx"]);
});
