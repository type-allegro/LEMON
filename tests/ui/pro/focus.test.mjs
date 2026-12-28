// Where the keys are, seen: a ring stands around one entry and never around a whole part of the
// window (docs/desktop.md section 15.4).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { apply, undo } from "../changes/table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const inPro = async (address, options, run) => {
  const view = await harness.open({ address: `pro:${address}`, ...options });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};

/** Every element with a visible ring, also one that is drawn by `::after`. */
const rings = (page) =>
  page.evaluate(() => {
    const isRing = (style) => style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
    const named = (one) => one.className?.baseVal ?? String(one.className || one.localName);
    return [...document.querySelectorAll("body *")].flatMap((one) => {
      const own = isRing(getComputedStyle(one)) && one.getClientRects().length > 0;
      const after = getComputedStyle(one, "::after");
      const over =
        one === document.activeElement &&
        after.content !== "none" &&
        parseFloat(after.borderTopWidth) === 2;
      return own || over ? [named(one)] : [];
    });
  });
/** Whether all of an element is inside of another one. */
const isInside = (page, inner, outer) =>
  page.evaluate(
    ([inner, outer]) => {
      const [a, b] = [inner, outer].map((one) =>
        document.querySelector(one).getBoundingClientRect(),
      );
      return (
        a.top >= b.top - 1 &&
        a.bottom <= b.bottom + 1 &&
        a.left >= b.left - 1 &&
        a.right <= b.right + 1
      );
    },
    [inner, outer],
  );
/** Goes on with Tab until the focus is there. */
const tabTo = async (page, selector) => {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((one) => document.activeElement?.matches(one) ?? false, selector))
      return;
  }
  assert.fail(`Tab does not reach ${selector}`);
};

describe("the ring of the focus", { concurrency: 4 }, () => {
  for (const address of ["ask", "far"])
    test(`stands around the entry on the map, not around the map: ${address}`, () =>
      inPro(address, {}, async (_view, page) => {
        await tabTo(page, ".map-canvas");
        await page.locator(".map-cursor").waitFor();
        assert.deepEqual(await rings(page), ["map-cursor"]);
        assert.ok(await isInside(page, ".map-cursor", ".map-canvas"));
        await page.keyboard.press("ArrowDown");
        assert.deepEqual(await rings(page), ["map-cursor"]);
      }));

  test("stands around the map once the entry has left the canvas", () =>
    inPro("ask", {}, async (_view, page) => {
      await tabTo(page, ".map-canvas");
      await page.keyboard.press("Home");
      for (let i = 0; i < 30; i++) await page.keyboard.press("Shift+ArrowDown");
      await page.waitForFunction(() => !document.querySelector(".map-canvas[data-at]"));
      assert.ok((await rings(page)).includes("map-canvas"));
      // The next step of the keys brings the entry back.
      await page.keyboard.press("End");
      await page.waitForFunction(() => document.querySelector(".map-canvas[data-at]"));
      assert.deepEqual(await rings(page), ["map-cursor"]);
    }));

  test("is no thinner than 2 px, however small the map is drawn", () =>
    inPro("far", {}, async (_view, page) => {
      await tabTo(page, ".map-canvas");
      const [width, scale] = await page.locator(".map-cursor").evaluate((ring) => {
        const { a } = new DOMMatrix(getComputedStyle(ring.closest(".map-world")).transform);
        return [parseFloat(getComputedStyle(ring).outlineWidth), a];
      });
      assert.ok(scale < 0.9, `the map is small: ${scale}`);
      assert.ok(width * scale >= 2 && width * scale < 2 + scale, `${width} at ${scale}`);
    }));

  for (const address of ["ask", "far"])
    test(`stands around the row of the tree, which is brought into sight: ${address}`, () =>
      inPro(address, {}, async (_view, page) => {
        await tabTo(page, ".pro-panel-files [role=tree]");
        assert.deepEqual(await rings(page), ["ui-virtual-row"]);
        assert.ok(
          await isInside(page, ".pro-panel-files [data-active]", ".pro-panel-files [role=tree]"),
        );
      }));

  test("stands around the row of the list of events", () =>
    inPro("events", {}, async (view, page) => {
      await view.pro("chooseBottom", "events");
      await page.locator(".timeline-event").first().waitFor();
      await tabTo(page, ".timeline-events [aria-activedescendant]");
      assert.deepEqual(await rings(page), ["ui-virtual-row"]);
    }));
});

describe("a dialog that opens", { concurrency: 4 }, () => {
  for (const [address, open] of Object.entries({ apply, undo }))
    test(`has the focus itself and no ring until the first Tab: ${address}`, () =>
      inPro(address, {}, async (view, page) => {
        // The person was at the keys before.
        await tabTo(page, ".pro-panel-files [role=tree]");
        await open(view);
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        await page.waitForFunction(() =>
          document.querySelector("[role=dialog]").contains(document.activeElement),
        );
        assert.equal(await dialog.evaluate((one) => one === document.activeElement), true);
        assert.deepEqual(await rings(page), []);
        await page.keyboard.press("Tab");
        const first = await dialog.evaluate((one) => {
          const at = document.activeElement;
          const all = [...one.querySelectorAll("button, input, textarea, [tabindex='0']")].filter(
            (each) => !each.disabled && !each.closest("header") && each.getClientRects().length > 0,
          );
          return {
            isIn: one.contains(at) && at !== one,
            isFirst: all[0] === at || all[0]?.contains(at),
          };
        });
        assert.deepEqual(first, { isIn: true, isFirst: true });
        assert.equal((await rings(page)).length, 1);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement?.matches("[role=tree]"));
      }));

  // It is opened to write: what is typed has to land in the field.
  for (const address of ["task", "nogit"])
    test(`has its field ready and no ring until the first Tab: ${address}`, () =>
      inPro(address, {}, async (view, page) => {
        await tabTo(page, ".pro-panel-files [role=tree]");
        await view.pro("openDialog", { kind: "task" });
        const field = page.getByRole("dialog").locator("textarea");
        await field.waitFor();
        await page.waitForFunction(() => document.activeElement?.matches("[role=dialog] textarea"));
        assert.deepEqual(await rings(page), []);
        await page.keyboard.press("Tab");
        assert.equal(
          await page.evaluate(() => document.activeElement?.matches("[role=dialog] button")),
          true,
        );
        assert.equal((await rings(page)).length, 1);
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.type("Sort the list");
        assert.equal(await field.inputValue(), "Sort the list");
        await page.keyboard.press("Escape");
        await field.waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement?.matches("[role=tree]"));
      }));

  test("the finder has its field, and the line below it", () =>
    inPro("find", {}, async (view, page) => {
      await view.pro("setFinding", true);
      const field = page.getByRole("combobox");
      await field.waitFor();
      await page.waitForFunction(() => document.activeElement?.role === "combobox");
      assert.deepEqual(await rings(page), []);
      const lines = await page
        .locator(".start-find")
        .evaluate((one) =>
          [one, ...one.querySelectorAll("*")]
            .map((each) => getComputedStyle(each).boxShadow)
            .filter((shadow) => /inset/.test(shadow) && /-2px/.test(shadow)),
        );
      assert.equal(lines.length, 1);
    }));
});
