// The shell in the real window: the layout holds at two sizes, the code view, Search and Instruct
// open from the keyboard, an instruction in words changes the project through the real host, and
// the layout comes back after the app restarts on the same data folder.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { dispose, launch, makeBox, repoRoot, result, waitFor, withApp } from "./app.mjs";
import {
  assertBadgesWhole,
  assertHeadersHold,
  assertShellFits,
  tabAround,
} from "./operate/layout.mjs";
import { bottomTab, createProject, rightTab, select } from "./product/ui.mjs";

const shots = join(repoRoot, ".lemon-dev", "shots");

/** Resize the real window through the Electron app handle and wait until the page sees it. */
async function resize(run, width, height) {
  await run.app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const [win] = BrowserWindow.getAllWindows();
      win.setContentSize(w, h);
    },
    [width, height],
  );
  await waitFor(
    async () =>
      (await run.page.evaluate(() => [innerWidth, innerHeight])).join("x") === width + "x" + height,
    "the window to become " + width + " by " + height,
  );
  // The page handles a resize (its resize event, and with it the narrow layout that closes the
  // right panel once) when it draws its next frame. A window that is not in front, as on a busy
  // Windows desktop, draws that frame up to a second later, while innerWidth is new at once.
  await run.page.evaluate(
    () =>
      new Promise((done) => {
        const late = setTimeout(done, 4000);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(late);
            done();
          }),
        );
      }),
  );
  await delay(300);
}

const boxOf = (page, selector) => page.locator(selector).first().boundingBox();
const overlap = (a, b) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 &&
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;

/** The title bar, the one-row toolbar, the canvas and the failing check: visible, inside, apart. */
async function assertLayoutHolds(page, label) {
  const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
  const named = {
    "title bar": "header.titlebar",
    toolbar: ".toolbar",
    canvas: ".canvas-pane .blueprint-canvas",
    "failing check": ".panel-bottom .test-detail",
  };
  const boxes = {};
  for (const [name, selector] of Object.entries(named)) {
    const box = await boxOf(page, selector);
    assert.ok(box, label + ": " + name + " is not visible");
    assert.ok(
      box.width > 20 && box.height > 10,
      label + ": " + name + " is empty " + JSON.stringify(box),
    );
    assert.ok(
      box.x >= -0.5 &&
        box.y >= -0.5 &&
        box.x + box.width <= width + 0.5 &&
        box.y + box.height <= height + 0.5,
      label + ": " + name + " is outside the window " + JSON.stringify(box),
    );
    boxes[name] = box;
  }
  const names = Object.keys(boxes);
  for (const [i, a] of names.entries())
    for (const b of names.slice(i + 1))
      assert.ok(!overlap(boxes[a], boxes[b]), label + ": " + a + " overlaps " + b);

  // One row: every visible child sits inside the toolbar's height and none is pushed out of its width.
  const toolbar = boxes.toolbar;
  assert.ok(toolbar.height <= 36, label + ": the toolbar is " + toolbar.height + " high");
  const children = await page
    .locator(".toolbar > *")
    .evaluateAll((nodes) =>
      nodes
        .map((n) => n.getBoundingClientRect())
        .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })),
    );
  for (const child of children.filter((c) => c.width > 0)) {
    assert.ok(
      child.y >= toolbar.y - 1 && child.y + child.height <= toolbar.y + toolbar.height + 1,
      label + ": a toolbar item left the row",
    );
    assert.ok(
      child.x + child.width <= toolbar.x + toolbar.width + 1,
      label + ": a toolbar item left the toolbar",
    );
  }
  assert.ok(boxes["title bar"].height <= 40, label + ": the title bar wrapped");
  assert.ok(
    await page.locator(".panel-bottom .test-detail").getByText("Failed").first().isVisible(),
    label + ": no failing check is shown",
  );
  return boxes;
}

async function shot(page, name) {
  mkdirSync(shots, { recursive: true });
  const path = join(shots, name);
  await page.screenshot({ path });
  return path;
}

test("layout holds, keys open code, search and instruct, words change the project, layout returns", async () => {
  const box = makeBox();
  try {
    const first = await launch(box);
    const { page } = first;
    await resize(first, 1280, 800);

    // Create a project from the first sample template through the UI.
    await page.getByRole("main").getByRole("button", { name: "New Project" }).click();
    const dialog = page.getByRole("dialog", { name: "New Project" });
    await dialog.getByRole("combobox").selectOption({ label: "Frame lab sample" });
    await dialog.getByRole("button", { name: "Create" }).click();
    await page.locator(".blueprint-canvas").waitFor({ timeout: 15000 });
    await page.locator(".panel-bottom .test-detail").waitFor({ timeout: 15000 });
    const listed = await result(page, "project.list");
    assert.equal(listed.projects.length, 1);
    const project = listed.projects[0].id;
    const opened = await result(page, "project.open", { project });
    assert.equal(await page.title(), opened.blueprint.name + " - LEMON");

    // 1280 by 800: both side panels are open and everything is reachable.
    assert.ok(await page.locator("section[aria-label='Side panel']").isVisible());
    await assertLayoutHolds(page, "1280x800");
    const wide = await shot(page, "layout-1280x800.png");

    // 880 by 560: the right panel closes once, and the user can open it again.
    await resize(first, 880, 560);
    assert.equal(await page.locator("section[aria-label='Side panel']").count(), 0);
    await assertLayoutHolds(page, "880x560");
    const narrow = await shot(page, "layout-880x560.png");
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Control+Alt+B");
    assert.ok(await page.locator("section[aria-label='Side panel']").isVisible());
    await page.keyboard.press("Control+Alt+B");
    assert.equal(await page.locator("section[aria-label='Side panel']").count(), 0);

    // S splits the center: the canvas and the host's code side by side.
    await page.keyboard.press("s");
    const code = page.getByRole("region", { name: "Generated code" });
    await code.waitFor();
    const firstLine = opened.evaluation.code.split("\n").find((line) => line.trim());
    assert.ok(
      (await code.innerText()).includes(firstLine.trim()),
      "the code view shows the host's code",
    );
    const canvasBox = await boxOf(page, ".canvas-pane");
    assert.ok(canvasBox.width > 150, "the canvas keeps room beside the code");
    await assertLayoutHolds(page, "880x560 with the code split");

    // Ctrl+Shift+F opens Search with the cursor in its field.
    await page.keyboard.press("Control+Shift+F");
    const search = page.getByRole("searchbox", { name: "Search the project" });
    await search.waitFor();
    assert.ok(
      await search.evaluate((el) => el === document.activeElement),
      "Search takes the focus",
    );
    await search.fill(opened.blueprint.nodes[0].title);
    await page.locator(".search-row").first().waitFor();
    await search.fill("");
    await page.evaluate(() => document.activeElement?.blur());

    // Ctrl+I opens Instruct. The instruction is typed in words and changes the project.
    const titles = opened.blueprint.nodes.map((n) => n.title.toLowerCase());
    const target = opened.blueprint.nodes.find(
      (n) => n.kind === "gallery" && titles.filter((t) => t === n.title.toLowerCase()).length === 1,
    );
    assert.ok(target, "the template has a gallery node with a unique title");
    await page.keyboard.press("Control+I");
    const instruct = page.getByRole("dialog", { name: "Instruct" });
    await instruct.waitFor();
    await instruct
      .getByRole("textbox", { name: "Instruction" })
      .fill("rename " + target.title + " to Renamed in words");
    await instruct.getByText("Will do").waitFor();
    assert.equal(
      (await result(page, "project.open", { project })).blueprint.revision,
      opened.blueprint.revision,
      "nothing is sent before Apply",
    );
    await instruct.getByRole("button", { name: "Apply" }).click();
    await instruct.waitFor({ state: "detached" });
    const after = await waitFor(async () => {
      const state = await result(page, "project.open", { project });
      return state.blueprint.revision > opened.blueprint.revision ? state : null;
    }, "a new revision from the host");
    assert.equal(after.blueprint.nodes.find((n) => n.id === target.id).title, "Renamed in words");
    const history = await result(page, "project.history", { project, limit: 5 });
    assert.equal(history.changes[0].via, "instruction");

    // Change the layout, then restart on the same data folder.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Control+J");
    await page.keyboard.press("d");
    await page.waitForFunction(
      () => document.querySelector(".shell")?.getAttribute("data-density") === "comfortable",
    );
    const remembered = await page.evaluate(() => JSON.parse(localStorage.getItem("lemon.layout")));
    assert.deepEqual(
      {
        bottom: remembered.bottom,
        split: remembered.split,
        leftView: remembered.leftView,
        density: remembered.density,
      },
      { bottom: false, split: true, leftView: "search", density: "comfortable" },
    );
    await delay(1500);
    await first.close();

    const second = await launch(box);
    const again = second.page;
    assert.deepEqual(await again.evaluate(() => [innerWidth, innerHeight]), [880, 560]);
    assert.equal(await again.locator(".shell").getAttribute("data-density"), "comfortable");
    assert.equal(await again.locator(".panel-bottom").count(), 0, "the bottom panel stays hidden");
    assert.equal(
      await again.locator("section[aria-label='Side panel']").count(),
      0,
      "the right panel stays hidden",
    );
    assert.ok(
      await again.getByRole("searchbox", { name: "Search the project" }).isVisible(),
      "the Search view is restored",
    );
    assert.deepEqual(
      await again.evaluate(() => JSON.parse(localStorage.getItem("lemon.layout"))),
      remembered,
    );
    // Opening the project brings the code split back beside the canvas.
    await again.getByRole("button", { name: "Project", exact: true }).click();
    await again
      .getByRole("button", { name: "Renamed in words" })
      .first()
      .waitFor({ timeout: 2000 })
      .catch(() => {});
    await again.locator(".side-list[aria-label='Projects'] .side-row").first().click();
    await again.getByRole("region", { name: "Generated code" }).waitFor();
    await second.close();
    console.log("layout screenshots:", wide, narrow);
  } finally {
    await dispose(box);
  }
});

const sizes = [
  [880, 560],
  [1280, 800],
];

/** Open or close a panel with its key, and wait until the window shows it so. */
async function panel(page, selector, keys, want) {
  if ((await page.locator(selector).count()) > 0 === want) return;
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press(keys);
  await waitFor(async () => (await page.locator(selector).count()) > 0 === want, keys);
}

test("every control of a panel header lies inside its panel and the window, and nothing scrolls the shell", async () => {
  await withApp(async (run) => {
    const { page } = run;
    await createProject(page, { template: "Frame lab sample" });
    for (const [width, height] of sizes) {
      await resize(run, width, height);
      let combos = 0;
      for (const split of [false, true])
        for (const left of [false, true])
          for (const right of [false, true])
            for (const bottom of [false, true]) {
              await panel(page, ".sidebar", "Control+B", left);
              await panel(page, "section[aria-label='Side panel']", "Control+Alt+B", right);
              await panel(page, "section[aria-label='Bottom panel']", "Control+J", bottom);
              await panel(page, "section[aria-label='Generated code']", "s", split);
              const label =
                width +
                "x" +
                height +
                " left=" +
                left +
                " right=" +
                right +
                " bottom=" +
                bottom +
                " split=" +
                split;
              const found = await assertHeadersHold(page, label);
              if (right) {
                assert.ok(
                  found["right panel"] >= 4,
                  label + ": the right panel header has its tabs and its button",
                );
                const hide = page.getByRole("button", { name: "Hide right panel" });
                const [box, window] = [
                  await hide.boundingBox(),
                  await page.evaluate(() => innerWidth),
                ];
                assert.ok(
                  box && box.x + box.width <= window,
                  label + ": the pointer reaches Hide right panel",
                );
              }
              if (bottom)
                assert.ok(
                  found["bottom panel"] >= 6,
                  label + ": the bottom header has its controls",
                );
              await assertShellFits(page, label);
              await tabAround(page, label);
              await assertShellFits(page, label + " after Tab");
              combos += 1;
            }
      assert.equal(combos, 16);
    }
  });
});

test("a badge of Impact, Decisions and the Inspector is never broken, and the value beside it is whole when it fits", async () => {
  await withApp(async (run) => {
    const { page } = run;
    await createProject(page, { template: "Frame lab sample" });
    for (const [width, height] of sizes) {
      const label = width + "x" + height;
      await resize(run, width, height);
      await panel(page, ".sidebar", "Control+B", true);
      await panel(page, "section[aria-label='Side panel']", "Control+Alt+B", true);
      await panel(page, "section[aria-label='Bottom panel']", "Control+J", true);
      await select(page, "PairResolver");
      await bottomTab(page, "Impact");
      const suggest = page.getByRole("button", { name: "Suggest a correction" });
      await suggest.click();
      await page.getByRole("form", { name: "Proposed correction" }).waitFor();
      await page.getByRole("button", { name: "Preview", exact: true }).click();
      await page
        .getByRole("region", { name: "Preview" })
        .getByText("Preview. Nothing has changed.")
        .waitFor();

      const current = page.locator(".review-current .mono");
      assert.equal((await current.innerText()).trim(), "key");
      assert.ok(
        (await assertBadgesWhole(page, ".panel-bottom", label + " Impact")) >= 2,
        label + ": Impact shows badges",
      );
      // The value gets the room that is left. At the default size it fits whole.
      const cut = await current.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      if (width >= 1280) assert.equal(cut, false, label + ": the value key is cut");
      else
        assert.equal(
          cut ? await current.getAttribute("title") : "key",
          "key",
          label + ": a cut value has its whole text as the tooltip",
        );

      await rightTab(page, "Decisions");
      assert.ok((await assertBadgesWhole(page, ".panel-right", label + " Decisions")) >= 2);
      await rightTab(page, "Inspector");
      assert.ok((await assertBadgesWhole(page, ".panel-right", label + " Inspector")) >= 2);
    }
  });
});

test("no link of the canvas is a Tab stop", async () => {
  await withApp(async (run) => {
    const { page } = run;
    await createProject(page, { template: "Frame lab sample" });
    await resize(run, 1280, 800);
    assert.equal(await page.locator("a").count(), 0, "the window has no link at all");
    assert.equal(await page.locator(".react-flow a, a[href*='reactflow']").count(), 0);
    await page.evaluate(() => document.activeElement?.blur());
    const stops = [];
    for (let i = 0; i < 80; i += 1) {
      await page.keyboard.press("Tab");
      stops.push(
        await page.evaluate(() => {
          const el = document.activeElement;
          return {
            link: !!el?.closest("a, [href]"),
            inCanvas: !!el?.closest(".react-flow, .blueprint-canvas"),
            name: el?.getAttribute("aria-label") || el?.textContent?.trim().slice(0, 30) || "",
          };
        }),
      );
    }
    assert.deepEqual(
      stops.filter((s) => s.link),
      [],
      "no Tab stop is a link",
    );
    assert.ok(
      stops.some((s) => s.inCanvas),
      "the canvas itself is still reached by Tab",
    );
  });
});

/** What a person sees as the size of the interface: text, bars, panels, cards and the two zooms. */
async function interfaceSize(run) {
  const page = await run.page.evaluate(() => {
    const size = (selector) => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      return box ? [Math.round(box.width * 10) / 10, Math.round(box.height * 10) / 10] : null;
    };
    const font = (selector) => {
      const el = document.querySelector(selector);
      return el ? getComputedStyle(el).fontSize : null;
    };
    return {
      text: [font("html"), font("body"), font("[role='menuitem']"), font(".statusbar")],
      titleBar: size("header.titlebar")?.[1],
      menuBar: size("[role='menubar']"),
      rail: size(".rail")?.[0],
      left: size(".sidebar")?.[0],
      right: size(".panel-right")?.[0],
      bottom: size(".panel-bottom")?.[1],
      statusBar: size(".statusbar")?.[1],
      toolbar: size(".toolbar")?.[1],
      card: size(".react-flow__node"),
      canvasZoom: document.querySelector(".react-flow__viewport")?.style.transform ?? null,
      pixelRatio: devicePixelRatio,
      pinch: visualViewport?.scale ?? 1,
    };
  });
  const zoom = await run.app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0];
    return [webContents.getZoomFactor(), webContents.getZoomLevel()];
  });
  return { ...page, pageZoom: zoom };
}

test("a larger window gives more room and never a larger interface, and nothing zooms the page", async () => {
  const box = makeBox();
  try {
    let run = await launch(box);
    const { page } = run;
    await createProject(page, { template: "Frame lab sample" });
    await resize(run, 1040, 640);
    const small = await interfaceSize(run);
    for (const [name, value] of Object.entries(small))
      assert.ok(value !== null && value !== undefined, "at 1040 by 640 " + name + " was measured");
    assert.deepEqual(small.pageZoom, [1, 0], "the page is not zoomed");
    const canvas = async () => (await boxOf(page, ".canvas-pane")) ?? { width: 0, height: 0 };
    const roomSmall = await canvas();

    // As large as this screen allows, so that the test also runs on a small virtual screen.
    const area = await run.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize);
    const steps = [
      [1280, 800],
      [1600, 1000],
      [2400, 1300],
    ].filter(([w, h], i) => i === 0 || (w <= area.width && h <= area.height));
    for (const [width, height] of steps) {
      await resize(run, width, height);
      const label = "at " + width + " by " + height;
      assert.deepEqual(
        await interfaceSize(run),
        small,
        label + " the interface has the size it had",
      );
      const room = await canvas();
      assert.ok(
        Math.abs(room.width - roomSmall.width - (width - 1040)) <= 1 &&
          Math.abs(room.height - roomSmall.height - (height - 640)) <= 1,
        label + " the canvas got all of the new room: " + JSON.stringify([roomSmall, room]),
      );
    }

    // Outside the canvas neither Ctrl with the wheel nor Ctrl with plus, minus or zero zooms.
    const before = await interfaceSize(run);
    const side = await boxOf(page, ".sidebar");
    await page.mouse.move(side.x + side.width / 2, side.y + side.height / 2);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -480);
    await page.mouse.wheel(0, 240);
    await page.keyboard.up("Control");
    for (const key of [
      "Control+Equal",
      "Control+Shift+Equal",
      "Control+Minus",
      "Control+NumpadAdd",
    ])
      await page.keyboard.press(key);
    await delay(400);
    assert.deepEqual(await interfaceSize(run), before, "the wheel and the keys zoomed nothing");

    // A window that starts large starts with the same interface. The canvas is fitted again when a
    // project opens, so its zoom and the cards are left out here.
    const last = steps.at(-1);
    await delay(1500);
    await run.close();
    run = await launch(box);
    const again = run.page;
    await waitFor(
      async () =>
        (await again.evaluate(() => [innerWidth, innerHeight])).join("x") === last.join("x"),
      "the window to come back at " + last.join(" by "),
    );
    await again.locator(".side-list[aria-label='Projects'] .side-row").first().click();
    await again.locator(".react-flow__node").first().waitFor();
    const { card: _card, canvasZoom: _zoom, ...chrome } = small;
    const { card: _card2, canvasZoom: _zoom2, ...chromeAgain } = await interfaceSize(run);
    assert.deepEqual(chromeAgain, chrome, "after a restart in the large window");
    await run.close();
  } finally {
    await dispose(box);
  }
});
