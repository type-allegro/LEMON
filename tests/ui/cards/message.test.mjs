// A plan request that came without its plan and its text (docs/desktop.md section 7.5): the card says so
// and has the last message of its agent under a line with that name. It is not shown as a plan.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openAsks } from "../asks/page.ts";
import { openHarness } from "../harness.ts";
import { ALL, button, card, PLACES, sent, withCards } from "./open.ts";
import { messageOf, planWithout } from "./rare.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withCards(harness, options, run);
const everywhere = (name, run) => {
  for (const [place, { mode, hash }] of Object.entries(PLACES))
    test(`${name} (${place})`, () => run({ address: `${mode}:ask`, hash }));
};
const NONE = "Claude Code sent no plan with this. Look for it in the conversation.";
const LINE = "Last message of Claude Code";
const message = (page) => page.getByRole("group", { name: LINE, exact: true });

describe("a plan request without its text", { concurrency: 4 }, () => {
  everywhere("has the last message under its own name, whole and with its marks", (at) =>
    open({ ...at, change: planWithout(messageOf("en")) }, async (_view, page) => {
      const text = await card(page).innerText();
      assert.ok(text.indexOf(NONE) < text.indexOf(LINE), "it first says that there is no plan");
      assert.ok(await message(page).isVisible());
      assert.equal(await message(page).getByRole("listitem").count(), 14);
      assert.equal(await message(page).locator("code").count(), 14);
      assert.match(await message(page).innerText(), /May I start\?/);
      assert.equal(await page.getByRole("group", { name: "Plan", exact: true }).count(), 0);
      assert.doesNotMatch(text, /Size|\d+ steps\./);
    }),
  );

  everywhere(
    "the long message scrolls in its box with the keys, and the answers stay in view",
    (at) =>
      open({ ...at, change: planWithout(messageOf("en")) }, async (_view, page) => {
        const box = message(page);
        const heights = await box.evaluate((one) => [one.clientHeight, one.scrollHeight]);
        assert.ok(heights[1] > heights[0] && heights[0] <= 300);
        await box.focus();
        await page.keyboard.press("End");
        await page.waitForFunction((one) => one.scrollTop > 0, await box.elementHandle());
        const [end, room] = await card(page)
          .locator(".cd-answers")
          .evaluate((one) => [one.getBoundingClientRect().bottom, innerHeight]);
        assert.ok(end <= room);
      }),
  );

  everywhere("it is started and sent back as every plan", async (at) => {
    const change = planWithout("May I start?");
    await open({ ...at, change }, async (view, page) => {
      await page.keyboard.press("Alt+a");
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-untold",
        decision: "allow",
      });
    });
    await open({ ...at, change }, async (view, page) => {
      await button(page, "Send back with a reason").click();
      await page.keyboard.type("Write the plan first.");
      await page.keyboard.press("Enter");
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-untold",
        decision: "deny",
        reason: "Write the plan first.",
      });
    });
  });

  everywhere("without a message it says only that there is no plan", async (at) => {
    for (const said of [null, "  \n"])
      await open({ ...at, change: planWithout(said) }, async (_view, page) => {
        const text = await card(page).innerText();
        assert.match(text, new RegExp(NONE));
        assert.doesNotMatch(text, /Last message/);
        assert.equal(await card(page).locator(".cd-text").count(), 0);
      });
  });

  test("a host that does not know of the message gives a card without it", () =>
    open(
      {
        address: "lite:ask",
        change: (sample) => {
          planWithout(null)(sample);
          delete sample.state.requests[0].detail.lastMessage;
        },
      },
      async (_view, page) => assert.doesNotMatch(await card(page).innerText(), /Last message/),
    ));

  test("in Korean it has the same name", () =>
    open(
      { address: "lite:ask", language: "ko", change: planWithout(messageOf("ko")) },
      async (_view, page) => {
        const box = page.getByRole("group", { name: "Claude Code의 마지막 메시지", exact: true });
        assert.match(await box.innerText(), /시작해도 될까요\?/);
      },
    ));

  for (const mode of ["lite", "pro"])
    test(`the map and the workbench have it too (${mode})`, async () => {
      const view = await openAsks(harness, {
        address: `${mode}:ask`,
        answers: ALL,
        change: planWithout(messageOf("en")),
      });
      try {
        const { page } = view;
        assert.match(await page.locator(".asks-card").innerText(), new RegExp(NONE));
        assert.match(await message(page).innerText(), /May I start\?/);
        assert.equal(await page.getByRole("group", { name: "Plan", exact: true }).count(), 0);
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    });
});
