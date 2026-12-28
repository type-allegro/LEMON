// Looking around on the map (docs/desktop.md sections 12.3 and 15.4): the wheel, dragging, the
// levels, the keys, the menu, and what comes into view by itself.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { graphOf, projectOfSize } from "../../../ui/pro/map/calc/graph.fixture.ts";
import {
  canvas,
  cursor,
  file,
  isInside,
  level,
  middleOf,
  placeOf,
  selected,
  transform,
  until,
  windows,
  zoom,
  zoomIn,
} from "./window.mjs";

const inWindow = windows();
const ADD = "src/commands/add.mjs";
const BUDGET = "src/budget.mjs";
const STORE = "src/io/store.mjs";
const near = (a, b, by = 1.5) => Math.hypot(a.x - b.x, a.y - b.y) <= by;
const wheel = async (page, at, by, times = 1) => {
  await page.mouse.move(at.x, at.y);
  for (let i = 0; i < times; i++) await page.mouse.wheel(0, by);
};
const drag = async (page, from, dx, dy) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2);
  await page.mouse.move(from.x + dx, from.y + dy);
  await page.mouse.up();
};
/** Where the sheets of the code begin, from the top of the window. */
const tops = (page) =>
  page
    .locator(".map-world .map-sheet")
    .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().top));
/** A place of the canvas with nothing on it. */
const ground = async (page) => {
  const { x, y, width, height } = await canvas(page).boundingBox();
  return { x: x + width - 30, y: y + height - 30 };
};

describe("the pointer", { concurrency: 4 }, () => {
  test("the wheel zooms at the pointer, and what is under it stays there", () =>
    inWindow({}, async (view, page) => {
      const before = middleOf(await placeOf(page, STORE));
      await wheel(page, before, -100, 2);
      await until(
        () => zoom(page).textContent(),
        (text) => text !== "100%",
        "the zoom",
      );
      assert.equal(await level(page), "files");
      assert.ok(near(middleOf(await placeOf(page, STORE)), before));
    }));

  test("the level follows the zoom at 60% and 160%, with the same file under the pointer", () =>
    inWindow({}, async (view, page) => {
      const at = middleOf(await placeOf(page, STORE));
      await wheel(page, at, -100, 4);
      await until(
        () => level(page),
        (now) => now === "code",
        "nearer",
      );
      const sheet = await placeOf(page, STORE);
      assert.ok(at.x >= sheet.x && at.x <= sheet.x + sheet.width);
      assert.equal(await page.getByRole("radio", { name: "Code" }).isChecked(), true);
      await wheel(page, at, 100, 9);
      await until(
        () => level(page),
        (now) => now === "names",
        "farther",
      );
      assert.equal(await page.getByRole("radio", { name: "Names" }).isChecked(), true);
    }));

  test("dragging moves the map, selects nothing, and leaves some of it on the canvas", () =>
    inWindow({}, async (view, page) => {
      const before = await placeOf(page, ADD);
      await drag(page, middleOf(before), 90, 50);
      const after = await placeOf(page, ADD);
      assert.ok(near(after, { x: before.x + 90, y: before.y + 50 }), JSON.stringify(after));
      assert.equal(await selected(page), null);
      for (let i = 0; i < 4; i++) await drag(page, await ground(page), -800, -500);
      const stage = await canvas(page).boundingBox();
      const boxes = await page.locator(".map-box").evaluateAll((all) =>
        all.map((one) => {
          const { x, y, right, bottom } = one.getBoundingClientRect();
          return { x, y, right, bottom };
        }),
      );
      const isSeen = ({ x, y, right, bottom }) =>
        right > stage.x + 20 &&
        bottom > stage.y + 20 &&
        x < stage.x + stage.width - 20 &&
        y < stage.y + stage.height - 20;
      assert.ok(boxes.some(isSeen), JSON.stringify(boxes));
    }));

  test("a click selects a file, one on empty ground nothing", () =>
    inWindow({}, async (view, page) => {
      const before = await transform(page);
      await file(page, ADD).click();
      assert.deepEqual(await selected(page), { kind: "file", path: ADD });
      assert.equal(await file(page, ADD).getAttribute("data-chosen"), "true");
      const { x, y } = await ground(page);
      await page.mouse.click(x, y);
      assert.equal(await selected(page), null);
      assert.equal(await page.locator(".map-world [data-chosen]").count(), 0);
      assert.equal(await transform(page), before);
    }));

  test("the right button opens the menu of the file and marks it, on empty ground nothing", () =>
    inWindow({}, async (view, page) => {
      await file(page, STORE).click({ button: "right" });
      await page.getByRole("menu").waitFor();
      assert.deepEqual(await selected(page), { kind: "file", path: STORE });
      await page.getByRole("menuitem", { name: "Show reach" }).click();
      await until(
        () => page.getByRole("button", { name: "Reach" }).getAttribute("aria-pressed"),
        (on) => on === "true",
        "the reach",
      );
      const { x, y } = await ground(page);
      await page.mouse.click(x, y, { button: "right" });
      await page.waitForTimeout(100);
      assert.equal(await page.getByRole("menu").count(), 0);
    }));
});

describe("the tools", { concurrency: 4 }, () => {
  test("the code is shown at its own size from its upper edge, with the marked file", () =>
    inWindow({}, async (view, page) => {
      await page.getByRole("radio", { name: "Code" }).click();
      await until(
        () => zoom(page).textContent(),
        (text) => text === "220%",
        "code",
      );
      await file(page, BUDGET).locator(".ui-diff-line").first().waitFor();
      // Not all sheets fit: the first of each column begins at the upper edge (section 12.3).
      const { x, y, width, height } = await canvas(page).boundingBox();
      const edge = 24;
      await until(
        async () => Math.min(...(await tops(page))) - y,
        (away) => Math.abs(away - edge) < 1,
        "the upper edge",
      );
      const sheet = await placeOf(page, BUDGET);
      assert.ok(sheet.x >= x && sheet.x + sheet.width <= x + width, "beside the canvas");
      assert.ok(sheet.y >= y && sheet.y + sheet.height <= y + height, "below the canvas");
      // A file that would not be seen from there is brought to the upper edge.
      await page.getByRole("radio", { name: "Files" }).click();
      await view.pro("markFile", STORE);
      await page.getByRole("radio", { name: "Code" }).click();
      await file(page, STORE).locator(".ui-diff-line").first().waitFor();
      const store = await placeOf(page, STORE);
      assert.ok(store.y >= y && store.y < y + height / 2 + 100, JSON.stringify(store));
      await page.getByRole("radio", { name: "Files" }).click();
      await until(
        () => zoom(page).textContent(),
        (text) => text === "100%",
        "files",
      );
    }));

  test("a sheet begins two lines above its first call, and what changed above opens it", () =>
    inWindow({}, async (_view, page) => {
      await page.getByRole("radio", { name: "Code" }).click();
      const sheet = file(page, BUDGET);
      await sheet.locator(".ui-diff-line").first().waitFor();
      const lines = () => sheet.locator(".map-line").allInnerTexts();
      const [above, ...rest] = await until(
        lines,
        ([first]) => /above/.test(first ?? ""),
        "the row",
      );
      assert.match(above, /^2 changed lines above$/);
      assert.ok(
        rest.findIndex((text) => text.includes("budgetLeft(")) === 2,
        "the first name of a call is in the third line",
      );
      await sheet.locator(".map-gap").first().click();
      await until(lines, (now) => now.every((text) => !/above/.test(text)), "the open sheet");
      assert.match((await lines())[0], /^1\s/);
    }));

  test("the names of a project that fits are its files with nothing else on them", () =>
    inWindow({}, async (view, page) => {
      const tools = page.getByRole("toolbar", { name: "Map tools" });
      const layer = (name) => tools.getByRole("button", { name });
      const isChosen = (name) => tools.getByRole("radio", { name }).isChecked();
      const where = await placeOf(page, STORE);
      await tools.getByRole("radio", { name: "Names" }).click();
      await until(
        () => file(page, BUDGET).innerText(),
        (text) => text === "budget.mjs",
        "nothing but the name",
      );
      assert.equal(await isChosen("Names"), true);
      assert.equal(await zoom(page).textContent(), "100%");
      assert.ok(near(await placeOf(page, STORE), where, 40), "the files stand where they stood");
      assert.equal(await page.locator(".map-world :is([data-tint], [data-agent])").count(), 0);
      assert.equal(await page.locator(".map-white path").count(), 0);
      for (const name of ["Activity", "Changes", "Reach", "Checks"])
        assert.equal(await layer(name).getAttribute("aria-pressed"), "false", name);
      // Whoever asks for a layer gets the files with it, and with those that were on before.
      await layer("Checks").click();
      assert.equal(await isChosen("Files"), true);
      for (const name of ["Activity", "Changes", "Checks"])
        assert.equal(await layer(name).getAttribute("aria-pressed"), "true", name);
      assert.match(await file(page, BUDGET).innerText(), /Waiting/);
    }));

  test("the names of a larger project are cards at their own size", () =>
    inWindow(
      { answers: { "flow.graph": { result: graphOf(projectOfSize(400)) } } },
      async (view, page) => {
        await page.getByRole("radio", { name: "Names" }).click();
        await until(
          () => zoom(page).textContent(),
          (text) => text === "40%",
          "names",
        );
        assert.equal(await level(page), "names");
        assert.ok((await page.locator(".map-card").count()) > 3);
      },
    ));

  test("the buttons and the keys zoom in steps, Fit shows everything", () =>
    inWindow({}, async (view, page) => {
      const whole = await transform(page);
      await zoomIn(page).click();
      assert.equal(await zoom(page).textContent(), "125%");
      await canvas(page).focus();
      await page.keyboard.press("+");
      assert.equal(await zoom(page).textContent(), "150%");
      await page.keyboard.press("-");
      await zoom(page).click();
      assert.equal(await zoom(page).textContent(), "100%");
      await page.getByRole("button", { name: "Show everything" }).click();
      assert.equal(await transform(page), whole);
    }));
});

for (const width of [1024, 760])
  test(`all tools are in sight at ${width}, and the layers say their names`, () =>
    inWindow({ size: { width, height: 700 } }, async (view, page) => {
      const row = await page.locator(".map .ui-tools").boundingBox();
      for (const tool of await page.locator(".map .ui-tools > :is(button, [role])").all()) {
        const box = await tool.boundingBox();
        assert.ok(isInside(box, row), JSON.stringify([box, row]));
      }
      const checks = page.getByRole("button", { name: "Checks", exact: true });
      await checks.hover();
      await page.locator(".ui-tooltip", { hasText: "Checks" }).waitFor();
      await checks.click();
      assert.equal(await checks.getAttribute("aria-pressed"), "true");
    }));

describe("the keys", { concurrency: 4 }, () => {
  test("go along the lines, Enter opens the properties", () =>
    inWindow({}, async (view, page) => {
      await file(page, "bin/cli.mjs").click();
      await page.keyboard.press("ArrowRight");
      const first = await cursor(page);
      assert.match(first, /^(add|import|list|report)\.mjs/);
      await page.keyboard.press("Home");
      assert.match(await cursor(page), /^add\.mjs, changed, 5 added, 1 removed/);
      await page.keyboard.press("ArrowRight");
      assert.match(await cursor(page), /^budget\.mjs/);
      await page.keyboard.press("ArrowDown");
      assert.match(await cursor(page), /^table\.mjs/);
      await page.keyboard.press("Enter");
      assert.deepEqual(await selected(page), { kind: "file", path: "src/report/table.mjs" });
    }));

  test("show where they are, and bring it onto the canvas", () =>
    inWindow({}, async (view, page) => {
      await file(page, ADD).click();
      const ring = page.locator(".map-cursor");
      assert.equal(await ring.isVisible(), false);
      const { x, y, width } = await canvas(page).boundingBox();
      await drag(page, await ground(page), 0, -420);
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowDown");
      assert.equal(await ring.isVisible(), true);
      const stage = await canvas(page).boundingBox();
      await until(
        async () => isInside(await ring.boundingBox(), stage),
        Boolean,
        "the ring is on the canvas",
      );
      await page.mouse.click(x + width - 20, y + 20);
      assert.equal(await ring.isVisible(), false);
    }));

  test("Shift with an arrow moves the map", () =>
    inWindow({}, async (view, page) => {
      const before = await placeOf(page, ADD);
      await canvas(page).focus();
      await page.keyboard.press("Shift+ArrowRight");
      assert.ok(near(await placeOf(page, ADD), { x: before.x - 60, y: before.y }));
    }));

  for (const key of ["Shift+F10", "ContextMenu"])
    test(`${key} opens the menu of the file the keys are at`, () =>
      inWindow({}, async (view, page) => {
        await file(page, ADD).click();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press(key);
        await page.getByRole("menu").waitFor();
        assert.equal(await page.getByRole("menu").count(), 1);
        const path = "src/commands/import.mjs";
        assert.deepEqual(await selected(page), { kind: "file", path });
        const [menu, row] = [await page.getByRole("menu").boundingBox(), await placeOf(page, path)];
        assert.ok(Math.abs(menu.x - row.x) < 60 && Math.abs(menu.y - row.y) < 60);
        await page.keyboard.press("Escape");
        await page.getByRole("menu").waitFor({ state: "detached" });
      }));
});

describe("what comes into view", { concurrency: 4 }, () => {
  test("a file that was marked elsewhere, when it is not there", () =>
    inWindow({}, async (view, page) => {
      const whole = await transform(page);
      await view.pro("selectFile", "src/core/money.mjs");
      await page.waitForTimeout(80);
      assert.equal(await transform(page), whole);
      await drag(page, await ground(page), -700, 0);
      await view.pro("selectFile", "bin/cli.mjs");
      const stage = await canvas(page).boundingBox();
      await until(
        async () => isInside(await placeOf(page, "bin/cli.mjs"), stage),
        Boolean,
        "the file is on the canvas",
      );
    }));

  test("the place is kept while another tab is on screen", () =>
    inWindow({}, async (view, page) => {
      await wheel(page, middleOf(await placeOf(page, STORE)), -100);
      await drag(page, await ground(page), -120, -40);
      const left = await placeOf(page, STORE);
      await view.pro("chooseTab", "changes");
      await canvas(page).waitFor({ state: "detached" });
      await view.pro("chooseTab", "map");
      await file(page, STORE).waitFor();
      assert.ok(near(await placeOf(page, STORE), left));
    }));

  test("a file that comes moves nothing the person looks at", () =>
    inWindow({}, async (view, page) => {
      await drag(page, await ground(page), -40, -30);
      const before = await placeOf(page, STORE);
      const graph = await page.evaluate(async () => {
        const params = { workspace: "w-expense-cli", level: "file", others: true };
        return (await window.madeHost("flow.graph", params)).result;
      });
      const { nodes } = graph;
      const like = nodes.find(({ path }) => path === "src/commands/add.mjs");
      const more = Array.from({ length: 3 }, (_, i) => ({
        ...like,
        id: `f:src/commands/a${i}.mjs`,
        path: `src/commands/a${i}.mjs`,
        name: `a${i}.mjs`,
      }));
      const result = { ...graph, revision: graph.revision + 1, nodes: [...nodes, ...more] };
      await view.answer("flow.graph", { result });
      await view.answer("flow.status", {
        result: { revision: result.revision, files: 1, totalFiles: 1, indexing: null },
      });
      await view.put({});
      await file(page, "src/commands/a0.mjs").waitFor();
      assert.ok(near(await placeOf(page, STORE), before));
    }));

  test("the marked file in the middle, with the focus on the map, after the last answer", () =>
    inWindow({}, async (view, page) => {
      await view.answer("approval.decide", { result: { taken: true } });
      const { requests } = await page.evaluate(() => window.harness.sample.state);
      const [open] = requests.filter(({ state }) => state === "open");
      await view.put({ requests: [open] });
      await view.pro("selectFile", STORE);
      await view.pro("chooseSide", "requests");
      await page
        .locator(".asks-card")
        .getByRole("button", { name: /^Allow once/ })
        .click();
      await until(
        () => view.calls("approval.decide"),
        ({ length }) => length === 1,
        "the answer",
      );
      await view.put({ requests: [] });
      const middle = middleOf(await canvas(page).boundingBox());
      await until(
        async () => middleOf(await placeOf(page, STORE)),
        (at) => near(at, middle),
        `the middle ${JSON.stringify(middle)}`,
      );
      assert.equal(await page.evaluate(() => document.activeElement.className), "map-canvas");
    }));
});
