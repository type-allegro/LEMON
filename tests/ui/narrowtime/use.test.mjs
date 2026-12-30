// What a person does in the narrow timeline: a press on a piece, the keys of the time, the way back to
// now, the answers, the request of another project, and a host that is away.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { settled } from "../bench/open.ts";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import { box, boxes, chosen, drawn, piece, RESTS, timeOf, withTime } from "./open.ts";

let harness;
before(async () => void (harness = await openHarness()));
after(() => harness.close());

const near = (is, asked, by = 1) => assert.ok(Math.abs(is - asked) <= by, `${is} is not ${asked}`);
/** The line stands where it does when the view opens. */
const isInPlace = async (page) => {
  const view = await box(page, ".tl-n");
  near((await box(page, ".tl-n-line")).y, view.y + view.height * 0.38);
};
const button = (page, name) => page.locator(".tl-n").getByRole("button", { name, exact: true });

describe("in the narrow timeline", { concurrency: 3 }, () => {
  test("a press on a piece opens the view of its step, and Esc comes back", () =>
    withTime(harness, {}, async (page) => {
      await page.locator(piece("s2")).click();
      const { step, view } = await chosen(page);
      assert.deepEqual([step, view], ["s2", "step"]);
      await page.locator(".tl-step").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".tl-n-line").waitFor();
      await isInPlace(page);
      // One that is expected has its view too.
      await page.locator(piece("d2", "ahead")).click();
      assert.equal((await chosen(page)).step, "d2");
    }));

  test("a piece says its step, its agent and its time", () =>
    withTime(harness, { language: "en" }, async (page) => {
      const says = (selector) => page.locator(selector).getAttribute("aria-label");
      assert.match(await says(piece("b2")), /^.+, Claude Code, 14:24 ~ 14:29$/);
      assert.match(
        await says(piece("b3", "asks")),
        /, Claude Code, Waiting for you, 14:29 ~ 14:31$/,
      );
      assert.match(await says(piece("s4", "ahead")), /, Codex, Estimate, 14:35 ~ 14:52$/i);
    }));

  test("Tab goes through the pieces column by column, then the cards", () =>
    withTime(harness, { language: "en" }, async (page) => {
      await page.locator(".tl-n").focus();
      const went = [];
      for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press("Tab");
        const at = await page.evaluate(() => {
          const one = document.activeElement;
          const { step, look } = one.dataset;
          return step
            ? `${step} ${look}`
            : (one.closest("[data-request]")?.dataset.request ?? null);
        });
        went.push(at);
        if (at === null || went.filter((one) => one && !one.includes(" ")).length > 0) break;
      }
      assert.deepEqual(went.slice(0, -1), [
        ...["b1 work", "b2 work", "b3 asks", "b3 ahead", "b4 ahead", "b5 ahead"],
        ...["d1 work", "d1 ahead", "d2 ahead"],
        ...["c1 work", "c2 work", "c3 asks", "c4 ahead"],
        ...["s1 work", "s2 work", "s3 work", "s3 ahead", "s4 ahead"],
      ]);
      const first = await page.locator(".tl-n .cd-card").first().getAttribute("data-request");
      assert.equal(went.at(-1), first);
    }));

  test("what the keys reach stands below the heads", () =>
    withTime(harness, {}, async (page) => {
      await page.locator(".tl-n").focus();
      await page.keyboard.press("Tab");
      const heads = await box(page, ".tl-n-heads");
      const { y } = await box(page, piece("b1"));
      assert.ok(y >= heads.y + heads.height, `${y}`);
    }));

  test("the arrow keys go to an earlier moment, where nothing can be answered", () =>
    withTime(harness, { language: "ko" }, async (page) => {
      assert.equal(await timeOf(page), "14:31");
      for (let i = 0; i < 8; i += 1) await page.keyboard.press("ArrowLeft");
      await drawn(page);
      const { at } = await chosen(page);
      assert.ok(at !== null && at < time(41));
      assert.notEqual(await timeOf(page), "14:31");
      await isInPlace(page);
      assert.equal(await page.locator(".cd-card").count(), 0);
      assert.equal(await page.locator(".tl-n-other").count(), 0);
      assert.equal(await page.locator('[data-look="ahead"]').count(), 0);
      assert.ok(await page.locator(".tl-n-then").isVisible());

      // To the next moment and back to now.
      await page.keyboard.press("ArrowRight");
      assert.ok((await chosen(page)).at > at);
      await page.locator(".tl-n-then").getByRole("button", { name: "지금으로" }).click();
      assert.equal((await chosen(page)).at, null);
      await drawn(page);
      assert.equal(await timeOf(page), "14:31");
      await isInPlace(page);
      assert.equal(await page.locator(".cd-card").count(), 2);
    }));

  test("what began after an earlier moment is pale, and the line of now goes back to it", () =>
    withTime(harness, { scene: "pro-rewind", language: "ko" }, async (page) => {
      assert.equal(await timeOf(page), "14:18");
      const line = await box(page, ".tl-n-line");
      const strip = await box(page, ".tl-n-strip");
      const pale = async (step, look) =>
        page.locator(piece(step, look)).evaluate((one) => getComputedStyle(one).opacity);
      for (const [step, look] of [
        ["b2", "work"],
        ["d1", "work"],
        ["b3", "asks"],
      ]) {
        assert.equal(await pale(step, look), "0.34");
        assert.ok((await box(page, piece(step, look))).y >= strip.y + strip.height);
      }
      // One that went on then stands above the line and below what is said of the moment.
      const [above, below] = await boxes(page, piece("b1"));
      assert.ok(above.y + above.height <= line.y);
      near(below.y, strip.y + strip.height);
      const now = page.locator(".tl-n-now");
      assert.equal((await now.innerText()).trim(), "14:31 지금");
      await now.click();
      assert.equal((await chosen(page)).at, null);
      await drawn(page);
      assert.equal(await page.locator(".cd-card").count(), 2);
    }));

  test("each request is answered on its card", () => {
    const DONE = { result: {} };
    const answers = { "approval.decide": DONE, "coderun.resolve": DONE };
    return withTime(harness, { language: "en", answers }, async (page, view) => {
      await button(page, "Allow once").click();
      await settled(view);
      const [allowed] = await view.calls("approval.decide");
      assert.equal(allowed.decision, "allow");
      // The host has it and lets the request go. The next card moves up and takes no press for a moment.
      const { requests } = await page.evaluate(() => window.harness.sample.state);
      await view.put({ requests: requests.filter(({ id }) => id !== allowed.approval) });
      await page.waitForFunction(() => document.querySelectorAll(".tl-n .cd-card").length === 1);
      await page.waitForTimeout(RESTS);
      await button(page, "Codex: April 3").click();
      await settled(view);
      const [chosen] = await view.calls("coderun.resolve");
      assert.deepEqual(chosen.choice, { agent: "a" });
    });
  });

  test("a conversation that ended with a step open has its card below the line", () =>
    withTime(harness, { scene: "pro-ended", language: "en" }, async (page, view) => {
      const card = page.locator(".tl-n-strip").getByRole("region", { name: "Chat ended at 14:52" });
      const controls = card.locator("[data-say-controls]");
      assert.equal(await controls.getAttribute("data-say-controls"), "claude-code/t1");
      assert.doesNotMatch(await card.innerText(), /resume/);
      assert.ok((await box(page, ".tl-n-strip .tl-chg")).y > (await box(page, ".tl-n-line")).y);
      assert.equal(await card.getByRole("button", { name: /copy/i }).count(), 0);
      assert.deepEqual(await view.acts("copy"), []);
    }));

  test("the request of another project opens that project with it", () =>
    withTime(harness, { language: "en" }, async (page, view) => {
      const other = page.locator(".tl-n-other");
      assert.match(await other.innerText(), /^Requests from shop-web/);
      await other.getByRole("button").click();
      const settings = await view.acts("settings");
      assert.deepEqual(
        settings.map(({ change }) => change),
        [{ project: "w-shop-web" }],
      );
      const request = await page.evaluate(async () => {
        const { useView } = await window.harness.app.view();
        return useView.getState().request;
      });
      const { requests } = await page.evaluate(() => window.harness.sample.state);
      assert.equal(requests.find(({ id }) => id === request).project, "w-shop-web");
    }));

  test("a host that is away is grey, and nothing can be answered", () =>
    withTime(harness, { scene: "pro-offline", language: "ko" }, async (page) => {
      const isGrey = await page.locator(piece("b1")).evaluate((one) => {
        for (let at = one; at; at = at.parentElement)
          if (getComputedStyle(at).filter === "grayscale(1)") return true;
        return false;
      });
      assert.ok(isGrey);
      assert.equal(await page.locator(".tl-n-silent").innerText(), "14:31 이후 응답 없음");
      const answers = page.locator(".tl-n .cd-answers button");
      assert.ok((await answers.count()) >= 5);
      assert.ok(await answers.evaluateAll((all) => all.every((one) => one.disabled)));
      // The work ends where something was heard last, and so does the scale.
      const silent = await box(page, ".tl-n-silent");
      const { y, height } = await box(page, piece("d1"));
      near(y + height + 2, silent.y);
      const times = await page.locator(".tl-n-tick").allInnerTexts();
      assert.equal(times.at(-1), "14:30");
      assert.equal(await page.locator('[data-look="ahead"]').count(), 0);
    }));

  test("the line and the buttons below it keep their place while the time goes on", () =>
    withTime(harness, {}, async (page, view) => {
      const before = [await box(page, ".tl-n-line"), await box(page, ".tl-n .cd-card")];
      const top = () => page.locator(".tl-n").evaluate((one) => one.scrollTop);
      const was = await top();
      await page.clock.setFixedTime(time(46));
      await view.put({});
      await page.waitForFunction(
        () => document.querySelector(".tl-n-line > span").textContent === "14:36",
      );
      await drawn(page);
      const after = [await box(page, ".tl-n-line"), await box(page, ".tl-n .cd-card")];
      near((await top()) - was, 5 * 12.65, 2);
      after.forEach(({ y }, i) => near(y, before[i].y));
    }));
});
