// The shell operated as a person operates it: menus, keyboard, search, split, selection, cables,
// zoom, input methods, small windows and a restart. The real window, the real host. The page is
// driven with the keyboard and the pointer. The host is read through window.lemon.call, only to
// assert what it stored. A console error or a page error fails the test.
//
// Defects of the product are kept as failing assertions in tests marked todo, one line each.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assertRegions, assertRow, cutText } from "./operate/layout.mjs";
import {
  assertAnswers,
  card,
  centreOf,
  drag,
  dragTrace,
  assertNoErrorNotice,
  createFrameLab,
  newProjectByKey,
  delay,
  dispose,
  focusIndicator,
  focusOf,
  historyOf,
  launchApp,
  makeBox,
  noneLeft,
  notices,
  projectsOf,
  resize,
  result,
  session,
  shot,
  settled,
  stored,
  tabTo,
  waitFor,
  within,
  writes,
  writesNothing,
} from "./operate/drive.mjs";
import { answerAt, measureNear, measurePorts, portCentres } from "./operate/ports.mjs";
import {
  chooseFocused,
  itemOf,
  menuNames,
  openMenu,
  readMenu,
  runFromMenu,
  walkMenu,
} from "./operate/menus.mjs";

/**
 * Run one action and check what it did to the host: `by` new revisions and, when asked, whether the
 * meaning (fingerprint) stayed. Afterwards the window answers and shows no error.
 */
async function ran(page, project, what, { by = 0, meaning }, action) {
  const before = await stored(page, project);
  await action();
  await settled(page);
  if (by)
    await waitFor(
      async () =>
        (await stored(page, project)).blueprint.revision >= before.blueprint.revision + by,
      what + ": " + by + " new revision(s)",
    );
  await delay(150);
  const after = await stored(page, project);
  assert.equal(
    after.blueprint.revision,
    before.blueprint.revision + by,
    what + ": revisions written",
  );
  if (meaning === "same")
    assert.equal(after.fingerprint, before.fingerprint, what + ": meaning is unchanged");
  if (meaning === "changes")
    assert.notEqual(after.fingerprint, before.fingerprint, what + ": meaning changes");
  await assertAnswers(page, what);
  await assertNoErrorNotice(page, what);
  return after;
}
/** Every node card lies inside the canvas box. */
async function allInside(page) {
  const canvas = await page.locator(".blueprint-canvas").boundingBox();
  const cards = await page
    .locator(".react-flow__node")
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
  return (
    cards.length > 0 &&
    cards.every(
      (c) =>
        c.x >= canvas.x - 1 &&
        c.y >= canvas.y - 1 &&
        c.x + c.width <= canvas.x + canvas.width + 1 &&
        c.y + c.height <= canvas.y + canvas.height + 1,
    )
  );
}
const nodeOf = (state, title) => state.blueprint.nodes.find((n) => n.title === title);

test("every menu: items are on or say why, every command runs, and only writers write", async () => {
  await session(async ({ page, app, box }) => {
    const project = await createFrameLab(page);

    // The inventory, by keyboard: each menu opens, its items are reachable in order, and every
    // item that is off tells a person why.
    const inventory = {};
    await page.evaluate(() => document.activeElement?.blur());
    for (const menu of menuNames) {
      await openMenu(page, menu);
      const items = await readMenu(page);
      inventory[menu] = items;
      assert.ok(items.length > 0, menu + " has items");
      // Every item is a stop of the keyboard, the ones that are off as well.
      assert.deepEqual(
        await walkMenu(page, items.length),
        items.map((i) => i.title),
        menu + ": the keyboard visits every item in order",
      );
      for (const item of items.filter((i) => i.enabled))
        assert.equal(item.reason, "", menu + " > " + item.title + " is on and has no reason");
      for (const item of items.filter((i) => !i.enabled)) {
        assert.match(
          item.reason,
          /^[A-Z][^.]*\s[^.]*\.$/,
          menu + " > " + item.title + " is off without a readable reason",
        );
        // Choosing an item that is off does nothing: the menu stays open and nothing is written.
        const before = await stored(page, project);
        await itemOf(page, item.title).focus();
        assert.equal(
          await chooseFocused(page),
          true,
          menu + " > " + item.title + " closed the menu although it is off",
        );
        assert.deepEqual(
          (await stored(page, project)).blueprint.revision,
          before.blueprint.revision,
          menu + " > " + item.title + " wrote although it is off",
        );
      }
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
    }
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(inventory).map(([m, items]) => [m, items.map((i) => i.title)]),
      ),
      {
        File: ["New Project", "Open Project", "Export Blueprint", "Close Window", "Add Host"],
        Edit: ["Undo", "Redo", "Select All", "Remove Selection", "Instruct"],
        View: [
          "Toggle Left Panel",
          "Toggle Right Panel",
          "Toggle Bottom Panel",
          "Code Split",
          "Search",
          "Toggle Density",
          "Toggle Theme",
          "Zoom In",
          "Zoom Out",
          "Fit",
          "Command Field",
        ],
        Graph: [
          "Add Source",
          "Add Resolver",
          "Add Gallery",
          "Add Check",
          "Add Feature",
          "Fold Selection",
          "Fit",
        ],
        Run: [
          "Run Tests",
          "Preview Impact",
          "Dispatch Run",
          "Sessions",
          "Session Memory",
          "Run Activity",
        ],
        Help: ["Keyboard Shortcuts"],
      },
    );
    const offNow = Object.values(inventory)
      .flat()
      .filter((i) => !i.enabled)
      .map((i) => i.title)
      .sort();
    assert.deepEqual(offNow, [
      "Dispatch Run",
      "Fold Selection",
      "Redo",
      "Remove Selection",
      "Undo",
    ]);

    // Every action of a menu is also in the command field.
    await page.keyboard.press("Control+K");
    const palette = page.getByRole("dialog", { name: "Command Field" });
    await palette.waitFor();
    const entries = await palette.getByRole("option").allInnerTexts();
    for (const title of new Set(
      Object.values(inventory)
        .flat()
        .map((i) => i.title),
    ))
      assert.ok(
        entries.some((e) => e.startsWith(title)),
        title + " is missing from the command field",
      );
    await page.keyboard.press("Escape");
    await palette.waitFor({ state: "detached" });

    // Run: Run Tests and Preview Impact read, they never write.
    const quiet = { by: 0, meaning: "same" };
    await ran(page, project, "Run Tests", quiet, () => runFromMenu(page, "Run", "Run Tests"));
    assert.equal(
      await page.getByRole("tab", { name: /^Tests/ }).getAttribute("aria-selected"),
      "true",
    );
    await ran(page, project, "Preview Impact", quiet, () =>
      runFromMenu(page, "Run", "Preview Impact"),
    );
    assert.equal(
      await page.getByRole("tab", { name: "Impact" }).getAttribute("aria-selected"),
      "true",
    );
    await runFromMenu(page, "Run", "Run Tests");
    // The run panels open and read. Dispatch Run is off until a proposal is previewed:
    // tests/e2e/runs.e2e.mjs drives it.
    for (const [command, tab] of [
      ["Sessions", "Sessions"],
      ["Session Memory", "Memory"],
      ["Run Activity", "Activity"],
    ]) {
      await ran(page, project, command, quiet, () => runFromMenu(page, "Run", command));
      assert.equal(
        await page.getByRole("tab", { name: new RegExp("^" + tab) }).getAttribute("aria-selected"),
        "true",
        command + " shows the " + tab + " tab",
      );
    }
    // Back to the panels the rest of this test reads.
    await page.getByRole("tab", { name: /^Inspector/ }).click();
    await runFromMenu(page, "Run", "Run Tests");

    // View: every item changes only what the window shows.
    const panel = (name) => page.locator("section[aria-label='" + name + "']");
    await ran(page, project, "Toggle Left Panel", quiet, () =>
      runFromMenu(page, "View", "Toggle Left Panel"),
    );
    assert.equal(await page.locator("aside.sidebar").count(), 0);
    await runFromMenu(page, "View", "Toggle Left Panel");
    assert.equal(await page.locator("aside.sidebar").count(), 1);
    await ran(page, project, "Toggle Right Panel", quiet, () =>
      runFromMenu(page, "View", "Toggle Right Panel"),
    );
    assert.equal(await panel("Side panel").count(), 0);
    await runFromMenu(page, "View", "Toggle Right Panel");
    assert.equal(await panel("Side panel").count(), 1);
    await ran(page, project, "Toggle Bottom Panel", quiet, () =>
      runFromMenu(page, "View", "Toggle Bottom Panel"),
    );
    assert.equal(await panel("Bottom panel").count(), 0);
    await runFromMenu(page, "View", "Toggle Bottom Panel");
    assert.equal(await panel("Bottom panel").count(), 1);

    const opened = await stored(page, project);
    await ran(page, project, "Code Split", quiet, () => runFromMenu(page, "View", "Code Split"));
    const code = page.getByRole("region", { name: "Generated code" });
    await code.waitFor();
    const firstLine = opened.evaluation.code
      .split("\n")
      .find((l) => l.trim())
      .trim();
    assert.ok((await code.innerText()).includes(firstLine), "the split shows the host's code");
    await ran(page, project, "Search", quiet, () => runFromMenu(page, "View", "Search"));
    assert.ok(
      await page
        .getByRole("searchbox", { name: "Search the project" })
        .evaluate((el) => el === document.activeElement),
    );
    await page.getByRole("button", { name: "Project", exact: true }).click();

    // The activity rail: Project, Search, Changes and Runs, and no Settings. Changes shows the
    // Changes tab of the bottom panel and Runs shows Sessions in the right panel. Each button is
    // pressed exactly while its view is the one shown, and a second press hides that panel.
    const rail = page.getByRole("navigation", { name: "Activity" });
    assert.deepEqual(
      await rail
        .getByRole("button")
        .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))),
      ["Project", "Search", "Changes", "Runs"],
    );
    for (const [name, region, tab, other] of [
      ["Changes", "Bottom panel", "Changes", "Tests"],
      ["Runs", "Side panel", "Sessions", "Inspector"],
    ]) {
      const button = rail.getByRole("button", { name, exact: true });
      const pressed = () => button.getAttribute("aria-pressed");
      assert.ok(await button.getAttribute("title"), name + " has a tooltip");
      assert.equal(await pressed(), "false", name + " is not pressed before");
      await ran(page, project, "rail " + name, quiet, async () => {
        await button.focus();
        await page.keyboard.press("Enter");
      });
      assert.equal(await pressed(), "true", name + " is pressed while its view is shown");
      assert.equal(
        await page.getByRole("tab", { name: new RegExp("^" + tab) }).getAttribute("aria-selected"),
        "true",
        name + " shows the " + tab + " tab",
      );
      // Another tab of the same panel: the view is no longer the one shown.
      await page.getByRole("tab", { name: new RegExp("^" + other) }).click();
      assert.equal(await pressed(), "false", name + " is not pressed while another tab is shown");
      await button.click();
      assert.equal(await pressed(), "true", name + " shows its tab again");
      await ran(page, project, "rail " + name + " again", quiet, async () => {
        await button.focus();
        await page.keyboard.press("Enter");
      });
      assert.equal(await panel(region).count(), 0, "a second press hides the " + region);
      assert.equal(await pressed(), "false", name + " is not pressed with its panel hidden");
      await button.click();
      await page.getByRole("tab", { name: new RegExp("^" + other) }).click();
    }
    const density = () => page.locator(".shell").getAttribute("data-density");
    const was = await density();
    await ran(page, project, "Toggle Density", quiet, () =>
      runFromMenu(page, "View", "Toggle Density"),
    );
    assert.notEqual(await density(), was);
    await runFromMenu(page, "View", "Toggle Density");
    assert.equal(await density(), was);
    await ran(page, project, "Toggle Theme", quiet, () =>
      runFromMenu(page, "View", "Toggle Theme"),
    );
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await runFromMenu(page, "View", "Toggle Theme");
    assert.equal(await page.locator("html").getAttribute("data-theme"), null);
    const zoom = async () =>
      Number.parseInt(await page.getByRole("status", { name: "Zoom" }).innerText(), 10);
    const z0 = await zoom();
    await ran(page, project, "Zoom In", quiet, () => runFromMenu(page, "View", "Zoom In"));
    await waitFor(async () => (await zoom()) > z0, "the zoom percent to grow");
    const z1 = await zoom();
    await ran(page, project, "Zoom Out", quiet, () => runFromMenu(page, "View", "Zoom Out"));
    await waitFor(async () => (await zoom()) < z1, "the zoom percent to fall");
    await ran(page, project, "Fit", quiet, () => runFromMenu(page, "View", "Fit"));
    await waitFor(() => allInside(page), "Fit to bring every node into the canvas");
    await ran(page, project, "Command Field", quiet, () =>
      runFromMenu(page, "View", "Command Field"),
    );
    await page.getByRole("dialog", { name: "Command Field" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await runFromMenu(page, "View", "Code Split");

    // Graph: five kinds of node, one revision each, with the kind and title the person chose.
    const kinds = {
      Source: "source",
      Resolver: "resolver",
      Gallery: "gallery",
      Check: "check",
      Feature: "feature",
    };
    let state = await stored(page, project);
    for (const [word, kind] of Object.entries(kinds)) {
      state = await ran(page, project, "Add " + word, { by: 1, meaning: "changes" }, async () => {
        await runFromMenu(page, "Graph", "Add " + word);
        const dialog = page.getByRole("dialog", { name: "Add Node" });
        await dialog.waitFor();
        assert.equal(await dialog.getByRole("combobox", { name: "Kind" }).inputValue(), kind);
        await page.keyboard.type("Extra " + word);
        await page.keyboard.press("Enter");
        await dialog.waitFor({ state: "detached" });
      });
      const added = nodeOf(state, "Extra " + word);
      assert.ok(added, "the host holds Extra " + word);
      assert.equal(added.kind, kind);
    }
    assert.equal(state.blueprint.nodes.length, 10);
    // The last added node is the selection: Fold Selection folds it, and meaning does not change.
    state = await ran(page, project, "Fold Selection", { by: 1, meaning: "same" }, () =>
      runFromMenu(page, "Graph", "Fold Selection"),
    );
    assert.equal(nodeOf(state, "Extra Feature").folded, true);
    await ran(page, project, "Graph > Fit", quiet, () => runFromMenu(page, "Graph", "Fit"));

    // Edit: select all, fold them all, then take everything but one node away and bring it back.
    await ran(page, project, "Select All", quiet, () => runFromMenu(page, "Edit", "Select All"));
    await page.getByRole("heading", { name: "10 nodes selected" }).waitFor();
    state = await ran(page, project, "Fold Selection (all)", { by: 1, meaning: "same" }, () =>
      runFromMenu(page, "Graph", "Fold Selection"),
    );
    assert.ok(
      state.blueprint.nodes.every((n) => n.folded),
      "every node is folded",
    );
    state = await ran(
      page,
      project,
      "Fold Selection (all, again)",
      { by: 1, meaning: "same" },
      () => runFromMenu(page, "Graph", "Fold Selection"),
    );
    assert.ok(
      state.blueprint.nodes.every((n) => !n.folded),
      "every node is unfolded",
    );
    await page
      .getByRole("list", { name: "Nodes" })
      .getByRole("button", { name: "Extra Feature" })
      .click();
    state = await ran(page, project, "Remove Selection", { by: 1, meaning: "changes" }, () =>
      runFromMenu(page, "Edit", "Remove Selection"),
    );
    assert.equal(nodeOf(state, "Extra Feature"), undefined);
    state = await ran(page, project, "Undo", { by: 1, meaning: "changes" }, () =>
      runFromMenu(page, "Edit", "Undo"),
    );
    assert.ok(nodeOf(state, "Extra Feature"), "Undo brings the node back");
    state = await ran(page, project, "Redo", { by: 1, meaning: "changes" }, () =>
      runFromMenu(page, "Edit", "Redo"),
    );
    assert.equal(nodeOf(state, "Extra Feature"), undefined, "Redo removes it again");

    // Instruct: opening writes nothing. Apply writes one revision that says it was an instruction.
    const instruct = page.getByRole("dialog", { name: "Instruct" });
    await ran(page, project, "Instruct", quiet, async () => {
      await runFromMenu(page, "Edit", "Instruct");
      await instruct.waitFor();
      await page.keyboard.type("rename Extra Source to Renamed Source");
      await instruct.getByText("Will do").waitFor();
    });
    state = await ran(
      page,
      project,
      "Instruct > Apply",
      { by: 1, meaning: "changes" },
      async () => {
        await page.keyboard.press("Enter");
        await instruct.waitFor({ state: "detached" });
      },
    );
    assert.ok(nodeOf(state, "Renamed Source"));
    assert.equal((await historyOf(page, project, 1))[0].via, "instruction");

    // File: Add Host opens its dialog and closing it changes nothing. Pairing itself is driven by
    // the remote tests.
    await ran(page, project, "Add Host", quiet, async () => {
      await runFromMenu(page, "File", "Add Host");
      const adding = page.getByRole("dialog", { name: "Add Host" });
      await adding.waitFor();
      await page.keyboard.press("Escape");
      await adding.waitFor({ state: "detached" });
    });

    // File: a second project, then back to the first. Export hands the host's JSON to a file.
    const projectsBefore = await projectsOf(page);
    const revisionBefore = (await stored(page, project)).blueprint.revision;
    await runFromMenu(page, "File", "New Project");
    const dialog = page.getByRole("dialog", { name: "New Project" });
    await dialog.waitFor();
    await dialog.getByRole("combobox", { name: "Template" }).selectOption({ label: "Blank" });
    await dialog.getByRole("textbox", { name: "Name" }).fill("Scratch project");
    await dialog.getByRole("textbox", { name: "Goal" }).fill("Look around.");
    await dialog.getByRole("button", { name: "Create" }).click();
    await dialog.waitFor({ state: "detached" });
    await waitFor(
      async () => (await projectsOf(page)).length === projectsBefore.length + 1,
      "the second project on the host",
    );
    await page
      .getByRole("button", { name: "Command Field" })
      .filter({ hasText: "Scratch project" })
      .waitFor();
    assert.equal(
      (await stored(page, project)).blueprint.revision,
      revisionBefore,
      "creating another project leaves the first as it was",
    );
    await runFromMenu(page, "File", "Open Project");
    await page.getByRole("dialog", { name: "Open Project" }).waitFor();
    await page.keyboard.type("frame");
    await page.keyboard.press("Enter");
    await page
      .getByRole("button", { name: "Command Field" })
      .filter({ hasText: "frame-lab" })
      .waitFor();
    await assertAnswers(page, "Open Project");

    const saved = join(box.tmp, "export.blueprint.json");
    await app.evaluate(({ session: s }, path) => {
      s.defaultSession.on("will-download", (_event, item) => item.setSavePath(path));
    }, saved);
    const exported = await ran(page, project, "Export Blueprint", quiet, () =>
      runFromMenu(page, "File", "Export Blueprint"),
    );
    await waitFor(() => existsSync(saved), "the exported file");
    await delay(200);
    assert.equal(
      readFileSync(saved, "utf8"),
      (await result(page, "project.export", { project })).json,
      "the file holds the host's JSON",
    );
    assert.equal(exported.blueprint.id, project);
    assert.ok(
      (await notices(page)).some((t) => t.includes("blueprint.json")),
      "Export says what it did",
    );

    // Help, then the window closes through File > Close Window and nothing is left running.
    await ran(page, project, "Keyboard Shortcuts", quiet, () =>
      runFromMenu(page, "Help", "Keyboard Shortcuts"),
    );
    const help = page.getByRole("dialog", { name: "Keyboard Shortcuts" });
    await help.waitFor();
    for (const key of ["Ctrl+N", "Ctrl+K", "Ctrl+Shift+F", "F1"])
      assert.ok(await help.getByText(key, { exact: true }).count(), key + " is listed");
    await page.keyboard.press("Escape");
    await help.waitFor({ state: "detached" });
    const gone = new Promise((done) => app.process().once("exit", done));
    await runFromMenu(page, "File", "Close Window", { closesWindow: true });
    await within(gone, 15000, "Close Window to close the app");
  });
});

test("keyboard only: open, move between regions, inspect, rename, fold, undo, command field, Escape", async () => {
  await session(async ({ page }) => {
    // Nothing below uses the pointer. Ctrl+N opens New Project with the cursor in Name.
    const created = await newProjectByKey(page);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.type("Frame");
    assert.equal(
      await created.getByRole("combobox", { name: "Template" }).inputValue(),
      "frame-lab",
    );
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await created.waitFor({ state: "detached" });
    await page.locator(".blueprint-canvas .react-flow__viewport").waitFor();
    await settled(page);
    const [{ id: project }] = await projectsOf(page);
    assert.equal((await stored(page, project)).blueprint.nodes.length, 5);

    // Tab walks every region in reading order, and every stop shows where the focus is.
    await page.evaluate(() => document.activeElement?.blur());
    const stops = await tabTo(
      page,
      (at) => at.region === "section:Side panel" && at.name === "Hide right panel",
      { max: 90 },
    );
    assert.deepEqual(
      stops.filter((s) => s.region === "nav:Activity").map((s) => s.name),
      ["Project", "Search", "Changes", "Runs"],
      "Tab visits every button of the rail, in order",
    );
    const regions = new Set(stops.map((s) => s.region));
    for (const region of [
      "header.titlebar",
      "nav:Activity",
      "aside:Project",
      "div:Editors",
      "div:Blueprint",
      "div:Blueprint canvas",
      "section:Bottom panel",
      "section:Side panel",
    ])
      assert.ok(
        regions.has(region),
        "Tab never reached " + region + " (saw " + [...regions].join(", ") + ")",
      );
    // Shift+Tab goes back through the same stops.
    const back = await tabTo(page, (at) => at.name === stops.at(-3).name, { back: true, max: 4 });
    assert.deepEqual(
      back.map((s) => s.name),
      [stops.at(-2).name, stops.at(-3).name],
    );

    // A card on the canvas takes the focus: Space selects it, Enter opens its Inspector.
    await page.evaluate(() => document.activeElement?.blur());
    await tabTo(page, (at) => at.role === "group" && at.name === "PairResolver, resolver");
    await page.keyboard.press("Space");
    await page.locator(".react-flow__node.selected").waitFor();
    await page.keyboard.press("Enter");
    const inspector = page.getByRole("tabpanel", { name: "Inspector" });
    await inspector.getByRole("heading", { name: "PairResolver" }).waitFor();

    // Rename in the Inspector: one revision, and the canvas shows the new title.
    await tabTo(page, (at) => at.tag === "input" && at.name === "Title");
    await writes(page, project, 1, async () => {
      await page.keyboard.press("Control+A");
      await page.keyboard.type("Pair Resolver 2");
      await page.keyboard.press("Enter");
    });
    assert.equal(nodeOf(await stored(page, project), "Pair Resolver 2").id, "pair");
    await page.getByRole("group", { name: "Pair Resolver 2, resolver" }).waitFor();

    // Escape leaves the field. C folds the selection: a revision, and the meaning stays.
    await page.keyboard.press("Escape");
    const before = await stored(page, project);
    const folded = await writes(page, project, 1, () => page.keyboard.press("c"));
    assert.equal(nodeOf(folded, "Pair Resolver 2").folded, true);
    assert.equal(folded.fingerprint, before.fingerprint);
    // Ctrl+Z undoes it as a new revision.
    const undone = await writes(page, project, 1, () => page.keyboard.press("Control+Z"));
    assert.equal(nodeOf(undone, "Pair Resolver 2").folded, false);
    // Ctrl+Shift+Z redoes it, again as a new revision, and Ctrl+Z puts it back.
    const redone = await writes(page, project, 1, () => page.keyboard.press("Control+Shift+Z"));
    assert.equal(nodeOf(redone, "Pair Resolver 2").folded, true);
    const again = await writes(page, project, 1, () => page.keyboard.press("Control+Z"));
    assert.equal(nodeOf(again, "Pair Resolver 2").folded, false);
    undone.blueprint.revision = again.blueprint.revision;

    // Ctrl+K: part of a title runs the command.
    const density = () => page.locator(".shell").getAttribute("data-density");
    const was = await density();
    await page.keyboard.press("Control+K");
    const palette = page.getByRole("dialog", { name: "Command Field" });
    await palette.waitFor();
    await page.keyboard.type("toggle dens");
    await page.keyboard.press("Enter");
    await palette.waitFor({ state: "detached" });
    assert.notEqual(await density(), was);
    assert.equal(
      (await stored(page, project)).blueprint.revision,
      undone.blueprint.revision,
      "a view command writes nothing",
    );

    // Every dialog closes with Escape, and the focus inside it always shows.
    for (const [key, name] of [
      ["Control+N", "New Project"],
      ["Control+I", "Instruct"],
      ["F1", "Keyboard Shortcuts"],
      ["Control+K", "Command Field"],
    ]) {
      await page.keyboard.press(key);
      const dialog = page.getByRole("dialog", { name });
      await dialog.waitFor();
      assert.ok((await focusIndicator(page))?.visible, name + ": the focus is not visible");
      await page.keyboard.press("Tab");
      assert.ok((await focusIndicator(page))?.visible, name + ": the next stop is not visible");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.getByRole("dialog").count(), 0);
    }
    await page.keyboard.press("Control+K");
    await page.keyboard.type("add check");
    await page.keyboard.press("Enter");
    const adding = page.getByRole("dialog", { name: "Add Node" });
    await adding.waitFor();
    await page.keyboard.press("Escape");
    await adding.waitFor({ state: "detached" });
    assert.equal(
      (await stored(page, project)).blueprint.revision,
      undone.blueprint.revision,
      "closing Add Node writes nothing",
    );
  });
});

test("focus returns to where it was when a dialog or a menu closes", async () => {
  await session(async ({ page }) => {
    await createFrameLab(page);
    const row = page
      .getByRole("list", { name: "Nodes" })
      .getByRole("button", { name: "PairResolver" });
    for (const [key, name] of [
      ["Control+I", "Instruct"],
      ["Control+K", "Command Field"],
      ["F1", "Keyboard Shortcuts"],
      ["Control+N", "New Project"],
    ]) {
      await row.focus();
      await page.keyboard.press(key);
      await page.getByRole("dialog", { name }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      assert.deepEqual(
        await focusOf(page),
        { tag: "button", role: null, name: "PairResolver", region: "aside:Project" },
        name + ": focus did not return",
      );
    }
  });
});

/** Where the focus is, for a failure message. */
const whereIsFocus = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    return (
      el.tagName.toLowerCase() +
      "." +
      String(el.className).split(" ")[0] +
      " " +
      JSON.stringify(el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 30)) +
      (el.closest("[role=menubar]") ? " in the menu bar" : "")
    );
  });

test("after the command field closes the focus is on the canvas or where it was, and Delete and F1 work, however it was opened and closed", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const canvas = page.locator(".blueprint-canvas");
    const onCanvas = () => canvas.evaluate((el) => el === document.activeElement);
    const nodeCount = async () => (await stored(page, project)).blueprint.nodes.length;
    const palette = page.getByRole("dialog", { name: "Command Field" });
    const way = {
      // The report of the audit: the menu opened with the pointer, the card chosen with Enter.
      "View menu, pointer": async () => {
        await page.getByRole("menuitem", { name: "View", exact: true }).click();
        await page.getByRole("menuitem", { name: "Command Field" }).click();
      },
      "View menu, keyboard": () => runFromMenu(page, "View", "Command Field"),
      "title bar field": () => page.getByRole("button", { name: /Command Field/ }).click(),
      "Ctrl+K": async () => {
        await canvas.click({ position: { x: 8, y: 8 } });
        await page.keyboard.press("Control+K");
      },
    };
    const closing = {
      Enter: () => page.keyboard.press("Enter"),
      click: () => page.getByRole("option", { name: /PairResolver/ }).click(),
      Escape: () => page.keyboard.press("Escape"),
    };
    for (const [opened, open] of Object.entries(way))
      for (const [closed, close] of Object.entries(closing)) {
        const what = opened + ", closed with " + closed;
        await page.keyboard.press("Escape").catch(() => {});
        await open();
        await palette.waitFor();
        await page.keyboard.type("PairResolver");
        await close();
        await palette.waitFor({ state: "detached" });
        await delay(100);

        const at = await whereIsFocus(page);
        assert.ok(
          !/in the menu bar/.test(at ?? ""),
          what + ": the focus is in the menu bar: " + at,
        );
        if (opened.startsWith("View menu") || opened === "Ctrl+K")
          assert.ok(await onCanvas(), what + ": the focus is not on the canvas but on " + at);
        else
          assert.match(
            at ?? "",
            /Command Field/,
            what + ": the focus is not where it was (the title bar field): " + at,
          );
        // A key that is not for a text field reaches the app: F1 opens the shortcuts.
        await page.keyboard.press("F1");
        await page.getByRole("dialog", { name: "Keyboard Shortcuts" }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        assert.ok(!/in the menu bar/.test((await whereIsFocus(page)) ?? ""), what + ": F1");

        // A card that was chosen is selected, and Delete removes it as one change that Ctrl+Z undoes.
        if (closed !== "Escape") {
          await waitFor(
            async () =>
              (await page.getByRole("heading", { name: "PairResolver" }).count()) > 0 ||
              (await page.locator(".react-flow__node.selected").count()) === 1,
            what + ": the chosen card is selected",
          );
          const before = await nodeCount();
          await writes(page, project, 1, () => page.keyboard.press("Delete"));
          assert.equal(await nodeCount(), before - 1, what + ": Delete removed the card");
          await writes(page, project, 1, () => page.keyboard.press("Control+Z"));
          assert.equal(await nodeCount(), before, what + ": Ctrl+Z brought it back");
        }
      }
  });
});

test("a fresh start: the View menu with the pointer, a card chosen with Enter, then F1 and Delete", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    await page.getByRole("menuitem", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: "Command Field" }).click();
    await page.getByRole("dialog", { name: "Command Field" }).waitFor();
    await page.keyboard.type("PairResolver");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    // The first key after the field closes is F1: the focus must not be in the menu bar.
    await page.keyboard.press("F1");
    await page.getByRole("dialog", { name: "Keyboard Shortcuts" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    const gone = await writes(page, project, 1, () => page.keyboard.press("Delete"));
    assert.equal(
      gone.blueprint.nodes.some((n) => n.title === "PairResolver"),
      false,
      "Delete removed the card that was chosen",
    );
  });
});

test("after a menu item was clicked and the command field closed, Tab enters the menu bar at a menu and never rests on the bar itself", async () => {
  await session(async ({ page }) => {
    await createFrameLab(page);
    // With the pointer, as a person does: the menu, the item, then a card in the field.
    await page.getByRole("menuitem", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: "Command Field" }).click();
    const field = page.getByRole("dialog", { name: "Command Field" });
    await field.waitFor();
    await page.keyboard.type("PairResolver");
    await field.getByRole("option").first().click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    // Tab walks the window from where the focus is and comes round to the title bar.
    const stops = [];
    for (let i = 0; i < 200; i++) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const e = document.activeElement;
        return (
          (e?.getAttribute("role") ?? e?.tagName ?? "nothing") +
          ":" +
          (e?.textContent ?? "").trim().slice(0, 20)
        );
      });
      stops.push(stop);
      if (/^(menubar|menuitem):/.test(stop)) break;
    }
    assert.match(
      stops.at(-1),
      /^menuitem:(File|Edit|View|Graph|Run|Help)$/,
      "Tab reaches the menu bar at a menu, not at the bar itself: " + stops.slice(-4).join(" | "),
    );
  });
});

/** Lines that are in `a` and not in `b`, counting repeats. */
function lacking(a, b) {
  const left = new Map();
  for (const line of b) left.set(line, (left.get(line) ?? 0) + 1);
  const out = [];
  for (const line of a) {
    if (left.get(line)) left.set(line, left.get(line) - 1);
    else out.push(line);
  }
  return out;
}
const linesOf = (text) => {
  const lines = text.split("\n");
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  return lines.map((l) => l.trimEnd());
};
const shownLines = async (code) =>
  (await code.locator(".code-line code").allInnerTexts()).map((l) => l.trimEnd());

test("search, split and diff: a record and a case are found, S shows the host's code, a preview shows a diff", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const opened = await stored(page, project);
    const selectedCard = () =>
      page.locator(".react-flow__node.selected").first().getAttribute("aria-label");
    const centred = async (title) => {
      const card = await page.getByRole("group", { name: title }).boundingBox();
      const canvas = await page.locator(".blueprint-canvas").boundingBox();
      return (
        Math.abs(card.x + card.width / 2 - (canvas.x + canvas.width / 2)) < 40 &&
        Math.abs(card.y + card.height / 2 - (canvas.y + canvas.height / 2)) < 40
      );
    };

    // A record by part of its value: Enter reveals its node and opens Decisions.
    await page.keyboard.press("Control+Shift+F");
    const field = page.getByRole("searchbox", { name: "Search the project" });
    await field.waitFor();
    assert.ok(
      await field.evaluate((el) => el === document.activeElement),
      "Search takes the focus",
    );
    await page.keyboard.type("ARW, J");
    const records = page.getByRole("region", { name: "Records" });
    await records.waitFor();
    const record = opened.blueprint.records.find((r) => r.value.includes("ARW, J"));
    const owner = opened.blueprint.nodes.find((n) => n.id === record.node);
    const rows = records.getByRole("button");
    assert.equal(await rows.count(), 1);
    assert.match(await rows.first().innerText(), new RegExp(record.id + " on " + owner.title));
    assert.equal(await rows.first().locator("mark").innerText(), "ARW, J");
    await page.keyboard.press("Enter");
    await waitFor(
      async () => (await selectedCard()) === owner.title + ", " + owner.kind,
      "the record's node to be selected",
    );
    assert.equal(
      await page.getByRole("tab", { name: /^Decisions/ }).getAttribute("aria-selected"),
      "true",
    );
    await waitFor(
      () => centred(owner.title + ", " + owner.kind),
      "the node to be shown in the middle of the canvas",
    );

    // A case by part of its title: Enter reveals its node and opens Tests.
    await page.keyboard.press("Control+A");
    await page.keyboard.type("across cards");
    const cases = page.getByRole("region", { name: "Cases" });
    await cases.waitFor();
    const found = opened.blueprint.cases.find((c) => c.title.includes("across cards"));
    assert.match(await cases.getByRole("button").first().innerText(), new RegExp(found.id));
    await page.getByRole("tab", { name: /^Changes/ }).click();
    await field.focus();
    // The first row is a record whose reason says "across cards". ArrowDown moves to the case.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const cardOfCase = opened.blueprint.nodes.find((n) => n.id === found.node);
    await waitFor(
      async () => (await selectedCard()) === cardOfCase.title + ", " + cardOfCase.kind,
      "the case's node to be selected",
    );
    assert.equal(
      await page.getByRole("tab", { name: /^Tests/ }).getAttribute("aria-selected"),
      "true",
    );

    // S splits the center and shows the code the host generated for this focus.
    await page.keyboard.press("Tab");
    await page.keyboard.press("s");
    const code = page.getByRole("region", { name: "Generated code" });
    await code.waitFor();
    const hostState = await result(page, "project.open", { project });
    const shown = await shownLines(code);
    const wanted = linesOf(hostState.evaluation.code);
    const at = wanted.findIndex((line, i) => line !== shown[i]);
    assert.ok(
      at === -1 && shown.length === wanted.length,
      "blueprint.mjs is the host's code: line " +
        (at + 1) +
        " is " +
        JSON.stringify(shown[at]) +
        ", the host has " +
        JSON.stringify(wanted[at]) +
        "; " +
        shown.length +
        " lines against " +
        wanted.length,
    );
    await code.getByRole("tab", { name: "regression.mjs" }).click();
    await waitFor(
      async () =>
        (await shownLines(code)).join("\n") === linesOf(hostState.evaluation.testCode).join("\n"),
      "regression.mjs to show the host's test code",
    );
    await code.getByRole("tab", { name: "blueprint.mjs" }).click();

    // With a preview set the code view shows a diff: a sign and a word on every changed line.
    await page.keyboard.press("i");
    // "I" opens Impact and moves the focus to Suggest a correction on the next frame.
    const suggest = page.getByRole("button", { name: "Suggest a correction" });
    await suggest.waitFor();
    await waitFor(
      () => suggest.evaluate((el) => el === document.activeElement),
      "the focus on Suggest a correction",
    );
    await page.keyboard.press("Enter");
    const form = page.getByRole("form", { name: "Proposed correction" });
    await form.waitFor();
    const proposal = (await result(page, "project.propose", { project, focus: cardOfCase.id }))
      .proposal;
    assert.equal(await form.getByRole("textbox", { name: "Value" }).inputValue(), proposal.value);
    assert.equal(
      await page.locator(".code-line.add, .code-line.remove").count(),
      0,
      "no diff before a preview",
    );
    const revision = (await stored(page, project)).blueprint.revision;
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await page.getByRole("region", { name: "Preview" }).waitFor();
    const impact = await result(page, "project.impact", { project, proposal });
    const wantAdded = lacking(linesOf(impact.after.code), linesOf(impact.before.code));
    const wantRemoved = lacking(linesOf(impact.before.code), linesOf(impact.after.code));
    assert.ok(
      wantAdded.length > 0 && wantRemoved.length > 0,
      "the host's preview changes the code",
    );
    const added = code.locator(".code-line.add");
    const removed = code.locator(".code-line.remove");
    await waitFor(async () => (await added.count()) === wantAdded.length, "the added lines");
    assert.deepEqual(
      (await added.locator("code").allInnerTexts()).map((l) => l.trimEnd()),
      wantAdded,
    );
    assert.deepEqual(
      (await removed.locator("code").allInnerTexts()).map((l) => l.trimEnd()),
      wantRemoved,
    );
    assert.deepEqual(
      await added.locator(".sign").allInnerTexts(),
      wantAdded.map(() => "+"),
    );
    assert.deepEqual(
      await removed.locator(".sign").allInnerTexts(),
      wantRemoved.map(() => "-"),
    );
    assert.equal(await code.getByRole("img", { name: "Added" }).count(), wantAdded.length);
    assert.equal(await code.getByRole("img", { name: "Removed" }).count(), wantRemoved.length);
    assert.match(
      await code.getByRole("status").innerText(),
      /Preview, not applied\s+1 line added, 1 removed/,
    );
    assert.equal(
      (await stored(page, project)).blueprint.revision,
      revision,
      "a preview never writes",
    );
    await page.getByRole("button", { name: "Discard" }).click();
    await waitFor(
      async () => (await code.locator(".code-line.add, .code-line.remove").count()) === 0,
      "the diff to go away",
    );
    assert.equal((await stored(page, project)).blueprint.revision, revision);
  });
});

const positions = (state) =>
  Object.fromEntries(state.blueprint.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));

test("selection and movement: shift-click two cards, drag one, one revision, one undo, select all and fold", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const start = await stored(page, project);
    const zoom =
      Number.parseInt(await page.getByRole("status", { name: "Zoom" }).innerText(), 10) / 100;
    const headOf = (title, kind) => card(page, title, kind).locator(".bc-heading strong");

    // Shift-click adds to the selection: the Inspector says two nodes are selected.
    await headOf("CardReader A", "source").click();
    await headOf("CardReader B", "source").click({ modifiers: ["Shift"] });
    await page.getByRole("heading", { name: "2 nodes selected" }).waitFor();
    assert.equal(await page.locator(".react-flow__node.selected").count(), 2);

    // Drag one: both move by the same offset, in one revision.
    const from = await centreOf(headOf("CardReader A", "source"));
    const moved = await writes(page, project, 1, () =>
      drag(page, from, { x: from.x + 150, y: from.y + 60 }, { modifiers: ["Alt"] }),
    );
    const at = (id) => moved.blueprint.nodes.find((n) => n.id === id);
    const a = { x: at("reader-A").x - 0, y: at("reader-A").y - 0 };
    const b = { x: at("reader-B").x - 0, y: at("reader-B").y - 260 };
    assert.ok(
      Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6,
      "both cards moved by the same offset: " + JSON.stringify([a, b]),
    );
    assert.ok(
      Math.abs(a.x - 150 / zoom) < 12 && Math.abs(a.y - 60 / zoom) < 12,
      "the offset follows the pointer: " + JSON.stringify(a),
    );
    assert.equal(moved.fingerprint, start.fingerprint, "a move does not change the meaning");
    const [change] = await historyOf(page, project, 1);
    assert.equal(change.via, "direct");
    assert.deepEqual(
      [...change.touched].sort(),
      ["reader-A", "reader-B"],
      "one change holds both positions",
    );
    assert.equal(change.before, change.after);
    for (const id of ["pair", "gallery", "check"])
      assert.deepEqual(positions(moved)[id], positions(start)[id], id + " did not move");

    // One undo puts both back, as one new revision.
    const undone = await writes(page, project, 1, () => page.keyboard.press("Control+Z"));
    assert.deepEqual(positions(undone), positions(start), "one undo restores both positions");
    assert.equal(undone.fingerprint, start.fingerprint);

    // Select all, fold, unfold: each is a revision, none changes the meaning.
    await page.keyboard.press("Control+A");
    await page.getByRole("heading", { name: "5 nodes selected" }).waitFor();
    const folded = await writes(page, project, 1, () => page.keyboard.press("c"));
    assert.ok(folded.blueprint.nodes.every((n) => n.folded));
    assert.equal(folded.fingerprint, start.fingerprint);
    await page.getByRole("button", { name: "Unfold CardReader A" }).waitFor();
    const unfolded = await writes(page, project, 1, () => page.keyboard.press("c"));
    assert.ok(unfolded.blueprint.nodes.every((n) => !n.folded));
    assert.equal(unfolded.fingerprint, start.fingerprint);
  });
});

/** A spot of the empty pane where a card of this size fits with room around it, in screen pixels. */
function freeSpot(page, width = 175, height = 85) {
  return page.evaluate(
    ([w, h]) => {
      const canvas = document.querySelector(".blueprint-canvas").getBoundingClientRect();
      const boxes = [...document.querySelectorAll(".react-flow__node")].map((n) =>
        n.getBoundingClientRect(),
      );
      for (let y = canvas.bottom - h - 12; y > canvas.top + 20; y -= 12)
        for (let x = canvas.left + 20; x + w < canvas.right - 10; x += 12) {
          const clear = boxes.every(
            (b) =>
              x + w + 20 < b.left || x - 20 > b.right || y + h + 20 < b.top || y - 20 > b.bottom,
          );
          const top = document.elementFromPoint(x + 5, y + 5);
          if (clear && top?.closest(".react-flow__pane") && !top.closest(".react-flow__edge"))
            return { x, y };
        }
      return null;
    },
    [width, height],
  );
}

/** A point on a cable, in screen pixels: its middle. */
async function cableMiddle(cable) {
  return cable
    .locator("path")
    .first()
    .evaluate((path) => {
      const at = path.getPointAtLength(path.getTotalLength() / 2);
      const m = path.getScreenCTM();
      return { x: at.x * m.a + at.y * m.c + m.e, y: at.x * m.b + at.y * m.d + m.f };
    });
}

/** A third source put on the empty pane with a double click. Resolves how to reach its port and cables. */
async function addThirdSource(page, project) {
  const spot = await freeSpot(page);
  assert.ok(spot, "the canvas has an empty place");
  const added = await writes(page, project, 1, async () => {
    await page.mouse.dblclick(spot.x + 6, spot.y + 6);
    const dialog = page.getByRole("dialog", { name: "Add Node" });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("combobox", { name: "Kind" }).inputValue(), "source");
    await page.keyboard.type("Third Source");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
  });
  const third = nodeOf(added, "Third Source");
  assert.equal(third.kind, "source");
  await waitFor(
    async () => (await card(page, "Third Source", "source").count()) === 1,
    "the new card",
  );
  await delay(500); // the canvas centres the new card
  const output = () => card(page, "Third Source", "source").getByLabel("Output items · items");
  const input = (name) =>
    card(page, "PairResolver", "resolver").getByLabel("Input " + name + " · items");
  const edgesNow = async () => (await stored(page, project)).blueprint.edges;
  const connectTo = async (target, offset = [0, 0]) => {
    const from = await centreOf(output());
    const to = await centreOf(target);
    await drag(page, { x: from.x + offset[0], y: from.y + offset[1] }, to);
  };
  const said = async (text) => {
    try {
      await waitFor(
        async () => (await notices(page)).some((t) => t.includes(text)),
        "a notice that says: " + text,
      );
    } catch (error) {
      // Say what the window showed instead, and what it saw of the drag.
      const seen = { notices: await notices(page), lastDrag: await dragTrace(page) };
      throw new Error(error.message + " (the window shows " + JSON.stringify(seen) + ")", {
        cause: error,
      });
    }
  };
  const cable = (to) => page.getByRole("group", { name: "Third Source items to " + to });
  return { third, output, input, edgesNow, connectTo, said, cable };
}

test("cables and types: connect, refuse with a reason, start 6 pixels off the port, Delete disconnects", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const start = await stored(page, project);

    const { third, input, edgesNow, connectTo, said, cable } = await addThirdSource(page, project);
    const output = () => card(page, "Third Source", "source").getByLabel("Output items · items");
    const wireCount = async () => (await edgesNow()).length;

    // Refused: an output into an input of another type. Nothing is written and the reason is shown.
    const wires = await edgesNow();
    // The canvas centred the new card at 100%. Fit brings every port on screen for the refusals.
    await page.keyboard.press("0");
    await waitFor(() => allInside(page), "every card on screen after Fit");
    await writesNothing(page, project, async () => {
      await connectTo(card(page, "GalleryPreview", "gallery").getByLabel("Input groups · groups"));
      await said("Cannot connect items to groups. Choose an input that accepts items.");
    });
    assert.deepEqual(await edgesNow(), wires);
    // Refused: an input that already has a cable. The old cable stays.
    await writesNothing(page, project, async () => {
      await connectTo(input("in0"));
      await said("PairResolver already has a cable on in0. Disconnect it first.");
    });
    assert.deepEqual(await edgesNow(), wires);
    assert.equal(
      await page.getByRole("group", { name: "CardReader A items to PairResolver in0" }).count(),
      1,
      "the old cable is still drawn",
    );
    // Refused: let go on the empty pane.
    await writesNothing(page, project, async () => {
      const from = await centreOf(output());
      const empty = await freeSpot(page, 20, 20);
      await drag(page, from, { x: empty.x + 5, y: empty.y + 5 });
      await said("Drop the cable on a matching port.");
    });

    // Connect, start the drag off the centre of the port dot, and disconnect with Delete.
    // The node list brings the new card to the middle at 100%, where in2 is on screen too.
    await page
      .getByRole("list", { name: "Nodes" })
      .getByRole("button", { name: "Third Source" })
      .click();
    await delay(600);
    const zoomNow = Number.parseInt(
      await page.getByRole("status", { name: "Zoom" }).innerText(),
      10,
    );
    assert.ok(zoomNow >= 100, "the card is revealed at 100% or more, not " + zoomNow);
    for (const offset of [
      [0, 0],
      [6, 0],
      [-6, 0],
      [0, 6],
      [0, -6],
    ]) {
      const label =
        "a drag that starts " + JSON.stringify(offset) + " pixels from the centre of the port";
      const made = await writes(page, project, 1, () => connectTo(input("in2"), offset));
      const edge = made.blueprint.edges.find((e) => e.from === third.id);
      assert.ok(edge, label + " made no cable");
      assert.deepEqual(
        { to: edge.to, out: edge.out, inlet: edge.inlet },
        { to: "pair", out: "items", inlet: "in2" },
        label,
      );
      await cable("PairResolver in2").waitFor();
      const middle = await cableMiddle(cable("PairResolver in2"));
      await page.mouse.click(middle.x, middle.y);
      await page.getByRole("button", { name: "Disconnect" }).waitFor();
      const removed = await writes(page, project, 1, () => page.keyboard.press("Delete"));
      assert.equal(
        removed.blueprint.edges.some((e) => e.from === third.id),
        false,
        label + ": Delete removes the cable",
      );
      assert.equal(await cable("PairResolver in2").count(), 0);
    }
    assert.equal(await wireCount(), wires.length);

    // Connect once more: a source feeds one input of a resolver, so a second input is refused.
    await writes(page, project, 1, () => connectTo(input("in2")));
    await writesNothing(page, project, async () => {
      await connectTo(input("in3"));
      await said("Third Source is already connected to PairResolver.");
    });
    assert.equal(await wireCount(), wires.length + 1);
    assert.equal((await stored(page, project)).fingerprint !== start.fingerprint, true);
  });
});

test("port hit area at the fit zoom: a drag that starts 6 pixels off the port dot still connects", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const { third, input, connectTo, cable } = await addThirdSource(page, project);
    await page.keyboard.press("0");
    await waitFor(() => allInside(page), "every card on screen after Fit");
    const zoom = Number.parseInt(await page.getByRole("status", { name: "Zoom" }).innerText(), 10);
    for (const offset of [
      [6, 0],
      [-6, 0],
      [0, 6],
      [0, -6],
    ]) {
      const label =
        "at " +
        zoom +
        "% a drag that starts " +
        JSON.stringify(offset) +
        " pixels from the centre of the port";
      const made = await writes(page, project, 1, () => connectTo(input("in2"), offset)).catch(
        (error) => assert.fail(label + " made no cable: " + error.message),
      );
      assert.ok(
        made.blueprint.edges.some(
          (e) => e.from === third.id && e.to === "pair" && e.inlet === "in2",
        ),
        label,
      );
      const middle = await cableMiddle(cable("PairResolver in2"));
      await page.mouse.click(middle.x, middle.y);
      await writes(page, project, 1, () => page.keyboard.press("Delete"));
    }
  });
});

const percentOf = async (page) =>
  Number.parseInt(await page.getByRole("status", { name: "Zoom" }).innerText(), 10);

/** Press a key until the zoom percent is inside the range. Resolves the percent. */
async function zoomInto(page, key, [low, high]) {
  for (let i = 0; i < 40; i += 1) {
    const now = await percentOf(page);
    if (now >= low && now <= high) return now;
    await page.keyboard.press(key);
    await delay(120);
  }
  assert.fail(
    "the zoom did not reach " + low + "% to " + high + "% (it is " + (await percentOf(page)) + "%)",
  );
}

test("port hit area at every zoom: a pointer within 6 pixels of a port hits it, the nearer port wins, and a card keeps the rest", async () => {
  // The smallest window, both side panels and the bottom panel open, the code split on: Fit gives
  // the smallest zoom of a normal session and a port dot is about 2 pixels wide.
  await session(
    async ({ page }) => {
      const project = await createFrameLab(page);
      await page.locator(".blueprint-canvas").click({ position: { x: 8, y: 8 } });
      await page.keyboard.press("s");
      await page.getByRole("region", { name: "Generated code" }).waitFor();
      await page.keyboard.press("0");
      await waitFor(() => allInside(page), "every card on screen after Fit");
      await delay(300);
      const seen = {};
      const check = async (label, expectDot) => {
        const zoom = await percentOf(page);
        const m = await measurePorts(page);
        seen[label] = { zoom, ...m, wrong: m.wrong.length, stolen: m.stolen.length };
        assert.ok(m.ports >= 4, label + ": ports are on screen: " + m.ports);
        assert.ok(m.judged >= 60, label + ": enough points were judged: " + m.judged);
        assert.deepEqual(
          m.wrong,
          [],
          label + " (" + zoom + "%): a point 6 px from a port missed it",
        );
        // The card keeps what is not the ring around its ports. The browser tests a device pixel,
        // so a point a little outside 6 pixels may still count as the port: the ring is 8 here.
        assert.deepEqual(
          m.stolen,
          [],
          label + " (" + zoom + "%): a port took card area outside the ring",
        );
        if (expectDot) assert.ok(m.dot < expectDot, label + ": the dot is " + m.dot + " px wide");
      };

      // Fit with the split open: the dot is tiny, the hit area is not.
      const fit = await percentOf(page);
      assert.ok(fit <= 20, "Fit with the split open is a small zoom: " + fit + "%");
      await check("fit", 3);
      // The area grows with the zoom out, not with the dot: more points, same answer.
      for (const radius of [3, 5, 6]) {
        const m = await measurePorts(page, { radius });
        assert.deepEqual(m.wrong, [], "fit: radius " + radius);
      }

      // A click on the ring of a port, inside its card, is a click on the card: it selects it, and
      // it starts no cable.
      const pair = card(page, "PairResolver", "resolver");
      const dotAt = await centreOf(pair.getByLabel("Input in0 · items"));
      const inCard = { x: dotAt.x + 4, y: dotAt.y };
      assert.equal(
        await page.evaluate(
          ([x, y]) => !!document.elementFromPoint(x, y)?.closest(".react-flow__handle"),
          [inCard.x, inCard.y],
        ),
        true,
        "the point 4 px inside the card is on the ring of the port",
      );
      await writesNothing(page, project, async () => {
        await page.mouse.click(inCard.x, inCard.y);
        await waitFor(
          async () =>
            (await page.locator(".react-flow__node.selected").getAttribute("data-id")) === "pair",
          "a click on the ring selects the card",
        );
        assert.deepEqual(await notices(page), [], "a click on the ring starts no cable");
      });

      // The smallest zoom the canvas allows.
      await page.locator(".blueprint-canvas").click({ position: { x: 8, y: 8 } });
      await zoomInto(page, "-", [1, 1]);
      await check("smallest", 0.5);

      // 50%, and 100% (the node list reveals a card at 100% at least), with the whole canvas.
      await page.keyboard.press("s");
      await page.getByRole("region", { name: "Generated code" }).waitFor({ state: "detached" });
      await page.keyboard.press("0");
      await waitFor(() => allInside(page), "every card on screen after Fit");
      await page
        .getByRole("list", { name: "Nodes" })
        .getByRole("button", { name: "PairResolver" })
        .click();
      await waitFor(async () => (await percentOf(page)) === 100, "100% after the reveal");
      await delay(400);
      await check("100%", null);
      await page.locator(".blueprint-canvas").click({ position: { x: 8, y: 8 } });
      await zoomInto(page, "-", [44, 56]);
      await delay(300);
      await check("about 50%", null);
      process.stderr.write("ports at each zoom: " + JSON.stringify(seen) + "\n");
    },
    { size: [880, 560] },
  );
});

test("port hit area at the fit zoom with the split open: a real drag that starts 6 pixels off a port ends in a stored connection", async () => {
  await session(async (run) => {
    const { page } = run;
    const project = await createFrameLab(page);
    const { third, input, edgesNow, connectTo, cable, output } = await addThirdSource(
      page,
      project,
    );
    // The window is the smallest one only now: the new card needs room on the empty pane.
    await resize(run, 880, 560);
    await page.locator(".blueprint-canvas").click({ position: { x: 8, y: 8 } });
    await page.keyboard.press("s");
    await page.getByRole("region", { name: "Generated code" }).waitFor();
    await page.keyboard.press("0");
    await waitFor(() => allInside(page), "every card on screen after Fit");
    await delay(300);
    const zoom = await percentOf(page);
    assert.ok(zoom <= 20, "the fit zoom with the split open is small: " + zoom + "%");
    const dot = (await output().boundingBox()).width;
    assert.ok(dot < 3, "the port dot is " + dot + " px wide");
    const wires = (await edgesNow()).length;
    const diagonal = 6 / Math.SQRT2;
    for (const offset of [
      [6, 0],
      [-6, 0],
      [0, 6],
      [0, -6],
      [diagonal, diagonal],
      [-diagonal, -diagonal],
    ]) {
      const label =
        "at " +
        zoom +
        "% a drag that starts " +
        JSON.stringify(offset.map((n) => +n.toFixed(2))) +
        " pixels from the port";
      const made = await writes(page, project, 1, () => connectTo(input("in2"), offset)).catch(
        (error) => assert.fail(label + " made no cable: " + error.message),
      );
      assert.ok(
        made.blueprint.edges.some(
          (e) => e.from === third.id && e.to === "pair" && e.inlet === "in2" && e.out === "items",
        ),
        label,
      );
      assert.equal((await edgesNow()).length, wires + 1);
      const middle = await cableMiddle(cable("PairResolver in2"));
      await page.mouse.click(middle.x, middle.y);
      await writes(page, project, 1, () => page.keyboard.press("Delete"));
      assert.equal((await edgesNow()).length, wires);
    }
    // From the input side as well, and let go 6 pixels off the other port.
    const from = await centreOf(input("in2"));
    const to = await centreOf(output());
    await writes(page, project, 1, () =>
      drag(page, { x: from.x + 6, y: from.y }, { x: to.x - 6, y: to.y }),
    );
    assert.ok(
      (await edgesNow()).some((e) => e.from === third.id && e.to === "pair" && e.inlet === "in2"),
      "a drag from 6 px off an input to 6 px off an output made the cable",
    );
  });
});

/** A source added the way a person adds one: the Add button of the toolbar and its dialog. */
function addSourceByDialog(page, project, title) {
  return writes(page, project, 1, async () => {
    await page
      .getByRole("toolbar", { name: "Blueprint" })
      .getByRole("button", { name: "Add" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Add Node" });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("combobox", { name: "Kind" }).inputValue(), "source");
    await page.keyboard.type(title);
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
  });
}

test("near ports: every point within 6 pixels of a port answers to the nearest one, and a real drag from the audit's dead point connects or is refused for its type, never pans", async () => {
  await session(
    async (run) => {
      const { page } = run;
      const project = await createFrameLab(page);
      for (const title of ["Spare one", "Spare two", "Spare three"])
        await addSourceByDialog(page, project, title);
      await resize(run, 880, 560);
      const toolbar = page.getByRole("toolbar", { name: "Blueprint" });
      const press = async (name) => {
        await toolbar.getByRole("button", { name }).click();
        await delay(0);
      };
      await press("Code Split");
      await page.getByRole("region", { name: "Generated code" }).waitFor();
      await press("Fit");
      await delay(400);

      const seen = {};
      /** Every point within 6 px of a port, walked as the audit did, in the state the page is in. */
      const walk = async (label, { tie = 0.5, pairs = 1, judged = 200 } = {}) => {
        const m = await measureNear(page, { tie });
        seen[label] = {
          zoom: Math.round(m.zoom * 1000) / 10,
          canvas: m.canvas.join("x"),
          ports: m.ports,
          pairs: m.pairs.length,
          judged: m.judged,
          covered: m.covered,
          wrong: m.wrong.length,
        };
        assert.ok(
          m.pairs.length >= pairs,
          label + ": ports are near each other: " + m.pairs.length,
        );
        assert.ok(m.judged >= judged, label + ": enough points were judged: " + m.judged);
        assert.deepEqual(
          m.wrong.slice(0, 6),
          [],
          label +
            " (" +
            seen[label].zoom +
            "%): " +
            m.wrong.length +
            " points within 6 px of a port did not answer to the nearest port",
        );
        return m;
      };

      // The audited window: 880 by 560, the code split open, Fit.
      const audit = await walk("audit", { pairs: 4 });
      assert.deepEqual(
        audit.canvas.map((n) => Math.abs(n - 215) < 15),
        [true, true],
        "the canvas is about 209 by 220: " + audit.canvas,
      );
      assert.ok(audit.zoom > 0.15 && audit.zoom < 0.21, "Fit gives about 18%: " + audit.zoom);

      // The dead point of the audit: 5 px from the input of CollisionCheck toward the output of
      // the Source whose output is nearest to it (a little over 9 px away in this window).
      const before = await stored(page, project);
      const spares = ["Spare one", "Spare two", "Spare three"].map((t) => nodeOf(before, t));
      const check = nodeOf(before, "CollisionCheck");
      const pair = nodeOf(before, "PairResolver");
      // The window lays itself out again a moment after an edit (the toolbar may wrap), so the
      // ports are read again, once the page holds still, before every drag.
      const portsNow = async () => {
        let last = await portCentres(page);
        for (let i = 0; i < 25; i += 1) {
          await delay(120);
          const now = await portCentres(page);
          if (JSON.stringify(now) === JSON.stringify(last)) return now;
          last = now;
        }
        assert.fail("the ports of the canvas keep moving");
      };
      const at = (centres, node, port) => {
        const c = centres.find((p) => p.node === node.id && p.port === port);
        assert.ok(c, "the port " + node.title + " " + port + " is on screen");
        return c;
      };
      const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      const start = await portsNow();
      const input = at(start, check, "issues");
      const spare = spares
        .map((n) => ({ n, c: at(start, n, "items") }))
        .sort((a, b) => distance(a.c, input) - distance(b.c, input))[0];
      const gap = distance(spare.c, input);
      assert.ok(gap < 13, "the dialog placed a Source whose output is near the input: " + gap);
      const deadPoint = (centres) => {
        const i = at(centres, check, "issues");
        const o = at(centres, spare.n, "items");
        const d = distance(i, o);
        return { x: i.x + ((o.x - i.x) / d) * 5, y: i.y + ((o.y - i.y) / d) * 5 };
      };
      assert.deepEqual(
        await answerAt(page, deadPoint(start).x, deadPoint(start).y),
        { port: spare.n.id + "/items" },
        "the dead point of the audit answers to the nearer port, the output of " + spare.n.title,
      );
      /** The press of the last drag landed on a port, and no press landed on the pane (a pan). */
      const startedOnAPort = async (label) => {
        const presses = (await dragTrace(page)).filter((line) => line.includes(" pointerdown "));
        assert.ok(presses.length === 1, label + ": one press: " + JSON.stringify(presses));
        assert.ok(
          presses[0].includes("react-flow__handle") && !presses[0].includes("react-flow__pane"),
          label + ": the press started on a port, not on the pane: " + presses[0],
        );
      };

      // A real drag from there onto the input of CollisionCheck is refused for its type: the cable
      // started at the output, and the canvas did not pan.
      await writesNothing(page, project, async () => {
        const now = await portsNow();
        await drag(page, deadPoint(now), at(now, check, "issues"));
        await waitFor(
          async () =>
            (await notices(page)).some((t) =>
              t.includes("Cannot connect items to issues. Choose an input that accepts items."),
            ),
          "a refusal for the type of the port",
        );
      });
      await startedOnAPort("the drag from the dead point onto an input of another type");

      // ... and onto a free input of the same type it stores the connection.
      const now = await portsNow();
      const made = await writes(page, project, 1, () =>
        drag(page, deadPoint(now), at(now, pair, "in2")),
      );
      assert.ok(
        made.blueprint.edges.some(
          (e) =>
            e.from === spare.n.id && e.to === pair.id && e.inlet === "in2" && e.out === "items",
        ),
        "the cable runs from the Source to in2",
      );
      await startedOnAPort("the drag from the dead point onto a free input");
      await writes(page, project, 1, () => page.keyboard.press("Control+Z"));

      // Let go within 6 px of a free input that matches: the cable ends on the nearest one, also
      // when a port that does not match (here one that already has a cable) is nearer.
      const dropAt = async (offset, port, expectedInlet, label) => {
        const now = await portsNow();
        const target = at(now, pair, port);
        const to = { x: target.x + offset[0], y: target.y + offset[1] };
        const stored = await writes(page, project, 1, () =>
          drag(page, at(now, spare.n, "items"), to),
        );
        await startedOnAPort(label);
        assert.ok(
          stored.blueprint.edges.some(
            (e) => e.from === spare.n.id && e.to === pair.id && e.inlet === expectedInlet,
          ),
          label + ": the cable ends on " + expectedInlet,
        );
        await writes(page, project, 1, () => page.keyboard.press("Control+Z"));
      };
      await dropAt([3.5, 3.5], "in3", "in3", "5 px diagonally off a free input");
      await dropAt([-5, 1], "in3", "in3", "5 px to the left of a free input");
      await dropAt(
        [0, 1.2],
        "in1",
        "in2",
        "1 px off a port that has a cable, 2.7 px from a free one",
      );
      assert.deepEqual(
        (await stored(page, project)).blueprint.edges,
        before.blueprint.edges,
        "every cable of the test was taken back",
      );

      // After a zoom step, Fit, a window of another size, a card from the Add dialog, a card that
      // is moved, the code split closed and opened: the same points, right after the action.
      await press("Zoom In");
      await walk("zoom in");
      await press("Zoom Out");
      await press("Zoom Out");
      await walk("zoom out twice");
      await press("Fit");
      await walk("fit", { pairs: 4 });
      await resize(run, 1000, 640);
      await walk("a larger window");
      await press("Fit");
      await walk("fit in the larger window");
      await resize(run, 880, 560);
      await walk("the audited window again");
      await press("Fit");
      await walk("fit again", { pairs: 4 });
      await addSourceByDialog(page, project, "Spare four");
      // The canvas brings the new card to the middle at 100%: a view with few ports to measure.
      await walk("a card from the Add dialog", { pairs: 0, judged: 10 });
      await press("Fit");
      await walk("fit with the new card", { pairs: 4 });

      // A card moved over the input of CollisionCheck: the ports stay above every card.
      const state = await stored(page, project);
      const mover = nodeOf(state, "Spare two");
      const card = page.locator('.react-flow__node[data-id="' + mover.id + '"]');
      const box = await card.boundingBox();
      const target = at(await portsNow(), check, "issues");
      await writes(page, project, 1, () =>
        drag(
          page,
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          { x: target.x + 6, y: target.y + 2 },
        ),
      );
      await walk("a card moved over a port", { pairs: 2 });
      await press("Code Split");
      await page.getByRole("region", { name: "Generated code" }).waitFor({ state: "detached" });
      await walk("the code split closed");
      await press("Fit");
      await walk("fit with the split closed");
      await press("Code Split");
      await page.getByRole("region", { name: "Generated code" }).waitFor();
      await press("Fit");
      await walk("the code split open again", { pairs: 4 });

      // 100% and 50% need the room of the whole canvas; the smallest zoom is measured with the
      // split open as in the audit.
      await press("Code Split");
      await page.getByRole("region", { name: "Generated code" }).waitFor({ state: "detached" });
      await press("Fit");
      await page.locator(".blueprint-canvas").click({ position: { x: 8, y: 8 } });
      await page
        .getByRole("list", { name: "Nodes" })
        .getByRole("button", { name: "PairResolver" })
        .click();
      await waitFor(async () => (await percentOf(page)) === 100, "100% after the reveal");
      await delay(300);
      await walk("100%", { pairs: 0, judged: 50 });
      await page.locator(".blueprint-canvas").click({ position: { x: 8, y: 8 } });
      await zoomInto(page, "-", [44, 56]);
      await walk("about 50%", { pairs: 1, judged: 50 });
      // At the smallest zoom the ports of one card are a fraction of a pixel apart: no browser can
      // tell which of two ports 0.2 px apart a point is nearer to, so points whose two nearest
      // ports are within 1.5 px of each other count for either. Never the pane, never a card.
      await press("Code Split");
      await page.getByRole("region", { name: "Generated code" }).waitFor();
      await page.locator(".blueprint-canvas").click({ position: { x: 8, y: 8 } });
      await zoomInto(page, "-", [1, 1]);
      await walk("the smallest zoom", { tie: 1.5, pairs: 10 });
      process.stderr.write("near ports: " + JSON.stringify(seen) + "\n");
    },
    { size: [1200, 800] },
  );
});

test("zoom and pan: keys, wheel and buttons move the viewport and the zoom percent, never the revision", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const viewport = () =>
      page.locator(".react-flow__viewport").evaluate((el) => {
        const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([\d.e-]+)\)/.exec(
          el.style.transform,
        );
        return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
      });
    const percent = async () =>
      Number.parseInt(await page.getByRole("status", { name: "Zoom" }).innerText(), 10);
    const settledAt = async (check, what) => {
      let last;
      await waitFor(async () => ((last = await viewport()), check(last)), what);
      return last;
    };
    const follows = async (what) => {
      const v = await viewport();
      await waitFor(
        async () => (await percent()) === Math.round(v.zoom * 100),
        what +
          ": the toolbar shows " +
          Math.round(v.zoom * 100) +
          "% (it shows " +
          (await percent()) +
          "%)",
      );
      return v;
    };
    const start = await stored(page, project);
    await writesNothing(page, project, async () => {
      // A click on the empty pane gives the canvas the keyboard.
      const spot = await freeSpot(page, 40, 40);
      await page.mouse.click(spot.x + 8, spot.y + 8);
      const home = await follows("at the start");

      await page.keyboard.press("+");
      const bigger = await settledAt((v) => v.zoom > home.zoom * 1.1, "+ to zoom in");
      assert.ok(
        Math.abs(bigger.zoom / home.zoom - 1.2) < 0.02,
        "+ zooms by 1.2: " + bigger.zoom / home.zoom,
      );
      await follows("after +");
      await page.keyboard.press("-");
      await page.keyboard.press("-");
      const smaller = await settledAt((v) => v.zoom < home.zoom * 0.9, "- to zoom out");
      assert.ok(
        Math.abs(smaller.zoom / bigger.zoom - 1 / 1.44) < 0.02,
        "- zooms by 1/1.2 each: " + smaller.zoom / bigger.zoom,
      );
      await follows("after -");
      await page.keyboard.press("0");
      const fitted = await settledAt(
        (v) => Math.abs(v.zoom - home.zoom) < 0.005 && Math.abs(v.x - home.x) < 1,
        "0 to fit",
      );
      assert.ok(Math.abs(fitted.y - home.y) < 1);
      await follows("after 0");

      // Arrow keys pan by 40 pixels, 120 with Shift. The zoom does not change.
      for (const [key, dx, dy] of [
        ["ArrowRight", -40, 0],
        ["ArrowLeft", 40, 0],
        ["ArrowDown", 0, -40],
        ["ArrowUp", 0, 40],
        ["Shift+ArrowRight", -120, 0],
        ["Shift+ArrowLeft", 120, 0],
      ]) {
        const before = await viewport();
        await page.keyboard.press(key);
        const after = await settledAt(
          (v) => Math.abs(v.x - before.x - dx) < 1 && Math.abs(v.y - before.y - dy) < 1,
          key + " to pan by " + dx + ", " + dy,
        );
        assert.equal(after.zoom, before.zoom, key + " does not zoom");
      }

      // The wheel zooms under the pointer. A drag on the pane pans.
      const wheelAt = await freeSpot(page, 40, 40);
      await page.mouse.move(wheelAt.x + 8, wheelAt.y + 8);
      const beforeWheel = await viewport();
      await page.mouse.wheel(0, -300);
      const zoomedIn = await settledAt(
        (v) => v.zoom > beforeWheel.zoom * 1.05,
        "the wheel to zoom in",
      );
      await follows("after wheel up");
      await page.mouse.wheel(0, 600);
      await settledAt((v) => v.zoom < zoomedIn.zoom * 0.95, "the wheel to zoom out");
      await follows("after wheel down");
      await page.keyboard.press("0");
      await settledAt((v) => Math.abs(v.zoom - home.zoom) < 0.005, "0 to fit again");
      const panFrom = await freeSpot(page, 40, 40);
      const beforePan = await viewport();
      await drag(
        page,
        { x: panFrom.x + 8, y: panFrom.y + 8 },
        { x: panFrom.x + 68, y: panFrom.y + 38 },
      );
      const panned = await settledAt(
        (v) => Math.abs(v.x - beforePan.x - 60) < 2 && Math.abs(v.y - beforePan.y - 30) < 2,
        "a drag on the pane to pan by 60, 30",
      );
      assert.equal(panned.zoom, beforePan.zoom);

      // The toolbar does the same as the keys.
      const toolbar = page.getByRole("toolbar", { name: "Blueprint" });
      const before = await viewport();
      await toolbar.getByRole("button", { name: "Zoom In" }).click();
      await settledAt((v) => v.zoom > before.zoom * 1.1, "the Zoom In button");
      await toolbar.getByRole("button", { name: "Zoom Out" }).click();
      await settledAt((v) => Math.abs(v.zoom - before.zoom) < 0.01, "the Zoom Out button");
      await toolbar.getByRole("button", { name: "Fit" }).click();
      await settledAt(
        (v) => Math.abs(v.zoom - home.zoom) < 0.005 && Math.abs(v.x - home.x) < 1,
        "the Fit button",
      );
      await follows("after the buttons");
    });
    const end = await stored(page, project);
    assert.equal(end.blueprint.revision, start.blueprint.revision);
    assert.equal(end.fingerprint, start.fingerprint);
    assert.deepEqual(positions(end), positions(start), "no card moved");
  });
});

/** Wait for the renderer to show the text and selection that the next IME event depends on. */
async function imeField(field, value, start = value.length, end = start) {
  await waitFor(
    () =>
      field.evaluate(
        (el, expected) =>
          document.activeElement === el &&
          el.value === expected.value &&
          el.selectionStart === expected.start &&
          el.selectionEnd === expected.end,
        { value, start, end },
      ),
    `the focused field to contain ${JSON.stringify(value)} with selection ${start}-${end}`,
  );
}

/** One Korean syllable typed the way an input method does: each step replaces the composition. */
async function compose(cdp, field, prefix, steps) {
  for (const text of steps) {
    await cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    // A CDP reply acknowledges the command. Observe the controlled input before sending the next
    // replacement, which depends on the preceding composition and its selection.
    await imeField(field, prefix + text);
  }
}
async function commit(cdp, field, prefix, text) {
  // The value is the same just before and after committing a syllable. Wait for compositionend
  // as well, so the next syllable cannot start while the previous one is still composing.
  const completion = await field.evaluateHandle((el) => {
    const state = { ended: false };
    el.addEventListener("compositionend", () => (state.ended = true), { once: true });
    return state;
  });
  try {
    await cdp.send("Input.insertText", { text });
    await waitFor(() => completion.evaluate((state) => state.ended), `compositionend for ${text}`);
    await imeField(field, prefix + text);
  } finally {
    await completion.dispose();
  }
}
const syllables = {
  한: ["ㅎ", "하", "한"],
  글: ["ㄱ", "그", "글"],
  새: ["ㅅ", "새"],
  이: ["ㅇ", "이"],
  름: ["ㄹ", "르", "름"],
};
/** Type a word: every syllable is composed and then committed. */
async function typeKorean(cdp, field, prefix, word) {
  await imeField(field, prefix);
  for (const syllable of word) {
    await compose(cdp, field, prefix, syllables[syllable]);
    await commit(cdp, field, prefix, syllable);
    prefix += syllable;
  }
}
const singleKeys = async (page, project, before) => {
  assert.equal(
    await page.locator(".shell").getAttribute("data-density"),
    before.density,
    "D did not toggle density",
  );
  assert.equal(
    await page.getByRole("region", { name: "Generated code" }).count(),
    0,
    "S did not split",
  );
  assert.equal(
    (await stored(page, project)).blueprint.revision,
    before.revision,
    "nothing was written",
  );
};

test("input methods: Korean through the node title, Instruct and Search; Enter during composition does nothing", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const cdp = await page.context().newCDPSession(page);
    const density = await page.locator(".shell").getAttribute("data-density");
    const revisionNow = async () => (await stored(page, project)).blueprint.revision;
    const base = { density, revision: await revisionNow() };

    // The node title in the Inspector.
    await card(page, "PairResolver", "resolver").locator(".bc-heading strong").click();
    const title = page.getByRole("textbox", { name: "Title" });
    await title.waitFor();
    await title.focus();
    await page.keyboard.press("Control+A");
    // Single keys are text in a text field, never shortcuts.
    await page.keyboard.type("scd0+-ci");
    assert.equal(await title.inputValue(), "scd0+-ci");
    await singleKeys(page, project, base);
    await page.keyboard.press("Control+A");
    await imeField(title, "scd0+-ci", 0, "scd0+-ci".length);
    await compose(cdp, title, "", syllables["한"]);
    assert.equal(await title.inputValue(), "한", "the composition is in the field");
    await page.keyboard.press("Enter");
    await page.keyboard.press("s");
    await delay(300);
    await singleKeys(page, project, base);
    assert.ok(
      (await title.inputValue()).startsWith("한"),
      "Enter during composition left the text in the field",
    );
    // The letter went into the text. Start the word again and finish it.
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Delete");
    await typeKorean(cdp, title, "", "한글");
    assert.equal(await title.inputValue(), "한글");
    await singleKeys(page, project, base);
    const renamed = await writes(page, project, 1, () => page.keyboard.press("Enter"));
    assert.equal(nodeOf(renamed, "한글").id, "pair", "the host stores the committed Korean title");
    assert.equal((await historyOf(page, project, 1))[0].via, "direct");
    await card(page, "한글", "resolver")
      .locator(".bc-heading strong")
      .filter({ hasText: "한글" })
      .waitFor();
    assert.equal(
      await card(page, "한글", "resolver").locator(".bc-heading strong").innerText(),
      "한글",
      "the canvas shows it",
    );
    await page.keyboard.press("Escape");
    base.revision = await revisionNow();

    // Instruct: Enter during composition does not apply, Enter after the commit does.
    await page.keyboard.press("Control+I");
    const instruct = page.getByRole("dialog", { name: "Instruct" });
    const field = instruct.getByRole("textbox", { name: "Instruction" });
    await imeField(field, "");
    await page.keyboard.type("rename pair to ");
    await typeKorean(cdp, field, "rename pair to ", "새이");
    await compose(cdp, field, "rename pair to 새이", syllables["름"]);
    await page.keyboard.press("Enter");
    await delay(300);
    assert.ok(await instruct.isVisible(), "Enter during composition keeps the dialog open");
    assert.equal(await revisionNow(), base.revision, "Enter during composition applies nothing");
    await commit(cdp, field, "rename pair to 새이", "름");
    assert.equal(await field.inputValue(), "rename pair to 새이름");
    await instruct.getByText("Will do").waitFor();
    const instructed = await writes(page, project, 1, async () => {
      await page.keyboard.press("Enter");
      await instruct.waitFor({ state: "detached" });
    });
    assert.equal(
      nodeOf(instructed, "새이름").id,
      "pair",
      "the host stores the instructed Korean title",
    );
    assert.equal((await historyOf(page, project, 1))[0].via, "instruction");
    await card(page, "새이름", "resolver").waitFor();
    base.revision = await revisionNow();

    // Search: the committed text finds the node. Enter during composition reveals nothing.
    await card(page, "CardReader A", "source").locator(".bc-heading strong").click();
    const selectedCard = () =>
      page.locator(".react-flow__node.selected").first().getAttribute("aria-label");
    await page.keyboard.press("Control+Shift+F");
    const search = page.getByRole("searchbox", { name: "Search the project" });
    await imeField(search, "");
    await page.keyboard.type("scd0 ");
    await singleKeys(page, project, base);
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Delete");
    await typeKorean(cdp, search, "", "새");
    await compose(cdp, search, "새", syllables["이"]);
    await page.getByRole("region", { name: "Nodes" }).waitFor();
    // The composition has not been committed: Enter reveals nothing and the selection stays.
    await page.keyboard.press("Enter");
    await delay(300);
    assert.equal(
      await selectedCard(),
      "CardReader A, source",
      "Enter during composition reveals nothing",
    );
    await commit(cdp, search, "새", "이");
    assert.equal(await search.inputValue(), "새이");
    await page.keyboard.press("Enter");
    await waitFor(
      async () => (await selectedCard()) === "새이름, resolver",
      "Enter after the commit to reveal the node",
    );
    await singleKeys(page, project, base);
    // The command field: Enter during composition does not run the entry it would pick.

    await page.keyboard.press("Escape");

    await card(page, "CardReader A", "source").locator(".bc-heading strong").click();

    await page.keyboard.press("Control+K");

    const palette = page.getByRole("dialog", { name: "Command Field" });
    const commandField = palette.getByRole("combobox", { name: "Find a command, node or project" });
    await imeField(commandField, "");
    await compose(cdp, commandField, "", syllables["새"]);

    await palette.getByRole("option", { name: /새이름/ }).waitFor();

    await page.keyboard.press("Enter");

    await delay(300);

    assert.ok(await palette.isVisible(), "Enter during composition keeps the command field open");

    assert.equal(
      await selectedCard(),
      "CardReader A, source",
      "Enter during composition reveals nothing",
    );

    await commit(cdp, commandField, "", "새");

    await page.keyboard.press("Enter");

    await palette.waitFor({ state: "detached" });

    await waitFor(
      async () => (await selectedCard()) === "새이름, resolver",
      "Enter after the commit to reveal the node",
    );

    await cdp.detach();
  });
});

/** The window at one size: regions inside and apart, rows in one line, no cut text, the failing check readable. */
async function windowHolds(run, label, shotName) {
  const { page } = run;
  await delay(300);
  const boxes = await assertRegions(page, label);
  assert.ok(boxes["title bar"].height <= 40, label + ": the title bar wrapped");
  const bar = await assertRow(page, label, "header.titlebar");
  assert.ok(bar >= 6, label + ": the title bar lost items");
  await assertRow(page, label, ".toolbar");
  await assertRow(page, label, "footer.statusbar");
  assert.ok(
    boxes.toolbar.height <= 36,
    label + ": the toolbar wrapped (" + boxes.toolbar.height + " high)",
  );
  assert.deepEqual(
    await cutText(page),
    [],
    label + ": text is cut without an ellipsis and a tooltip",
  );

  // The failing check is first in the list, it can be chosen, and what it says can be read.
  const bottom = page.locator("section[aria-label='Bottom panel']");
  const first = bottom.getByRole("list", { name: "Checks" }).getByRole("button").first();
  assert.match(await first.innerText(), /Failed/);
  await first.focus();
  await page.keyboard.press("Enter");
  const detail = bottom.locator(".test-detail");
  const panel = await bottom.boundingBox();
  for (const [what, locator] of [
    ["the word Failed", detail.getByText("Failed", { exact: true })],
    ["the check title", detail.getByRole("heading", { name: "Same name across cards" })],
    ["Expected", detail.getByTestId("expected")],
    ["Observed", detail.getByTestId("observed")],
  ]) {
    // The title may end in an ellipsis (cutText checks it has a tooltip). The rest must be whole.
    const whole = what !== "the check title";
    const box = await locator.boundingBox();
    assert.ok(box, label + ": " + what + " is not shown");
    assert.ok(
      box.x >= panel.x - 1 &&
        box.y >= panel.y - 1 &&
        box.x + box.width <= panel.x + panel.width + 1 &&
        box.y + box.height <= panel.y + panel.height + 1,
      label + ": " + what + " is outside the Tests panel " + JSON.stringify([box, panel]),
    );
    if (whole)
      assert.ok(
        await locator.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        label + ": " + what + " is cut",
      );
    else
      assert.equal(
        await locator.getAttribute("title"),
        "Same name across cards",
        label + ": the cut title has its tooltip",
      );
  }
  assert.equal(await detail.getByTestId("expected").innerText(), "2");
  assert.equal(await detail.getByTestId("observed").innerText(), "1");
  const path = await shot(page, shotName);
  return { path, boxes };
}

for (const [scale, sizes] of [
  [
    1,
    [
      [880, 560],
      [1280, 800],
      [1920, 1080],
    ],
  ],
  [
    1.5,
    [
      [1280, 800],
      [880, 560],
    ],
  ],
  [
    2,
    [
      [1280, 800],
      [880, 560],
    ],
  ],
]) {
  test("sizes at scale " + scale + ": " + sizes.map((s) => s.join("x")).join(", "), async () => {
    await session(
      async (run) => {
        await createFrameLab(run.page);
        assert.equal(
          await run.page.evaluate(() => devicePixelRatio),
          scale,
          "the app runs at scale " + scale,
        );
        for (const [width, height] of sizes) {
          await resize(run, width, height);
          const { path } = await windowHolds(
            run,
            width + "x" + height + " at " + scale,
            "operate-" + width + "x" + height + "-scale" + scale + ".png",
          );
          console.log("screenshot:", path);
        }
      },
      { args: ["--force-device-scale-factor=" + scale] },
    );
  });
}

test("quit and start again on the same data folder: the project, its history and the layout are as they were left", async () => {
  const box = makeBox();
  try {
    const first = await launchApp(box);
    const { page } = first;
    const project = await createFrameLab(page);
    await resize(first, 1100, 700);
    // The canvas keeps its view when the window shrinks, so a card can end up outside it (with the
    // fonts of Windows the last one does). Fit, as a person would.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("0");
    await delay(400);

    // A short session: a rename in words, a move, a fold, a new node, and a changed layout.
    await page.keyboard.press("Control+I");
    const instruct = page.getByRole("dialog", { name: "Instruct" });
    await instruct.waitFor();
    await page.keyboard.type("rename pair to Pair Resolver 2");
    await instruct.getByText("Will do").waitFor();
    await writes(page, project, 1, async () => {
      await page.keyboard.press("Enter");
      await instruct.waitFor({ state: "detached" });
    });
    const head = card(page, "CardReader B", "source").locator(".bc-heading strong");
    const at = await centreOf(head);
    await writes(page, project, 1, () =>
      drag(page, at, { x: at.x + 20, y: at.y + 50 }, { modifiers: ["Alt"] }),
    );
    await writes(page, project, 1, () =>
      page.getByRole("button", { name: "Fold GalleryPreview" }).click(),
    );
    await writes(page, project, 1, async () => {
      await page
        .getByRole("toolbar", { name: "Blueprint" })
        .getByRole("button", { name: "Add" })
        .click();
      const dialog = page.getByRole("dialog", { name: "Add Node" });
      await dialog.getByRole("combobox", { name: "Kind" }).selectOption({ label: "Feature" });
      await page.keyboard.type("Kept Feature");
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "detached" });
    });
    await page.evaluate(() => document.activeElement?.blur());
    await runFromMenu(page, "View", "Toggle Theme");
    await runFromMenu(page, "View", "Toggle Density");
    await page.keyboard.press("Control+J");
    // After a menu the focus rests on its title in the menu bar, where single keys are left alone.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("s");
    await page.getByRole("region", { name: "Generated code" }).waitFor();

    const snapshot = async (p) => ({
      projects: await projectsOf(p),
      exported: (await result(p, "project.export", { project })).json,
      history: (await historyOf(p, project, 100)).map((c) => [
        c.id,
        c.summary,
        c.via,
        c.revision,
        c.touched.join(","),
      ]),
    });
    const before = await snapshot(page);
    assert.equal(before.history.length, 4);
    const layout = await page.evaluate(() => localStorage.getItem("lemon.layout"));
    const size = await page.evaluate(() => [innerWidth, innerHeight]);
    const titles = (await stored(page, project)).blueprint.nodes.map((n) => n.title).sort();
    first.assertClean("the first run");
    await delay(2000); // the layout reaches the disk
    await first.close();
    await noneLeft(box);

    const second = await launchApp(box);
    const again = second.page;
    assert.deepEqual(await snapshot(again), before, "the host has the same project and history");
    assert.equal(
      await again.evaluate(() => localStorage.getItem("lemon.layout")),
      layout,
      "the layout was remembered",
    );
    assert.deepEqual(
      await again.evaluate(() => [innerWidth, innerHeight]),
      size,
      "the window size was remembered",
    );
    assert.equal(await again.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await again.locator(".panel-bottom").count(), 0, "the bottom panel stays hidden");
    // Opening the project shows what was left: the titles, the folds, the code beside the canvas.
    await again
      .getByRole("list", { name: "Projects" })
      .getByRole("button", { name: "frame-lab" })
      .click();
    await again.getByRole("region", { name: "Generated code" }).waitFor();
    for (const title of titles)
      await again
        .getByRole("list", { name: "Nodes" })
        .getByRole("button", { name: title })
        .waitFor();
    assert.equal(await again.locator(".react-flow__node").count(), 6, "every node is drawn");
    // The code beside the canvas leaves little room, so the canvas starts small. Close it and fit.
    await again.evaluate(() => document.activeElement?.blur());
    await again.keyboard.press("s");
    await again.getByRole("region", { name: "Generated code" }).waitFor({ state: "detached" });
    await again.keyboard.press("0");
    await again.getByRole("button", { name: "Unfold GalleryPreview" }).waitFor();
    const left = (await stored(again, project)).blueprint.nodes;
    const b = left.find((n) => n.id === "reader-B");
    assert.ok(b.y > 260 + 30, "the move was kept: " + b.y);
    assert.equal(left.find((n) => n.id === "pair").title, "Pair Resolver 2");
    assert.equal(
      (await stored(again, project)).blueprint.revision,
      before.history.length + 1,
      "opening changed nothing",
    );
    second.assertClean("the second run");
    await second.close();
    await noneLeft(box);
  } finally {
    await dispose(box);
  }
});

test("Delete removes the selection, one undo brings every node and cable back", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const start = await stored(page, project);
    await card(page, "CollisionCheck", "check").locator(".bc-heading strong").click();
    // One node: Delete removes it and its cable, one revision.
    const one = await writes(page, project, 1, () => page.keyboard.press("Delete"));
    assert.equal(nodeOf(one, "CollisionCheck"), undefined);
    assert.equal(
      one.blueprint.edges.length,
      start.blueprint.edges.length - 1,
      "its cable went with it",
    );
    assert.equal(await page.getByRole("heading", { name: "Select a node" }).count(), 0);
    const back = await writes(page, project, 1, () => page.keyboard.press("Control+Z"));
    assert.deepEqual(
      back.blueprint.nodes.map((n) => n.id).sort(),
      start.blueprint.nodes.map((n) => n.id).sort(),
    );
    assert.equal(back.fingerprint, start.fingerprint, "the undo restores the meaning exactly");
    // Two nodes: two removals are two revisions, and one Ctrl+Z reverts both.
    await card(page, "GalleryPreview", "gallery").locator(".bc-heading strong").click();
    await card(page, "CollisionCheck", "check")
      .locator(".bc-heading strong")
      .click({ modifiers: ["Shift"] });
    await page.getByRole("heading", { name: "2 nodes selected" }).waitFor();
    const gone = await writes(page, project, 2, () => page.keyboard.press("Delete"));
    assert.deepEqual(gone.blueprint.nodes.map((n) => n.id).sort(), [
      "pair",
      "reader-A",
      "reader-B",
    ]);
    assert.equal(gone.blueprint.edges.length, 2);
    const restored = await writes(page, project, 2, () => page.keyboard.press("Control+Z"));
    assert.equal(restored.blueprint.nodes.length, 5);
    assert.equal(restored.blueprint.edges.length, 4);
    assert.equal(
      restored.fingerprint,
      start.fingerprint,
      "one undo brings back both nodes and their cables",
    );
    assert.equal(await page.locator(".react-flow__edge").count(), 4);
  });
});

test("Decisions: Confirm makes an assumption your decision as it stands, and only that one", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const before = (await stored(page, project)).blueprint;
    await page.getByRole("tab", { name: /^Decisions/ }).click();
    const row = (id) => page.getByRole("listitem", { name: new RegExp("^" + id + " ") });
    await row("A09").getByRole("button", { name: "Confirm A09" }).click();
    const ask = row("A09").getByRole("group", { name: "Confirm A09" });
    assert.equal(
      (await ask.locator(".review-question").innerText()).replace(/\s+/g, " ").trim(),
      "Confirm ARW, JPG as your decision?",
    );
    // Asking stores nothing.
    assert.equal((await stored(page, project)).blueprint.revision, before.revision);
    await ask.getByRole("button", { name: "Confirm", exact: true }).click();
    await row("D09").waitFor();
    assert.deepEqual(await page.getByRole("alert").allInnerTexts(), [], "no refusal is shown");

    const after = (await stored(page, project)).blueprint;
    assert.equal(after.revision, before.revision + 1);
    assert.deepEqual(after.records.slice(0, before.records.length), before.records);
    assert.deepEqual(after.records.slice(before.records.length), [
      {
        ...before.records.find((r) => r.id === "A09"),
        id: "D09",
        kind: "decision",
        origin: "confirmed",
        reason: after.records.at(-1).reason,
        supersedes: "A09",
      },
    ]);
    // The row says whose value it is now, and the other assumptions still ask.
    assert.match(await row("D09").innerText(), /Decision/);
    assert.match(await row("D09").innerText(), /ARW, JPG/);
    assert.match(await row("D09").innerText(), /Replaces\s+A09/);
    assert.equal(
      await row("D09")
        .getByRole("button", { name: /^Confirm/ })
        .count(),
      0,
    );
    for (const id of ["A04", "A07"])
      assert.equal(
        await row(id)
          .getByRole("button", { name: "Confirm " + id })
          .count(),
        1,
        id,
      );
  });
});

test("a refused removal says why", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    await card(page, "CardReader A", "source").locator(".bc-heading strong").click();
    await writesNothing(page, project, () => page.keyboard.press("Delete"));
    const said = await waitFor(
      async () => (await notices(page)).join(" | "),
      "a notice about the refused removal",
    );
    assert.match(
      said,
      /case|T01|T04|RAW \+ JPEG|Preferred preview/i,
      "the notice does not say which case blocks the removal: " + said,
    );
  });
});

test("cables by keyboard: Connect in the Inspector, then a focused cable is selected with Enter and removed with Delete", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    await page.keyboard.press("Control+K");
    await page.keyboard.type("add source");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Third Source");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Add Node" }).waitFor({ state: "detached" });
    await settled(page);
    const ports = page
      .getByRole("tabpanel", { name: "Inspector" })
      .getByRole("listitem", { name: "Port items" });
    await ports.waitFor();
    await ports
      .getByRole("combobox", { name: "Connect items to" })
      .selectOption({ label: "PairResolver · in2" });
    const connected = await writes(page, project, 1, async () => {
      await ports.getByRole("button", { name: "Connect items" }).focus();
      await page.keyboard.press("Enter");
    });
    assert.deepEqual(
      connected.blueprint.edges.filter((e) => e.inlet === "in2").map((e) => [e.to, e.out]),
      [["pair", "items"]],
    );
    const cable = page.getByRole("group", { name: "Third Source items to PairResolver in2" });
    await cable.waitFor();
    await cable.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Disconnect", exact: true }).waitFor();
    const cut = await writes(page, project, 1, () => page.keyboard.press("Delete"));
    assert.equal(
      cut.blueprint.edges.some((e) => e.inlet === "in2"),
      false,
    );
  });
});

test("every Tab stop has a role and an accessible name", async () => {
  await session(async ({ page }) => {
    await createFrameLab(page);
    await page.evaluate(() => document.activeElement?.blur());
    const missing = [];
    for (let i = 0; i < 70; i += 1) {
      await page.keyboard.press("Tab");
      const at = await page.evaluate(() => {
        const el = document.activeElement;
        const implicit = {
          BUTTON: "button",
          A: "link",
          SELECT: "combobox",
          TEXTAREA: "textbox",
          INPUT: "textbox",
        }[el.tagName];
        const role = el.getAttribute("role") ?? implicit ?? "";
        const name =
          el.getAttribute("aria-label") ||
          el.getAttribute("aria-labelledby") ||
          el.labels?.[0]?.textContent ||
          (implicit ? el.textContent.trim() : "") ||
          el.getAttribute("title") ||
          "";
        return {
          tag: el.tagName.toLowerCase(),
          cls: String(el.className).slice(0, 30),
          role,
          name: name.trim(),
          box: el.getBoundingClientRect().width,
        };
      });
      if (!at.role || !at.name)
        missing.push(
          at.tag +
            "." +
            at.cls +
            " role=" +
            JSON.stringify(at.role) +
            " name=" +
            JSON.stringify(at.name),
        );
    }
    assert.deepEqual(missing, []);
  });
});

test("Enter during composition in the Add Node title does not add the node", async () => {
  await session(async ({ page }) => {
    const project = await createFrameLab(page);
    const cdp = await page.context().newCDPSession(page);
    const before = await stored(page, project);
    await page.keyboard.press("Control+K");
    await page.keyboard.type("add check");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Add Node" });
    const title = dialog.getByRole("textbox", { name: "Title" });
    await imeField(title, "");
    await compose(cdp, title, "", syllables["한"]);
    await page.keyboard.press("Enter");
    await delay(500);
    const after = await stored(page, project);
    assert.equal(
      after.blueprint.revision,
      before.blueprint.revision,
      "Enter during composition added a node",
    );
    assert.ok(await dialog.isVisible());
    await cdp.detach();
  });
});

/** Create a blank project through the New Project dialog by keyboard. Resolves its ID. */
async function createBlank(page, name) {
  const dialog = await newProjectByKey(page);
  await dialog.getByRole("combobox", { name: "Template" }).selectOption({ label: "Blank" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Goal" }).fill("Keep a log.");
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.locator(".blueprint-canvas .react-flow__viewport").waitFor();
  await settled(page);
  const found = (await projectsOf(page)).find((p) => p.name === name);
  assert.ok(found, name + " is on the host");
  return found.id;
}

/** Every card on the canvas: its title, its box on screen and the zoom of the viewport. */
async function cardBoxes(page) {
  return page.evaluate(() => {
    const zoom = new DOMMatrix(
      getComputedStyle(document.querySelector(".react-flow__viewport")).transform,
    ).a;
    return {
      zoom,
      cards: [...document.querySelectorAll(".react-flow__node")].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          name: el.getAttribute("aria-label") ?? "",
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        };
      }),
    };
  });
}

/** Pairs of cards whose boxes intersect, or lie closer than `gap` CSS pixels (as drawn). */
function crowded(cards, gap = 0) {
  const pairs = [];
  for (let i = 0; i < cards.length; i += 1)
    for (let j = i + 1; j < cards.length; j += 1) {
      const a = cards[i];
      const b = cards[j];
      const apartX = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
      const apartY = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
      if (Math.max(apartX, apartY) < gap) pairs.push(a.name + " / " + b.name);
    }
  return pairs;
}

test("a new card never lands on another card: menu, toolbar, command field, double click and Instruct", async () => {
  await session(async ({ page }) => {
    const project = await createBlank(page, "Hive ledger");
    const titles = [];
    const add = async (what, titleText, action) => {
      titles.push(titleText);
      const before = await stored(page, project);
      const after = await ran(page, project, what, { by: 1, meaning: "changes" }, action);
      const ids = new Set(before.blueprint.nodes.map((n) => n.id));
      const added = after.blueprint.nodes.filter((n) => !ids.has(n.id));
      assert.equal(added.length, 1, what + " adds one node");
      assert.equal(added[0].title, titleText);
      for (const old of before.blueprint.nodes) {
        const same = after.blueprint.nodes.find((n) => n.id === old.id);
        assert.deepEqual([same.x, same.y], [old.x, old.y], what + " moved " + old.title);
      }
      return added[0];
    };
    const addByDialog = async (title) => {
      const dialog = page.getByRole("dialog", { name: "Add Node" });
      await dialog.waitFor();
      await page.keyboard.type(title);
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "detached" });
    };

    // Two from the Graph menu, one from the toolbar, one from the command field.
    await add("menu: Add Source", "Frames", async () => {
      await runFromMenu(page, "Graph", "Add Source");
      await addByDialog("Frames");
    });
    await add("menu: Add Resolver", "Matcher", async () => {
      await runFromMenu(page, "Graph", "Add Resolver");
      await addByDialog("Matcher");
    });
    await add("toolbar: Add", "Hive count", async () => {
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await addByDialog("Hive count");
    });
    await add("command field: Add Feature", "Queen check", async () => {
      await page.keyboard.press("Control+K");
      await page.getByRole("dialog", { name: "Command Field" }).waitFor();
      await page.keyboard.type("Add Feature");
      await page.keyboard.press("Enter");
      await addByDialog("Queen check");
    });
    // Instruct: the fifth card.
    await add("Instruct: add feature", "Swarm alert", async () => {
      await page.keyboard.press("Control+I");
      const instruct = page.getByRole("dialog", { name: "Instruct" });
      await instruct.waitFor();
      await page.keyboard.type("add feature Swarm alert");
      await instruct.getByText("Will do").waitFor();
      await page.keyboard.press("Enter");
      await instruct.waitFor({ state: "detached" });
    });

    await runFromMenu(page, "View", "Fit");
    await waitFor(async () => (await cardBoxes(page)).cards.length === 5, "five cards on screen");
    await delay(400);
    let seen = await cardBoxes(page);
    assert.deepEqual(crowded(seen.cards), [], "no two cards intersect");
    assert.deepEqual(
      crowded(seen.cards, 16 * seen.zoom - 1),
      [],
      "cards keep a gap of 16 canvas pixels",
    );

    // A place the person chose with a double click on empty canvas is kept when it is free. Fit
    // fills the canvas, so zoom out twice to leave empty canvas around the cards.
    await runFromMenu(page, "View", "Zoom Out");
    await runFromMenu(page, "View", "Zoom Out");
    await delay(400);
    seen = await cardBoxes(page);
    const transform = () =>
      page.evaluate(() => {
        const t = new DOMMatrix(
          getComputedStyle(document.querySelector(".react-flow__viewport")).transform,
        );
        const r = document.querySelector(".blueprint-canvas").getBoundingClientRect();
        return { zoom: t.a, left: r.left + t.e, top: r.top + t.f };
      });
    const pane = await page.locator(".blueprint-canvas .react-flow__pane").boundingBox();
    const free = (spot) =>
      spot.x >= pane.x + 4 &&
      spot.y >= pane.y + 4 &&
      spot.x + 230 * seen.zoom <= pane.x + pane.width &&
      spot.y + 130 * seen.zoom <= pane.y + pane.height &&
      seen.cards.every(
        (c) =>
          spot.x > c.x + c.width + 20 * seen.zoom ||
          spot.x + 230 * seen.zoom < c.x ||
          spot.y > c.y + c.height + 20 * seen.zoom ||
          spot.y + 130 * seen.zoom < c.y,
      );
    let chosen;
    for (let y = pane.y; !chosen && y < pane.y + pane.height; y += 12)
      for (let x = pane.x; !chosen && x < pane.x + pane.width; x += 12)
        if (free({ x, y })) chosen = { x, y };
    assert.ok(chosen, "the canvas has a free place for a card ");
    const view = await transform();
    const wanted = {
      x: Math.round((chosen.x - view.left) / view.zoom),
      y: Math.round((chosen.y - view.top) / view.zoom),
    };
    const picked = await add("double click on empty canvas", "Chosen spot", async () => {
      await page.mouse.dblclick(chosen.x, chosen.y);
      await addByDialog("Chosen spot");
    });
    assert.ok(
      Math.abs(picked.x - wanted.x) <= 1 && Math.abs(picked.y - wanted.y) <= 1,
      "the chosen place is kept: wanted " +
        JSON.stringify(wanted) +
        ", got " +
        picked.x +
        "," +
        picked.y,
    );

    // A double click right beside a card (6 px from its edge) would overlap it: the card goes to the
    // nearest free place instead.
    await runFromMenu(page, "View", "Fit");
    await delay(400);
    seen = await cardBoxes(page);
    const target = seen.cards.find((c) => c.name.startsWith("Frames,"));
    const beside = { x: target.x + target.width + 6, y: target.y + target.height - 3 };
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.className ?? "",
      [beside.x, beside.y],
    );
    assert.ok(
      String(hit).includes("react-flow__pane"),
      "6 px beside Frames is empty canvas: " + hit,
    );
    const view2 = await transform();
    const asked = {
      x: Math.round((beside.x - view2.left) / view2.zoom),
      y: Math.round((beside.y - view2.top) / view2.zoom),
    };
    const near = await add("double click 6 px beside a card", "Next to Frames", async () => {
      await page.mouse.dblclick(beside.x, beside.y);
      await addByDialog("Next to Frames");
    });
    assert.notDeepEqual(
      [near.x, near.y],
      [asked.x, asked.y],
      "the place beside the card was taken",
    );

    await runFromMenu(page, "View", "Fit");
    await delay(400);
    seen = await cardBoxes(page);
    assert.equal(seen.cards.length, titles.length, "every added card is on screen");
    assert.deepEqual(crowded(seen.cards), [], "no two cards intersect at the end");
    assert.deepEqual(
      crowded(seen.cards, 16 * seen.zoom - 1),
      [],
      "cards keep a gap of 16 canvas pixels at the end",
    );

    // Every title can be clicked: the click selects the card the title belongs to.
    for (const title of titles) {
      const heading = page
        .locator(".react-flow__node")
        .filter({ has: page.locator("strong", { hasText: new RegExp("^" + title + "$") }) })
        .locator(".bc-heading strong");
      const at = await centreOf(heading);
      await page.mouse.click(at.x, at.y);
      await settled(page);
      const selected = await page
        .locator(".react-flow__node.selected")
        .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
      assert.equal(selected.length, 1, "clicking " + title + " selects one card");
      assert.ok(
        selected[0].startsWith(title + ","),
        "clicking " + title + " selected " + selected[0],
      );
    }
  });
});
