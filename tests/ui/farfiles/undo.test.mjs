// The undo of a change of a paired computer (docs/canvas-timeline.md section 15.3): it is done there,
// what is pressed names that computer, and what its host refuses stands where a refusal stands.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { clock, dayOf, HERE, IMPORT, LONG_NAME, STEP, TALK, THERE, undoOf } from "./far.ts";
import { askedHere, askedThere, button, choose, newsThere, PRESS_MS, withFar } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
const inTab = (options, run) => withFar(harness, { scene: "pro-changes", ...options }, run);
const card = (page) => page.locator(".tl-undo");
const toast = (page) => page.locator(".tl-toast");
const since = dayOf(clock("14:31"));
const FILES = [IMPORT, "test/import.test.mjs"];
const target = { kind: "files", scope: { task: `call:${TALK}`, since }, paths: FILES, tree: "" };
const DO = "Undo only this change on nas";
/** Its host can take the undo back. */
const withWayBack = ({ answers }) => {
  const back = { workspace: THERE, target: { kind: "episode", episode: 81 } };
  answers[`revert.preview ${JSON.stringify(back)}`] = undoOf(FILES, { id: "back", digest: "d-b" });
};

describe("an undo of a set there", AT_ONCE, () => {
  test("goes to that computer once, with the project there, and names it", () =>
    inTab({}, async (view, page) => {
      await choose(view, "14:12");
      assert.deepEqual((await askedThere(view, "revert.preview"))[0], {
        ...{ workspace: THERE, target },
      });
      assert.equal(await card(page).locator(".tl-undo-on .where-name").innerText(), "nas");
      // Looking at it changes nothing.
      assert.equal((await askedThere(view, "revert.apply")).length, 0);
      await button(page, DO).dblclick();
      await toast(page).waitFor();
      assert.match(await toast(page).innerText(), /Undid 1 change on nas/);
      const [{ change, ...sent }, ...more] = await askedThere(view, "revert.apply");
      assert.equal(more.length, 0);
      assert.match(change, /^[0-9a-f-]{36}$/);
      assert.deepEqual(sent, {
        workspace: THERE,
        preview: "undo-nas",
        digest: "d-nas",
        retire: [],
      });
      assert.equal((await askedHere(view, "revert.apply")).length, 0);
      for (const asked of await askedHere(view, "revert.preview"))
        assert.equal(asked.workspace, HERE);
    }));

  test("can be taken back there", () =>
    inTab({ far: { there: withWayBack } }, async (view, page) => {
      await choose(view, "14:12");
      await button(page, DO).click();
      await toast(page).getByRole("button", { name: "Reapply" }).waitFor();
      await page.waitForTimeout(PRESS_MS);
      await toast(page).getByRole("button", { name: "Reapply" }).click();
      await toast(page).getByText("Reapplied the change").waitFor();
      const { change: _, ...sent } = (await askedThere(view, "revert.apply")).at(-1);
      assert.deepEqual(sent, { workspace: THERE, preview: "back", digest: "d-b", retire: [] });
      assert.equal((await askedHere(view, "revert.apply")).length, 0);
    }));

  test("is refused where a refusal stands now", () => {
    const why = "The files changed since you looked.";
    const there = ({ answers }) => (answers["revert.apply"] = { error: { message: why } });
    return inTab({ far: { there } }, async (view, page) => {
      await choose(view, "14:12");
      await button(page, DO).click();
      const refused = card(page).locator(".tl-undo-refused");
      assert.equal(await refused.innerText(), why);
      assert.equal(await refused.getAttribute("role"), "alert");
      assert.equal(await toast(page).count(), 0);
    });
  });

  test("of a step that both worked on leaves the one here as it is", () =>
    inTab({}, async (view, page) => {
      await choose(view, "14:26");
      await button(page, DO).click();
      await toast(page).waitFor();
      const reverted = { task: STEP, run: null, at: clock("14:26"), agents: ["codex"] };
      const sets = [{ ...reverted, reverted: true, files: [] }];
      await newsThere(view, { "app.changes": { result: { sets, files: [] } } });
      const label = (time) =>
        page.locator(`.tl-bar[aria-label^="${time} "]`).getAttribute("aria-label");
      assert.match(await label("14:26"), /Undone/);
      assert.doesNotMatch(await label("14:23"), /Undone/);
      await choose(view, "14:23");
      assert.equal(await button(page, "Undo only this change").isEnabled(), true);
      assert.equal(await card(page).locator(".where").count(), 0);
    }));
});

/** Whether something of the text is cut, to the side or below. */
const isCut = (text) =>
  text.evaluate((one) => one.scrollWidth > one.clientWidth || one.scrollHeight > one.clientHeight);

for (const language of ["en", "ko"])
  test(`what was undone is said in full beside a long name in a narrow window, ${language}`, () =>
    inTab(
      {
        ...{ language, size: { width: 420, height: 900 } },
        far: { name: LONG_NAME, there: withWayBack },
      },
      async (view, page) => {
        await choose(view, "14:12");
        await page.locator(".tl-undo-do").click();
        await toast(page).getByRole("button").waitFor();
        assert.equal(await isCut(toast(page).locator("> span")), false);
        await page.waitForTimeout(PRESS_MS);
        await toast(page).getByRole("button").click();
        await toast(page)
          .getByText(language === "en" ? "Reapplied the change" : "다시 적용했습니다")
          .waitFor();
        assert.equal(await isCut(toast(page).locator("> span")), false);
      },
    ));

test("in Korean the button names the computer too", () =>
  inTab({ language: "ko" }, async (view, page) => {
    await choose(view, "14:12");
    await button(page, "nas에서 이 변경만 되돌리기").click();
    assert.match(await toast(page).innerText(), /nas에서 변경 1개를 되돌렸습니다/);
  }));
