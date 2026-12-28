// The timeline as a person uses it (docs/desktop.md sections 12.5 and 12.9): the clock and its
// buttons, what a click selects, the wheel, dragging, the line of time and the keys.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { at } from "../drafts.ts";
import { made } from "../../../ui/pro/timeline/calc/madeEvents.ts";
import {
  MINUTE,
  boxOf,
  button,
  chosen,
  clip,
  clock,
  line,
  lineAt,
  markAt,
  pages,
  track,
  windows,
} from "./window.mjs";

const inWindow = windows();
const ASK = { address: "pro:ask" };
/** Now in this draft is 14:31. */
const NOW = at(871);
const PROJECT = "w-expense-cli";
const edgeOf = (one) => one.evaluate((live) => parseFloat(getComputedStyle(live).borderTopWidth));
const near = (a, b, what, by = 1) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, ${b}`);

describe("the clock and its buttons", { concurrency: 4 }, () => {
  test("pause holds the present minute, and Live goes back to now", () =>
    inWindow(ASK, async (view, page) => {
      assert.equal(await clock(page), "14:31");
      await button(page, "Pause").click();
      assert.deepEqual(await chosen(page), {
        ...{ at: NOW, playing: false, selected: null, bottom: "timeline" },
      });
      assert.equal(await page.locator(".timeline-past").textContent(), "Past");
      // What leads back looks like a button then, and is a word beside its light while it is live.
      assert.equal(await edgeOf(button(page, "Live")), 1);
      await button(page, "Play from here").waitFor();
      await button(page, "Live").click();
      assert.equal((await chosen(page)).at, null);
      assert.equal(await page.locator(".timeline-past").count(), 0);
      assert.equal(await edgeOf(button(page, "Live")), 0);
      await button(page, "Pause").waitFor();
    }));

  test("goes back and on by an event, and from the last one to now", () =>
    inWindow(ASK, async (view, page) => {
      await button(page, "Previous event").click();
      const { at: last } = await chosen(page);
      assert.ok(last < NOW && last >= at(870));
      assert.equal(await clock(page), "14:30");
      await button(page, "Previous event").click();
      const { at: before } = await chosen(page);
      assert.ok(before < last);
      await button(page, "Next event").click();
      assert.equal((await chosen(page)).at, last);
      await button(page, "Next event").click();
      assert.equal((await chosen(page)).at, null);
    }));

  test("plays from an earlier time until it is live again, and can be stopped", () =>
    inWindow({ ...ASK, motion: true }, async (view, page) => {
      await view.pro("showAt", at(861));
      await button(page, "Play from here").click();
      await page.waitForTimeout(300);
      await button(page, "Pause").click();
      const stopped = await chosen(page);
      assert.equal(stopped.playing, false);
      assert.ok(stopped.at > at(861) && stopped.at < NOW, `${stopped.at}`);
      await page.waitForTimeout(100);
      assert.equal((await chosen(page)).at, stopped.at);
      await view.pro("showAt", at(870));
      await button(page, "Play from here").click();
      await page.locator(".timeline-past").waitFor({ state: "detached" });
      const { at: end, playing } = await chosen(page);
      assert.deepEqual({ end, playing }, { end: null, playing: false });
    }));

  test("without movement the line goes on in steps", () =>
    inWindow(ASK, async (view, page) => {
      await view.pro("showAt", at(850));
      const places = await page.evaluate(async () => {
        const { usePro, play } = await window.harness.app.pro();
        const seen = new Set();
        play(true);
        for (const end = performance.now() + 1500; performance.now() < end;) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          seen.add(usePro.getState().at);
        }
        return seen.size;
      });
      assert.ok(places >= 2 && places <= 3, `${places}`);
    }));

  test("while the host is away Live is gone and the way to an earlier time stays", () =>
    inWindow(ASK, async (view, page) => {
      await view.send({ type: "host", host: { state: "away" } });
      await button(page, "Live").waitFor({ state: "detached" });
      await button(page, "Previous event").click();
      assert.ok((await chosen(page)).at < NOW);
      await button(page, "Play from here").waitFor();
    }));

  test("the scale has a slider and a button at each end", () =>
    inWindow(ASK, async (view, page) => {
      const slider = page.getByRole("slider", { name: "Time on screen" });
      const value = async () => Number(await slider.getAttribute("aria-valuenow"));
      const first = await value();
      await button(page, "Zoom in").click();
      const more = await value();
      assert.ok(more > first);
      await button(page, "Zoom out").click();
      assert.equal(await value(), first);
      const { x, y, width } = await slider.boundingBox();
      await page.mouse.click(x + width / 4, y + 10);
      near(await value(), 25, "the slider");
      await slider.press("End");
      assert.equal(await value(), 100);
      // Ten seconds on screen: the marks have seconds, and so has the line of time.
      assert.equal(await page.locator(".timeline-line-time").textContent(), "14:31:00");
      await slider.press("ArrowLeft");
      assert.equal(await value(), 96);
    }));
});

describe("a click", { concurrency: 4 }, () => {
  test("on a name or on the bare ground selects the task", () =>
    inWindow(ASK, async (view, page) => {
      await track(page, "step:csv").locator(".timeline-head").click();
      const { selected } = await chosen(page);
      assert.deepEqual(selected, { kind: "task", key: "step:csv" });
      assert.equal(await track(page, "step:csv").getAttribute("aria-selected"), "true");
      assert.equal(await track(page, "step:budget").getAttribute("aria-selected"), "false");
      const { x, y } = await boxOf(page, '[data-track="step:bench"]');
      await page.mouse.click(x + 300, y + 18);
      assert.equal((await chosen(page)).selected.key, "step:bench");
    }));

  test("on a clip or a tick selects its event, and the line of time stays", () =>
    inWindow(ASK, async (view, page) => {
      const event = async () => {
        const { selected, at: shown } = await chosen(page);
        assert.equal(selected.kind, "event");
        assert.equal(shown, null);
        return page.evaluate(async (id) => {
          const asked = await window.madeHost("app.events", { project: "w-expense-cli" });
          return asked.result.events.find((one) => one.id === id);
        }, selected.id);
      };
      await clip(page, "step:bench", "bench").click();
      assert.equal((await event()).kind, "run");
      const tick = track(page, "step:readme").locator(".timeline-tick").nth(2);
      const id = Number(await tick.getAttribute("data-event"));
      const { x, y } = await tick.boundingBox();
      await page.mouse.click(x, y + 2);
      assert.equal((await event()).id, id);
      // In the middle of a long clip it is the event that was the last one there.
      const box = await clip(page, "step:budget", "edit").boundingBox();
      await page.mouse.click(box.x + box.width - 4, box.y + 8);
      const last = await event();
      await page.mouse.click(box.x + 3, box.y + 8);
      const first = await event();
      assert.ok(first.at < last.at && first.kind === "edit" && last.kind === "edit");
      assert.equal(await track(page, "step:budget").getAttribute("aria-selected"), "true");
    }));

  test("the pointer on a clip says when, what and which", () =>
    inWindow(ASK, async (view, page) => {
      await clip(page, "step:bench", "bench").hover();
      const words = page.locator(".ui-tooltip");
      await words.waitFor();
      assert.equal(await words.textContent(), "14:27 Benchmark: npm run bench");
      await track(page, "step:readme").locator(".timeline-tick").nth(2).hover();
      await page.waitForFunction(() =>
        document.querySelector(".ui-tooltip")?.textContent.includes("README.md"),
      );
      assert.match(await words.textContent(), /^14:\d\d Edit: README\.md$/);
    }));
});

describe("the hand and the wheel", { concurrency: 4 }, () => {
  const overTracks = async (page, dx = 700, dy = 60) => {
    const { x, y } = await boxOf(page, ".timeline-tracks");
    await page.mouse.move(x + dx, y + dy);
    return { x: x + dx, y: y + dy };
  };
  /** How many pixels lie between two labels of the axis. */
  const span = async (page, a, b) => (await markAt(page, b)) - (await markAt(page, a));

  test("the wheel zooms, and the time at the pointer stays", () =>
    inWindow(ASK, async (view, page) => {
      const before = await span(page, "14:00", "14:15");
      const pointer = await markAt(page, "14:10");
      const { y } = await overTracks(page);
      await page.mouse.move(pointer, y);
      await page.mouse.wheel(0, -200);
      await page.waitForTimeout(50);
      near(await markAt(page, "14:10"), pointer, "the time at the pointer");
      const after = await span(page, "14:05", "14:10");
      near(after / (before / 3), Math.exp(0.3), "the scale", 0.02);
    }));

  test("with Shift and sideways the wheel moves, and over the names it scrolls", () =>
    inWindow({ ...ASK, size: { width: 1440, height: 640 } }, async (view, page) => {
      const first = await markAt(page, "14:10");
      await overTracks(page);
      await page.keyboard.down("Shift");
      await page.mouse.wheel(0, -120);
      await page.keyboard.up("Shift");
      await page.waitForTimeout(50);
      near(await markAt(page, "14:10"), first + 120, "Shift");
      await page.mouse.wheel(100, 0);
      await page.waitForTimeout(50);
      near(await markAt(page, "14:10"), first + 20, "sideways");
      await overTracks(page, 100);
      await page.mouse.wheel(0, 50);
      await page.waitForFunction(() => document.querySelector(".timeline-list").scrollTop > 0);
      near(await markAt(page, "14:10"), first + 20, "over the names");
    }));

  test("dragging the ground moves the time and opens nothing", () =>
    inWindow(ASK, async (view, page) => {
      const first = await markAt(page, "14:10");
      const { x, y } = await overTracks(page);
      await page.mouse.down();
      await page.mouse.move(x + 60, y);
      await page.mouse.move(x + 90, y);
      await page.mouse.up();
      near(await markAt(page, "14:10"), first + 90, "the ground");
      const { selected, at: shown } = await chosen(page);
      assert.deepEqual({ selected, shown }, { selected: null, shown: null });
      // The next press is a click again.
      await page.mouse.click(x, y);
      assert.notEqual((await chosen(page)).selected, null);
      // Now cannot be moved out at the left: there is nothing behind it.
      await page.keyboard.down("Shift");
      for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 1000);
      await page.keyboard.up("Shift");
      await page.waitForTimeout(50);
      const { x: side } = await boxOf(page, ".timeline-rule");
      near((await lineAt(page)) - side, 40, "now at the left edge");
    }));

  test("the line of time is dragged to an earlier time, and to now it is live again", () =>
    inWindow(ASK, async (view, page) => {
      const now = await lineAt(page);
      const { y } = await boxOf(page, ".timeline-line-time");
      const goal = await markAt(page, "14:10");
      await page.mouse.move(now, y + 6);
      await page.mouse.down();
      await page.mouse.move(goal + 60, y + 6);
      await page.mouse.move(goal, y + 6);
      // A frame of the page takes the last place of the pointer.
      await page.locator(".timeline-clock", { hasText: "14:10" }).waitFor();
      near((await chosen(page)).at, at(850), "the time that is shown", 3000);
      // What is after it is drawn with outlines, and the ground stands still.
      assert.ok((await page.locator(".timeline-clip.timeline-late").count()) > 5);
      const wait = clip(page, "step:budget", "wait");
      assert.match(await wait.getAttribute("class"), /timeline-late/);
      near(await lineAt(page), goal, "the line");
      await page.mouse.move(now, y + 6);
      await page.mouse.up();
      assert.equal((await chosen(page)).at, null);
      assert.equal(await page.locator(".timeline-late").count(), 0);
      near(await lineAt(page), now, "now stands where it stood");
    }));

  test("a press on the axis brings the line there", () =>
    inWindow(ASK, async (view, page) => {
      const goal = await markAt(page, "14:05");
      const { y } = await boxOf(page, ".timeline-rule");
      await page.mouse.click(goal, y + 18);
      near((await chosen(page)).at, at(845), "the axis", 3000);
      near(await lineAt(page), goal, "the line");
    }));

  test("live, the picture moves on with the time", () =>
    inWindow(ASK, async (view, page) => {
      const line = await lineAt(page);
      const first = await markAt(page, "14:10");
      const edit = clip(page, "step:readme", "edit");
      const { x, width } = await edit.boundingBox();
      await page.clock.setFixedTime(NOW + 2 * MINUTE);
      await page.waitForFunction(
        () => document.querySelector(".timeline-line-time").textContent === "14:33",
      );
      near(await lineAt(page), line, "now");
      near(await markAt(page, "14:10"), first - 52, "the past");
      const later = await edit.boundingBox();
      near(later.x, x - 52, "the clip");
      near(later.width, width + 52, "what goes on");
    }));
});

describe("older events", () => {
  const event = (id, minute) =>
    made(id, "edit", at(minute), {
      ...{ call: "claude-code/budget", step: "budget", prompt: null },
      text: { code: "event.line", args: { text: `src/${id}.mjs` }, text: `src/${id}.mjs` },
    });
  test("come when the person goes there", () =>
    inWindow(
      {
        ...ASK,
        answers: pages(PROJECT, [event(3, 840), event(4, 860)], [event(1, 600), event(2, 700)]),
      },
      async (view, page) => {
        await track(page, "step:budget").waitFor();
        const asked = async () =>
          (await view.calls("app.events")).filter(({ before }) => before !== undefined).length;
        await track(page, "step:budget").focus();
        await page.keyboard.press("Home");
        await page.waitForFunction(
          async (first) => (await window.harness.app.pro()).usePro.getState().at === first,
          at(600),
        );
        assert.equal(await asked(), 1);
        assert.equal(await clock(page), "10:00");
      },
    ));
});

describe("the keys", { concurrency: 4 }, () => {
  test("arrows go by an event and with Shift by a minute, Home and End to the ends", () =>
    inWindow(ASK, async (view, page) => {
      await track(page, "step:budget").focus();
      await page.keyboard.press("ArrowLeft");
      const { at: last } = await chosen(page);
      assert.ok(last < NOW);
      await page.keyboard.press("Shift+ArrowLeft");
      assert.equal((await chosen(page)).at, last - MINUTE);
      await page.keyboard.press("Shift+ArrowRight");
      assert.equal((await chosen(page)).at, last);
      await page.keyboard.press("ArrowRight");
      assert.equal((await chosen(page)).at, null);
      await page.keyboard.press("Home");
      const { at: first } = await chosen(page);
      await page.keyboard.press("ArrowLeft");
      assert.equal((await chosen(page)).at, first);
      const box = await boxOf(page, ".timeline-rule");
      const x = await lineAt(page);
      assert.ok(x >= box.x && x <= box.x + box.width, "the first event is on the screen");
      await page.keyboard.press("End");
      assert.equal((await chosen(page)).at, null);
    }));

  test("Space holds and plays, + and − zoom", () =>
    inWindow({ ...ASK, motion: true }, async (view, page) => {
      await track(page, "step:budget").focus();
      await page.keyboard.press("Space");
      assert.equal((await chosen(page)).at, NOW);
      await view.pro("showAt", at(850));
      await page.keyboard.press("Space");
      assert.equal((await chosen(page)).playing, true);
      await page.keyboard.press("Space");
      assert.equal((await chosen(page)).playing, false);
      const slider = page.getByRole("slider", { name: "Time on screen" });
      const value = async () => Number(await slider.getAttribute("aria-valuenow"));
      const before = await value();
      await page.keyboard.press("+");
      const more = await value();
      assert.ok(more > before);
      await page.keyboard.press("-");
      assert.equal(await value(), before);
    }));

  test("up and down go through the tracks, Enter selects one, and Tab reaches one of them", () =>
    inWindow({ ...ASK, size: { width: 1440, height: 640 } }, async (view, page) => {
      const focused = () => page.evaluate(() => document.activeElement.dataset.track ?? null);
      await line(page).focus();
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(), "step:budget");
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(), "step:csv");
      await page.keyboard.press("Enter");
      assert.equal((await chosen(page)).selected.key, "step:csv");
      const last = page.locator("[data-track]").last();
      for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowDown");
      const box = await last.boundingBox();
      const list = await boxOf(page, ".timeline-list");
      assert.equal(await focused(), await last.getAttribute("data-track"));
      assert.ok(box.y + box.height <= list.y + list.height + 1, "it is on the screen");
      assert.equal(await page.locator('[data-track][tabindex="0"]').count(), 1);
      await page.keyboard.press("ArrowUp");
      assert.notEqual(await focused(), await last.getAttribute("data-track"));
    }));

  test("the line of time says its time in words, and each track its name, state and clips", () =>
    inWindow(ASK, async (view, page) => {
      assert.equal(await line(page).getAttribute("aria-valuetext"), "14:31, live");
      await view.pro("showAt", at(850));
      assert.equal(await line(page).getAttribute("aria-valuetext"), "14:10, past");
      await view.pro("showAt", null);
      const csv = track(page, "step:csv");
      const name = await csv.getByRole("rowheader").getAttribute("aria-label");
      assert.equal(name, "CSV import dates, waits for you, 1 min");
      const lanes = await csv
        .getByRole("gridcell")
        .evaluateAll((all) => all.map((lane) => lane.getAttribute("aria-label")));
      assert.deepEqual(lanes, [
        "Codex: Read 13:52, Edit 13:58, Checks passed 14:20",
        "Claude Code: Read 13:52, Edit 14:02, Checks failed 14:17, Edit 14:19, Checks passed 14:26",
        "LEMON: Merge 14:28, Wait 14:30",
      ]);
    }));
});
