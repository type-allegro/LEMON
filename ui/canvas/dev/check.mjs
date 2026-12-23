#!/usr/bin/env node
// Development only. Drives the canvas harness with real pointer and key input in Chromium and
// asserts on the edits, issues and events the canvas emits.
//   node ui/canvas/dev/check.mjs
import assert from "node:assert/strict";
import { openPage, serveDev } from "./server.mjs";

const server = await serveDev();
let session;
const results = [];
try {
  session = await openPage(server.url);
  await run(session);
} catch (error) {
  results.push(["setup", error]);
} finally {
  await session?.browser.close();
  await server.close();
}

async function run({ page, problems, version }) {
  // Page helpers ---------------------------------------------------------------------------
  const frames = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  const node = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
  const heading = (id) => node(id).locator(".bc-heading strong");
  const handle = (id, port) => node(id).locator(`.react-flow__handle[data-handleid="${port}"]`);
  const centre = async (locator) => {
    const box = await locator.boundingBox();
    assert.ok(box, "the element is not on screen");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const snapshot = () =>
    page.evaluate(() => ({
      edits: structuredClone(window.__canvas.edits),
      issues: [...window.__canvas.issues],
      events: structuredClone(window.__canvas.events),
      selected: [...window.__canvas.selected()],
      zoom: window.__canvas.zoom(),
      blueprint: structuredClone(window.__canvas.blueprint()),
    }));
  const transform = () => page.locator(".react-flow__viewport").evaluate((e) => e.style.transform);
  const viewport = async () => {
    const m = /translate\((-?[\d.e+-]+)px,\s*(-?[\d.e+-]+)px\) scale\(([\d.e+-]+)\)/.exec(
      await transform(),
    );
    assert.ok(m, "no viewport transform");
    return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
  };
  async function load(name, options = {}) {
    await page.evaluate(([n, o]) => window.__canvas.load(n, o), [name, options]);
    await page.waitForFunction(
      () => window.__canvas.zooms.length > 0 && document.querySelector(".react-flow__node"),
    );
    await frames();
  }
  async function drag(from, to, { steps = 12, during } = {}) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(
        from.x + ((to.x - from.x) * i) / steps,
        from.y + ((to.y - from.y) * i) / steps,
      );
      if (i === Math.ceil(steps / 2) && during) await during();
    }
    await frames();
    await page.mouse.up();
    await frames();
  }
  const click = async (id, modifiers = []) => {
    await heading(id).click({ modifiers });
    await frames();
  };
  const edgeMidpoint = (id) =>
    page.locator(`[data-testid="rf__edge-${id}"] .react-flow__edge-path`).evaluate((path) => {
      const p = path
        .getPointAtLength(path.getTotalLength() / 2)
        .matrixTransform(path.getScreenCTM());
      return { x: p.x, y: p.y };
    });
  const clickPane = async () => {
    await page.mouse.click(640, 760);
    await frames();
  };
  const setZoom = async (target) => {
    await page.evaluate((z) => {
      const c = window.__canvas.controller();
      c.zoomBy(z / window.__canvas.zoom());
    }, target);
    await page.waitForFunction((z) => Math.abs(window.__canvas.zoom() - z) < 0.01, target);
    await frames();
  };
  const close = (actual, expected, tolerance, message) =>
    assert.ok(
      Math.abs(actual - expected) <= tolerance,
      `${message}: ${actual} is not within ${tolerance} of ${expected}`,
    );
  const sameSet = (actual, expected) => assert.deepEqual([...actual].sort(), [...expected].sort());

  async function step(name, body) {
    try {
      await body();
      results.push([name]);
      console.log("  ok   " + name);
    } catch (error) {
      results.push([name, error]);
      console.log(
        "  FAIL " + name + "\n       " + String(error.message).split("\n").join("\n       "),
      );
    }
  }

  await page.goto(server.url + "?fixture=frame-lab");
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => window.__canvas?.zooms.length > 0);
  console.log("Chromium " + version + " on " + server.mode + " at " + server.url);

  // Selection -----------------------------------------------------------------------------
  await step("Shift+click builds a multi-selection and the last ID is primary", async () => {
    await load("frame-lab", { selected: [] });
    await click("reader-A");
    assert.deepEqual((await snapshot()).selected, ["reader-A"]);
    await click("reader-B", ["Shift"]);
    assert.deepEqual((await snapshot()).selected, ["reader-A", "reader-B"]);
    await click("pair", ["Shift"]);
    assert.deepEqual((await snapshot()).selected, ["reader-A", "reader-B", "pair"]);
    await click("reader-B", ["Shift"]);
    assert.deepEqual((await snapshot()).selected, ["reader-A", "pair"]);
    await click("gallery");
    assert.deepEqual((await snapshot()).selected, ["gallery"]);
    await clickPane();
    assert.deepEqual((await snapshot()).selected, []);
    assert.equal((await snapshot()).edits.length, 0);
  });

  // Moving --------------------------------------------------------------------------------
  await step(
    "dragging a multi-selection emits one move edit with every position and none while dragging",
    async () => {
      await load("frame-lab", { selected: [] });
      await click("reader-A");
      await click("reader-B", ["Shift"]);
      await click("pair", ["Shift"]);
      const before = (await snapshot()).blueprint.nodes;
      const start = await centre(heading("reader-A"));
      const startOther = await centre(heading("reader-B"));
      const { zoom } = await viewport();
      await drag(
        start,
        { x: start.x + 60, y: start.y + 90 },
        {
          during: async () => {
            assert.equal((await snapshot()).edits.length, 0, "no edit while dragging");
            const now = await centre(heading("reader-B"));
            assert.ok(now.y > startOther.y + 20, "the other selected card follows the pointer");
          },
        },
      );
      const { edits, selected } = await snapshot();
      assert.equal(edits.length, 1, JSON.stringify(edits));
      const [edit] = edits;
      assert.equal(edit.op, "move");
      sameSet(
        edit.positions.map((p) => p.id),
        ["reader-A", "reader-B", "pair"],
      );
      sameSet(selected, ["reader-A", "reader-B", "pair"]);
      const deltas = edit.positions.map((p) => {
        const was = before.find((n) => n.id === p.id);
        return { x: p.x - was.x, y: p.y - was.y };
      });
      for (const d of deltas) {
        close(d.x, deltas[0].x, 0.001, "every card moves by the same x");
        close(d.y, deltas[0].y, 0.001, "every card moves by the same y");
      }
      close(deltas[0].x, 60 / zoom, 4 / zoom + 0.5, "x distance");
      close(deltas[0].y, 90 / zoom, 4 / zoom + 0.5, "y distance");
    },
  );

  await step("a click without movement emits no edit", async () => {
    await load("frame-lab", { selected: [] });
    await click("reader-A");
    await click("reader-A");
    assert.equal((await snapshot()).edits.length, 0);
  });

  await step("dragging an unselected card moves only that card and selects it", async () => {
    await load("frame-lab", { selected: ["reader-A"] });
    const start = await centre(heading("gallery"));
    await drag(start, { x: start.x - 40, y: start.y + 120 });
    const { edits, selected } = await snapshot();
    assert.equal(edits.length, 1);
    assert.deepEqual(
      edits[0].positions.map((p) => p.id),
      ["gallery"],
    );
    assert.deepEqual(selected, ["gallery"]);
  });

  await step("Alt during the drag disables alignment guides", async () => {
    // reader-A and reader-B share their left edge. A 2 px sideways drag is inside the snap range.
    const sideways = async (alt) => {
      await load("frame-lab", { selected: [] });
      const { zoom } = await viewport();
      const start = await centre(heading("reader-B"));
      if (alt) await page.keyboard.down("Alt");
      let guides = -1;
      await drag(
        start,
        { x: start.x + 2 * zoom, y: start.y + 100 },
        {
          during: async () => {
            guides = await page.locator(".bc-guide").count();
          },
        },
      );
      if (alt) await page.keyboard.up("Alt");
      const { edits } = await snapshot();
      assert.equal(edits.length, 1);
      const moved = edits[0].positions.find((p) => p.id === "reader-B");
      return { guides, x: moved.x };
    };
    const snapped = await sideways(false);
    assert.ok(snapped.guides > 0, "guides are drawn while aligning");
    assert.equal(snapped.x, 0, "the card snaps to the neighbour's edge");
    const free = await sideways(true);
    assert.equal(free.guides, 0, "no guide while Alt is held");
    close(free.x, 2, 0.01, "the card keeps the pointer position");
  });

  // Cables --------------------------------------------------------------------------------
  const extraSource = (b) => ({
    ...b,
    nodes: [
      ...b.nodes,
      {
        id: "extra-source",
        kind: "source",
        title: "Extra reader",
        detail: "",
        x: 0,
        y: 540,
        folded: false,
      },
    ],
  });
  async function withExtraSource() {
    await load("frame-lab", { selected: [] });
    await page.evaluate(
      (fn) => window.__canvas.mutate(new Function("b", "return (" + fn + ")(b)")),
      extraSource.toString(),
    );
    await frames();
    await page.evaluate(() => window.__canvas.controller().fit());
    await frames();
  }

  await step(
    "dragging an output port to a compatible free inlet emits one connect edit",
    async () => {
      await withExtraSource();
      await drag(
        await centre(handle("extra-source", "items")),
        await centre(handle("pair", "in2")),
      );
      const { edits, issues, blueprint } = await snapshot();
      assert.equal(edits.length, 1, JSON.stringify(edits));
      assert.equal(edits[0].op, "connect");
      const { id, ...ends } = edits[0].edge;
      assert.deepEqual(ends, { from: "extra-source", out: "items", to: "pair", inlet: "in2" });
      assert.match(id, /^edge-[0-9a-f]{32}$/);
      assert.deepEqual(issues, []);
      assert.equal(blueprint.edges.length, 5);
      assert.equal(await page.locator(".react-flow__edge").count(), 5);
    },
  );

  await step(
    "a drop on an incompatible port emits no edit, reports an issue and keeps the cables",
    async () => {
      await withExtraSource();
      const cables = (await snapshot()).blueprint.edges;
      const refused = [
        ["reader-A", "items", "gallery", "groups", /Cannot connect items to groups/],
        ["reader-A", "items", "check", "issues", /Cannot connect items to issues/],
        ["extra-source", "items", "pair", "in0", /already has a cable on in0/],
        ["extra-source", "items", "pair", "in1", /already has a cable on in1/],
        ["reader-A", "items", "pair", "in2", /already connected/],
        ["reader-A", "items", "pair", "groups", /output on the right/],
      ];
      for (const [from, out, to, inlet, message] of refused) {
        const issuesBefore = (await snapshot()).issues.length;
        await drag(await centre(handle(from, out)), await centre(handle(to, inlet)));
        const now = await snapshot();
        assert.deepEqual(now.edits, [], `${from} to ${to}.${inlet} must not edit`);
        assert.equal(now.issues.length, issuesBefore + 1, `${from} to ${to}.${inlet} reports once`);
        assert.match(now.issues.at(-1), message);
        assert.deepEqual(now.blueprint.edges, cables, "the previous cables remain");
        assert.equal(await page.locator(".react-flow__edge").count(), cables.length);
      }
    },
  );

  await step("a selected cable is disconnected with Delete or Backspace", async () => {
    await load("frame-lab", { selected: [] });
    await page.mouse.click(...Object.values(await edgeMidpoint("eg")));
    await frames();
    assert.equal(await page.locator(".react-flow__edge.selected").count(), 1);
    await page.keyboard.press("Delete");
    await frames();
    let now = await snapshot();
    assert.deepEqual(now.edits, [{ op: "disconnect", id: "eg" }]);
    assert.equal(now.blueprint.edges.length, 3);
    assert.equal(await page.locator(".react-flow__edge").count(), 3);
    await page.keyboard.press("Delete");
    assert.equal((await snapshot()).edits.length, 1, "nothing is selected any more");
    await page.mouse.click(...Object.values(await edgeMidpoint("ec")));
    await frames();
    await page.keyboard.press("Backspace");
    await frames();
    now = await snapshot();
    assert.deepEqual(now.edits.at(-1), { op: "disconnect", id: "ec" });
  });

  await step("Delete without a selected cable emits nothing", async () => {
    await load("frame-lab", { selected: [] });
    await click("pair");
    await page.keyboard.press("Delete");
    await frames();
    assert.deepEqual((await snapshot()).edits, []);
  });

  await step("the Disconnect button of a selected cable emits disconnect", async () => {
    await load("frame-lab", { selected: [] });
    await page.mouse.click(...Object.values(await edgeMidpoint("ea")));
    await frames();
    await page.getByRole("button", { name: "Disconnect" }).click();
    await frames();
    assert.deepEqual((await snapshot()).edits, [{ op: "disconnect", id: "ea" }]);
  });

  // Folding -------------------------------------------------------------------------------
  const titleOf = async (id) => (await snapshot()).blueprint.nodes.find((n) => n.id === id).title;

  await step("the fold button emits fold and the card follows the blueprint", async () => {
    await load("frame-lab", { selected: [] });
    const title = await titleOf("pair");
    await page.getByRole("button", { name: "Fold " + title }).click();
    await frames();
    let now = await snapshot();
    assert.deepEqual(now.edits, [{ op: "fold", ids: ["pair"], folded: true }]);
    assert.deepEqual(now.selected, [], "folding does not select");
    assert.deepEqual(now.events, [], "folding does not inspect");
    assert.equal(await node("pair").locator(".bc-body").count(), 0);
    await page.getByRole("button", { name: "Unfold " + title }).click();
    await frames();
    now = await snapshot();
    assert.deepEqual(now.edits.at(-1), { op: "fold", ids: ["pair"], folded: false });
    assert.equal(await node("pair").locator(".bc-body").count(), 1);
  });

  await step("C folds the selection and unfolds it when everything is folded", async () => {
    await load("frame-lab", { selected: [] });
    await page.keyboard.press("c");
    assert.deepEqual((await snapshot()).edits, [], "nothing selected, nothing to fold");
    await click("pair");
    await click("gallery", ["Shift"]);
    await page.keyboard.press("c");
    await frames();
    let now = await snapshot();
    assert.deepEqual(now.edits, [{ op: "fold", ids: ["pair", "gallery"], folded: true }]);
    assert.deepEqual(now.selected, ["pair", "gallery"]);
    await page.keyboard.press("c");
    await frames();
    now = await snapshot();
    assert.deepEqual(now.edits.at(-1), { op: "fold", ids: ["pair", "gallery"], folded: false });
    // A mixed selection folds, so one press always makes progress.
    await page.getByRole("button", { name: "Fold " + (await titleOf("gallery")) }).click();
    await click("pair");
    await click("gallery", ["Shift"]);
    await page.keyboard.press("c");
    await frames();
    assert.deepEqual((await snapshot()).edits.at(-1), {
      op: "fold",
      ids: ["pair", "gallery"],
      folded: true,
    });
  });

  // Viewport ------------------------------------------------------------------------------
  await step("0 fits the view and Home does too", async () => {
    await load("frame-lab", { selected: [] });
    const fitted = await transform();
    await clickPane();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("+");
    await frames();
    assert.notEqual(await transform(), fitted, "the view moved");
    await page.keyboard.press("0");
    await frames();
    assert.equal(await transform(), fitted);
    await page.keyboard.press("-");
    await page.keyboard.press("ArrowDown");
    await frames();
    assert.notEqual(await transform(), fitted);
    await page.keyboard.press("Home");
    await frames();
    assert.equal(await transform(), fitted);
    assert.deepEqual((await snapshot()).edits, []);
  });

  await step("0 still fits after a click on a card button", async () => {
    await load("frame-lab", { selected: [] });
    const fitted = await transform();
    await clickPane();
    await page.keyboard.press("ArrowRight");
    await frames();
    await page.getByRole("button", { name: "Fold " + (await titleOf("gallery")) }).click();
    await frames();
    await page.keyboard.press("0");
    await frames();
    assert.equal(await transform(), fitted);
  });

  await step("the wheel zooms and the plus and minus keys zoom by a step", async () => {
    await load("frame-lab", { selected: [] });
    const first = (await viewport()).zoom;
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 240);
    await page.waitForFunction((z) => window.__canvas.zoom() < z, first);
    const out = (await viewport()).zoom;
    await clickPane();
    await page.keyboard.press("+");
    await frames();
    close((await viewport()).zoom, out * 1.2, 0.001, "plus");
    await page.keyboard.press("-");
    await frames();
    close((await viewport()).zoom, out, 0.001, "minus");
    assert.equal(
      await page.evaluate(() => window.__canvas.zoom() === window.__canvas.zooms.at(-1)),
      true,
    );
  });

  await step("controller.reveal brings an off-screen card into view", async () => {
    await load("frame-lab", { selected: [] });
    await page.evaluate(() =>
      window.__canvas.mutate((b) => ({
        ...b,
        nodes: b.nodes.map((n) => (n.id === "check" ? { ...n, x: 6000, y: 3000 } : n)),
      })),
    );
    await frames();
    const inside = async (id) => {
      const box = await node(id).boundingBox();
      const view = page.viewportSize();
      return (
        !!box &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= view.width &&
        box.y + box.height <= view.height
      );
    };
    assert.equal(await inside("check"), false, "the card starts off screen");
    const before = await transform();
    await page.evaluate(() => window.__canvas.controller().reveal("nobody"));
    await frames();
    assert.equal(await transform(), before, "an unknown ID changes nothing");
    await page.evaluate(() => window.__canvas.controller().reveal("check"));
    await page.waitForFunction(() => {
      const box = document
        .querySelector('.react-flow__node[data-id="check"]')
        ?.getBoundingClientRect();
      return (
        !!box &&
        box.left >= 0 &&
        box.top >= 0 &&
        box.right <= innerWidth &&
        box.bottom <= innerHeight
      );
    });
    assert.equal(await inside("check"), true);
    const centreOfCanvas = await page.evaluate(() => window.__canvas.controller().center());
    const now = await snapshot();
    const card = now.blueprint.nodes.find((n) => n.id === "check");
    close(centreOfCanvas.x, card.x + 105, 2, "the card is centred horizontally");
    assert.deepEqual(now.edits, []);
  });

  await step("controller.center reports the middle of the canvas in flow coordinates", async () => {
    await load("frame-lab", { selected: [] });
    await page.keyboard.press("ArrowRight");
    const v = await viewport();
    const c = await page.evaluate(() => window.__canvas.controller().center());
    close(c.x, (640 - v.x) / v.zoom, 0.5, "x");
    close(c.y, (400 - v.y) / v.zoom, 0.5, "y");
  });

  // Text and thumbnails drop out before shapes ---------------------------------------------
  await step("text and thumbnails drop out at small zoom, shapes stay", async () => {
    await load("frame-lab", { selected: ["pair"] });
    const thumbnails = page.locator('.react-flow__node svg[role="img"]');
    assert.ok((await thumbnails.count()) > 0, "thumbnails at full detail");
    assert.ok((await page.locator(".bc-body").count()) > 0);
    const cards = await page.locator(".react-flow__node").count();
    const cables = await page.locator(".react-flow__edge").count();
    await setZoom(0.5);
    assert.equal(await thumbnails.count(), 0, "no thumbnails at small zoom");
    assert.equal(await page.locator(".bc-body").count(), 0, "no card bodies at small zoom");
    assert.equal(await page.locator(".bc-heading").count(), cards, "headers remain");
    await setZoom(0.2);
    assert.equal(await thumbnails.count(), 0);
    assert.equal(await page.locator(".react-flow__node").count(), cards, "the card shapes remain");
    assert.equal(await page.locator(".react-flow__edge").count(), cables, "the cables remain");
    const text = await page
      .locator(".react-flow__node")
      .evaluateAll((els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(
      text,
      text.map(() => ""),
      "no text inside cards at tiny zoom",
    );
    assert.equal(
      await page.locator(".react-flow__node button, .react-flow__node strong").count(),
      0,
    );
    const boxes = await page
      .locator(".react-flow__node")
      .evaluateAll((els) =>
        els.map((e) => e.getBoundingClientRect()).map((r) => r.width * r.height),
      );
    assert.ok(
      boxes.every((area) => area > 0),
      "shapes are still drawn",
    );
    await setZoom(1);
    assert.ok((await thumbnails.count()) > 0, "thumbnails return at full detail");
  });

  // Large blueprints ---------------------------------------------------------------------
  await step(
    "a large blueprint opened at fit-all draws every cable and renders only visible cards when zoomed in",
    async () => {
      const dom = () =>
        page.evaluate(() => ({
          cards: document.querySelectorAll(".react-flow__node").length,
          tiny: document.querySelectorAll(".bc-tiny").length,
          cables: document.querySelectorAll(".react-flow__edge").length,
          outside: [...document.querySelectorAll(".react-flow__node")].filter((c) => {
            const r = c.getBoundingClientRect();
            return r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight;
          }).length,
          zoom: window.__canvas.zoom(),
        }));
      for (const count of [100, 1000]) {
        await load("generated-" + count);
        const { blueprint } = await snapshot();
        let now = await dom();
        assert.ok(now.zoom < 0.32, "the first view is the tiny level");
        assert.equal(now.tiny, count, "every card is drawn as a shape");
        assert.equal(now.cables, blueprint.edges.length, "every cable is drawn at fit-all");
        assert.equal(now.outside, 0);
        const resolver = blueprint.nodes.find((n) => n.kind === "resolver").id;
        await page.evaluate(() => window.__canvas.controller().zoomBy(1 / window.__canvas.zoom()));
        await page.evaluate((id) => window.__canvas.controller().reveal(id), resolver);
        await page.waitForFunction(() => Math.abs(window.__canvas.zoom() - 1) < 0.001);
        await frames();
        now = await dom();
        assert.ok(
          now.cards > 0 && now.cards < 40,
          "only the visible cards are rendered: " + now.cards,
        );
        assert.equal(now.outside, 0, "no card outside the viewport");
        assert.ok(
          now.cables > 0 && now.cables < 40,
          "only nearby cables are rendered: " + now.cables,
        );
        assert.equal(now.tiny, 0);
      }
    },
  );

  // Inspect and add -----------------------------------------------------------------------
  await step("double click on a card inspects it, on the pane adds at that position", async () => {
    await load("frame-lab", { selected: [] });
    await heading("gallery").dblclick();
    await frames();
    let now = await snapshot();
    assert.deepEqual(now.events, [{ kind: "inspect", id: "gallery" }]);
    assert.deepEqual(now.edits, []);
    const view = await viewport();
    const at = { x: 640, y: 740 };
    await page.mouse.dblclick(at.x, at.y);
    await frames();
    now = await snapshot();
    assert.equal(now.events.length, 2);
    const added = now.events.at(-1);
    assert.equal(added.kind, "add");
    close(added.x, (at.x - view.x) / view.zoom, 0.01, "x");
    close(added.y, (at.y - view.y) / view.zoom, 0.01, "y");
    assert.deepEqual(await viewport(), view, "a double click does not zoom");
    assert.deepEqual(now.selected, []);
  });

  // Keyboard guard ------------------------------------------------------------------------
  async function addField() {
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.id = "probe";
      input.className = "nodrag nopan";
      document.querySelector('.react-flow__node[data-id="pair"] .bc-card').append(input);
    });
  }

  await step("typing in a text field on a card triggers no single-key shortcut", async () => {
    await load("frame-lab", { selected: [] });
    await click("pair");
    await addField();
    const fitted = await transform();
    await page.locator("#probe").focus();
    await page.keyboard.type("c0d+-=m");
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "Escape", "Enter"])
      await page.keyboard.press(key);
    await frames();
    const now = await snapshot();
    assert.deepEqual(now.edits, []);
    assert.deepEqual(now.events, []);
    assert.deepEqual(now.selected, ["pair"]);
    assert.equal(await transform(), fitted);
    assert.equal(await page.locator("#probe").inputValue(), "c0d+-=m");
  });

  await step("a selected cable survives Backspace and Delete typed into a text field", async () => {
    await load("frame-lab", { selected: [] });
    await page.mouse.click(...Object.values(await edgeMidpoint("eg")));
    await frames();
    await addField();
    await page.locator("#probe").focus();
    await page.keyboard.type("abc");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await frames();
    assert.deepEqual((await snapshot()).edits, []);
    assert.equal(await page.locator("#probe").inputValue(), "ab");
  });

  await step("IME composition triggers no shortcut, in a field or on the canvas", async () => {
    await load("frame-lab", { selected: [] });
    await click("pair");
    await click("gallery", ["Shift"]);
    await addField();
    const fitted = await transform();
    const cdp = await page.context().newCDPSession(page);
    await page.locator("#probe").focus();
    await cdp.send("Input.imeSetComposition", { text: "c", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.imeSetComposition", { text: "ㅊ", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.insertText", { text: "차" });
    await frames();
    assert.equal(await page.locator("#probe").inputValue(), "차");
    assert.deepEqual((await snapshot()).edits, []);
    assert.equal(await transform(), fitted);
    // A composing key event that reaches the canvas itself is ignored too.
    await page.locator(".blueprint-canvas").focus();
    const sent = await page.evaluate(() => {
      const canvas = document.querySelector(".blueprint-canvas");
      const results = [];
      for (const init of [
        { key: "c", isComposing: true },
        { key: "0", isComposing: true },
        { key: "Process", keyCode: 229 },
        { key: "c", keyCode: 229 },
      ]) {
        const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
        canvas.dispatchEvent(event);
        results.push(event.defaultPrevented);
      }
      return results;
    });
    assert.deepEqual(sent, [false, false, false, false], "composing keys are not consumed");
    await frames();
    assert.deepEqual((await snapshot()).edits, []);
    assert.equal(await transform(), fitted);
    // Control: the same key without composition does fold the selection.
    await page.keyboard.press("c");
    await frames();
    assert.deepEqual((await snapshot()).edits, [
      { op: "fold", ids: ["pair", "gallery"], folded: true },
    ]);
  });

  // Cards fit what the canvas declares for them -------------------------------------------
  await step(
    "every card's content fits its declared size, folded or not, compact or not",
    async () => {
      for (const fixture of ["frame-lab", "inventory"])
        for (const compact of [true, false])
          for (const folded of [false, true]) {
            await load(fixture, { compact });
            await page.evaluate(
              (f) =>
                window.__canvas.mutate((b) => ({
                  ...b,
                  nodes: b.nodes.map((n) => ({ ...n, folded: f })),
                })),
              folded,
            );
            await frames();
            const overflow = await page.locator(".react-flow__node").evaluateAll((els) =>
              els.flatMap((e) => {
                const card = e.querySelector(".bc-card").getBoundingClientRect();
                // Ports reach past the edge on purpose, to be easy to hit.
                return [...e.querySelectorAll(".bc-card *")]
                  .filter((c) => !c.closest(".react-flow__handle"))
                  .filter((c) => {
                    const r = c.getBoundingClientRect();
                    return (
                      r.width > 0 &&
                      (r.right > card.right + 1 ||
                        r.left < card.left - 1 ||
                        r.bottom > card.bottom + 1 ||
                        r.top < card.top - 1)
                    );
                  })
                  .map((c) => e.dataset.id + " " + c.tagName + "." + c.className);
              }),
            );
            assert.deepEqual(overflow, [], `${fixture}, compact ${compact}, folded ${folded}`);
          }
    },
  );

  await step("each port is drawn where the canvas declares it", async () => {
    for (const folded of [false, true]) {
      await load("frame-lab", { compact: true });
      await page.evaluate(
        (f) =>
          window.__canvas.mutate((b) => ({
            ...b,
            nodes: b.nodes.map((n) => ({ ...n, folded: f })),
          })),
        folded,
      );
      await frames();
      const off = await page.locator(".react-flow__node").evaluateAll((els) =>
        els.flatMap((e) => {
          const box = e.getBoundingClientRect();
          return [...e.querySelectorAll(".react-flow__handle")].flatMap((h) => {
            const r = h.getBoundingClientRect();
            const side = h.classList.contains("source") ? box.right : box.left;
            const ok =
              r.top >= box.top - 1 &&
              r.bottom <= box.bottom + 1 &&
              Math.abs(r.left + r.width / 2 - side) <= 6;
            return ok ? [] : [e.dataset.id + "." + h.dataset.handleid];
          });
        }),
      );
      assert.deepEqual(off, [], "folded " + folded);
    }
  });

  await step("the canvas made no request beyond the harness and logged no warning", async () => {
    assert.deepEqual(problems, []);
  });
}

const failed = results.filter(([, error]) => error);
console.log(`\n${results.length - failed.length} of ${results.length} steps passed`);
if (failed.length) {
  for (const [name, error] of failed)
    console.log(
      "FAILED: " +
        name +
        "\n" +
        (error.stack ?? error).toString().split("\n").slice(0, 6).join("\n"),
    );
  process.exitCode = 1;
}
