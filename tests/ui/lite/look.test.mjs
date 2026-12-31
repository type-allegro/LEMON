// Looking around on the map (docs/desktop.md 11.4 and 17): the wheel, a pinch, dragging, the keys,
// near and far, and what it costs with 200 steps.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { dice, invented, plan, step } from "../map/plans.ts";
import { slowScreen } from "../pace.ts";
import { block, face, places, PROJECT, rest, timed, windows } from "./window.mjs";

const inWindow = windows();
const kind = (page) => page.locator(".lite-world").getAttribute("data-kind");
const near = (a, b, by = 1.5) => Math.abs(a - b) <= by;
const isAt = (a, b) => near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width);
const FIT = { name: "Show the whole map" };
/** Waits for the steps, or for the features. */
const shown = (page, what) =>
  page.locator(`.lite-world[data-kind="${what}"]`).waitFor({ state: "attached" });
/** A place on the map with nothing at it. */
const empty = (page) =>
  page.evaluate(() => {
    for (let y = 200; y < 860; y += 20)
      for (let x = 300; x < 1300; x += 20)
        if (document.elementFromPoint(x, y)?.matches(".lite-ground, .lite-map")) return { x, y };
    throw new Error("The map is full");
  });
/** A plan of so many steps that says nothing about the sample. */
const large = (count) => (sample) => {
  let plan;
  for (let seed = 1; plan?.steps.length !== count; seed++) plan = invented(dice(seed), count);
  sample.plans[PROJECT] = plan;
};

describe("looking around", { concurrency: 4 }, () => {
  test("the wheel zooms, and what is at the pointer stays there", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      const before = (await places(page)).b3;
      const at = { x: before.x + 30, y: before.y + 10 };
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel(0, -200);
      await rest(page);
      const after = (await places(page)).b3;
      const by = after.width / before.width;
      assert.ok(by > 1.2 && by < 1.5, String(by));
      assert.ok(near(after.x + 30 * by, at.x), JSON.stringify(after));
      assert.ok(near(after.y + 10 * by, at.y), JSON.stringify(after));
    }));

  test("a pinch on a touchpad zooms and does not zoom the page", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      const before = (await places(page)).a1.width;
      await page.mouse.move(600, 400);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -20);
      await page.keyboard.up("Control");
      await rest(page);
      assert.ok((await places(page)).a1.width > before * 1.15);
      assert.equal(await page.evaluate(() => visualViewport.scale), 1);
    }));

  test("dragging moves the map as far as the hand, and opens nothing at its end", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      // Nearer first: a map that is whole on the screen has nowhere to go.
      await page.mouse.move(700, 400);
      await page.mouse.wheel(0, -300);
      await rest(page);
      const before = await places(page);
      const { x, y } = before.b3;
      await page.mouse.move(x + 20, y + 20);
      await page.mouse.down();
      await page.mouse.move(x - 40, y - 10, { steps: 4 });
      await page.mouse.up();
      await rest(page);
      const after = await places(page);
      for (const id of ["a1", "b3", "c4"])
        assert.ok(near(after[id].x - before[id].x, -60) && near(after[id].y - before[id].y, -30));
      assert.equal(await page.locator(".lite-opened").count(), 0);
      // A press that only trembles is a click.
      await page.mouse.move(x - 40, y - 10);
      await page.mouse.down();
      await page.mouse.move(x - 38, y - 9);
      await page.mouse.up();
      await block(page, "b3").and(page.locator(".lite-opened")).waitFor();
      // A drag beside an opened block does not close it, a click there does.
      const beside = await empty(page);
      await page.mouse.move(beside.x, beside.y);
      await page.mouse.down();
      await page.mouse.move(beside.x + 30, beside.y + 10, { steps: 3 });
      await page.mouse.up();
      assert.equal(await page.locator(".lite-opened").count(), 1);
      const there = await empty(page);
      await page.mouse.click(there.x, there.y);
      assert.equal(await page.locator(".lite-opened").count(), 0);
    }));

  test("a long title stands whole on its own ground when the map goes on behind it", () =>
    inWindow(
      {
        address: "lite:run",
        change: (sample) => {
          sample.plans[PROJECT].title = "The costs of the journey, by month and currency";
        },
      },
      async (_view, page) => {
        await page.mouse.move(700, 400);
        await page.mouse.wheel(0, -300);
        await rest(page);
        const [title, ground] = await page.locator(".lite-head-over").evaluate((head) => {
          const words = head.querySelector("h1 > *");
          const { left, width } = getComputedStyle(head, "::before");
          assert(words.scrollWidth <= words.clientWidth, "whole");
          return [words.offsetLeft + words.offsetWidth, parseFloat(left) + parseFloat(width)];
          function assert(is, what) {
            if (!is) throw new Error(what);
          }
        });
        assert.ok(title > 230, String(title));
        assert.ok(ground >= title, `${ground} ${title}`);
      },
    ));

  test("the arrow keys on the map move it, the signs zoom, and 0 shows all of it again", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      const whole = await places(page);
      await page.locator(".lite-map").focus();
      await page.keyboard.press("+");
      await rest(page);
      const larger = await places(page);
      assert.ok(near(larger.a1.width, whole.a1.width * 1.25));
      await page.keyboard.press("ArrowRight");
      await rest(page);
      assert.ok(near((await places(page)).a1.x, larger.a1.x - 80));
      await page.keyboard.press("ArrowDown");
      await rest(page);
      assert.ok(near((await places(page)).a1.y, larger.a1.y - 80));
      await page.keyboard.press("0");
      await rest(page);
      const again = await places(page);
      for (const id of Object.keys(whole)) assert.ok(isAt(again[id], whole[id]), id);
    }));

  test("the button shows all of a map that is larger than its window", () =>
    inWindow({ address: "lite:run", change: large(60) }, async (_view, page) => {
      if ((await kind(page)) === "far") {
        await page.keyboard.press("+");
        await page.keyboard.press("+");
      }
      await page.mouse.move(700, 450);
      await page.mouse.wheel(0, -900);
      await rest(page);
      await page.getByRole("button", FIT).click();
      await rest(page);
      const { width, height } = page.viewportSize();
      for (const [id, box] of Object.entries(await places(page)))
        assert.ok(
          box.x >= 0 && box.y >= 39 && box.x + box.width <= width && box.y + box.height <= height,
          `${id} ${JSON.stringify(box)}`,
        );
    }));

  test("going away shows the features, and coming back their steps, at the pointer", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      assert.equal(await kind(page), "near");
      const { d2 } = await places(page);
      await page.mouse.move(d2.x + 40, d2.y + 20);
      for (let i = 0; i < 6 && (await kind(page)) === "near"; i++) {
        await page.mouse.wheel(0, 120);
        await rest(page);
      }
      assert.equal(await kind(page), "far");
      assert.deepEqual(Object.keys(await places(page)).sort(), ["a", "b", "c", "d"]);
      await page.keyboard.press("0");
      await shown(page, "near");
    }));

  test("a click on a feature goes to its steps, with the focus on the first of them", () =>
    inWindow({ address: "lite:far" }, async (_view, page) => {
      assert.equal(await kind(page), "far");
      const feature = "cart";
      await face(page, feature).click();
      await shown(page, "near");
      await rest(page);
      const steps = await page.evaluate(
        ([project, feature]) =>
          window.harness.sample.plans[project].steps
            .filter((step) => step.feature === feature)
            .map(({ id }) => id),
        ["w-shop-web", feature],
      );
      const all = await places(page);
      assert.ok(steps.length > 0);
      for (const id of steps) {
        const { x, y, width, height } = all[id];
        assert.ok(x >= 0 && y >= 39 && x + width <= 1440 && y + height <= 900, id);
      }
      assert.equal(
        await page.evaluate(() => document.activeElement.closest("[data-block]").dataset.block),
        steps[0],
      );
      await page.keyboard.press("0");
      await shown(page, "far");
    }));

  test("the place stays when the person goes to Pro and comes back", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      await page.mouse.move(700, 400);
      await page.mouse.wheel(0, -300);
      await rest(page);
      const before = await places(page);
      await page.getByRole("radio", { name: "Pro" }).click();
      await page.locator(".lite").waitFor({ state: "detached" });
      await page.getByRole("radio", { name: "Lite" }).click();
      await block(page, "a1").waitFor();
      await rest(page);
      const after = await places(page);
      for (const id of Object.keys(before)) assert.ok(isAt(after[id], before[id]), id);
    }));
});

/** Six steps one after the other: they fit into the window, and not beside the panel. */
const chain = (sample) => {
  const names = ["one", "two", "three", "four", "five", "six"];
  const steps = names.map((id, i) =>
    step(id, "f", i, { after: names.slice(Math.max(0, i - 1), i) }),
  );
  sample.plans[PROJECT] = plan("Chain", [{ id: "f" }], steps);
};

test("a request does not turn the steps into features, and its block is in view", () =>
  inWindow({ address: "lite:ask", change: chain }, async (view, page) => {
    const { requests } = await page.evaluate(() => window.harness.sample.state);
    const asks = (id) => view.put({ requests: id ? [{ ...requests[0], step: id }] : [] });
    await asks(null);
    await page.locator(".lite-panel").waitFor({ state: "hidden" });
    await rest(page);
    const alone = await places(page);
    assert.equal(await kind(page), "near");
    for (const id of ["six", "one", "five"]) {
      await asks(id);
      await block(page, id).and(page.locator(".lite-waiting")).waitFor();
      await rest(page);
      assert.equal(await kind(page), "near", id);
      const { x, width } = (await places(page))[id];
      const panel = await page.locator(".lite-panel").boundingBox();
      assert.ok(x >= 0 && x + width <= panel.x, `${id} stands at ${x} to ${x + width}`);
      // The person answers, and the map stands as before.
      await asks(null);
      await page.locator(".lite-panel").waitFor({ state: "hidden" });
      await rest(page);
      const after = await places(page);
      for (const one of Object.keys(alone)) assert.ok(isAt(after[one], alone[one]), one);
    }
  }));

test("another map comes in as one, and no part of it is written again for it", () =>
  inWindow(
    { address: "lite:run", motion: true, frames: true, change: large(200) },
    async (_view, page) => {
      await rest(page);
      assert.equal(await kind(page), "far");
      const seen = await page.evaluate(async () => {
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const map = document.querySelector(".lite-map");
        const world = document.querySelector(".lite-world");
        const { x, y, width, height } = map.getBoundingClientRect();
        const at = { clientX: x + width / 2, clientY: y + height / 2 };
        while (world.dataset.kind === "far") {
          map.dispatchEvent(
            new WheelEvent("wheel", { ...at, deltaY: -100, bubbles: true, cancelable: true }),
          );
          await frame();
        }
        const written = [];
        const watch = new MutationObserver((all) => written.push(...all));
        watch.observe(world, { attributes: true, subtree: true, attributeFilter: ["style", "d"] });
        const [list, lines, goal] = ["ul", ".lite-lines", ".lite-goal"].map((one) =>
          world.querySelector(`:scope > ${one}`),
        );
        const shown = [];
        for (let i = 0; i < 30; i++) {
          shown.push([list, lines, goal].map((one) => Number(getComputedStyle(one).opacity)));
          await frame();
        }
        written.push(...watch.takeRecords());
        const parts = written.filter(({ target }) => target !== world).length;
        return { shown, parts, blocks: world.querySelectorAll("[data-block]").length };
      });
      assert.ok(seen.blocks > 180);
      assert.equal(seen.parts, 0);
      const [list, lines, goal] = [0, 1, 2].map((i) => seen.shown.map((all) => all[i]));
      assert.ok(list[0] < 0.6 && list.at(-1) === 1, JSON.stringify(list));
      assert.ok(
        list.every((one, i) => i === 0 || one >= list[i - 1]),
        JSON.stringify(list),
      );
      assert.deepEqual(lines, list);
      assert.ok(goal.every((one) => one === 1));
    },
  ));

/**
 * What the page itself works for the pictures in which another map comes in, in time of the processor:
 * how often this computer gives a picture beside its other programs says nothing about LEMON.
 */
timed("another map comes in within the time of a picture", () =>
  inWindow(
    { address: "lite:run", motion: true, frames: true, change: large(200) },
    async (_view, page) => {
      await rest(page);
      const session = await page.context().newCDPSession(page);
      await session.send("Performance.enable", { timeDomain: "threadTicks" });
      const worked = async () =>
        (await session.send("Performance.getMetrics")).metrics.find(
          ({ name }) => name === "TaskDuration",
        ).value * 1000;
      const PICTURES = 8;
      /** Turns the wheel until the other map is there. Then the picture that drew it is over. */
      const cross = (deltaY) =>
        page.evaluate(async (deltaY) => {
          const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          const map = document.querySelector(".lite-map");
          const world = document.querySelector(".lite-world");
          const { x, y, width, height } = map.getBoundingClientRect();
          const at = { clientX: x + width / 2, clientY: y + height / 2 };
          const { kind } = world.dataset;
          for (let i = 0; i < 60 && world.dataset.kind === kind; i++) {
            const turn = { ...at, deltaY, bubbles: true, cancelable: true };
            map.dispatchEvent(new WheelEvent("wheel", turn));
            await frame();
          }
          await frame();
          return world.dataset.kind !== kind;
        }, deltaY);
      const pictures = (count) =>
        page.evaluate(async (count) => {
          for (let i = 0; i < count; i++)
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }, count);
      const each = [];
      for (let i = 0; i < 8; i++) {
        assert.ok(await cross(i % 2 === 0 ? -100 : 100));
        const before = await worked();
        await pictures(PICTURES);
        each.push(((await worked()) - before) / PICTURES);
        await rest(page);
      }
      // To the steps and back to the features: the third of four each.
      const slowest = Math.max(
        ...[0, 1].map((way) => each.filter((_, i) => i % 2 === way).toSorted((a, b) => a - b)[2]),
      );
      assert.ok(slowest <= 10, `${each.map((one) => one.toFixed(1)).join(", ")} ms a picture`);
    },
  ),
);

// Alone: other windows at the same time would be measured with it.
test("200 steps move with 60 pictures a second and without a layout", (t) =>
  inWindow({ address: "lite:run", motion: true, change: large(200) }, async (_view, page) => {
    await page.locator(".lite-map").focus();
    while ((await kind(page)) === "far") {
      await page.keyboard.press("+");
      await rest(page);
    }
    assert.ok((await page.locator("[data-block]").count()) > 180);
    const session = await page.context().newCDPSession(page);
    await session.send("Performance.enable");
    const layouts = async () =>
      (await session.send("Performance.getMetrics")).metrics.find(
        ({ name }) => name === "LayoutCount",
      ).value;
    const run = (way) =>
      page.evaluate(async (way) => {
        const map = document.querySelector(".lite-map");
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const point = (i) => ({
          ...{ pointerId: 1, button: 0, bubbles: true, cancelable: true },
          ...{ clientX: 700 + 300 * Math.sin(i / 10), clientY: 500 + 100 * Math.cos(i / 10) },
        });
        const gaps = [];
        if (way === "drag") map.dispatchEvent(new PointerEvent("pointerdown", point(0)));
        let last = await frame();
        for (let i = 1; i <= 120; i++) {
          if (way === "drag") map.dispatchEvent(new PointerEvent("pointermove", point(i)));
          else {
            const deltaY = i % 40 < 20 ? -20 : 20;
            map.dispatchEvent(new WheelEvent("wheel", { ...point(0), deltaY }));
          }
          const now = await frame();
          gaps.push(now - last);
          last = now;
        }
        if (way === "drag") map.dispatchEvent(new PointerEvent("pointerup", point(120)));
        return gaps.sort((a, b) => a - b);
      }, way);
    // The first picture of a movement gives the map a layer of its own.
    await run("wheel");
    for (const way of ["wheel", "drag"]) {
      const before = await layouts();
      const gaps = await run(way);
      assert.equal((await layouts()) - before, 0, way);
      if (slowScreen) continue;
      assert.ok(gaps[60] < 17.5, `${way}: median ${gaps[60]} ms`);
      // Another program of this computer may hold up a picture now and then.
      assert.ok(gaps[108] < 25, `${way}: nine of ten within ${gaps[108]} ms`);
    }
    if (slowScreen) t.skip(slowScreen);
  }));
