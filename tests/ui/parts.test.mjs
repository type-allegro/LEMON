// The parts as a person uses them, with the keyboard (docs/desktop.md section 15.4) and the mouse.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "./harness.ts";
import { slowScreen } from "./pace.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens one part, runs the test, and expects no error of the page and no request to the outside. */
const withPart = async (part, options, run) => {
  const view = await harness.open({ part, ...options });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const focused = (page) =>
  page.evaluate(() => document.activeElement?.ariaLabel ?? document.activeElement?.textContent);
/** A menu and a dialog give the focus back a moment after they are gone. */
const focusReturns = (page, name) =>
  page.waitForFunction(
    (text) => (document.activeElement?.ariaLabel ?? document.activeElement?.textContent) === text,
    name,
  );

describe("with the keyboard", { concurrency: 4 }, () => {
  test("a menu says above its rows what they are about, and a command has the letters of one", () =>
    withPart("menus", {}, async (_view, page) => {
      await page.getByRole("button", { name: "Always" }).press("Enter");
      const menu = page.getByRole("menu");
      assert.equal(await menu.locator(".ui-menu-title").innerText(), "Always allow in expense-cli");
      const row = menu.getByRole("menuitem", { name: "npm install …" });
      const font = await row.locator("span").evaluate((one) => getComputedStyle(one).fontFamily);
      assert.match(font, /JetBrains Mono/);
    }));

  test("tabs: the arrows show the next one, Tab leaves the row", () =>
    withPart("tabs", {}, async (_view, page) => {
      await page.getByRole("tab", { name: "Map" }).focus();
      await page.keyboard.press("ArrowRight");
      assert.match(await focused(page), /Changes/);
      assert.equal(await page.getByRole("tab", { selected: true }).innerText(), "Changes\n6");
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowRight");
      assert.match(await focused(page), /Map/);
      await page.keyboard.press("Tab");
      assert.equal(await page.locator("[role=tab]:focus").count(), 0);
    }));

  test("the segmented switch is one stop, and the arrows choose", () =>
    withPart("toolRow", {}, async (_view, page) => {
      await page.keyboard.press("Tab");
      await page.keyboard.press("ArrowRight");
      assert.ok(await page.getByRole("radio", { name: "Code" }).isChecked());
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Activity");
      await page.keyboard.press("Space");
      assert.ok(await page.getByRole("button", { name: "Activity", pressed: false }).isVisible());
    }));

  test("a list is one stop at the chosen row, and the arrows go from row to row", () =>
    withPart("list", {}, async (_view, page) => {
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "store.mjs");
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(page), "csv.mjs");
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowUp");
      assert.equal(await focused(page), "add.mjs");
      await page.keyboard.press("Enter");
      const row = page.getByRole("button", { name: "add.mjs" });
      assert.equal(await row.getAttribute("aria-current"), "true");
      assert.equal(await page.locator("[data-row][tabindex='0']").count(), 1);
    }));

  test("a menu opens, goes round, chooses with a letter, and gives the focus back", () =>
    withPart("menus", {}, async (_view, page) => {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      const highlighted = page.locator("[role=menu] [data-highlighted]");
      await highlighted.filter({ hasText: "Open in editor" }).waitFor();
      await page.keyboard.press("ArrowUp");
      await highlighted.filter({ hasText: "More" }).waitFor();
      await page.keyboard.press("ArrowRight");
      await page.locator("[role=menu]").nth(1).waitFor();
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("r");
      await highlighted.filter({ hasText: "Remove" }).waitFor();
      await page.keyboard.press("Escape");
      await focusReturns(page, "Menu");
      assert.equal(await page.getByRole("menu").count(), 0);
    }));

  test("the menu of a thing opens at the focus and at the pointer", () =>
    withPart("menus", {}, async (_view, page) => {
      const row = page.getByRole("button", { name: "store.mjs" });
      await row.focus();
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menu", { name: "File" }).waitFor();
      await page.keyboard.press("Escape");
      await focusReturns(page, "store.mjs");
      await row.click({ button: "right" });
      assert.equal(await page.getByRole("menuitemcheckbox", { checked: true }).count(), 1);
      await page.getByRole("menuitem").first().click();
      await focusReturns(page, "store.mjs");
    }));

  test("a dialog keeps the focus and gives it back", () =>
    withPart("*", {}, async (_view, page) => {
      const opener = page.getByRole("button", { name: "New task…" });
      await opener.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "New task" });
      await dialog.waitFor();
      for (let i = 0; i < 7; i++) {
        await page.keyboard.press("Tab");
        assert.ok(await dialog.evaluate((box) => box.contains(document.activeElement)));
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await focusReturns(page, "New task…");
    }));

  test("a divider moves with the arrows, as far as it may", () =>
    withPart("divider", {}, async (_view, page) => {
      const edge = page.getByRole("separator");
      const size = async () => Number(await edge.getAttribute("aria-valuenow"));
      await edge.focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await size(), 216);
      await page.keyboard.press("Shift+ArrowLeft");
      assert.equal(await size(), 152);
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowRight");
      assert.equal(await size(), 400);
      await edge.dblclick();
      assert.equal(await size(), 200);
    }));

  test("Enter sends an answer, Shift Enter does not, and not while a word is being written", () =>
    withPart("growField", { address: "lite:pick" }, async (_view, page) => {
      const field = page.getByRole("textbox");
      const wasTaken = (init) =>
        field.evaluate((element, given) => {
          const event = new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
            ...given,
          });
          return !element.dispatchEvent(event);
        }, init);
      await field.fill("4월 3일");
      assert.equal(await wasTaken({}), true);
      assert.equal(await wasTaken({ shiftKey: true }), false);
      assert.equal(await wasTaken({ isComposing: true }), false);
      const { height } = await field.boundingBox();
      await field.fill("one\ntwo\nthree");
      assert.ok((await field.boundingBox()).height >= height + 36);
      await field.fill("");
      await page.getByRole("button", { name: "Send" }).click();
      assert.ok(await field.evaluate((element) => element === document.activeElement));
    }));

  test("the words at the pointer come with the focus, and Escape takes them away", () =>
    withPart("list", {}, async (_view, page) => {
      const long = page.getByRole("button", { name: /a-project-with/ });
      await long.click();
      const tooltip = page.locator(".ui-tooltip");
      assert.equal(await tooltip.count(), 0, "a press says nothing");
      await page.keyboard.press("ArrowUp");
      assert.equal(await tooltip.count(), 0, "a text that fits says nothing");
      await page.keyboard.press("ArrowDown");
      assert.match(await tooltip.innerText(), /someone-has-it$/);
      await page.keyboard.press("Escape");
      assert.equal(await tooltip.count(), 0);
      await page.mouse.move(700, 600);
      await long.hover();
      await tooltip.waitFor();
    }));
});

describe("with the mouse and in time", { concurrency: 4 }, () => {
  test("a divider follows the pointer", () =>
    withPart("divider", {}, async (_view, page) => {
      const edge = page.getByRole("separator");
      const { x, y } = await edge.boundingBox();
      await page.mouse.move(x + 3, y + 100);
      await page.mouse.down();
      await page.mouse.move(x + 53, y + 160, { steps: 5 });
      await page.mouse.up();
      await page.mouse.move(x + 153, y + 160);
      assert.equal(await edge.getAttribute("aria-valuenow"), "250");
    }));

  test("a long list draws only what is on screen, and reaches its last row", () =>
    withPart("virtualList", {}, async (_view, page) => {
      const list = page.getByRole("listbox");
      assert.ok((await page.getByRole("option").count()) < 40);
      await list.focus();
      await page.keyboard.press("End");
      const active = page.locator(`[id="${await list.getAttribute("aria-activedescendant")}"]`);
      assert.match(await active.innerText(), /#4999/);
      assert.equal(await active.getAttribute("aria-setsize"), "5000");
      const [box, row] = [await list.boundingBox(), await active.boundingBox()];
      assert.ok(row.y + row.height <= box.y + box.height + 1);
      await page.keyboard.press("PageUp");
      assert.match(await active.innerText(), /#4999/);
      const now = page.locator(`[id="${await list.getAttribute("aria-activedescendant")}"]`);
      assert.match(await now.innerText(), /#4991|#4990/);
    }));

  test("the row the keys are at has the ring, and the list only while none is on screen", () =>
    withPart("virtualList", {}, async (_view, page) => {
      const list = page.getByRole("listbox");
      const ringOf = (what) => what.evaluate((one) => getComputedStyle(one).outlineStyle);
      await list.focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      const row = page.locator("[data-active]");
      assert.equal(await ringOf(row), "solid");
      assert.equal(await ringOf(list), "none");
      await list.evaluate((one) => one.scrollTo(0, 60_000));
      await page.waitForFunction(() => !document.querySelector("[role=listbox][data-at]"));
      assert.equal(await ringOf(list), "solid");
    }));

  test("a list can be a tree: each row says how deep it is, whether it is open and its place", () =>
    withPart("virtualTree", {}, async (_view, page) => {
      const tree = page.getByRole("tree", { name: "Files" });
      const row = (name) => tree.getByRole("treeitem", { name, exact: true });
      const said = (name) =>
        row(name).evaluate((one) =>
          ["aria-level", "aria-expanded", "aria-posinset", "aria-setsize", "aria-selected"].map(
            (attribute) => one.getAttribute(attribute),
          ),
        );
      assert.deepEqual(await said("src"), ["1", "true", "1", "2", "false"]);
      assert.deepEqual(await said("file 1"), ["2", null, "1", "400", "true"]);
      await tree.focus();
      await page.keyboard.press("End");
      assert.deepEqual(await said("test"), ["1", "false", "2", "2", "false"]);
    }));

  test("in a tree the keys move without choosing, and the tree has keys of its own", () =>
    withPart("virtualTree", {}, async (_view, page) => {
      const tree = page.getByRole("tree");
      const at = async () =>
        page.locator(`[id="${await tree.getAttribute("aria-activedescendant")}"]`).innerText();
      const chosen = () => tree.getByRole("treeitem", { selected: true }).innerText();
      await tree.focus();
      await page.keyboard.press("ArrowDown");
      assert.deepEqual([await at(), await chosen()], ["file 2", "file 1"]);
      const ring = (name) =>
        tree
          .getByRole("treeitem", { name, exact: true })
          .evaluate((one) => getComputedStyle(one).outlineStyle);
      assert.deepEqual([await ring("file 1"), await ring("file 2")], ["none", "solid"]);
      await page.keyboard.press("Enter");
      assert.equal(await page.locator("output").innerText(), "open file 2");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await at(), "src");
    }));

  test("a tree hears one click and two, and shows a row that is marked from outside", () =>
    withPart("virtualTree", {}, async (_view, page) => {
      const tree = page.getByRole("tree");
      const row = (name) => tree.getByRole("treeitem", { name, exact: true });
      await row("file 3").click();
      assert.equal(await page.locator("output").innerText(), "press 1");
      assert.equal(await row("file 3").getAttribute("aria-selected"), "true");
      await row("file 4").dblclick();
      assert.equal(await page.locator("output").innerText(), "press 2");
      assert.equal(await row("file 300").count(), 0);
      await page.getByRole("button", { name: "Mark a file" }).click();
      const [box, marked] = [await tree.boundingBox(), await row("file 300").boundingBox()];
      assert.ok(marked.y >= box.y && marked.y + marked.height <= box.y + box.height + 1);
    }));

  test("a panel slides out, cannot be reached meanwhile, and is gone", (t) =>
    withPart("slidePanel", { motion: true }, async (_view, page) => {
      const panel = page.locator(".ui-slide");
      const inside = page.getByRole("button", { name: "Deny" });
      const right = async () => (await panel.boundingBox()).x;
      const before = await right();
      assert.equal(
        await panel.evaluate((box) => box.getAnimations().length),
        0,
        "a panel that is open from the start stands there",
      );
      await inside.click();
      assert.equal(await panel.getAttribute("inert"), "");
      assert.match(await panel.innerText(), /date-fns/, "its text stays while it moves");
      await panel.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Slide" }).click();
      await panel.waitFor();
      // The movement is looked at while it runs: a slow screen shows the panel when it is over.
      if (slowScreen) return t.skip(slowScreen);
      const moves = await panel.evaluate(async (box) => {
        const all = box.getAnimations();
        await Promise.all(all.map((one) => one.finished));
        return all.length;
      });
      assert.equal(moves, 1);
      assert.equal(await right(), before);
    }));

  test("nothing moves when the system asks for less movement", () =>
    withPart("*", {}, async (_view, page) => {
      await page.getByRole("button", { name: "Deny" }).last().click();
      await page.locator(".ui-slide").waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    }));

  test("a command is copied by the window's own program", () =>
    withPart("commandPro", {}, async (view, page) => {
      await page.getByRole("button", { name: "Copy" }).click();
      await page.getByRole("button", { name: "Copied" }).waitFor();
      assert.deepEqual(await view.acts("copy"), [{ do: "copy", text: "npm install date-fns@4" }]);
      assert.equal(await page.locator("[aria-live=polite]").innerText(), "Copied");
    }));

  test("one sentence is said at a time, each once", () =>
    withPart("none", {}, async (_view, page) => {
      const said = page.locator("[aria-live=polite]");
      await page.evaluate(() => ["one", "one", "two"].forEach((sentence) => announce(sentence)));
      await said.filter({ hasText: /^one$/ }).waitFor({ state: "attached" });
      await said.filter({ hasText: /^two$/ }).waitFor({ state: "attached" });
      await said.filter({ hasText: /^$/ }).waitFor({ state: "attached" });
      await page.evaluate(() => {
        announce("first");
        for (const size of ["90%", "80%", "70%"]) announce(size, "size");
      });
      await said.filter({ hasText: /^first$/ }).waitFor({ state: "attached" });
      await said.filter({ hasText: /%/ }).waitFor({ state: "attached" });
      assert.equal(await said.textContent(), "70%", "of three sizes the last one is said");
    }));
});
