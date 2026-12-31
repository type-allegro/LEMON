// How quick the map is with ten thousand files (docs/desktop.md chapter 17): a change of one file is
// on screen at once and draws one row, and moving and zooming only write a transform.
import assert from "node:assert/strict";
import { test } from "node:test";
import { graphOf, projectOfSize } from "../../../ui/pro/map/calc/graph.fixture.ts";
import { slowScreen } from "../pace.ts";
import { file, until, windows } from "./window.mjs";

const inWindow = windows();
const FILES = 10_000;
const made = projectOfSize(FILES, 900);
const answers = {
  "flow.graph": { result: graphOf(made) },
  "app.changes": { result: { sets: [], files: [] } },
};

/**
 * Moves the map in the page itself, one step for each picture, so that only the map is measured and
 * not the way from the test to the browser. Answers the time between two pictures, and how many
 * elements were changed beside those that are moved.
 */
const film = (page, hand) =>
  page.evaluate(async (kind) => {
    const canvas = document.querySelector(".map-canvas");
    const own = [canvas, ...canvas.querySelectorAll(".map-world, .map-ground")];
    const changed = new Set();
    const watch = new MutationObserver((all) => {
      for (const { target } of all) if (!own.includes(target)) changed.add(target);
    });
    watch.observe(canvas, { subtree: true, childList: true, attributes: true });
    const { x, y, width, height } = canvas.getBoundingClientRect();
    const middle = { clientX: x + width / 2, clientY: y + height / 2 };
    const point = (type, dx, dy) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          ...{ bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse" },
          ...{ isPrimary: true, button: type === "pointermove" ? -1 : 0 },
          buttons: type === "pointerup" ? 0 : 1,
          clientX: middle.clientX + dx,
          clientY: middle.clientY + dy,
        }),
      );
    const steps = {
      near: (i) => point("pointermove", 120 * Math.sin(i / 12), 60 * Math.sin(i / 17)),
      far: (i) => point("pointermove", 1500 * Math.sin(i / 25), 900 * Math.sin(i / 25)),
      zoom: (i) =>
        canvas.dispatchEvent(
          new WheelEvent("wheel", {
            ...{ bubbles: true, cancelable: true, ...middle },
            deltaY: i % 100 < 50 ? -32 : 32,
          }),
        ),
    };
    const next = () => new Promise(requestAnimationFrame);
    const world = document.querySelector(".map-world");
    const places = new Set();
    const levels = new Set();
    if (kind !== "zoom") point("pointerdown", 0, 0);
    const gaps = [];
    let last = await next();
    for (let i = 1; i <= 200; i++) {
      steps[kind](i);
      const now = await next();
      gaps.push(now - last);
      last = now;
      places.add(world.style.transform);
      levels.add(world.className);
    }
    if (kind !== "zoom") point("pointerup", 0, 0);
    watch.disconnect();
    gaps.sort((a, b) => a - b);
    return {
      ...{ median: gaps[100], p95: gaps[190] },
      ...{ places: places.size, levels: levels.size, changed: changed.size },
    };
  }, hand);
const say = ({ median, p95 }) => `${median.toFixed(1)} ms a picture, 95% within ${p95.toFixed(1)}`;

test("ten thousand files", async (t) => {
  await inWindow({ answers, motion: true }, async (view, page) => {
    await page.locator(".map-card").first().waitFor();

    await t.test("the names of all of them move with a transform only", async (part) => {
      assert.ok((await page.locator(".map-squares > i").count()) >= FILES);
      const moved = await film(page, "near");
      t.diagnostic(`moving the names: ${say(moved)}`);
      assert.ok(moved.places > 100);
      assert.equal(moved.changed, 0);
      if (slowScreen) return part.skip(slowScreen);
      assert.ok(moved.p95 <= 20, say(moved));
    });

    await t.test("zooming goes through the levels at the pace of the screen", async (part) => {
      const zoomed = await film(page, "zoom");
      t.diagnostic(`zooming: ${say(zoomed)}`);
      assert.equal(zoomed.levels, 3);
      if (slowScreen) return part.skip(slowScreen);
      assert.ok(zoomed.median <= 20 && zoomed.p95 <= 50, say(zoomed));
    });

    await t.test("so does dragging over many boxes", async (part) => {
      await page.getByRole("radio", { name: "Files" }).click();
      await page.locator(".map-row[data-path]").first().waitFor();
      const moved = await film(page, "far");
      t.diagnostic(`dragging far: ${say(moved)}`);
      assert.ok(moved.places > 100);
      if (slowScreen) return part.skip(slowScreen);
      assert.ok(moved.median <= 20 && moved.p95 <= 50, say(moved));
    });

    await t.test("a changed file is on screen at once, and one row is drawn", async () => {
      await page.getByRole("button", { name: "Show everything" }).click();
      await page.getByRole("radio", { name: "Files" }).click();
      await page.locator(".map-row[data-path]").first().waitFor();
      const path = await page.evaluate(() => {
        const stage = document.querySelector(".map-canvas").getBoundingClientRect();
        const isSeen = (row) => {
          const { left, right, top, bottom } = row.getBoundingClientRect();
          return (
            left > stage.left && right < stage.right && top > stage.top && bottom < stage.bottom
          );
        };
        return [...document.querySelectorAll(".map-row[data-path]")].find(isSeen).dataset.path;
      });
      const change = { path, status: "modified", added: 3, removed: 1 };
      await view.answer("app.changes", { result: { sets: [], files: [change] } });
      const now = await page.evaluate(() => Date.now());
      await page.evaluate((name) => {
        window.drawn = new Set();
        const rowOf = (node) =>
          (node instanceof Element ? node : node.parentElement)?.closest(".map-row, .map-box")
            ?.dataset.path;
        new MutationObserver((all) => {
          for (const { target } of all) window.drawn.add(rowOf(target));
          const row = document.querySelector(`.map-world [data-path="${name}"]`);
          if (row?.textContent.includes("+3")) window.at ??= performance.now();
        }).observe(document.querySelector(".map-world"), {
          ...{ subtree: true, childList: true, characterData: true, attributes: true },
          attributeFilter: ["data-tint", "data-status", "class"],
        });
        window.from = performance.now();
      }, path);
      const event = {
        ...{ id: 900_001, at: now, until: now, call: null, actor: "person", subagent: null },
        ...{ kind: "edit", ok: true, files: [path], created: [], deleted: [] },
        ...{ lines: { added: 3, removed: 1 }, tests: null, step: null, prompt: null },
        text: { code: "x", args: {}, text: "x" },
      };
      await view.happen([event]);
      await until(
        () => file(page, path).innerText(),
        (text) => /\+3/.test(text),
        "the change",
      );
      const { took, drawn } = await page.evaluate(() => ({
        took: window.at - window.from,
        drawn: [...window.drawn].filter((one) => one !== undefined),
      }));
      t.diagnostic(`one change: on screen after ${took.toFixed(0)} ms, drawn: ${drawn.length}`);
      assert.deepEqual(drawn, [path]);
      assert.ok(took < 1000, `${took} ms`);
    });
  });
});
