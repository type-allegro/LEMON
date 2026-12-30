// A file in the folder of a paired computer in the file view (docs/canvas-timeline.md section 15.3): it
// opens from its changes, it is read and written there, and the tree stays that of this computer.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { chosen, settled } from "../tabs/open.ts";
import * as far from "./far.ts";
import { askedHere, askedThere, button, openFile, PRESS_MS } from "./open.ts";
import { readThere, withFar, writeOver } from "./open.ts";

const { clock, fileAsk, hashOf, HERE, IMPORT, STORE, TEXTS, THERE } = far;
let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
const inTab = (options, run) => withFar(harness, { scene: "pro-changes", ...options }, run);
const field = (page) => page.locator("textarea");
const viewer = (page) => page.locator(".tl-viewer");
const head = (page) => page.locator(".tl-vsub");
const notice = (page) => page.locator(".tl-vask");
const edit = (page) => button(page, "Edit");
const save = (page) => button(page, "Save");
const ASK = fileAsk(IMPORT);
const { after: NOW } = TEXTS[IMPORT];

describe("a file there", AT_ONCE, () => {
  test("opens from its changes, read from that computer, with its name in the head", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:12");
      assert.deepEqual((await askedThere(view, "journal.file"))[0], {
        ...{ workspace: THERE, path: IMPORT },
      });
      assert.equal((await askedHere(view, "journal.file")).length, 0);
      assert.equal(await viewer(page).getAttribute("aria-label"), IMPORT);
      assert.equal(await head(page).locator(".where-name").innerText(), "nas");
      assert.match(await page.locator(".tl-vcode").innerText(), /one row for each payment/);
      // The tree is the folder of this computer: no file of it is the open one.
      assert.equal(await page.locator(".tl-tf-on").count(), 0);
      const tree = page.locator(".tl-tree-list");
      const files = await tree.innerText();
      // What only this computer can do for a file has no control.
      await head(page).click({ button: "right" });
      assert.equal(await page.getByRole("menu").count(), 0);
      await page.locator(".tl-tf", { hasText: "budget.mjs" }).click();
      await settled(view);
      assert.equal(await tree.innerText(), files);
      assert.equal(await page.locator(".tl-tf-on").count(), 1);
    }));

  test("is another one than the file here of the same path", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:26");
      assert.match(await page.locator(".tl-vcode").innerText(), /2025-12/);
      const tabs = page.locator(".tl-ptab-one", { hasText: "store.mjs" });
      assert.equal(await tabs.count(), 2);
      await page.locator(".tl-tf", { hasText: "store.mjs" }).click();
      await head(page).locator(".where").waitFor({ state: "detached" });
      assert.doesNotMatch(await page.locator(".tl-vcode").innerText(), /2025-12/);
      assert.match(await page.locator(".tl-tf-on").innerText(), /store\.mjs/);
    }));

  test("of this path is the one here when another view opens it", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:26");
      await chosen(view, { page: null, tab: "time", wide: false, file: STORE });
      await settled(view);
      assert.equal(await head(page).locator(".where").count(), 0);
    }));

  test("is not shown at an earlier moment, for which that host has no text of it", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:12");
      await chosen(view, { at: clock("14:20") });
      await settled(view);
      assert.equal(await head(page).locator(".where").count(), 0);
      await chosen(view, { at: null });
      await head(page).locator(".where").waitFor();
      assert.equal(await viewer(page).getAttribute("aria-label"), IMPORT);
    }));
});

describe("editing it", AT_ONCE, () => {
  test("writes it there, over what was read", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:12");
      await edit(page).click();
      assert.equal(await field(page).inputValue(), NOW);
      const text = NOW.replace("one row", "a row");
      await field(page).fill(text);
      await save(page).click();
      await field(page).waitFor({ state: "detached" });
      const [{ change, ...sent }, ...more] = await askedThere(view, "file.write");
      assert.equal(more.length, 0);
      assert.match(change, /^[0-9a-f-]{36}$/);
      assert.deepEqual(sent, { project: THERE, path: IMPORT, text, was: hashOf(NOW) });
      assert.equal((await askedHere(view, "file.write")).length, 0);
      assert.equal(await readThere(view, ASK), text);
      assert.match(await page.locator(".tl-vcode").innerText(), /a row for each payment/);
      assert.equal(await head(page).locator(".where-name").innerText(), "nas");
    }));

  test("is refused when the file changed since, and reads it again on request", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:12");
      await edit(page).click();
      await field(page).fill(`${NOW}// mine\n`);
      const other = `${NOW}// theirs\n`;
      await writeOver(view, ASK, other);
      await save(page).click();
      await notice(page).getByRole("alert").waitFor();
      assert.match(await notice(page).innerText(), /changed since/);
      assert.equal(await field(page).inputValue(), `${NOW}// mine\n`);
      assert.equal(await readThere(view, ASK), other);
      await page.waitForTimeout(PRESS_MS);
      await button(page, "Reload").click();
      await button(page, "Discard").first().click();
      await page.waitForFunction(
        (text) => document.querySelector("textarea")?.value === text,
        other,
      );
      assert.equal((await askedHere(view, "journal.file")).length, 0);
    }));

  test("asks before another file takes its place, and goes there then", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:26");
      await edit(page).click();
      await field(page).fill("mine\n");
      // The file here of the same path is another file.
      await page.locator(".tl-tf", { hasText: "store.mjs" }).click();
      await notice(page).getByText("Discard the changes to store.mjs?").waitFor();
      assert.equal(await field(page).inputValue(), "mine\n");
      assert.equal(await head(page).locator(".where").count(), 1);
      await button(page, "Keep editing").click();
      assert.equal(await field(page).inputValue(), "mine\n");
      await page.locator(".tl-tf", { hasText: "budget.mjs" }).click();
      await notice(page).getByRole("button", { name: "Discard" }).click();
      await field(page).waitFor({ state: "detached" });
      await settled(view);
      assert.equal(await head(page).locator(".where").count(), 0);
      assert.match(await page.locator(".tl-tf-on").innerText(), /budget\.mjs/);
      assert.equal((await askedThere(view, "file.write")).length, 0);
    }));
});

test("a long name of the computer leaves room for the buttons", () =>
  inTab({ far: { name: far.LONG_NAME } }, async (view, page) => {
    await openFile(view, "14:12");
    const name = head(page).locator(".where-name");
    assert.ok(await name.evaluate((one) => one.scrollWidth > one.clientWidth));
    const [view_, own] = await Promise.all([viewer(page).boundingBox(), edit(page).boundingBox()]);
    assert.ok(own.x + own.width <= view_.x + view_.width);
    for (const { workspace } of await askedHere(view, "changes.file"))
      assert.equal(workspace, HERE);
  }));
